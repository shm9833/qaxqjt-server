'use strict';

/**
 * P0-2 科目体系 + P0-3 税费计提 单元测试（prisma 桩）
 */
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const serviceDir = path.resolve(__dirname, '../src/services');
const prismaId = require.resolve('../utils/prisma', { paths: [serviceDir] });

function makeStub(opts = {}) {
  const state = { lines: [], accruals: [], ledgers: [], updated: [] };
  const stub = {
    finJournalLineV1: {
      findFirst: async () => (opts.existingLine ? opts.existingLine : null),
      create: async ({ data }) => {
        state.lines.push(data);
        return { id: 'jl_' + state.lines.length, ...data };
      }
    },
    finAccountV1: { findMany: async () => [] },
    finTaxAccrualV1: {
      create: async ({ data }) => {
        state.accruals.push(data);
        return { id: 'tax_1', ...data };
      },
      findFirst: async ({ where }) => {
        if (where && where.idempotencyKey) {
          return state.accruals.find(a => a.idempotencyKey === where.idempotencyKey) || null;
        }
        return null;
      },
      update: async ({ where, data }) => {
        state.updated.push({ where, data });
        return { id: where.id, ...data };
      }
    },
    finLedgerV1: {
      create: async ({ data }) => {
        state.ledgers.push(data);
        return { id: 'ledger_tax', ...data };
      }
    },
    setting: {
      findMany: async () => opts.settings || []
    },
    $transaction: async fn => fn(stub)
  };
  stub._state = state;
  return stub;
}

function load(mod, stub) {
  require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: stub };
  Object.keys(require.cache)
    .filter(k => k.includes(mod + '.js'))
    .forEach(k => delete require.cache[k]);
  return require('../src/services/' + mod);
}

// ========== P0-2 科目映射 ==========
test('P0-2 科目映射：收入/支出/退款三类方向正确', () => {
  const stub = makeStub();
  const acc = load('finance-accounting', stub);
  const receipt = acc.resolveAccounts('演出票务收入', 'receipt');
  assert.equal(receipt.debit.code, '1002');
  assert.equal(receipt.credit.code, '600102');
  const payment = acc.resolveAccounts('人员成本', 'payment');
  assert.equal(payment.debit.code, '660201');
  assert.equal(payment.credit.code, '1002');
  const refund = acc.resolveAccounts('演出收入', 'refund');
  assert.equal(refund.debit.code, '600101');
  assert.equal(refund.credit.code, '1002');
  const unknown = acc.resolveAccounts('随意文本', 'receipt');
  assert.equal(unknown.credit.code, '6001');
});

test('P0-2 复式分录：借贷守恒且金额等于凭证额', async () => {
  const stub = makeStub();
  const acc = load('finance-accounting', stub);
  const voucher = {
    id: 'ledger_1',
    voucherNo: 'LSR001',
    voucherType: 'receipt',
    voucherCategory: '演出票务收入',
    creditAmount: 10000,
    debitAmount: 0,
    summary: '测试',
    createdBy: 'system'
  };
  const r = await acc.postJournalLines(voucher, { bizType: 'ticket_income' });
  assert.equal(r.synced, 1);
  assert.equal(stub._state.lines.length, 2);
  const [dr, cr] = stub._state.lines;
  assert.equal(dr.lineNo, 1);
  assert.equal(cr.lineNo, 2);
  assert.equal(Number(dr.debitAmount), 10000);
  assert.equal(Number(dr.creditAmount), 0);
  assert.equal(Number(cr.creditAmount), 10000);
  assert.equal(Number(cr.debitAmount), 0);
  const totalDr = stub._state.lines.reduce((s, l) => s + Number(l.debitAmount), 0);
  const totalCr = stub._state.lines.reduce((s, l) => s + Number(l.creditAmount), 0);
  assert.equal(totalDr, totalCr);
});

test('P0-2 复式分录幂等：已有分录则跳过', async () => {
  const stub = makeStub({ existingLine: { id: 'jl_x' } });
  const acc = load('finance-accounting', stub);
  const r = await acc.postJournalLines({ voucherNo: 'LSR001', creditAmount: 100 });
  assert.equal(r.synced, 0);
  assert.equal(r.duplicated, true);
  assert.equal(stub._state.lines.length, 0);
});

// ========== P0-3 税费计提 ==========
test('P0-3 税费计提：6% 销项 + 12% 附加，价税分离', async () => {
  const stub = makeStub({
    settings: [
      { key: 'VAT_OUTPUT_RATE', value: '6' },
      { key: 'SURCHARGE_RATE', value: '12' }
    ]
  });
  const tax = load('finance-tax', stub);
  const voucher = {
    id: 'ledger_i',
    voucherNo: 'LSRINC',
    voucherDate: new Date('2026-12-15'),
    voucherCategory: '演出票务收入',
    creditAmount: 10600,
    summary: '售票',
    createdBy: 'system'
  };
  const r = await tax.accrueForVoucher(voucher);
  assert.equal(r.synced, 1);
  assert.equal(r.vat, 600); // 10600 - 10000
  assert.equal(r.surcharge, 72); // 600 × 12%
  assert.equal(r.taxAmount, 672);
  assert.equal(stub._state.accruals[0].taxPeriod, '2026-12');
  assert.equal(stub._state.ledgers.length, 1);
  assert.equal(stub._state.ledgers[0].voucherType, 'payment');
  assert.equal(stub._state.ledgers[0].voucherCategory, '税金及附加');
  // 分录守恒
  const totalDr = stub._state.lines.reduce((s, l) => s + Number(l.debitAmount), 0);
  const totalCr = stub._state.lines.reduce((s, l) => s + Number(l.creditAmount), 0);
  assert.equal(totalDr, totalCr);
});

test('P0-3 免税分类跳过计提', async () => {
  const stub = makeStub();
  const tax = load('finance-tax', stub);
  const voucher = {
    id: 'ledger_p',
    voucherNo: 'LSRPUB',
    voucherDate: new Date('2026-12-15'),
    voucherCategory: '公益性演出',
    creditAmount: 10000,
    createdBy: 'system'
  };
  const r = await tax.accrueForVoucher(voucher);
  assert.equal(r.synced, 0);
  assert.equal(r.skipped, 'tax_exempt');
  assert.equal(stub._state.accruals.length, 0);
});

test('P0-3 支出凭证不计提', async () => {
  const stub = makeStub();
  const tax = load('finance-tax', stub);
  const r = await tax.accrueForVoucher({ voucherNo: 'LSPAY', creditAmount: 0, debitAmount: 500 });
  assert.equal(r.synced, 0);
  assert.equal(r.skipped, 'not_income_voucher');
});

// ========== I-02 税费计提幂等 ==========
test('I-02 幂等：同一凭证重复计提只生成一条计提记录', async () => {
  const stub = makeStub({
    settings: [
      { key: 'VAT_OUTPUT_RATE', value: '6' },
      { key: 'SURCHARGE_RATE', value: '12' }
    ]
  });
  const tax = load('finance-tax', stub);
  const voucher = {
    id: 'ledger_idem',
    voucherNo: 'LSRIDEM',
    voucherDate: new Date('2026-12-15'),
    voucherCategory: '演出票务收入',
    creditAmount: 10600,
    createdBy: 'system'
  };

  const first = await tax.accrueForVoucher(voucher);
  assert.equal(first.synced, 1);
  assert.equal(stub._state.accruals.length, 1);
  assert.equal(stub._state.ledgers.length, 1);

  // 第二次计提同一凭证 → 必须幂等跳过
  const second = await tax.accrueForVoucher(voucher);
  assert.equal(second.synced, 0);
  assert.equal(second.skipped, 'already_accrued');
  assert.equal(second.accrualNo, first.accrualNo);
  assert.equal(stub._state.accruals.length, 1, '重复计提不得新增计提记录');
  assert.equal(stub._state.ledgers.length, 1, '重复计提不得新增凭证');
  assert.equal(stub._state.lines.length, 2, '重复计提不得新增复式分录');
});

test('I-02 幂等键 = voucherNo:taxType，编号确定性可复算', async () => {
  const stub = makeStub({
    settings: [
      { key: 'VAT_OUTPUT_RATE', value: '6' },
      { key: 'SURCHARGE_RATE', value: '12' }
    ]
  });
  const tax = load('finance-tax', stub);
  const voucher = {
    id: 'l2',
    voucherNo: 'LSRDET',
    voucherDate: new Date('2026-12-15'),
    voucherCategory: '演出收入',
    creditAmount: 1000,
    createdBy: 'system'
  };
  const r = await tax.accrueForVoucher(voucher);
  assert.equal(r.idempotencyKey, 'LSRDET:vat_output');
  const accrual = stub._state.accruals[0];
  assert.equal(accrual.idempotencyKey, 'LSRDET:vat_output');
  assert.equal(accrual.voucherNo, 'LSRDET', 'voucherNo 存源凭证号');
  assert.ok(accrual.taxVoucherNo.startsWith('TAXL'), 'taxVoucherNo 为计提凭证号');
  assert.equal(accrual.accrualNo, r.accrualNo);
  // 确定性编号不含随机段：同源凭证同期间 → 同编号
  assert.match(accrual.accrualNo, /^TAX\d{6}-[0-9A-F]{8}$/);
  assert.match(accrual.taxVoucherNo, /^TAXL\d{6}-[0-9A-F]{8}$/);
});

test('I-02 不同凭证互不影响（幂等键区分）', async () => {
  const stub = makeStub({
    settings: [
      { key: 'VAT_OUTPUT_RATE', value: '6' },
      { key: 'SURCHARGE_RATE', value: '12' }
    ]
  });
  const tax = load('finance-tax', stub);
  const base = {
    voucherDate: new Date('2026-12-15'),
    voucherCategory: '演出收入',
    creditAmount: 1000,
    createdBy: 'system'
  };
  const a = await tax.accrueForVoucher({ ...base, voucherNo: 'LSRA' });
  const b = await tax.accrueForVoucher({ ...base, voucherNo: 'LSRB' });
  assert.equal(a.synced, 1);
  assert.equal(b.synced, 1);
  assert.notEqual(a.accrualNo, b.accrualNo);
  assert.equal(stub._state.accruals.length, 2);
});
