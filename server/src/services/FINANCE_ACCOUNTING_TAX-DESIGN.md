# P0-2 科目体系 / 复式记账 + P0-3 税费计提 · 迁移与设计展开说明

> 修复目标：在**不破坏现有单边流水账与统计口径**的前提下，增量叠加标准会计科目表、借贷复式分录、价税分离计提能力。
> 实现文件：
>
> - P0-2：`prisma/schema.prisma`（`FinAccountV1` / `FinJournalLineV1`）、`prisma/migrations/0013_chart_of_accounts/migration.sql`（新增）、`src/services/finance-accounting.js`（新增）、4 处凭证创建点旁路接入。
> - P0-3：`prisma/schema.prisma`（`FinTaxAccrualV1`）、`prisma/migrations/0014_tax_accruals/migration.sql`（新增）、`src/services/finance-tax.js`（新增）、`src/controllers/finance-accounting.js`（新增）、路由 `POST /v1/fin/tax/accrue`。

---

## 一、设计原则：兼容增量，零破坏

现有账务是**单边流水账**（`fin_ledger_v1` 只有 `credit_amount`/`debit_amount` 两个金额列 + 自由文本 `voucher_category`，`offsetAccount` 恒为 null）。直接改成复式记账会推翻既有统计口径与历史凭证。

因此采用**旁路叠加**：

```
原链路（不动）：凭证创建 → fin_ledger_v1 单边记录 → /v1/fin/summary 统计口径不变
新增旁路：凭证创建后 → try/catch 内调用 finance-accounting.js → fin_journal_lines_v1 生成成对借贷分录
```

- 旁路失败被 `try/catch` 吞掉并告警，**不影响主凭证落库**；
- 新表无数据库级外键，不与既有表强耦合；
- 税费计提默认关闭（税率为 0），需财务显式配置税率后手动触发，杜绝未授权改动财务数字。

---

## 二、P0-2 迁移 SQL（0013_chart_of_accounts）

完整文件：`prisma/migrations/0013_chart_of_accounts/migration.sql`

```sql
-- P0-2 会计科目体系 + 复式记账：只增新表，不改既有流水表结构与统计口径
-- 新增：会计科目表 fin_accounts_v1、复式分录表 fin_journal_lines_v1
-- 科目初始化：19 个小企业会计准则常用科目（按剧团业务裁剪）
-- 独立于 0012_order_refund_ledger，无外键依赖，可单独执行

CREATE TABLE "fin_accounts_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "account_code" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_type" TEXT NOT NULL,
    "parent_code" TEXT,
    "direction" TEXT NOT NULL DEFAULT 'credit',
    "status" TEXT NOT NULL DEFAULT 'active',
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "idx_facc_code" ON "fin_accounts_v1"("account_code");
CREATE INDEX "idx_facc_type" ON "fin_accounts_v1"("account_type");

CREATE TABLE "fin_journal_lines_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "voucher_no" TEXT NOT NULL,
    "ledger_id" TEXT,
    "line_no" INTEGER NOT NULL,
    "account_code" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "summary" TEXT,
    "debit_amount" DECIMAL NOT NULL DEFAULT 0,
    "credit_amount" DECIMAL NOT NULL DEFAULT 0,
    "biz_type" TEXT,
    "source" TEXT NOT NULL DEFAULT 'auto',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "idx_fjl_voucher_line" ON "fin_journal_lines_v1"("voucher_no", "line_no");
CREATE INDEX "idx_fjl_account" ON "fin_journal_lines_v1"("account_code");
CREATE INDEX "idx_fjl_voucher" ON "fin_journal_lines_v1"("voucher_no");

-- 初始化标准会计科目表（小企业会计准则常用科目，按剧团业务裁剪）
INSERT INTO "fin_accounts_v1" ("id","account_code","account_name","account_type","parent_code","direction","status","_ts") VALUES
('acc_1001','1001','库存现金','asset',NULL,'debit','active',0),
('acc_1002','1002','银行存款','asset',NULL,'debit','active',0),
('acc_1122','1122','应收账款','asset',NULL,'debit','active',0),
('acc_2202','2202','应付账款','liability',NULL,'credit','active',0),
('acc_2221','2221','应交税费','liability',NULL,'credit','active',0),
('acc_222101','222101','应交增值税-销项税额','liability','2221','credit','active',0),
('acc_4001','4001','实收资本','equity',NULL,'credit','active',0),
('acc_6001','6001','主营业务收入','income',NULL,'credit','active',0),
('acc_600101','600101','主营业务收入-演出服务','income','6001','credit','active',0),
('acc_600102','600102','主营业务收入-票务收入','income','6001','credit','active',0),
('acc_6051','6051','其他业务收入','income',NULL,'credit','active',0),
('acc_6401','6401','主营业务成本','cost',NULL,'debit','active',0),
('acc_6601','6601','销售费用','expense',NULL,'debit','active',0),
('acc_6602','6602','管理费用','expense',NULL,'debit','active',0),
('acc_6603','6603','财务费用','expense',NULL,'debit','active',0),
('acc_660201','660201','管理费用-工资薪酬','expense','6602','debit','active',0),
('acc_660202','660202','管理费用-差旅费','expense','6602','debit','active',0),
('acc_660203','660203','管理费用-道具设备','expense','6602','debit','active',0),
('acc_6403','6403','税金及附加','expense',NULL,'debit','active',0);
```

### 2.1 科目表 `fin_accounts_v1`

- 19 个科目覆盖 asset / liability / equity / income / cost / expense 六大类；
- `parent_code` 表达层级（如 `600101`/`600102` 挂在 `6001` 主营业务收入下）；
- `direction` 标明余额方向（资产/成本/费用=debit，负债/权益/收入=credit）；
- 关键拆分：**`600101` 演出服务收入 vs `600102` 票务收入**——这是 P0 核查中"两类业务未独立科目核算"的直接修复点。

### 2.2 复式分录表 `fin_journal_lines_v1`

- 一条凭证 = 多条分录，`line_no` 为凭证内行序（1=借 2=贷）；
- `UNIQUE(voucher_no, line_no)` 防重复分录；
- 借贷守恒由 `finance-accounting.js` 保证：`Σdebit === Σcredit === 凭证金额`，`balanced` 校验通过才写入；
- `biz_type` 标注业务来源（order_income / ticket_income / refund / wage / ...），支撑按业务维度穿行查询。

### 2.3 科目映射逻辑（`resolveAccounts()`）

既有 `voucherCategory` 是自由文本（制单人填"人员/道具/差旅"等关键词）。`resolveAccounts()` 用关键词匹配把它映射到标准科目编码：

| voucherCategory 命中关键词     | 映射到科目                   | 分录方向 |
| ------------------------------ | ---------------------------- | -------- |
| 演出服务 / 预约 / order_income | 600101 主营业务收入-演出服务 | 贷       |
| 票务 / ticket_income           | 600102 主营业务收入-票务收入 | 贷       |
| 工资 / 薪酬 / 人员             | 660201 管理费用-工资薪酬     | 借       |
| 差旅 / 路费                    | 660202 管理费用-差旅费       | 借       |
| 道具 / 设备                    | 660203 管理费用-道具设备     | 借       |

收入凭证：借 `1002 银行存款` / 贷对应收入科目；退款红字凭证方向相反。

### 2.4 接入点（4 处凭证创建旁路）

| 凭证来源         | 文件                                         | 业务类型      |
| ---------------- | -------------------------------------------- | ------------- |
| 订单收款自动凭证 | `services/order-payment-sync.js`             | order_income  |
| 票务收入凭证     | `services/ticket-service.js` `settleOrder()` | ticket_income |
| 票务退款红字凭证 | `services/ticket-service.js` refund 分支     | ticket_refund |
| 订单退款红字凭证 | `services/order-refund-sync.js`              | order_refund  |

---

## 三、P0-3 迁移 SQL（0014_tax_accruals）

完整文件：`prisma/migrations/0014_tax_accruals/migration.sql`

```sql
-- P0-3 税费计提：只增一张计提流水表，不改既有表结构与统计口径
-- 税率配置存 settings 表（运行时配置，VAT_OUTPUT_RATE/SURCHARGE_RATE/TAX_EXEMPT_CATEGORIES），无需迁移
-- 本表仅记录每次价税分离计提的结果与凭证关联，默认无数据（计提关闭，需财务显式配置税率后手动触发）
-- 独立于 0013_chart_of_accounts，无数据库级外键依赖，可单独执行

CREATE TABLE "fin_tax_accruals_v1" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accrual_no" TEXT NOT NULL,
    "tax_period" TEXT NOT NULL,
    "tax_type" TEXT NOT NULL,
    "base_amount" DECIMAL NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL NOT NULL DEFAULT 0,
    "voucher_no" TEXT,
    "ledger_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "remark" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "_ts" BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "idx_ftax_no" ON "fin_tax_accruals_v1"("accrual_no");
CREATE INDEX "idx_ftax_period_type" ON "fin_tax_accruals_v1"("tax_period", "tax_type");
```

### 3.1 税率配置（存 settings 表，无需迁移）

`getConfig()` 读取以下 key，**默认全部为 0/空（计提关闭）**：

| key                     | 含义                           | 默认值    |
| ----------------------- | ------------------------------ | --------- |
| `VAT_OUTPUT_RATE`       | 销项税率（%）                  | 0（关闭） |
| `SURCHARGE_RATE`        | 附加税率（按销项税计的百分比） | 0         |
| `TAX_EXEMPT_CATEGORIES` | 免税业务类别（逗号分隔）       | 空        |

财务在后台显式配置税率后，计提才会产生金额。

### 3.2 计提机制（`finance-tax.js`）

- 销项税 = 不含税收入 × VAT_OUTPUT_RATE；附加税 = 销项税 × SURCHARGE_RATE；
- 价税分离：从含税收入凭证反推不含税基数 `base = gross / (1 + rate)`；
- 生成 `TAXL` 号段凭证 + 复式分录（借 `6403 税金及附加` 或收入冲减 / 贷 `222101 应交增值税-销项税额`）；
- `tax_type` = `vat_output`（销项税）/ `surcharge`（附加税）；
- 命中 `TAX_EXEMPT_CATEGORIES`（如公益性演出）自动跳过。

### 3.3 触发方式（手动端点，最安全）

```
POST /v1/fin/tax/accrue   { voucherNo }
```

- 不做凭证自动链路——财务核对后按凭证/按月手动计提；
- 幂等：同一 `voucherNo` + `taxPeriod` + `taxType` 已存在计提记录则跳过；
- 计提记录 `status='draft'`，受 M-01 双人复核约束。

---

## 四、验证结果

| 项                                              | 结果                                             |
| ----------------------------------------------- | ------------------------------------------------ |
| `prisma validate --schema prisma/schema.prisma` | 通过                                             |
| 临时库按 0012→0013→0014 顺序 `executescript`    | 三条全部 APPLIED OK                              |
| 科目初始化数                                    | 19 条（sample：1001/1002/1122/2202）             |
| 职责隔离                                        | 0013 不含 tax 表、0014 不含 account 表（已断言） |
| 单元测试 `finance-accounting-tax.test.js`       | 6/6 通过                                         |
| 全量相关回归                                    | 44/44 通过（含 53/53 集成断言）                  |

---

## 五、部署顺序与回滚

### 5.1 部署顺序

```
0012_order_refund_ledger  →  0013_chart_of_accounts  →  0014_tax_accruals
```

```bash
cd C:\qaxqjt\server
node node_modules/prisma/build/index.js migrate deploy --schema prisma/schema.prisma
```

生产库若未基线化报 P3005，需先 `migrate resolve` 或 `db push --skip-generate`（详见实施报告）。

### 5.2 回滚 SQL（仅当确认需要撤销时执行）

```sql
-- 撤销 P0-3
DROP TABLE IF EXISTS "fin_tax_accruals_v1";

-- 撤销 P0-2
DROP TABLE IF EXISTS "fin_journal_lines_v1";
DROP TABLE IF EXISTS "fin_accounts_v1";

-- 注意：history 中已生成的分录/计提数据会一并删除，务必先备份
-- 生产回滚前先：cp prisma/prod.db prisma/prod.db.bak-rollback-<日期>
```

### 5.3 拆分说明

原 `0013_chart_of_accounts` 曾把 P0-2（科目表+分录表）与 P0-3（计提表）合并在一个文件。因三项迁移均未部署生产，已拆分为独立文件以与 0012 风格对齐、便于逐项回滚。若某环境已执行过"合并版 0013"，需先确认三张表是否已存在，避免重复建表（DROP 重建前先备份）。
