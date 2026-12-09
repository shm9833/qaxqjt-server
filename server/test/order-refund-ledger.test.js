'use strict';

/**
 * P0 订单退款红冲服务单元测试（prisma 桩，验证三单联动/幂等/金额口径）
 * 覆盖：
 *   1) 有入账流水 → 生成 OrderRefund(confirmed, 带 voucherNo/ledgerId/payNo)
 *      + finPaymentV1(payType=out) + finLedgerV1(refund/debit) 三单，字段口径正确；
 *   2) 幂等：已有 out 流水 → duplicated，不再生成任何凭证；
 *   3) 无入账净额 → noLedger，禁止 0 元红冲；
 *   4) 并发二次幂等：事务内发现 out 流水 → duplicated；
 *   5) 审计动作 AUTO_REFUND_LEDGER_FROM_ORDER。
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const serviceDir = path.resolve(__dirname, '../src/services');
const prismaId = require.resolve('../utils/prisma', { paths: [serviceDir] });
const auditId = require.resolve('../services/audit-service', { paths: [serviceDir] });

const auditCalls = [];

function makePrisma(opts = {}) {
  const state = {
    pays: opts.pays || [],
    outFound: opts.outFound || null,
    created: { refund: null, payment: null, ledger: null, refundUpdates: [] }
  };
  const stub = {
    finPaymentV1: {
      findFirst: async ({ where }) => {
        if (where.payType === 'out') {
          return state.outFound;
        }
        return null;
      },
      findMany: async () => state.pays
    },
    orderRefund: {
      findUnique: async () => null,
      create: async ({ data }) => {
        state.created.refund = { id: 'refund_1', ...data };
        return state.created.refund;
      },
      findFirst: async () => null,
      update: async ({ where, data }) => {
        state.created.refundUpdates.push({ where, data });
        return { id: where.id, ...data };
      }
    },
    $transaction: async fn =>
      fn({
        finPaymentV1: {
          findFirst: async ({ where }) => (where.payType === 'out' ? state.outFound : null),
          create: async ({ data }) => {
            state.created.payment = { id: 'pay_1', ...data };
            return state.created.payment;
          }
        },
        orderRefund: {
          findUnique: async () => null,
          create: async ({ data }) => {
            state.created.refund = { id: 'refund_1', ...data };
            return state.created.refund;
          },
          update: async ({ where, data }) => {
            state.created.refundUpdates.push({ where, data });
            return { id: where.id, ...data };
          }
        },
        finLedgerV1: {
          create: async ({ data }) => {
            state.created.ledger = { id: 'ledger_1', ...data };
            return state.created.ledger;
          },
          // 支撑凭证号分段生成（I-11）：count 取当日同段数量，findUnique 探测占用
          count: async () => 0,
          findUnique: async () => null
        },
        finJournalLineV1: {
          findFirst: async () => null,
          create: async ({ data }) => ({ id: 'jl_' + data.lineNo, ...data })
        }
      })
  };
  stub._state = state;
  return stub;
}

function loadService(stub) {
  require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: stub };
  require.cache[auditId] = {
    id: auditId,
    filename: auditId,
    loaded: true,
    exports: {
      audit: async a => {
        auditCalls.push(a);
      }
    }
  };
  Object.keys(require.cache)
    .filter(k => k.includes('order-refund-sync.js'))
    .forEach(k => delete require.cache[k]);
  return require('../src/services/order-refund-sync');
}

const order = {
  id: 'ord_p0_001',
  orderNo: 'ORD-P0-001',
  customerName: '测试客户',
  paidAmount: 67000
};
const paysIn = [
  { orderId: order.id, payType: 'in', amount: 1000 },
  { orderId: order.id, payType: 'in', amount: 66000 }
];

test('P0-1 三单联动：退款单 + out 流水 + 红字凭证字段口径', async () => {
  auditCalls.length = 0;
  const stub = makePrisma({ pays: paysIn });
  const svc = loadService(stub);
  const ctx = { state: { user: { sub: 'acc_fin_01' } } };

  const r = await svc.refundOrderLedger(order, { reason: '客户取消', actor: 'acc_fin_01', ctx });

  assert.equal(r.synced, 1);
  assert.equal(r.refundAmount, 67000);
  const st = stub._state.created;
  // 退款单
  assert.equal(st.refund.status, 'confirmed');
  assert.ok(st.refund.voucherNo.startsWith('LRO'));
  assert.ok(st.refund.payNo.startsWith('RFP'));
  assert.equal(Number(st.refund.amount), 67000);
  // out 流水
  assert.equal(st.payment.payType, 'out');
  assert.equal(Number(st.payment.amount), 67000);
  assert.equal(st.payment.voucherNo, st.refund.voucherNo);
  // 红字凭证
  assert.equal(st.ledger.voucherType, 'refund');
  // I-10：分类改为受控值域（演出服务收入 / booking_income），不再是自由文本「演出收入」
  assert.equal(st.ledger.voucherCategory, '演出服务收入');
  assert.equal(st.ledger.categoryCode, 'booking_income');
  assert.equal(st.ledger.bizDomain, 'booking_service');
  assert.equal(Number(st.ledger.debitAmount), 67000);
  assert.equal(Number(st.ledger.creditAmount), 0);
  assert.equal(st.ledger.cashFlowType, 'out');
  assert.equal(st.ledger.status, 'draft');
  assert.equal(st.ledger.doubleCheckRequired, true); // >= 10000
  assert.equal(st.ledger.orderId, order.id);
  // 回填 ledgerId（桩内 ...data 会覆盖桩 id，故以实际创建的 ledger.id 为准）
  assert.ok(st.refundUpdates.some(u => u.data.ledgerId === st.ledger.id));
  // 审计
  assert.ok(auditCalls.some(a => a.action === 'AUTO_REFUND_LEDGER_FROM_ORDER'));
});

test('P0-1 幂等：已有 out 流水则跳过，不重复生成凭证', async () => {
  const stub = makePrisma({
    pays: paysIn,
    outFound: { id: 'pay_existing', payType: 'out', amount: 67000, voucherNo: 'LRO_OLD' }
  });
  const svc = loadService(stub);
  const r = await svc.refundOrderLedger(order, { actor: 'system' });
  assert.equal(r.synced, 0);
  assert.equal(r.duplicated, true);
  assert.equal(stub._state.created.payment, null);
  assert.equal(stub._state.created.ledger, null);
});

test('P0-1 无入账净额：禁止生成 0 元红冲凭证', async () => {
  const stub = makePrisma({ pays: [] });
  const svc = loadService(stub);
  const r = await svc.refundOrderLedger({ ...order, paidAmount: 67000 }, { actor: 'system' });
  assert.equal(r.synced, 0);
  assert.equal(r.noLedger, true);
  assert.equal(stub._state.created.ledger, null);
  assert.equal(stub._state.created.payment, null);
});

test('P0-1 并发二次幂等：事务内检测到 out 流水 → duplicated', async () => {
  const stub = makePrisma({
    pays: paysIn,
    outFound: { id: 'pay_race', payType: 'out', amount: 1000, voucherNo: 'LRO_RACE' }
  });
  const svc = loadService(stub);
  const r = await svc.refundOrderLedger(order, { actor: 'system' });
  assert.equal(r.synced, 0);
  assert.equal(r.duplicated, true);
});

test('P0-1 退款额上限：min(paidAmount, 净额)，不超额退款', async () => {
  // 流水净额 67000，但订单 paidAmount 仅 1000 → 只退 1000
  const stub = makePrisma({ pays: paysIn });
  const svc = loadService(stub);
  const r = await svc.refundOrderLedger({ ...order, paidAmount: 1000 }, { actor: 'system' });
  assert.equal(r.synced, 1);
  assert.equal(r.refundAmount, 1000);
  assert.equal(Number(stub._state.created.ledger.debitAmount), 1000);
});
