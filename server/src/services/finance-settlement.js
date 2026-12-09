'use strict';

/**
 * src/services/finance-settlement.js
 * I-06：分账结算执行（把"只算不结"补成可执行结算）
 *
 * 整改前的问题：
 *   - 票务三段分账（手续费 fee / 剧院分成 split / 平台留存 net）**只算不结**
 *   - 没有结算单据、没有付款执行、没有结算状态跟踪、没有未结算台账视图
 *   - 生产 ticket_split_schemes_v1 = 0 行（未配置方案，运行在"回退演出级费率"模式）
 *   → 应收剧院的分成、平台留存无人追缴，结算纠纷无凭据。
 *
 * 本模块补齐结算闭环：
 *   生成结算单（按期间汇总票务分录） → 确认 → 付款执行（生成付款凭证 + 复式分录）
 *   → 状态跟踪（draft/confirmed/paid/void）
 *
 * 记账口径（付款执行时）：
 *   借 2202 应付账款（冲减对剧院的应付分成）
 *   贷 1002 银行存款
 *   → 凭证 voucherType=payment、categoryCode=settlement_pay
 */

const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const voucherNo = require('./finance-voucher-no');
const categorySvc = require('./finance-category');
const alerts = require('./finance-alerts');

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const EPS = 0.01;

const _settlementNo = (period, bizDomain) => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return `ST${bizDomain === 'ticket' ? 'T' : 'B'}${period.replace('-', '')}${p(d.getUTCDate())}${nanoid(3).toUpperCase()}`;
};

const _periodRange = period => {
  const from = new Date(`${period}-01T00:00:00.000Z`);
  const to = new Date(from.getTime());
  to.setUTCMonth(to.getUTCMonth() + 1);
  return { from, to };
};

/**
 * 按期间生成结算单（幂等：同 bizDomain+period 已存在则返回既有单）
 * @param {object} p { period, bizDomain='ticket', payeeName, payeeAccount, dueDate, actor }
 */
const generateSettlements = async p => {
  const period = String(p.period || '').trim();
  if (!/^\d{4}-\d{2}$/.test(period)) {
    throw new Error('period 格式须为 YYYY-MM');
  }
  const bizDomain = p.bizDomain || 'ticket';

  const existing = await prisma.finSettlementV1.findFirst({
    where: { period, bizDomain, status: { not: 'void' } },
    orderBy: { createdAt: 'desc' }
  });
  if (existing) {
    return { created: false, settlement: existing };
  }

  const { from, to } = _periodRange(period);
  const entries = await prisma.ticketFinanceEntryV1.findMany({
    where: { status: 'synced', entryType: 'sale' },
    select: { amount: true, feeAmount: true, splitAmount: true, netAmount: true, createdAt: true }
  });
  const inPeriod = entries.filter(e => {
    const t = new Date(e.createdAt || 0).getTime();
    return t >= from.getTime() && t < to.getTime();
  });

  const gross = round2(inPeriod.reduce((s, e) => s + Number(e.amount || 0), 0));
  const fee = round2(inPeriod.reduce((s, e) => s + Number(e.feeAmount || 0), 0));
  const split = round2(inPeriod.reduce((s, e) => s + Number(e.splitAmount || 0), 0));
  const net = round2(inPeriod.reduce((s, e) => s + Number(e.netAmount || 0), 0));

  const settlement = await prisma.finSettlementV1.create({
    data: {
      id: idByCtx('fsettle', 12, nanoid),
      settlementNo: _settlementNo(period, bizDomain),
      bizDomain,
      period,
      scopeType: bizDomain,
      scopeId: null,
      grossAmount: gross,
      feeAmount: fee,
      splitAmount: split,
      netAmount: net,
      payeeName: p.payeeName || null,
      payeeAccount: p.payeeAccount || null,
      status: 'draft',
      dueDate: p.dueDate ? new Date(p.dueDate) : null,
      createdBy: p.actor || 'system',
      ts: BigInt(nowMs())
    }
  });
  return { created: true, settlement, entryCount: inPeriod.length };
};

/** 确认结算单 */
const confirmSettlement = async (id, actor) => {
  const row = await prisma.finSettlementV1.findUnique({ where: { id } });
  if (!row) return null;
  if (row.status !== 'draft') return row;
  const updated = await prisma.finSettlementV1.update({
    where: { id },
    data: { status: 'confirmed', updatedAt: new Date(), ts: BigInt(nowMs()) }
  });
  return updated;
};

/**
 * 付款执行：生成付款凭证 + 复式分录（借 2202 应付账款 / 贷 1002 银行存款）
 * @param {object} p { id, actor, paidAt, remark }
 */
const paySettlement = async p => {
  const row = await prisma.finSettlementV1.findUnique({ where: { id: p.id } });
  if (!row) throw new Error('结算单不存在');
  if (row.status === 'paid') throw new Error('结算单已付款，不可重复执行');
  if (row.status !== 'confirmed') throw new Error('仅已确认的结算单可执行付款');

  const amount = round2(Number(row.splitAmount || 0) - Number(row.feeAmount || 0));
  if (amount <= EPS) {
    throw new Error('结算金额为 0，无需付款');
  }

  const actor = p.actor || 'system';
  const paidAt = p.paidAt ? new Date(p.paidAt) : new Date();
  const cat = categorySvc.resolve('settlement_pay', null);

  const result = await prisma.$transaction(async tx => {
    const no = await voucherNo.generate(tx, 'SETTLEMENT');
    const ledger = await tx.finLedgerV1.create({
      data: {
        id: idByCtx('ledger', 12, nanoid),
        voucherNo: no,
        voucherDate: paidAt,
        voucherType: 'payment',
        voucherCategory: cat.name,
        categoryCode: cat.code,
        bizDomain: row.bizDomain,
        summary: `分账结算付款 ${row.settlementNo}${row.payeeName ? ' - ' + row.payeeName : ''}`,
        orderId: null,
        debitAmount: amount,
        creditAmount: 0,
        balanceAmount: 0,
        offsetAccount: null,
        cashFlowType: 'out',
        cashFlowAmount: amount,
        status: 'draft',
        makerAccountId: actor === 'system' ? null : actor,
        madeAt: paidAt,
        doubleCheckRequired: amount >= 10000,
        isReconciled: false,
        remark: p.remark || `结算单 ${row.settlementNo}`,
        createdBy: actor,
        ts: BigInt(nowMs())
      }
    });
    // 复式分录：借 2202 应付账款 / 贷 1002 银行存款
    const stamp = Date.now().toString(36).toUpperCase();
    const line = (no2, code, name, dr, cr) => ({
      id: idByCtx('fjline', 12, nanoid) + stamp + no2,
      voucherNo: no,
      ledgerId: ledger.id,
      lineNo: no2,
      accountCode: code,
      accountName: name,
      summary: ledger.summary,
      debitAmount: dr,
      creditAmount: cr,
      bizType: 'settlement',
      source: 'auto',
      ts: BigInt(nowMs())
    });
    await tx.finJournalLineV1.create({ data: line(1, '2202', '应付账款', amount, 0) });
    await tx.finJournalLineV1.create({ data: line(2, '1002', '银行存款', 0, amount) });

    const updated = await tx.finSettlementV1.update({
      where: { id: row.id },
      data: {
        status: 'paid',
        paidAt,
        paidBy: actor,
        payVoucherNo: no,
        updatedAt: new Date(),
        ts: BigInt(nowMs())
      }
    });
    return { ledger, settlement: updated };
  });

  return result;
};

/** 结算单列表 */
const listSettlements = async (opts = {}) => {
  const where = {};
  if (opts.period) where.period = opts.period;
  if (opts.bizDomain) where.bizDomain = opts.bizDomain;
  if (opts.status) where.status = opts.status;
  const rows = await prisma.finSettlementV1.findMany({
    where,
    orderBy: [{ period: 'desc' }, { createdAt: 'desc' }],
    take: Math.min(200, Number(opts.pageSize) || 50)
  });
  return rows;
};

/**
 * 未结算台账：按业务域汇总已确认未付款的结算单
 */
const pendingSummary = async (opts = {}) => {
  const where = { status: { in: ['confirmed', 'draft'] } };
  if (opts.bizDomain) where.bizDomain = opts.bizDomain;
  const rows = await prisma.finSettlementV1.findMany({ where });
  const agg = {};
  for (const r of rows) {
    const key = r.bizDomain || 'other';
    if (!agg[key]) agg[key] = { bizDomain: key, count: 0, amount: 0 };
    agg[key].count++;
    agg[key].amount = round2(agg[key].amount + (Number(r.splitAmount || 0) - Number(r.feeAmount || 0)));
  }
  return Object.values(agg);
};

/** 结算逾期扫描 → 告警 */
const scanOverdue = async () => {
  const today = new Date();
  const rows = await prisma.finSettlementV1.findMany({
    where: { status: 'confirmed', dueDate: { not: null, lt: today } }
  });
  for (const r of rows) {
    await alerts.raise({
      type: 'settlement_overdue',
      severity: 'warning',
      title: `分账结算逾期未付：${r.settlementNo}`,
      detail: `应收 ¥${round2(Number(r.splitAmount || 0) - Number(r.feeAmount || 0))}，到期日 ${new Date(r.dueDate).toISOString().slice(0, 10)}`,
      bizType: 'settlement',
      bizId: r.id,
      amount: round2(Number(r.splitAmount || 0) - Number(r.feeAmount || 0)),
      fingerprint: `settlement_overdue|${r.settlementNo}`
    });
  }
  return rows.length;
};

module.exports = {
  generateSettlements,
  confirmSettlement,
  paySettlement,
  listSettlements,
  pendingSummary,
  scanOverdue
};
