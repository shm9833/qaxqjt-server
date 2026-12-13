'use strict';

/**
 * src/controllers/finance-accounting.js
 * P0-2 科目体系 / 复式分录 + P0-3 税费计提 的查询与操作入口
 *
 * GET  /v1/fin/accounts            科目表列表
 * GET  /v1/fin/journals            复式分录列表（按凭证号/科目/日期）
 * GET  /v1/fin/journals/trial-balance   试算平衡（借贷发生额守恒校验）
 * GET  /v1/fin/journals/balances        科目余额表
 * GET  /v1/fin/tax/config          税费配置（税率）
 * PATCH /v1/fin/tax/config         更新税费配置（仅 finance_admin/super_admin）
 * POST /v1/fin/tax/accrue          对指定凭证计提税费（手动触发，幂等）
 * GET  /v1/fin/tax/accruals        税费计提流水
 */
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { success, parsePage, pagedSuccess } = require('../utils/response');
const { nowMs } = require('../config');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const accounting = require('../services/finance-accounting');
const taxSvc = require('../services/finance-tax');
const docLinkSvc = require('../services/fin-doc-link');

const accounts = async ctx => {
  const rows = await prisma.finAccountV1.findMany({
    where: ctx.query.accountType ? { accountType: ctx.query.accountType, status: 'active' } : { status: 'active' },
    orderBy: { accountCode: 'asc' }
  });
  return success(ctx, rows);
};

const journals = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = {};
  if (ctx.query.voucherNo) where.voucherNo = ctx.query.voucherNo;
  if (ctx.query.accountCode) where.accountCode = ctx.query.accountCode;
  const [rows, total] = await Promise.all([
    prisma.finJournalLineV1.findMany({ where, skip, take, orderBy: [{ voucherNo: 'asc' }, { lineNo: 'asc' }] }),
    prisma.finJournalLineV1.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

const trialBalance = async ctx => {
  const data = await accounting.trialBalance({
    fromDate: ctx.query.fromDate,
    toDate: ctx.query.toDate
  });
  return success(ctx, data);
};

const balances = async ctx => {
  const data = await accounting.accountBalances({
    fromDate: ctx.query.fromDate,
    toDate: ctx.query.toDate
  });
  return success(ctx, data);
};

const taxConfig = async ctx => {
  const cfg = await taxSvc.getConfig();
  return success(ctx, cfg);
};

const updateTaxConfig = async ctx => {
  const b = ctx.request.body || {};
  const allowed = Object.keys(taxSvc.DEFAULTS);
  const items = [];
  for (const key of allowed) {
    if (b[key] === undefined) continue;
    const value = String(b[key]);
    if (key !== 'TAX_EXEMPT_CATEGORIES') {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        throw new BusinessError('VALIDATION_ERROR', `${key} 须为 0-100 的数值`);
      }
    }
    items.push({ key, value, group: 'finance_tax', updatedBy: ctx.state.user?.sub || null, ts: BigInt(nowMs()) });
  }
  if (!items.length) {
    throw new BusinessError('VALIDATION_ERROR', '无有效配置项');
  }
  for (const item of items) {
    await prisma.setting.upsert({
      where: { key: item.key },
      create: { id: 'set_' + nanoid(12), ...item },
      update: { value: item.value, updatedBy: item.updatedBy, ts: item.ts }
    });
  }
  await audit({
    ctx,
    module: 'finance',
    action: 'TAX_CONFIG_UPDATE',
    targetId: items.map(i => i.key).join(','),
    detail: Object.fromEntries(items.map(i => [i.key, i.value]))
  });
  return success(ctx, await taxSvc.getConfig());
};

const accrue = async ctx => {
  const b = ctx.request.body || {};
  if (!b.voucherNo) {
    throw new BusinessError('VALIDATION_ERROR', 'voucherNo 必填');
  }
  const voucher = await prisma.finLedgerV1.findFirst({ where: { voucherNo: b.voucherNo } });
  if (!voucher) {
    throw new BusinessError('NOT_FOUND', '凭证不存在');
  }
  if (voucher.status === 'void') {
    throw new BusinessError('CONFLICT', '已作废凭证不可计提税费');
  }
  const result = await taxSvc.accrueForVoucher(voucher, { actor: ctx.state.user?.sub || 'system' });
  if (result.synced === 1) {
    await audit({
      ctx,
      module: 'finance',
      action: 'TAX_ACCRUE',
      targetId: voucher.id,
      detail: { voucherNo: voucher.voucherNo, accrualNo: result.accrualNo, taxAmount: result.taxAmount }
    });
  } else if (result.skipped === 'already_accrued') {
    // 幂等命中：同一张凭证已计提过，直接返回既有计提单，不产生新凭证
    await audit({
      ctx,
      module: 'finance',
      action: 'TAX_ACCRUE_DUPLICATED',
      targetId: voucher.id,
      detail: { voucherNo: voucher.voucherNo, accrualNo: result.accrualNo }
    });
  }
  return success(ctx, result);
};

const accruals = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = {};
  if (ctx.query.taxPeriod) where.taxPeriod = ctx.query.taxPeriod;
  if (ctx.query.taxType) where.taxType = ctx.query.taxType;
  const [rows, total] = await Promise.all([
    prisma.finTaxAccrualV1.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } }),
    prisma.finTaxAccrualV1.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

// ───────────── 税率口径预设（小微企业 / 小规模 / 一般纳税人）─────────────

/** GET /v1/fin/tax/profiles —— 预设口径 + 当前生效口径判定 */
const taxProfiles = async ctx => {
  const cfg = await taxSvc.getConfig();
  return success(ctx, {
    current: cfg,
    profile: taxSvc.detectProfile(cfg),
    profiles: Object.values(taxSvc.PROFILES).map(p => ({
      key: p.key,
      label: p.label,
      vatRate: p.VAT_OUTPUT_RATE,
      surchargeRate: p.SURCHARGE_RATE,
      citRate: p.citRate,
      note: p.note
    })),
    configLocation: '财务 → 税费 tab → 「税率口径与计提」卡片'
  });
};

/** POST /v1/fin/tax/profile —— 一键套用口径（写 settings + 审计） */
const applyTaxProfile = async ctx => {
  const b = ctx.request.body || {};
  const key = String(b.profile || '');
  // 先本地校验口径合法性，返回 400 及可选值（服务层抛的是普通 Error，会落到 500）
  if (!taxSvc.PROFILES[key]) {
    throw new BusinessError(
      'VALIDATION_ERROR',
      `未知税率口径：${key || '(空)'}；可选：` + Object.keys(taxSvc.PROFILES).join(' / ')
    );
  }
  const items = taxSvc.profileItems(key, ctx.state.user?.sub || null);
  for (const item of items) {
    await prisma.setting.upsert({
      where: { key: item.key },
      create: { id: 'set_' + nanoid(12), ...item },
      update: { value: item.value, updatedBy: item.updatedBy, ts: item.ts }
    });
  }
  await audit({
    ctx,
    module: 'finance',
    action: 'TAX_PROFILE_APPLY',
    targetId: key,
    detail: { profile: key, applied: Object.fromEntries(items.map(i => [i.key, i.value])) }
  });
  return success(ctx, {
    profile: key,
    applied: Object.fromEntries(items.map(i => [i.key, i.value])),
    config: await taxSvc.getConfig()
  });
};

/**
 * GET /v1/fin/tax/accrue-candidates —— 计提确认入口的数据源
 * 列出期间内「已确认/待确认的收入凭证」中尚未计提的，附预估税额，供人工确认后逐条计提。
 */
const accrueCandidates = async ctx => {
  const period = String(ctx.query.period || '').slice(0, 7); // YYYY-MM
  const where = { creditAmount: { gt: 0 }, status: { not: 'void' } };
  if (/^\d{4}-\d{2}$/.test(period)) {
    const from = new Date(period + '-01T00:00:00');
    const to = new Date(period + '-01T00:00:00');
    to.setMonth(to.getMonth() + 1);
    where.voucherDate = { gte: from, lt: to };
  }
  const vouchers = await prisma.finLedgerV1.findMany({ where, orderBy: { voucherDate: 'desc' }, take: 200 });
  const accruals = await prisma.finTaxAccrualV1.findMany({
    where: { voucherNo: { in: vouchers.map(v => v.voucherNo) } },
    select: { voucherNo: true, accrualNo: true, taxAmount: true, taxRate: true }
  });
  const doneMap = {};
  for (const a of accruals) doneMap[a.voucherNo] = a;
  const cfg = await taxSvc.getConfig();
  const rate = Number(cfg.VAT_OUTPUT_RATE) / 100;
  const surRate = Number(cfg.SURCHARGE_RATE) / 100;
  const rows = vouchers.map(v => {
    const gross = Number(v.creditAmount || 0);
    const net = rate > 0 ? gross / (1 + rate) : gross;
    const vat = Math.round(net * rate * 100) / 100;
    const sur = Math.round(vat * surRate * 100) / 100;
    const a = doneMap[v.voucherNo];
    return {
      voucherNo: v.voucherNo,
      voucherDate: v.voucherDate,
      summary: v.summary,
      voucherCategory: v.voucherCategory,
      grossAmount: gross,
      estimatedVat: vat,
      estimatedSurcharge: sur,
      estimatedTotal: Math.round((vat + sur) * 100) / 100,
      accrued: Boolean(a),
      accrualNo: a ? a.accrualNo : null,
      accruedTax: a ? Number(a.taxAmount || 0) : null,
      canAccrue: !a && rate > 0
    };
  });
  const pending = rows.filter(r => r.canAccrue);
  return success(ctx, {
    period: period || null,
    vatRate: cfg.VAT_OUTPUT_RATE,
    surchargeRate: cfg.SURCHARGE_RATE,
    total: rows.length,
    pendingCount: pending.length,
    pendingTax: Math.round(pending.reduce((s, r) => s + r.estimatedTotal, 0) * 100) / 100,
    rows,
    confirmEntry: '本列表「确认计提」按钮 → POST /v1/fin/tax/accrue（幂等，重复点击不会多计）'
  });
};

// ───────────── 业务单据 ↔ 财务凭证关联 ─────────────

/** GET /v1/fin/doc-links?docType=&docNo= 或 ?voucherNo= */
const docLinks = async ctx => {
  const { docType, docNo, voucherNo } = ctx.query;
  if (voucherNo) {
    return success(ctx, {
      voucherNo: String(voucherNo),
      items: await docLinkSvc.listByVoucher(voucherNo),
      types: docLinkSvc.DOC_TYPES
    });
  }
  if (docNo) {
    return success(ctx, await docLinkSvc.listByDoc(docType || 'order', docNo));
  }
  return success(ctx, { types: docLinkSvc.DOC_TYPES, coverage: await docLinkSvc.coverage() });
};

const docLinkCreate = async ctx => {
  const b = ctx.request.body || {};
  const r = await docLinkSvc.link({
    voucherNo: b.voucherNo,
    ledgerId: b.ledgerId,
    docType: b.docType,
    docNo: b.docNo,
    relation: b.relation,
    remark: b.remark,
    actor: ctx.state.user?.sub || 'system'
  });
  await audit({
    ctx,
    module: 'finance',
    action: 'DOC_LINK_CREATE',
    targetId: r.link && r.link.id,
    detail: { voucherNo: b.voucherNo, docType: b.docType, docNo: b.docNo }
  });
  return success(ctx, r);
};

const docLinkRemove = async ctx => {
  const r = await docLinkSvc.unlink(ctx.params.id);
  await audit({ ctx, module: 'finance', action: 'DOC_LINK_REMOVE', targetId: ctx.params.id });
  return success(ctx, r);
};

const docLinkBackfill = async ctx => {
  const r = await docLinkSvc.backfill({
    limit: Number((ctx.request.body || {}).limit) || 200,
    actor: ctx.state.user?.sub || 'system'
  });
  await audit({ ctx, module: 'finance', action: 'DOC_LINK_BACKFILL', detail: r });
  return success(ctx, r);
};

const docLinkCoverage = async ctx => success(ctx, await docLinkSvc.coverage());

module.exports = {
  accounts,
  journals,
  trialBalance,
  balances,
  taxConfig,
  updateTaxConfig,
  accrue,
  accruals,
  taxProfiles,
  applyTaxProfile,
  accrueCandidates,
  docLinks,
  docLinkCreate,
  docLinkRemove,
  docLinkBackfill,
  docLinkCoverage
};
