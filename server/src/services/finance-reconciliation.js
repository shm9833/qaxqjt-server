'use strict';

/**
 * src/services/finance-reconciliation.js
 * I-03：银行流水对账（把 fin_recons_v1 从"空壳表"变成可用模块）
 *
 * 整改前：fin_recons_v1 表存在，但**没有任何接口、没有任何代码引用**，生产 0 行。
 *   系统流水与银行账单无法逐笔核销 → 账实不符无法发现。
 *
 * 本模块提供完整链路：
 *   ① 导入银行流水（幂等，txnNo 唯一）
 *   ② 自动核销（金额 + 日期窗口 + 方向 匹配 fin_payments_v1）
 *   ③ 生成对账单（账面余额 vs 银行余额 + 差异额 + 核销明细）
 *   ④ 差异自动产生告警（接入 finance-alerts）
 *
 * 口径：
 *   - 账面余额 bookBalance = Σ(in) − Σ(out)，取自 fin_payments_v1（系统流水）
 *   - 银行余额 bankBalance = Σ(in) − Σ(out)，取自 fin_bank_txns_v1（银行账单）
 *   - 差异 reconDifference = bankBalance − bookBalance
 *   - 匹配容差：金额差 ≤ 0.01 元；日期窗口默认 ±3 天
 */

const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const alerts = require('./finance-alerts');

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const EPS = 0.01;

const DEFAULTS = {
  MATCH_AMOUNT_TOLERANCE: 0.01, // 金额容差（元）
  MATCH_DATE_WINDOW_DAYS: 3, // 日期匹配窗口（天）
  DEFAULT_ACCOUNT: '平台收款账户'
};

const getConfig = async () => {
  const cfg = { ...DEFAULTS };
  try {
    const rows = await prisma.setting.findMany({
      where: { key: { in: Object.keys(DEFAULTS) } }
    });
    for (const r of rows) {
      const n = Number(r.value);
      if (Number.isFinite(n) && n >= 0) cfg[r.key] = n;
    }
  } catch (e) {
    /* 回落默认 */
  }
  return cfg;
};

/** 确定性交易编号：账户+日期+方向+金额+银行流水号 */
const _txnNo = (account, d, direction, amount, bankRef) => {
  const key = [account, new Date(d).toISOString().slice(0, 10), direction, round2(amount), bankRef || ''].join('|');
  return 'BT' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 16).toUpperCase();
};

const _reconNo = month => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return `RC${month.replace('-', '')}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${nanoid(3).toUpperCase()}`;
};

/**
 * 导入银行流水（幂等）
 * @param {object} p { account, rows:[{txnNo?, txnDate, direction, amount, counterparty?, summary?, bankRef?}] }
 */
const importTxns = async p => {
  const cfg = await getConfig();
  const account = String(p.account || cfg.DEFAULT_ACCOUNT).trim();
  const rows = Array.isArray(p.rows) ? p.rows : [];
  let created = 0;
  let skipped = 0;
  const errors = [];

  for (const r of rows) {
    const amount = round2(Number(r.amount || 0));
    if (amount <= 0) {
      errors.push({ row: r, reason: '金额必须大于 0' });
      continue;
    }
    const direction = r.direction === 'out' ? 'out' : 'in';
    const txnNo = String(r.txnNo || '').trim() || _txnNo(account, r.txnDate, direction, amount, r.bankRef);
    const exists = await prisma.finBankTxnV1.findUnique({ where: { txnNo } });
    if (exists) {
      skipped++;
      continue;
    }
    try {
      await prisma.finBankTxnV1.create({
        data: {
          id: idByCtx('fbank', 12, nanoid),
          txnNo,
          account,
          txnDate: new Date(r.txnDate),
          direction,
          amount,
          counterparty: r.counterparty || null,
          summary: r.summary || null,
          bankRef: r.bankRef || null,
          matchStatus: 'unmatched',
          createdBy: p.actor || 'system',
          ts: BigInt(nowMs())
        }
      });
      created++;
    } catch (e) {
      errors.push({ txnNo, reason: e && e.message ? e.message : String(e) });
    }
  }
  return { account, total: rows.length, created, skipped, errors };
};

/**
 * 自动核销：银行流水 ↔ 系统资金流水
 */
const matchTxns = async p => {
  const cfg = await getConfig();
  const account = String(p.account || cfg.DEFAULT_ACCOUNT).trim();
  const where = { account, matchStatus: 'unmatched' };
  if (p.fromDate) where.txnDate = { gte: new Date(p.fromDate) };
  if (p.toDate) where.txnDate = { ...(where.txnDate || {}), lte: new Date(p.toDate) };

  const txns = await prisma.finBankTxnV1.findMany({ where, orderBy: { txnDate: 'asc' } });
  if (!txns.length) return { account, matched: 0, unmatched: txns.length, items: [] };

  const windowMs = Number(cfg.MATCH_DATE_WINDOW_DAYS || 3) * 86400000;
  const payments = await prisma.finPaymentV1
    .findMany({
      where: { payAccount: account },
      select: { id: true, payNo: true, payType: true, amount: true, payDate: true, orderId: true, matchStatus: true }
    })
    .catch(async () => {
      // pay_account 列尚未部署到目标库时，退化为按全部流水匹配
      return prisma.finPaymentV1.findMany({
        select: { id: true, payNo: true, payType: true, amount: true, payDate: true, orderId: true }
      });
    });

  const usedPayments = new Set();
  let matched = 0;
  const items = [];

  for (const t of txns) {
    const wantType = t.direction === 'out' ? 'out' : 'in';
    let hit = null;
    for (const pay of payments) {
      if (usedPayments.has(pay.id)) continue;
      if ((pay.payType || 'in') !== wantType) continue;
      if (Math.abs(Number(pay.amount || 0) - Number(t.amount || 0)) > Number(cfg.MATCH_AMOUNT_TOLERANCE)) continue;
      if (Math.abs(new Date(pay.payDate).getTime() - new Date(t.txnDate).getTime()) > windowMs) continue;
      hit = pay;
      break;
    }
    if (hit) {
      usedPayments.add(hit.id);
      await prisma.finBankTxnV1.update({
        where: { id: t.id },
        data: {
          matchStatus: 'matched',
          matchedPayId: hit.id,
          matchedPayNo: hit.payNo,
          diffReason: null,
          ts: BigInt(nowMs())
        }
      });
      matched++;
      items.push({ txnNo: t.txnNo, status: 'matched', payNo: hit.payNo, amount: Number(t.amount || 0) });
    } else {
      await prisma.finBankTxnV1.update({
        where: { id: t.id },
        data: { matchStatus: 'diff', diffReason: '未找到金额与日期匹配的系统流水', ts: BigInt(nowMs()) }
      });
      items.push({ txnNo: t.txnNo, status: 'diff', amount: Number(t.amount || 0) });
    }
  }
  return { account, matched, unmatched: txns.length - matched, items };
};

/**
 * 生成对账单
 */
const generateRecon = async p => {
  const cfg = await getConfig();
  const account = String(p.account || cfg.DEFAULT_ACCOUNT).trim();
  const month = String(p.month || '').trim();
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error('month 格式须为 YYYY-MM');
  }
  const from = new Date(`${month}-01T00:00:00.000Z`);
  const to = new Date(`${month}-01T00:00:00.000Z`);
  to.setUTCMonth(to.getUTCMonth() + 1);

  const payWhere = { payDate: { gte: from, lt: to } };
  const payments = await prisma.finPaymentV1.findMany({
    where: payWhere,
    select: { id: true, payNo: true, payType: true, amount: true, payDate: true, orderId: true, payAccount: true }
  });
  const scoped = payments.filter(x => !x.payAccount || x.payAccount === account);

  const bankTxns = await prisma.finBankTxnV1.findMany({
    where: { account, txnDate: { gte: from, lt: to } },
    select: {
      id: true,
      txnNo: true,
      direction: true,
      amount: true,
      matchStatus: true,
      matchedPayNo: true,
      diffReason: true,
      txnDate: true
    }
  });

  const sum = (list, get) => round2(list.reduce((s, x) => s + Number(get(x) || 0), 0));
  const bookBalance = round2(
    sum(
      scoped.filter(x => (x.payType || 'in') === 'in'),
      x => x.amount
    ) -
      sum(
        scoped.filter(x => x.payType === 'out'),
        x => x.amount
      )
  );
  const bankBalance = round2(
    sum(
      bankTxns.filter(x => x.direction === 'in'),
      x => x.amount
    ) -
      sum(
        bankTxns.filter(x => x.direction === 'out'),
        x => x.amount
      )
  );
  const difference = round2(bankBalance - bookBalance);
  const matchedCount = bankTxns.filter(x => x.matchStatus === 'matched').length;
  const unmatchedCount = bankTxns.filter(x => x.matchStatus !== 'matched').length;

  const itemsJson = JSON.stringify({
    bankTxns: bankTxns.map(x => ({
      txnNo: x.txnNo,
      txnDate: new Date(x.txnDate).toISOString().slice(0, 10),
      direction: x.direction,
      amount: Number(x.amount || 0),
      matchStatus: x.matchStatus,
      matchedPayNo: x.matchedPayNo,
      diffReason: x.diffReason
    })),
    systemPayments: scoped.map(x => ({
      payNo: x.payNo,
      payType: x.payType,
      amount: Number(x.amount || 0),
      payDate: new Date(x.payDate).toISOString().slice(0, 10),
      orderId: x.orderId
    }))
  });

  const row = await prisma.finReconsV1.create({
    data: {
      id: idByCtx('frecon', 12, nanoid),
      reconNo: _reconNo(month),
      reconMonth: month,
      account,
      bookBalance,
      bankBalance,
      reconDifference: difference,
      reconStatus: p.reconStatus || 'draft',
      matchedCount,
      unmatchedCount,
      itemsJson,
      reconciledBy: p.actor || null,
      reconciledAt: p.reconStatus && p.reconStatus !== 'draft' ? new Date() : null,
      ts: BigInt(nowMs())
    }
  });

  // 差异 → 告警（I-04 闭环）
  let alert = null;
  if (Math.abs(difference) > EPS || unmatchedCount > 0) {
    const r = await alerts.raise({
      type: 'recon_diff',
      severity: 'critical',
      title: `银行对账存在差异：${month} ${account}`,
      detail: `账面 ¥${bookBalance}，银行 ¥${bankBalance}，差异 ¥${difference}；未核销 ${unmatchedCount} 笔`,
      bizType: 'recon',
      bizId: row.id,
      amount: difference,
      fingerprint: `recon_diff|${row.reconNo}`
    });
    alert = r.alert;
  }

  return {
    recon: {
      id: row.id,
      reconNo: row.reconNo,
      reconMonth: row.reconMonth,
      account: row.account,
      bookBalance,
      bankBalance,
      reconDifference: difference,
      reconStatus: row.reconStatus,
      matchedCount,
      unmatchedCount
    },
    alert
  };
};

/** 对账列表 */
const listRecons = async (opts = {}) => {
  const where = {};
  if (opts.month) where.reconMonth = opts.month;
  if (opts.account) where.account = opts.account;
  if (opts.status) where.reconStatus = opts.status;
  const rows = await prisma.finReconsV1.findMany({
    where,
    orderBy: [{ reconMonth: 'desc' }, { createdAt: 'desc' }],
    take: Math.min(200, Number(opts.pageSize) || 50)
  });
  return rows;
};

module.exports = { DEFAULTS, importTxns, matchTxns, generateRecon, listRecons };
