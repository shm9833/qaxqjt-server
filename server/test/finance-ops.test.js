'use strict';

/**
 * 账务体系 P1 整改能力单元测试（prisma 桩）
 * 覆盖：受控分类字典（I-10）、凭证号分段（I-11）、告警闭环（I-04）、
 *       银行对账（I-03）、分账结算（I-06）、报表导出（I-07）、退款审批流（I-09）
 */
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const serviceDir = path.resolve(__dirname, '../src/services');
const prismaId = require.resolve('../utils/prisma', { paths: [serviceDir] });
const auditId = require.resolve('../services/audit-service', { paths: [serviceDir] });

function makeStub(opts = {}) {
  const state = {
    ledgers: [],
    payments: [],
    refunds: [],
    alerts: [],
    bankTxns: [],
    settlements: [],
    journalLines: [],
    accruals: [],
    taxAccruals: [],
    updated: [],
    created: {}
  };
  const stub = {
    finLedgerV1: {
      create: async ({ data }) => {
        state.ledgers.push(data);
        return { id: 'led_' + state.ledgers.length, ...data };
      },
      findFirst: async () => null,
      findUnique: async () => null,
      count: async () => state.ledgers.length,
      findMany: async () => [],
      aggregate: async () => ({ _sum: {}, _count: 0 })
    },
    finPaymentV1: {
      create: async ({ data }) => {
        state.payments.push(data);
        return { id: 'pay_' + state.payments.length, ...data };
      },
      findFirst: async ({ where }) => state.payments.find(p => matchPay(p, where)) || null,
      findMany: async ({ where }) => state.payments.filter(p => matchPay(p, where)),
      count: async () => state.payments.length
    },
    finJournalLineV1: {
      findFirst: async () => null,
      create: async ({ data }) => {
        state.journalLines.push(data);
        return { id: 'jl_' + state.journalLines.length, ...data };
      },
      findMany: async () => state.journalLines
    },
    finTaxAccrualV1: {
      create: async ({ data }) => {
        state.taxAccruals.push(data);
        return { id: 'ftax_' + state.taxAccruals.length, ...data };
      },
      findFirst: async ({ where }) => state.taxAccruals.find(a => a.idempotencyKey === where.idempotencyKey) || null,
      update: async ({ where, data }) => {
        state.updated.push({ where, data });
        return { id: where.id, ...data };
      },
      findMany: async () => state.taxAccruals,
      groupBy: async () => []
    },
    finAlertV1: {
      create: async ({ data }) => {
        state.alerts.push(data);
        return { id: 'fa_' + state.alerts.length, ...data };
      },
      findUnique: async ({ where }) =>
        state.alerts.find(
          a => (where.id && a.id === where.id) || (where.fingerprint && a.fingerprint === where.fingerprint)
        ) || null,
      findFirst: async ({ where }) => state.alerts.find(a => a.fingerprint === where.fingerprint) || null,
      findMany: async () => state.alerts,
      count: async () => state.alerts.length,
      update: async ({ where, data }) => {
        const idx = state.alerts.findIndex(a => a.id === where.id);
        if (idx >= 0) state.alerts[idx] = { ...state.alerts[idx], ...data };
        return state.alerts[idx] || { id: where.id, ...data };
      }
    },
    finBankTxnV1: {
      create: async ({ data }) => {
        state.bankTxns.push(data);
        return { id: 'fb_' + state.bankTxns.length, ...data };
      },
      findUnique: async ({ where }) => state.bankTxns.find(t => t.txnNo === where.txnNo) || null,
      findMany: async ({ where }) =>
        state.bankTxns.filter(t => !where || !where.matchStatus || t.matchStatus === where.matchStatus),
      update: async ({ where, data }) => {
        const idx = state.bankTxns.findIndex(t => t.id === where.id);
        if (idx >= 0) state.bankTxns[idx] = { ...state.bankTxns[idx], ...data };
        return state.bankTxns[idx] || { id: where.id, ...data };
      }
    },
    finSettlementV1: {
      create: async ({ data }) => {
        state.settlements.push(data);
        return { id: 'fs_' + state.settlements.length, ...data };
      },
      findFirst: async () => null,
      findUnique: async ({ where }) => state.settlements.find(s => s.id === where.id) || null,
      findMany: async () => state.settlements,
      update: async ({ where, data }) => {
        const idx = state.settlements.findIndex(s => s.id === where.id);
        if (idx >= 0) state.settlements[idx] = { ...state.settlements[idx], ...data };
        return state.settlements[idx] || { id: where.id, ...data };
      }
    },
    orderRefund: {
      create: async ({ data }) => {
        state.refunds.push(data);
        return { id: 'rf_' + state.refunds.length, ...data };
      },
      findFirst: async () => null,
      findUnique: async ({ where }) => state.refunds.find(r => r.id === where.id) || null,
      findMany: async () => state.refunds,
      count: async () => state.refunds.length,
      update: async ({ where, data }) => {
        const idx = state.refunds.findIndex(r => r.id === where.id);
        if (idx >= 0) state.refunds[idx] = { ...state.refunds[idx], ...data };
        return state.refunds[idx] || { id: where.id, ...data };
      }
    },
    ticketFinanceEntryV1: {
      findMany: async () => opts.ticketEntries || [],
      groupBy: async () => []
    },
    ticketReconcileV1: {
      findUnique: async () => null,
      create: async ({ data }) => ({ id: 'tr_' + state.ledgers.length, ...data }),
      update: async ({ where, data }) => ({ id: where.id, ...data })
    },
    finReconsV1: {
      create: async ({ data }) => ({ id: 'frc_1', ...data }),
      findMany: async () => []
    },
    order: {
      findUnique: async () => opts.order || null,
      findMany: async () => []
    },
    setting: { findMany: async () => opts.settings || [], findFirst: async () => null },
    $transaction: async fn => fn(stub)
  };
  stub._state = state;
  return stub;
}

function matchPay(p, where) {
  if (!where) return true;
  if (where.orderId && p.orderId !== where.orderId) return false;
  if (where.payType && p.payType !== where.payType) return false;
  return true;
}

function load(mod, stub) {
  require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: stub };
  require.cache[auditId] = {
    id: auditId,
    filename: auditId,
    loaded: true,
    exports: { audit: async () => {} }
  };
  Object.keys(require.cache)
    .filter(k => k.includes(path.basename(mod)) && k.includes('services'))
    .forEach(k => delete require.cache[k]);
  return require('../src/services/' + mod);
}

// ========== I-10 受控分类字典 ==========
test('I-10 受控分类：编码 → 科目映射唯一来源', () => {
  const cat = load('finance-category', makeStub());
  assert.equal(cat.resolve('ticket_income', null).incomeAccount, '600102');
  assert.equal(cat.resolve('booking_income', null).incomeAccount, '600101');
  assert.equal(cat.resolve('labor_cost', null).expenseAccount, '660201');
  assert.equal(cat.resolve('settlement_pay', null).expenseAccount, '2202');
});

test('I-10 受控分类：自由文本按固定关键词反查，未命中落兜底', () => {
  const cat = load('finance-category', makeStub());
  assert.equal(cat.byText('演出票务收入').code, 'ticket_income');
  assert.equal(cat.byText('演出收入').code, 'booking_income');
  assert.equal(cat.byText('人员成本').code, 'labor_cost');
  assert.equal(cat.byText('随便写的分类').code, 'other_expense');
  assert.equal(cat.byText('').code, 'other_expense');
});

test('I-10 受控分类：借贷方向三类型正确', () => {
  const cat = load('finance-category', makeStub());
  const r = cat.resolveAccounts('ticket_income', null, 'receipt');
  assert.equal(r.debit.code, '1002');
  assert.equal(r.credit.code, '600102');
  const p = cat.resolveAccounts('labor_cost', null, 'payment');
  assert.equal(p.debit.code, '660201');
  assert.equal(p.credit.code, '1002');
  const f = cat.resolveAccounts('ticket_income', null, 'refund');
  assert.equal(f.debit.code, '600102');
  assert.equal(f.credit.code, '1002');
});

test('I-10 受控分类：未知编码被拒绝，自由文本允许但回落兜底', () => {
  const cat = load('finance-category', makeStub());
  const bad = cat.validate('not_exist_code', null);
  assert.equal(bad.ok, false);
  const legacy = cat.validate(null, '历史上随手写的分类');
  assert.equal(legacy.ok, true);
  assert.equal(legacy.code, 'other_expense');
  assert.equal(legacy.fallback, true);
});

// ========== I-11 凭证号分段 ==========
test('I-11 凭证号：按业务域分段 + 日内连续序号', async () => {
  const stub = makeStub();
  stub.finLedgerV1.count = async () => 0;
  stub.finLedgerV1.findUnique = async () => null;
  const vn = load('finance-voucher-no', stub);
  const booking = await vn.generate(stub, 'BOOKING_RECEIPT');
  const ticket = await vn.generate(stub, 'TICKET_RECEIPT');
  const refund = await vn.generate(stub, 'BOOKING_REFUND');
  assert.match(booking, /^LSR\d{8}-\d{4}$/);
  assert.match(ticket, /^TSR\d{8}-\d{4}$/);
  assert.match(refund, /^LRO\d{8}-\d{4}$/);
  assert.notEqual(booking, ticket, '不同业务域必须不同号段');
});

test('I-11 凭证号：序号顺延不重复（占用探测）', async () => {
  const stub = makeStub();
  const used = new Set();
  stub.finLedgerV1.count = async () => 0;
  stub.finLedgerV1.findUnique = async ({ where }) => (used.has(where.voucherNo) ? { id: 'x' } : null);
  const vn = load('finance-voucher-no', stub);
  const a = await vn.generate(stub, 'MANUAL');
  used.add(a);
  const b = await vn.generate(stub, 'MANUAL');
  assert.notEqual(a, b);
  assert.match(a, /^LED\d{8}-\d{4}$/);
});

// ========== I-04 告警闭环 ==========
test('I-04 告警：同指纹重复命中只累加次数，不新增记录', async () => {
  const stub = makeStub();
  const alerts = load('finance-alerts', stub);
  const p = {
    type: 'diff_mismatch',
    severity: 'critical',
    title: '账实不符',
    bizType: 'order',
    bizId: 'o1',
    notify: false
  };
  const r1 = await alerts.raise(p);
  assert.equal(r1.created, true);
  assert.equal(stub._state.alerts.length, 1);
  const r2 = await alerts.raise(p);
  assert.equal(r2.created, false);
  assert.equal(stub._state.alerts.length, 1, '重复指纹不得新增告警记录');
  assert.equal(stub._state.alerts[0].occurrences, 2);
});

test('I-04 告警：状态机 open→ack→resolved', async () => {
  const stub = makeStub();
  const alerts = load('finance-alerts', stub);
  const r = await alerts.raise({ type: 'stale_draft', title: '草稿未复核', bizId: 'v1', notify: false });
  const id = r.alert.id;
  const acked = await alerts.ack(id, { state: { user: { sub: 'acc_01' } } });
  assert.equal(acked.status, 'ack');
  const resolved = await alerts.resolve(id, { state: { user: { sub: 'acc_01' } } }, '已处理');
  assert.equal(resolved.status, 'resolved');
});

// ========== I-03 银行对账 ==========
test('I-03 银行对账：导入幂等（同一 txnNo 不重复入库）', async () => {
  const stub = makeStub();
  const recon = load('finance-reconciliation', stub);
  const rows = [{ txnNo: 'BT001', txnDate: '2026-12-01', direction: 'in', amount: 1000 }];
  const r1 = await recon.importTxns({ account: '测试账户', rows });
  assert.equal(r1.created, 1);
  assert.equal(r1.skipped, 0);
  const r2 = await recon.importTxns({ account: '测试账户', rows });
  assert.equal(r2.created, 0);
  assert.equal(r2.skipped, 1);
  assert.equal(stub._state.bankTxns.length, 1);
});

test('I-03 银行对账：非法金额被拒并记错误', async () => {
  const stub = makeStub();
  const recon = load('finance-reconciliation', stub);
  const r = await recon.importTxns({ account: 'A', rows: [{ txnDate: '2026-12-01', direction: 'in', amount: 0 }] });
  assert.equal(r.created, 0);
  assert.equal(r.errors.length, 1);
});

// ========== I-06 分账结算 ==========
test('I-06 分账结算：生成 → 确认 → 付款（借 2202 / 贷 1002）', async () => {
  const stub = makeStub({
    ticketEntries: [
      {
        entryType: 'sale',
        amount: 10000,
        feeAmount: 60,
        splitAmount: 9400,
        netAmount: 540,
        createdAt: new Date('2026-12-05')
      }
    ]
  });
  const settle = load('finance-settlement', stub);
  const gen = await settle.generateSettlements({ period: '2026-12', bizDomain: 'ticket', payeeName: '秦剧团' });
  assert.equal(gen.created, true);
  const id = gen.settlement.id;
  const confirmed = await settle.confirmSettlement(id, 'acc_01');
  assert.equal(confirmed.status, 'confirmed');
  const paid = await settle.paySettlement({ id, actor: 'acc_01' });
  assert.equal(paid.settlement.status, 'paid');
  // 付款金额 = 剧院分成 - 手续费
  assert.equal(Number(paid.ledger.debitAmount), 9340);
  assert.equal(paid.ledger.categoryCode, 'settlement_pay');
  assert.equal(paid.ledger.bizDomain, 'ticket');
  // 复式分录借贷守恒
  const dr = stub._state.journalLines.reduce((s, l) => s + Number(l.debitAmount), 0);
  const cr = stub._state.journalLines.reduce((s, l) => s + Number(l.creditAmount), 0);
  assert.equal(dr, cr);
  assert.equal(stub._state.journalLines[0].accountCode, '2202');
  assert.equal(stub._state.journalLines[1].accountCode, '1002');
});

test('I-06 分账结算：未确认的结算单不可付款', async () => {
  const stub = makeStub({ ticketEntries: [] });
  const settle = load('finance-settlement', stub);
  const gen = await settle.generateSettlements({ period: '2026-11', bizDomain: 'ticket' });
  await assert.rejects(
    () => settle.paySettlement({ id: gen.settlement.id, actor: 'acc_01' }),
    /仅已确认的结算单可执行付款/
  );
});

// ========== I-07 报表导出 ==========
test('I-07 报表：CSV 导出带 UTF-8 BOM 且表头取中文列名', () => {
  const reports = load('finance-reports', makeStub());
  const csv = reports.toCsv({
    columns: [
      ['period', '期间'],
      ['amount', '金额']
    ],
    rows: [{ period: '2026-12', amount: 1000 }]
  });
  assert.ok(csv.startsWith('\uFEFF'), 'CSV 必须带 BOM 供 Excel 正确识别 UTF-8');
  assert.ok(csv.includes('期间,金额'));
  assert.ok(csv.includes('2026-12,1000'));
});

test('I-07 报表：CSV 正确转义逗号与引号', () => {
  const reports = load('finance-reports', makeStub());
  const csv = reports.toCsv({
    columns: [['name', '名称']],
    rows: [{ name: '含,逗号 和 "引号"' }]
  });
  assert.ok(csv.includes('"含,逗号 和 ""引号"""'));
});

test('I-07 报表：HTML 导出可用于浏览器打印转 PDF', () => {
  const reports = load('finance-reports', makeStub());
  const html = reports.toHtml({
    title: '财务收支月度汇总',
    period: '2026-12',
    columns: [['period', '期间']],
    rows: [{ period: '2026-12' }]
  });
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('财务收支月度汇总'));
  assert.ok(html.includes('2026-12'));
});

// ========== I-09 退款审批流 ==========
test('I-09 退款审批：申请只登记不落账（无 out 流水、无红字凭证）', async () => {
  const stub = makeStub({
    order: { id: 'ord_1', orderNo: 'ORD-1', customerName: '客户', paidAmount: 1000 }
  });
  stub.finPaymentV1.findFirst = async () => null;
  stub.finPaymentV1.findMany = async () => [{ orderId: 'ord_1', payType: 'in', amount: 1000 }];
  const svc = load('order-refund-sync', stub);
  const res = await svc.requestRefund(
    { id: 'ord_1', orderNo: 'ORD-1', paidAmount: 1000 },
    { reason: '客户取消', actor: 'acc_01' }
  );
  assert.equal(res.created, true);
  assert.equal(res.amount, 1000);
  assert.equal(res.refund.status, 'pending');
  assert.equal(res.refund.approvalStatus, 'pending');
  assert.equal(stub._state.payments.length, 0, '申请阶段不得产生资金流水');
  assert.equal(stub._state.ledgers.length, 0, '申请阶段不得产生红字凭证');
});

test('I-09 退款审批：驳回不落账并记录原因', async () => {
  const stub = makeStub();
  stub.orderRefund.findUnique = async () => ({
    id: 'rf_1',
    orderId: 'ord_1',
    refundNo: 'RF1',
    approvalStatus: 'pending',
    status: 'pending',
    amount: 100
  });
  const svc = load('order-refund-sync', stub);
  const updated = await svc.rejectRefund('rf_1', { actor: 'acc_02', reason: '不符合退款政策' });
  assert.equal(updated.approvalStatus, 'rejected');
  assert.equal(updated.status, 'cancelled');
  assert.equal(updated.rejectedReason, '不符合退款政策');
  assert.equal(stub._state.ledgers.length, 0);
});
