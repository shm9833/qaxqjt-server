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

module.exports = { accounts, journals, trialBalance, balances, taxConfig, updateTaxConfig, accrue, accruals };
