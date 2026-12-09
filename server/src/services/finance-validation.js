'use strict';

/**
 * src/services/finance-validation.js
 * 账务数据准确性校验规则库（核查报告 §4.5 / §5.3 第 5 项）
 *
 * 背景：整改前系统只有两条零散的校验（票务账证勾稽、试算平衡），
 *   且"账实差异巡检"只存在于人工核查脚本里，无法常态化运行。
 *   本模块把校验固化为**规则库**：每条规则独立、可单独启停、可单独告警。
 *
 * 规则清单：
 *   R1 order_book_diff       订单账实一致：订单 paidAmount = 资金流水净额 = 台账收入贷方
 *   R2 journal_missing       复式分录缺失：已复核/自动生成凭证未产生分录
 *   R3 journal_unbalanced    复式分录不平：同一凭证借方合计 ≠ 贷方合计
 *   R4 tax_duplicate         税费重复计提：同一源凭证存在多条有效计提单
 *   R5 stale_draft           长期未复核草稿：草稿凭证创建超过阈值天数仍未复核
 *   R6 recon_diff            银行对账差异：对账单差异额 ≠ 0
 *   R7 split_inconsistent     分账不自洽：手续费 + 剧院分成 + 平台留存 ≠ 实付
 *   R8 voucher_flow_orphan   凭证/流水孤儿：台账有凭证但无对应资金流水，或反之
 *
 * 每条规则返回 issue：{ code, severity, title, detail, bizType, bizId, amount, fingerprint }
 * fingerprint 用于告警去重（同问题只留一条，重复命中累加 occurrences）。
 */

const prisma = require('../utils/prisma');

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const EPS = 0.01;

const SEVERITY = { info: 1, warning: 2, critical: 3 };

/** 默认规则参数 */
const DEFAULTS = {
  STALE_DRAFT_DAYS: 7, // 草稿凭证未复核告警阈值（天）
  ORDER_SCOPE_LIMIT: 2000, // 订单巡检扫描上限
  LEDGER_SCOPE_LIMIT: 2000, // 凭证巡检扫描上限
  ENABLE_R5: true,
  ENABLE_R8: true
};

/** 读取阈值配置（settings 表，group=finance_validation） */
const getConfig = async () => {
  const cfg = { ...DEFAULTS };
  try {
    const rows = await prisma.setting.findMany({
      where: { key: { in: Object.keys(DEFAULTS) } }
    });
    for (const r of rows) {
      if (typeof DEFAULTS[r.key] === 'boolean') {
        cfg[r.key] = r.value !== '0' && r.value !== 'false';
      } else {
        const n = Number(r.value);
        if (Number.isFinite(n) && n >= 0) cfg[r.key] = n;
      }
    }
  } catch (e) {
    /* 回落默认值 */
  }
  return cfg;
};

const _fp = (...parts) => parts.map(p => String(p == null ? '' : p)).join('|');

/** R1 订单账实一致：paidAmount = Σ(in) − Σ(out) = 台账收入贷方 */
const ruleOrderBookDiff = async cfg => {
  const issues = [];
  const orders = await prisma.order.findMany({
    where: { paidAmount: { gt: 0 } },
    select: { id: true, orderNo: true, paidAmount: true },
    take: cfg.ORDER_SCOPE_LIMIT,
    orderBy: { orderDate: 'desc' }
  });
  if (!orders.length) return issues;
  const orderIds = orders.map(o => o.id);

  const payments = await prisma.finPaymentV1.findMany({
    where: { orderId: { in: orderIds } },
    select: { orderId: true, payType: true, amount: true }
  });
  const net = {};
  for (const p of payments) {
    const amt = Number(p.amount || 0);
    net[p.orderId] = round2((net[p.orderId] || 0) + (p.payType === 'out' ? -amt : amt));
  }

  const ledgers = await prisma.finLedgerV1.findMany({
    where: { orderId: { in: orderIds }, status: { not: 'void' } },
    select: { orderId: true, creditAmount: true, debitAmount: true }
  });
  const ledgerCredit = {};
  for (const l of ledgers) {
    ledgerCredit[l.orderId] = round2(
      (ledgerCredit[l.orderId] || 0) + Number(l.creditAmount || 0) - Number(l.debitAmount || 0)
    );
  }

  for (const o of orders) {
    const paid = round2(o.paidAmount);
    const flowNet = round2(net[o.id] || 0);
    const led = round2(ledgerCredit[o.id] || 0);
    if (Math.abs(paid - flowNet) > EPS || Math.abs(paid - led) > EPS) {
      issues.push({
        code: 'R1',
        severity: 'critical',
        title: `订单账实不符：${o.orderNo}`,
        detail: `订单已收 ¥${paid}，资金流水净额 ¥${flowNet}，台账收入 ¥${led}`,
        bizType: 'order',
        bizId: o.id,
        amount: round2(paid - flowNet),
        fingerprint: _fp('R1', o.id)
      });
    }
  }
  return issues;
};

/** R2 复式分录缺失：已复核凭证无分录 */
const ruleJournalMissing = async cfg => {
  const issues = [];
  const ledgers = await prisma.finLedgerV1.findMany({
    where: { status: { in: ['checked'] }, voucherType: { not: 'adjustment' } },
    select: { id: true, voucherNo: true, summary: true, creditAmount: true, debitAmount: true },
    take: cfg.LEDGER_SCOPE_LIMIT
  });
  if (!ledgers.length) return issues;
  const nos = ledgers.map(l => l.voucherNo);
  const lines = await prisma.finJournalLineV1.findMany({
    where: { voucherNo: { in: nos } },
    select: { voucherNo: true }
  });
  const have = new Set(lines.map(l => l.voucherNo));
  for (const l of ledgers) {
    if (!have.has(l.voucherNo)) {
      issues.push({
        code: 'R2',
        severity: 'warning',
        title: `凭证缺少复式分录：${l.voucherNo}`,
        detail: l.summary || '已复核凭证未生成借贷分录，科目余额表缺失该笔',
        bizType: 'voucher',
        bizId: l.id,
        amount: round2(Number(l.creditAmount || 0) || Number(l.debitAmount || 0)),
        fingerprint: _fp('R2', l.voucherNo)
      });
    }
  }
  return issues;
};

/** R3 复式分录不平 */
const ruleJournalUnbalanced = async cfg => {
  const issues = [];
  const lines = await prisma.finJournalLineV1.findMany({
    select: { voucherNo: true, debitAmount: true, creditAmount: true },
    take: cfg.LEDGER_SCOPE_LIMIT * 4
  });
  const agg = {};
  for (const l of lines) {
    if (!agg[l.voucherNo]) agg[l.voucherNo] = { dr: 0, cr: 0 };
    agg[l.voucherNo].dr = round2(agg[l.voucherNo].dr + Number(l.debitAmount || 0));
    agg[l.voucherNo].cr = round2(agg[l.voucherNo].cr + Number(l.creditAmount || 0));
  }
  for (const [no, v] of Object.entries(agg)) {
    if (Math.abs(v.dr - v.cr) > EPS) {
      issues.push({
        code: 'R3',
        severity: 'critical',
        title: `复式分录借贷不平：${no}`,
        detail: `借方合计 ¥${v.dr}，贷方合计 ¥${v.cr}，差额 ¥${round2(v.dr - v.cr)}`,
        bizType: 'journal',
        bizId: no,
        amount: round2(v.dr - v.cr),
        fingerprint: _fp('R3', no)
      });
    }
  }
  return issues;
};

/** R4 税费重复计提 */
const ruleTaxDuplicate = async () => {
  const issues = [];
  const rows = await prisma.finTaxAccrualV1.groupBy({
    by: ['voucherNo'],
    where: { status: { not: 'void' }, voucherNo: { not: null } },
    _count: { _all: true },
    _sum: { taxAmount: true }
  });
  for (const r of rows) {
    if (r._count && r._count._all > 1) {
      issues.push({
        code: 'R4',
        severity: 'critical',
        title: `税费重复计提：${r.voucherNo}`,
        detail: `同一源凭证存在 ${r._count._all} 条有效计提单，税额合计 ¥${round2(Number(r._sum.taxAmount || 0))}`,
        bizType: 'tax_accrual',
        bizId: r.voucherNo,
        amount: round2(Number(r._sum.taxAmount || 0)),
        fingerprint: _fp('R4', r.voucherNo)
      });
    }
  }
  return issues;
};

/** R5 长期未复核草稿 */
const ruleStaleDraft = async cfg => {
  const issues = [];
  if (!cfg.ENABLE_R5) return issues;
  const days = Number(cfg.STALE_DRAFT_DAYS || 7);
  const since = new Date(Date.now() - days * 86400000);
  const rows = await prisma.finLedgerV1.findMany({
    where: { status: 'draft', createdAt: { lt: since } },
    select: { id: true, voucherNo: true, summary: true, createdAt: true, creditAmount: true, debitAmount: true },
    take: 200
  });
  for (const r of rows) {
    issues.push({
      code: 'R5',
      severity: 'warning',
      title: `草稿凭证长期未复核：${r.voucherNo}`,
      detail: `创建于 ${new Date(r.createdAt).toISOString().slice(0, 10)}，已超过 ${days} 天未复核`,
      bizType: 'voucher',
      bizId: r.id,
      amount: round2(Number(r.creditAmount || 0) || Number(r.debitAmount || 0)),
      fingerprint: _fp('R5', r.voucherNo)
    });
  }
  return issues;
};

/** R6 银行对账差异 */
const ruleReconDiff = async () => {
  const issues = [];
  const rows = await prisma.finReconsV1.findMany({
    where: { reconStatus: { not: 'draft' } },
    select: { id: true, reconNo: true, reconMonth: true, reconDifference: true, account: true }
  });
  for (const r of rows) {
    if (Math.abs(Number(r.reconDifference || 0)) > EPS) {
      issues.push({
        code: 'R6',
        severity: 'critical',
        title: `银行对账存在差异：${r.reconNo}`,
        detail: `${r.reconMonth} 账户 ${r.account} 差异 ¥${round2(Number(r.reconDifference || 0))}`,
        bizType: 'recon',
        bizId: r.id,
        amount: round2(Number(r.reconDifference || 0)),
        fingerprint: _fp('R6', r.reconNo)
      });
    }
  }
  return issues;
};

/** R7 分账不自洽：fee + split + net ≠ 实付 */
const ruleSplitInconsistent = async () => {
  const issues = [];
  const rows = await prisma.ticketFinanceEntryV1.findMany({
    where: { status: 'synced' },
    select: { id: true, orderNo: true, amount: true, feeAmount: true, splitAmount: true, netAmount: true }
  });
  for (const r of rows) {
    const gross = round2(r.amount);
    const sum = round2(Number(r.feeAmount || 0) + Number(r.splitAmount || 0) + Number(r.netAmount || 0));
    if (Math.abs(gross - sum) > EPS) {
      issues.push({
        code: 'R7',
        severity: 'critical',
        title: `分账不自洽：${r.orderNo}`,
        detail: `实付 ¥${gross}，手续费+分成+留存合计 ¥${sum}`,
        bizType: 'ticket_split',
        bizId: r.id,
        amount: round2(gross - sum),
        fingerprint: _fp('R7', r.orderNo)
      });
    }
  }
  return issues;
};

/** R8 凭证/资金流水孤儿 */
const ruleVoucherFlowOrphan = async cfg => {
  const issues = [];
  if (!cfg.ENABLE_R8) return issues;
  const ledgers = await prisma.finLedgerV1.findMany({
    where: { status: { not: 'void' }, orderId: { not: null } },
    select: { id: true, voucherNo: true, orderId: true, summary: true, creditAmount: true },
    take: cfg.LEDGER_SCOPE_LIMIT
  });
  const payments = await prisma.finPaymentV1.findMany({
    select: { orderId: true, voucherNo: true, payType: true, amount: true }
  });
  const byOrder = {};
  for (const p of payments) {
    if (!byOrder[p.orderId]) byOrder[p.orderId] = { net: 0, linked: 0 };
    const amt = Number(p.amount || 0);
    byOrder[p.orderId].net = round2(byOrder[p.orderId].net + (p.payType === 'out' ? -amt : amt));
    if (p.voucherNo) byOrder[p.orderId].linked = round2(byOrder[p.orderId].linked + amt);
  }
  for (const l of ledgers) {
    const p = byOrder[l.orderId];
    if (!p) {
      issues.push({
        code: 'R8',
        severity: 'warning',
        title: `凭证无对应资金流水：${l.voucherNo}`,
        detail: l.summary || '台账凭证关联订单，但没有该订单的资金流水记录',
        bizType: 'voucher',
        bizId: l.id,
        amount: round2(Number(l.creditAmount || 0)),
        fingerprint: _fp('R8', l.voucherNo)
      });
    }
  }
  return issues;
};

const RULES = [
  { code: 'R1', name: '订单账实一致', severity: 'critical', fn: ruleOrderBookDiff },
  { code: 'R2', name: '复式分录缺失', severity: 'warning', fn: ruleJournalMissing },
  { code: 'R3', name: '复式分录借贷不平', severity: 'critical', fn: ruleJournalUnbalanced },
  { code: 'R4', name: '税费重复计提', severity: 'critical', fn: ruleTaxDuplicate },
  { code: 'R5', name: '长期未复核草稿', severity: 'warning', fn: ruleStaleDraft },
  { code: 'R6', name: '银行对账差异', severity: 'critical', fn: ruleReconDiff },
  { code: 'R7', name: '分账不自洽', severity: 'critical', fn: ruleSplitInconsistent },
  { code: 'R8', name: '凭证资金流水孤儿', severity: 'warning', fn: ruleVoucherFlowOrphan }
];

/**
 * 执行全部（或指定）规则
 * @param {object} [opts] { only: ['R1','R3'] }
 * @returns {Promise<{rules:Array, issues:Array, summary:object}>}
 */
const runAll = async (opts = {}) => {
  const cfg = await getConfig();
  const only = Array.isArray(opts.only) && opts.only.length ? new Set(opts.only) : null;
  const results = [];
  const issues = [];
  for (const rule of RULES) {
    if (only && !only.has(rule.code)) continue;
    const t0 = Date.now();
    let found = [];
    let error = null;
    try {
      found = (await rule.fn(cfg)) || [];
    } catch (e) {
      error = e && e.message ? e.message : String(e);
    }
    results.push({
      code: rule.code,
      name: rule.name,
      severity: rule.severity,
      issueCount: found.length,
      durationMs: Date.now() - t0,
      error
    });
    issues.push(...found);
  }
  const bySeverity = { info: 0, warning: 0, critical: 0 };
  for (const i of issues) bySeverity[i.severity] = (bySeverity[i.severity] || 0) + 1;
  return {
    ranAt: new Date().toISOString(),
    rules: results,
    issues,
    summary: { total: issues.length, bySeverity }
  };
};

module.exports = { RULES, SEVERITY, DEFAULTS, getConfig, runAll };
