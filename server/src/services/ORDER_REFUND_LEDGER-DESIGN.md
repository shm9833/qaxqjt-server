# P0-1 订单域退款红冲 · 完整展开说明

> 修复目标：订单转 `refunded` 时，资金流与账务流同步冲销，消除"台账虚增收入、账实不符"。
> 实现文件：`src/services/order-refund-sync.js`（新增）、`src/controllers/orders/core.js`（改造 2 处入口 + 1 处守卫）、`prisma/schema.prisma`（OrderRefund 增 3 字段）、`prisma/migrations/0012_order_refund_ledger/migration.sql`（新增）。

---

## 一、问题根因（改前）

订单域收款通过 `order-payment-sync.js` 的增量 diff 模型自动入账：

```
target = order.paidAmount（累计已收）
net    = Σ(fin_payments in) − Σ(fin_payments out)
diff   = target − net
  diff > 0 → 生成 in 流水 + LSR 收入凭证（draft）
  diff = 0 → 零操作（幂等）
  diff < 0 → 仅 console.warn，不自动冲销
```

旧退款逻辑（`transition` 里 P3-7）**只创建 `OrderRefund` 登记单，完全不碰 `fin_payments` 与 `fin_ledger_v1`**。后果：

1. `order.paidAmount = 67000`，`fin_payments` 净额仍为 `+67000`（只有 in，没有 out）；
2. 已生成的 `LSR` 收入凭证（`creditAmount=67000`，状态 checked/draft）依然挂在台账上；
3. 财务汇总 `/v1/fin/summary` 把这 67000 计入 `totalIncome`；
4. 于是订单已退款、钱已退给客户，账上却仍显示 67000 收入 —— **账实不符**。

更隐蔽的是：若此时有人 PATCH 订单，`_syncPaymentLedger` 会算出 `diff = paidAmount(67000) − net(67000) = 0`（碰巧），但若 net 因任何原因小于 paidAmount，会**再次生成一张收入凭证**，造成重复入账。

---

## 二、修复后的完整机制

### 2.1 三单同事务模型

新增独立服务 `refundOrderLedger(order, opts)`，一次调用在**单个 Prisma `$transaction`** 内原子生成三张记录：

| #   | 记录     | 表                | 关键字段                                                                                 | 作用                                      |
| --- | -------- | ----------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------- |
| 1   | 退款单   | `order_refunds`   | `status=confirmed`、`voucher_no`、`ledger_id`、`pay_no`                                  | 业务退款凭证，回填凭证/流水号实现三方互指 |
| 2   | 退款流水 | `fin_payments_v1` | `pay_type='out'`、`amount=退款额`、`voucher_no=LRO...`                                   | 冲减订单收款净额，使 `Σin − Σout` 归零    |
| 3   | 红字凭证 | `fin_ledger_v1`   | `voucher_type='refund'`、`debit_amount=退款额`、`cash_flow_type='out'`、`status='draft'` | 台账收入冲减，财务汇总自动少计收入        |

三单原子提交，杜绝"有退款单无红字凭证"的半成品状态。

### 2.2 入账规则（金额口径）

```
可退净额 net = Σ(fin_payments where pay_type='in') − Σ(pay_type='out')   // 该订单维度
退款额     = min(订单已收 paidAmount, net)
```

- 取 `min` 是为了**不超额退款**：若流水净额 > 订单登记已收（异常数据），按较小的 paidAmount 退；
- `net ≤ 0` 时返回 `noLedger`，**禁止生成 0 元红冲凭证**污染台账；
- 红字凭证 `debitAmount = 退款额`、`creditAmount = 0`，与收入凭证 `LSR` 的 `creditAmount` 一正一负相互抵销。

### 2.3 凭证号段

| 业务             | 前缀  | 示例                  | 说明                           |
| ---------------- | ----- | --------------------- | ------------------------------ |
| 订单收款凭证     | `LSR` | `LSR202612091630AB12` | 原有                           |
| 订单退款红字凭证 | `LRO` | `LRO202612091630CD34` | 新增，Order Refund，与票务区分 |
| 票务退款红字凭证 | `LST` | `LST...`              | 原有，Ticket Refund，不冲突    |
| 退款流水         | `RFP` | `RFP202612091630EF56` | 新增，Refund Payment           |

时间戳固定按**东八区**生成（`_stamp()`），不依赖服务器时区，与收款侧 `_cnStamp()` 口径一致。

### 2.4 触发入口（两条路径全覆盖）

| 入口                             | 代码位置                                                                         | 触发条件           |
| -------------------------------- | -------------------------------------------------------------------------------- | ------------------ |
| `POST /v1/orders/:id/transition` | `core.js` `transition()`，`to === 'refunded'`                                    | 主入口，状态机推进 |
| `PATCH /v1/orders/:id`           | `core.js` `update()`，`patch.status === 'refunded' && old.status !== 'refunded'` | 直接改状态字段     |

两处都调用同一个 `refundOrderLedger`，服务内幂等去重，重复触发不会生成第二笔。

### 2.5 幂等设计（三层防护）

1. **前置检查**：入口先查该订单是否已有 `pay_type='out'` 流水，有则 `duplicated` 直接返回；
2. **事务内二次检查**：`$transaction` 内再次查 out 流水，防止两个入口并发同时通过前置检查；
3. **DB 唯一约束**：`order_refunds.refund_no` 唯一索引、`fin_payments.pay_no` 唯一索引、`fin_ledger_v1.voucher_no` 唯一索引，即使应用层判断失效也不会产生重复凭证。

### 2.6 重复入账守卫（关键补充）

红冲后：`fin_payments` 净额归零，但 `order.paidAmount` 按业务语义仍保留原值（表示"曾收过 67000"，不改写历史）。这造成一个隐患：后续任何 PATCH 若触发 `_syncPaymentLedger`，`syncOrderPayments` 会算得 `diff = paidAmount(67000) − net(0) = +67000`，误判为"少记了收款"而生成新收入凭证。

修复：在 `_syncPaymentLedger` 开头加终态守卫：

```js
if (['refunded', 'cancelled'].includes(row.status)) {
  console.warn('[orders.syncPaymentLedger] skip terminal order:', row.orderNo, row.status);
  return null;
}
```

`refunded`/`cancelled` 订单一律不再自动补收款凭证。

### 2.7 失败隔离与审计

- 红冲服务抛错时，调用方 `try/catch` 捕获，**不回滚订单状态流转**（与主流程其它联动一致）；
- 失败写入 `audit` 动作 `AUTO_REFUND_LEDGER_FAILED`，附订单号与错误信息，供人工补红冲；
- 成功写入 `audit` 动作 `AUTO_REFUND_LEDGER_FROM_ORDER`，附 voucherNo/payNo/refundNo/amount；
- 红字凭证 `status='draft'`，与收入凭证一样受 M-01 双人复核约束（制单人≠复核人）。

---

## 三、数据库变更

`prisma/migrations/0012_order_refund_ledger/migration.sql`：

```sql
ALTER TABLE "order_refunds" ADD COLUMN "voucher_no" TEXT;
ALTER TABLE "order_refunds" ADD COLUMN "ledger_id" TEXT;
ALTER TABLE "order_refunds" ADD COLUMN "pay_no" TEXT;
CREATE INDEX "idx_refund_voucher" ON "order_refunds"("voucher_no");
```

只增列、不改历史数据，旧退款单三字段为 null，可据此识别"历史未红冲"的存量订单（见第五部分）。

---

## 四、测试覆盖

`test/order-refund-ledger.test.js`（prisma 桩，5 个用例全通过）：

1. 三单联动：退款单 confirmed + 带三号码、out 流水、红字凭证字段口径（refund/debit/演出收入/draft/大额需复核）、回填 ledgerId、审计动作；
2. 幂等：已有 out 流水 → duplicated，不生成新凭证；
3. 无入账净额 → noLedger，禁止 0 元红冲；
4. 并发二次幂等：事务内检测到 out 流水 → duplicated；
5. 退款额上限：`min(paidAmount, 净额)`，不超额退款。

---

## 五、存量数据处理建议（需人工确认后执行）

生产库可能存在**历史上已转 refunded、但只有退款单无红字凭证**的订单（本次只增列不改历史数据）。识别方式：

```sql
SELECT o.order_no, o.paid_amount, r.refund_no, r.amount
FROM orders o
JOIN order_refunds r ON r.order_id = o.id
WHERE o.status = 'refunded'
  AND r.voucher_no IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM fin_payments p
    WHERE p.order_id = o.id AND p.pay_type = 'out'
  );
```

对查出的订单，可写一个回填脚本逐单调用 `refundOrderLedger(order, { reason: r.reason, actor: 'finance_backfill', ctx })` 补生成红字凭证（服务幂等，安全可重跑）。**本脚本未自动执行**，避免未授权改动生产账务，留待财务核对金额后手动触发。

---

## 六、对账闭环

红冲后 `fin_payments` 净额与台账凭证同步减少，`/v1/fin/summary` 的 `totalIncome` 自动少计退款额；票务侧 `ticket-service.reconcile()` 的 `diffAmount = gross − refund − ledger` 口径不受影响（两套业务独立）。后续 P1 阶段可增加"订单域月度对账"接口，比对 `orders.paidAmount − Σrefund` 与 `fin_ledger` 净额，形成与票务对称的闭环。
