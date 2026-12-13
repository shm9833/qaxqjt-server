'use strict';

/**
 * src/services/lottery/finance-posting.js
 * 签约抽奖奖金 → 财务总账过账（2026-12-10 闭环补齐）
 *
 * 【为什么必须补】
 * 缺口盘点发现：抽奖派息真实出账（生产已有 paid 的 lottery_payout），
 * 但 fin_ledger_v1 中与抽奖/奖金相关的凭证数为 0 —— 奖金是剧院的真实成本，
 * 却完全没进总账。后果：
 *   ① 财务收支月度汇总的"确认支出"漏算奖金 → 净利虚高；
 *   ② 试算平衡表与账实差异巡检看不到这笔钱 → 财务对账缺口；
 *   ③ 月报推送出去的口径是错的。
 *
 * 【会计口径（保守：先挂应付、付款才动银行）】
 *   ① 计提（派息生成时）：借 6602 管理费用（奖金支出）/ 贷 2202 应付账款（应付客户奖金）
 *      —— 奖金一经开奖就是既成事实，成本当期确认；先挂"应付账款"，
 *         与实际打款时点解耦。balance（即时入账）渠道同样先挂应付——
 *         钱进了客户奖金账户但还没流出剧院，负债依然成立。
 *   ② 打款（后台"标记已付"，仅现金渠道）：借 2202 应付账款 / 贷 1002 银行存款
 *      —— 现金真正流出时才冲减银行，与 finance-settlement 的分账付款同构。
 *
 * 【可靠性】
 *   · 幂等：以 relatedBatchId（LOTTERY_AWARD:<payoutId> / LOTTERY_PAID:<payoutId>）查重，
 *     重复调用不会产生第二张凭证。
 *   · 失败不阻断业务：过账异常只记日志，不回滚抽奖主流程（奖金该发还是要发）；
 *     漏记的由 sweepUnpostedPayouts() 兜底补记（worker 巡检）。
 *   · 金额守恒：借贷两侧金额一致，试算平衡表不受影响。
 */

const { nanoid } = require('nanoid');
const prisma = require('../../utils/prisma');
const { idByCtx, nowMs } = require('../../config');
const logger = require('../../utils/logger');
const voucherNo = require('../finance-voucher-no');

/** 奖金支出：管理费用（6602 已存在于科目表，见迁移 0013） */
const EXPENSE_ACCOUNT = { code: '6602', name: '管理费用' };
/** 应付客户奖金 */
const PAYABLE_ACCOUNT = { code: '2202', name: '应付账款' };
/** 银行存款 */
const BANK_ACCOUNT = { code: '1002', name: '银行存款' };

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** 幂等标记：同一笔派息只允许一张计提凭证 / 一张付款凭证 */
const awardTag = payoutId => `LOTTERY_AWARD:${payoutId}`;
const paidTag = payoutId => `LOTTERY_PAID:${payoutId}`;

/** 现金打款渠道（balance 为奖金账户内部记账，不产生现金流出） */
const CASH_CHANNELS = ['wechat', 'bank', 'cash'];
const isCashChannel = channel => CASH_CHANNELS.includes(String(channel || '').toLowerCase());

/**
 * 写入一张凭证 + 一对复式分录
 * @param {object} client prisma 客户端（可传事务内 tx）
 * @returns {Promise<{skipped:boolean, reason?:string, voucherNo?:string, amount?:number}>}
 */
async function postVoucher(
  client,
  {
    batchTag,
    summary,
    remark,
    orderId = null,
    bizDomain = 'booking_service',
    voucherType = 'adjustment',
    categoryCode = 'lottery_bonus',
    categoryName = '签约抽奖奖金支出',
    cashFlowType = null,
    occurredAt = new Date(),
    operator = 'system',
    lines
  }
) {
  const amount = round2((lines || []).reduce((s, l) => s + Number(l.debit || 0), 0));
  if (!(amount > 0)) {
    return { skipped: true, reason: 'AMOUNT_ZERO' };
  }
  // 幂等查重
  let existing = null;
  try {
    existing = await client.finLedgerV1.findFirst({ where: { relatedBatchId: batchTag } });
  } catch (e) {
    existing = null;
  }
  if (existing) {
    return { skipped: true, reason: 'ALREADY_POSTED', voucherNo: existing.voucherNo, amount };
  }

  const no = await voucherNo.generate(client, 'LOTTERY_BONUS');
  const ledger = await client.finLedgerV1.create({
    data: {
      id: idByCtx('ledger', 12, nanoid),
      voucherNo: no,
      voucherDate: occurredAt,
      voucherType,
      voucherCategory: categoryName,
      categoryCode,
      bizDomain,
      summary,
      orderId: orderId || null,
      relatedBatchId: batchTag,
      debitAmount: amount,
      creditAmount: 0,
      balanceAmount: 0,
      offsetAccount: null,
      cashFlowType,
      cashFlowAmount: cashFlowType ? amount : null,
      status: 'draft',
      makerAccountId: operator === 'system' ? null : operator,
      madeAt: occurredAt,
      doubleCheckRequired: amount >= 10000,
      isReconciled: false,
      remark: remark || null,
      createdBy: operator,
      ts: BigInt(nowMs())
    }
  });

  const stamp = Date.now().toString(36).toUpperCase();
  let lineNo = 0;
  for (const l of lines) {
    lineNo += 1;
    await client.finJournalLineV1.create({
      data: {
        id: idByCtx('fjline', 12, nanoid) + stamp + no + lineNo,
        voucherNo: no,
        ledgerId: ledger.id,
        lineNo,
        accountCode: l.code,
        accountName: l.name,
        summary,
        debitAmount: round2(l.debit || 0),
        creditAmount: round2(l.credit || 0),
        bizType: 'lottery_bonus',
        source: 'auto',
        ts: BigInt(nowMs())
      }
    });
  }
  return { skipped: false, voucherNo: no, amount };
}

/**
 * 计提：奖金成立 → 借 管理费用 / 贷 应付账款
 * @param {object} p { client, payout, order, operator, occurredAt }
 */
async function postBonusAwarded({
  client = prisma,
  payout,
  order = null,
  operator = 'system',
  occurredAt = new Date()
} = {}) {
  if (!payout || !payout.id) {
    return { skipped: true, reason: 'PAYOUT_MISSING' };
  }
  const amount = round2(Number(payout.amount || 0));
  if (!(amount > 0)) {
    return { skipped: true, reason: 'AMOUNT_ZERO' };
  }
  const orderNo = (order && order.orderNo) || payout.orderNo || '';
  try {
    const r = await postVoucher(client, {
      batchTag: awardTag(payout.id),
      summary: `签约抽奖奖金计提 ${orderNo}（${payout.stage === 'final' ? '尾款' : '即时'}）`,
      remark: `派息 ${payout.id}${orderNo ? ' / 预约单 ' + orderNo : ''}`,
      orderId: (order && order.id) || payout.orderId || null,
      voucherType: 'adjustment',
      cashFlowType: null,
      occurredAt,
      operator,
      lines: [
        { code: EXPENSE_ACCOUNT.code, name: EXPENSE_ACCOUNT.name, debit: amount, credit: 0 },
        { code: PAYABLE_ACCOUNT.code, name: PAYABLE_ACCOUNT.name, debit: 0, credit: amount }
      ]
    });
    if (!r.skipped) {
      logger.info({ payoutId: payout.id, voucherNo: r.voucherNo, amount }, '[lottery-finance] 奖金计提已入账');
    }
    return r;
  } catch (e) {
    logger.error(
      { err: e.message, payoutId: payout.id },
      '[lottery-finance] 奖金计提入账失败（不影响抽奖主流程，待兜底补记）'
    );
    return { skipped: true, reason: 'POST_FAILED', error: e.message };
  }
}

/**
 * 打款：现金流出 → 借 应付账款 / 贷 银行存款
 * balance 渠道不产生现金流出，直接跳过。
 */
async function postBonusPaid({
  client = prisma,
  payout,
  order = null,
  operator = 'system',
  occurredAt = new Date()
} = {}) {
  if (!payout || !payout.id) {
    return { skipped: true, reason: 'PAYOUT_MISSING' };
  }
  if (!isCashChannel(payout.channel)) {
    return { skipped: true, reason: 'NOT_CASH_CHANNEL' };
  }
  const amount = round2(Number(payout.amount || 0));
  if (!(amount > 0)) {
    return { skipped: true, reason: 'AMOUNT_ZERO' };
  }
  const orderNo = (order && order.orderNo) || payout.orderNo || '';
  try {
    const r = await postVoucher(client, {
      batchTag: paidTag(payout.id),
      summary: `签约抽奖奖金付款 ${orderNo}（${payout.stage === 'final' ? '尾款' : '即时'}）`,
      remark: `派息 ${payout.id}${orderNo ? ' / 预约单 ' + orderNo : ''}`,
      orderId: (order && order.id) || payout.orderId || null,
      voucherType: 'payment',
      cashFlowType: 'out',
      occurredAt,
      operator,
      lines: [
        { code: PAYABLE_ACCOUNT.code, name: PAYABLE_ACCOUNT.name, debit: amount, credit: 0 },
        { code: BANK_ACCOUNT.code, name: BANK_ACCOUNT.name, debit: 0, credit: amount }
      ]
    });
    if (!r.skipped) {
      logger.info({ payoutId: payout.id, voucherNo: r.voucherNo, amount }, '[lottery-finance] 奖金付款已入账');
    }
    return r;
  } catch (e) {
    logger.error({ err: e.message, payoutId: payout.id }, '[lottery-finance] 奖金付款入账失败（待兜底补记）');
    return { skipped: true, reason: 'POST_FAILED', error: e.message };
  }
}

/**
 * 兜底补记：找出没有对应凭证的派息记录，补上计提（已付的现金渠道再补付款）。
 * 用于"业务成功但入账失败"的极端场景，由 worker 巡检周期执行。
 */
async function sweepUnpostedPayouts({ client = prisma, limit = 100 } = {}) {
  const stat = { scanned: 0, awarded: 0, paid: 0, skipped: 0, errors: [] };
  const rows = await client.lotteryPayout.findMany({
    where: { status: { in: ['pending', 'paid'] } },
    orderBy: { createdAt: 'asc' },
    take: Math.min(1000, Math.max(1, Number(limit) || 100))
  });
  stat.scanned = rows.length;
  for (const payout of rows) {
    try {
      const order = payout.orderId
        ? await client.order.findUnique({ where: { id: payout.orderId }, select: { id: true, orderNo: true } })
        : null;
      const award = await postBonusAwarded({
        client,
        payout,
        order,
        operator: 'lottery-finance-sweep',
        occurredAt: payout.createdAt || new Date()
      });
      if (!award.skipped) stat.awarded++;
      else if (award.reason === 'ALREADY_POSTED') stat.skipped++;

      if (payout.status === 'paid' && isCashChannel(payout.channel)) {
        const paid = await postBonusPaid({
          client,
          payout,
          order,
          operator: 'lottery-finance-sweep',
          occurredAt: payout.paidAt || payout.createdAt || new Date()
        });
        if (!paid.skipped) stat.paid++;
      }
    } catch (e) {
      stat.errors.push({ payoutId: payout.id, error: String(e && e.message) });
    }
  }
  return stat;
}

module.exports = {
  EXPENSE_ACCOUNT,
  PAYABLE_ACCOUNT,
  BANK_ACCOUNT,
  CASH_CHANNELS,
  isCashChannel,
  awardTag,
  paidTag,
  postVoucher,
  postBonusAwarded,
  postBonusPaid,
  sweepUnpostedPayouts
};
