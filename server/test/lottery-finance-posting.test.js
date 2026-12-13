'use strict';

/**
 * 抽奖奖金财务过账回归测试
 *
 * 【覆盖的闭环缺口】
 * 2026-12-10 缺口盘点：抽奖派息真实出账（生产 lottery_payouts 已 paid 160 元），
 * 但 fin_ledger_v1 中与抽奖/奖金相关的凭证数为 0 —— 奖金成本没进总账，
 * 财务收支月度汇总的"确认支出"漏算、净利虚高。本文件保护新增过账逻辑。
 *
 * 【会计口径】
 *   计提：借 6602 管理费用 / 贷 2202 应付账款
 *   打款：借 2202 应付账款 / 贷 1002 银行存款（balance 渠道无现金流出，跳过）
 *
 * 纯内存桩，不依赖数据库。
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const srcDir = path.resolve(__dirname, '../src');
const rel = p => path.join(srcDir, p);

const financePosting = require(rel('services/lottery/finance-posting.js'));
const categorySvc = require(rel('services/finance-category.js'));
const voucherNo = require(rel('services/finance-voucher-no.js'));

/* ------------------------------------------------------------------ */
/* 内存态 + 伪 prisma 客户端                                           */
/* ------------------------------------------------------------------ */

function makeClient(payouts = [], orders = []) {
  const state = { ledgers: [], lines: [], payouts, orders };
  const client = {
    finLedgerV1: {
      findFirst: async ({ where }) => {
        if (!where || !where.relatedBatchId) return null;
        return state.ledgers.find(l => l.relatedBatchId === where.relatedBatchId) || null;
      },
      count: async ({ where }) => {
        const prefix = where && where.voucherNo && where.voucherNo.startsWith;
        if (!prefix) return state.ledgers.length;
        return state.ledgers.filter(l => l.voucherNo.startsWith(prefix)).length;
      },
      findUnique: async ({ where }) => state.ledgers.find(l => l.voucherNo === where.voucherNo) || null,
      create: async ({ data }) => {
        state.ledgers.push(data);
        return data;
      }
    },
    finJournalLineV1: {
      create: async ({ data }) => {
        state.lines.push(data);
        return data;
      }
    },
    lotteryPayout: {
      findMany: async () => state.payouts
    },
    order: {
      findUnique: async ({ where }) => state.orders.find(o => o.id === where.id) || null
    }
  };
  return { client, state };
}

const sum = (arr, k) => arr.reduce((s, x) => s + Number(x[k] || 0), 0);
const ORDER = { id: 'ord_1', orderNo: 'ORD20261210111' };

/* ================================================================== */
/* A. 计提凭证                                                         */
/* ================================================================== */

test('A1 计提：借 6602 管理费用 / 贷 2202 应付账款，金额守恒', async () => {
  const { client, state } = makeClient();
  const payout = { id: 'pay_1', orderId: 'ord_1', stage: 'instant', amount: 160, channel: 'balance', status: 'paid' };

  const r = await financePosting.postBonusAwarded({ client, payout, order: ORDER });

  assert.strictEqual(r.skipped, false, r.reason);
  assert.strictEqual(state.ledgers.length, 1);
  assert.strictEqual(state.lines.length, 2);

  const debit = state.lines.find(l => l.accountCode === '6602');
  const credit = state.lines.find(l => l.accountCode === '2202');
  assert.ok(debit, '缺少借方 6602 管理费用');
  assert.ok(credit, '缺少贷方 2202 应付账款');
  assert.strictEqual(Number(debit.debitAmount), 160);
  assert.strictEqual(Number(debit.creditAmount), 0);
  assert.strictEqual(Number(credit.creditAmount), 160);
  assert.strictEqual(Number(credit.debitAmount), 0);
  assert.strictEqual(
    Math.round((sum(state.lines, 'debitAmount') - sum(state.lines, 'creditAmount')) * 100) / 100,
    0,
    '借贷必须守恒'
  );
});

test('A2 计提凭证：类型 adjustment（不涉现金）、状态 draft、分类编码 lottery_bonus', async () => {
  const { client, state } = makeClient();
  const payout = { id: 'pay_2', orderId: 'ord_1', stage: 'instant', amount: 100, channel: 'balance' };

  await financePosting.postBonusAwarded({ client, payout, order: ORDER });

  const l = state.ledgers[0];
  assert.strictEqual(l.voucherType, 'adjustment', '计提不涉及现金流出，不能记 payment');
  assert.strictEqual(l.status, 'draft', '自动凭证沿用其它模块口径：先草稿待复核');
  assert.strictEqual(l.categoryCode, 'lottery_bonus');
  assert.strictEqual(l.cashFlowType, null);
  assert.strictEqual(l.cashFlowAmount, null);
  assert.ok(l.voucherNo.startsWith('LTB'), '凭证号必须走 LTB 段：' + l.voucherNo);
});

test('A3 幂等：同一笔派息重复计提只产生一张凭证', async () => {
  const { client, state } = makeClient();
  const payout = { id: 'pay_3', orderId: 'ord_1', stage: 'instant', amount: 160, channel: 'balance' };

  const r1 = await financePosting.postBonusAwarded({ client, payout, order: ORDER });
  const r2 = await financePosting.postBonusAwarded({ client, payout, order: ORDER });

  assert.strictEqual(r1.skipped, false);
  assert.strictEqual(r2.skipped, true);
  assert.strictEqual(r2.reason, 'ALREADY_POSTED');
  assert.strictEqual(state.ledgers.length, 1, '不得产生第二张凭证');
  assert.strictEqual(state.lines.length, 2);
});

test('A4 金额为 0 或缺失时不产生凭证', async () => {
  const { client, state } = makeClient();
  const r0 = await financePosting.postBonusAwarded({ client, payout: { id: 'p0', amount: 0 } });
  const rMissing = await financePosting.postBonusAwarded({ client, payout: null });
  assert.strictEqual(r0.skipped, true);
  assert.strictEqual(r0.reason, 'AMOUNT_ZERO');
  assert.strictEqual(rMissing.reason, 'PAYOUT_MISSING');
  assert.strictEqual(state.ledgers.length, 0);
});

test('A5 过账异常不抛出（不能因记账失败回滚抽奖主流程）', async () => {
  const { client } = makeClient();
  client.finLedgerV1.create = async () => {
    throw new Error('模拟总账写入失败');
  };
  const r = await financePosting.postBonusAwarded({
    client,
    payout: { id: 'pay_err', orderId: 'ord_1', amount: 100, channel: 'balance' }
  });
  assert.strictEqual(r.skipped, true);
  assert.strictEqual(r.reason, 'POST_FAILED');
});

/* ================================================================== */
/* B. 打款凭证                                                         */
/* ================================================================== */

test('B1 打款：借 2202 应付账款 / 贷 1002 银行存款，现金流出方向正确', async () => {
  const { client, state } = makeClient();
  const payout = { id: 'pay_10', orderId: 'ord_1', stage: 'final', amount: 640, channel: 'bank', status: 'paid' };

  const r = await financePosting.postBonusPaid({ client, payout, order: ORDER });

  assert.strictEqual(r.skipped, false, r.reason);
  const debit = state.lines.find(l => l.accountCode === '2202');
  const credit = state.lines.find(l => l.accountCode === '1002');
  assert.ok(debit && credit);
  assert.strictEqual(Number(debit.debitAmount), 640);
  assert.strictEqual(Number(credit.creditAmount), 640);
  assert.strictEqual(state.ledgers[0].voucherType, 'payment');
  assert.strictEqual(state.ledgers[0].cashFlowType, 'out');
  assert.strictEqual(Number(state.ledgers[0].cashFlowAmount), 640);
});

test('B2 balance 渠道不产生现金流出凭证', async () => {
  const { client, state } = makeClient();
  const payout = { id: 'pay_11', orderId: 'ord_1', stage: 'final', amount: 640, channel: 'balance', status: 'paid' };

  const r = await financePosting.postBonusPaid({ client, payout, order: ORDER });

  assert.strictEqual(r.skipped, true);
  assert.strictEqual(r.reason, 'NOT_CASH_CHANNEL');
  assert.strictEqual(state.ledgers.length, 0, 'balance 渠道不得虚增银行存款');
});

test('B3 打款幂等：重复标记已付只产生一张付款凭证', async () => {
  const { client, state } = makeClient();
  const payout = { id: 'pay_12', orderId: 'ord_1', stage: 'final', amount: 640, channel: 'cash', status: 'paid' };

  await financePosting.postBonusPaid({ client, payout, order: ORDER });
  const r2 = await financePosting.postBonusPaid({ client, payout, order: ORDER });

  assert.strictEqual(r2.reason, 'ALREADY_POSTED');
  assert.strictEqual(state.ledgers.length, 1);
});

test('B4 现金渠道判定覆盖 wechat/bank/cash，排除 balance 与未知渠道', () => {
  assert.strictEqual(financePosting.isCashChannel('wechat'), true);
  assert.strictEqual(financePosting.isCashChannel('bank'), true);
  assert.strictEqual(financePosting.isCashChannel('cash'), true);
  assert.strictEqual(financePosting.isCashChannel('balance'), false);
  assert.strictEqual(financePosting.isCashChannel('unknown'), false);
  assert.strictEqual(financePosting.isCashChannel(undefined), false);
});

/* ================================================================== */
/* C. 兜底补记                                                         */
/* ================================================================== */

test('C1 sweepUnpostedPayouts 为漏记的派息补上计提凭证', async () => {
  const payouts = [
    {
      id: 'pay_20',
      orderId: 'ord_1',
      stage: 'instant',
      amount: 160,
      channel: 'balance',
      status: 'paid',
      createdAt: new Date()
    },
    {
      id: 'pay_21',
      orderId: 'ord_1',
      stage: 'final',
      amount: 640,
      channel: 'bank',
      status: 'paid',
      createdAt: new Date()
    }
  ];
  const { client, state } = makeClient(payouts, [ORDER]);

  const stat = await financePosting.sweepUnpostedPayouts({ client });

  assert.strictEqual(stat.scanned, 2);
  assert.strictEqual(stat.awarded, 2, '两笔都应补上计提凭证');
  assert.strictEqual(stat.paid, 1, '只有 bank（现金渠道）那笔应补付款凭证');
  assert.strictEqual(state.ledgers.length, 3, '2 张计提 + 1 张付款');
});

test('C2 sweep 幂等：第二轮不再新增凭证', async () => {
  const payouts = [
    {
      id: 'pay_30',
      orderId: 'ord_1',
      stage: 'instant',
      amount: 160,
      channel: 'balance',
      status: 'paid',
      createdAt: new Date()
    }
  ];
  const { client, state } = makeClient(payouts, [ORDER]);

  await financePosting.sweepUnpostedPayouts({ client });
  const stat2 = await financePosting.sweepUnpostedPayouts({ client });

  assert.strictEqual(stat2.awarded, 0);
  assert.strictEqual(state.ledgers.length, 1);
});

/* ================================================================== */
/* D. 科目 / 分类 / 凭证段契约                                        */
/* ================================================================== */

test('D1 财务分类已注册 lottery_bonus，费用科目为 6602', () => {
  const cat = categorySvc.resolve('lottery_bonus', null);
  assert.ok(cat, '未找到 lottery_bonus 分类');
  assert.strictEqual(cat.code, 'lottery_bonus');
  assert.strictEqual(cat.expenseAccount, '6602');
  assert.strictEqual(cat.type, 'expense');
});

test('D2 关键词反查能命中"签约抽奖奖金"，且不被其它分类抢先', () => {
  const r = categorySvc.validate(null, '签约抽奖奖金支出');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.code, 'lottery_bonus');
});

test('D3 凭证号段已注册 LTB（签约抽奖奖金）', () => {
  assert.strictEqual(voucherNo.PREFIX.LOTTERY_BONUS, 'LTB');
});

test('D4 科目编码取自既有科目表（6602 / 2202 / 1002）', () => {
  assert.strictEqual(financePosting.EXPENSE_ACCOUNT.code, '6602');
  assert.strictEqual(financePosting.PAYABLE_ACCOUNT.code, '2202');
  assert.strictEqual(financePosting.BANK_ACCOUNT.code, '1002');
});
