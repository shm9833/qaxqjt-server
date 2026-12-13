'use strict';

/**
 * services/lottery/config.js —— 奖金规则配置（版本化，改一次新增一个版本）
 *
 * 为什么版本化：奖金比例决定真金白银，事后必须能回答"这一单当时按哪条规则算的"。
 * 因此配置只新增、不原地改；账户与抽奖记录里都存 configId。
 */

const { nanoid } = require('nanoid');
const prisma = require('../../utils/prisma');
const { idByCtx, nowMs } = require('../../config');
const { BusinessError } = require('../../middleware/error-handler');
const { toNum, round2 } = require('./money');

/** 业务硬边界：奖金比例只能落在 2%–5% */
const HARD_MIN_RATE = 0.02;
const HARD_MAX_RATE = 0.05;

const DEFAULT_TIERS = [
  { rate: 0.05, weight: 1, label: '头等奖' },
  { rate: 0.04, weight: 5, label: '特别奖' },
  { rate: 0.035, weight: 11, label: '一等奖' },
  { rate: 0.03, weight: 18, label: '二等奖' },
  { rate: 0.025, weight: 25, label: '三等奖' },
  { rate: 0.02, weight: 40, label: '参与奖' }
];

const DEFAULTS = {
  minRate: HARD_MIN_RATE,
  maxRate: HARD_MAX_RATE,
  defaultRate: 0.03,
  instantShare: 0.2,
  drawMode: 'tiered',
  tiers: DEFAULT_TIERS,
  minDays: 4,
  minShows: 8,
  packageMatch: '庙会',
  settleGraceHours: 0,
  payoutChannel: 'balance',
  maxAmountCap: null
};

let cache = { at: 0, cfg: null };

const normalize = row => ({
  id: row.id,
  version: row.version,
  isActive: !!row.isActive,
  minRate: toNum(row.minRate),
  maxRate: toNum(row.maxRate),
  defaultRate: toNum(row.defaultRate),
  instantShare: toNum(row.instantShare),
  drawMode: row.drawMode || 'tiered',
  tiers: parseTiers(row.tiersJson),
  minDays: Number(row.minDays) || 4,
  minShows: Number(row.minShows) || 8,
  packageMatch: row.packageMatch == null ? '庙会' : row.packageMatch,
  settleGraceHours: Number(row.settleGraceHours) || 0,
  payoutChannel: row.payoutChannel || 'balance',
  maxAmountCap: row.maxAmountCap == null ? null : toNum(row.maxAmountCap)
});

function parseTiers(json) {
  if (!json) {
    return DEFAULT_TIERS.slice();
  }
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr) || !arr.length) {
      return DEFAULT_TIERS.slice();
    }
    return arr
      .map(t => ({ rate: toNum(t.rate), weight: Number(t.weight) || 0, label: String(t.label || '') }))
      .filter(t => t.rate > 0 && t.weight > 0);
  } catch (_e) {
    return DEFAULT_TIERS.slice();
  }
}

function validate(next) {
  const min = toNum(next.minRate);
  const max = toNum(next.maxRate);
  const def = toNum(next.defaultRate);
  const share = toNum(next.instantShare);

  if (!(min > 0 && min <= 1)) {
    throw new BusinessError('VALIDATION_ERROR', '最低比例必须在 (0,1] 之间');
  }
  if (!(max > 0 && max <= 1)) {
    throw new BusinessError('VALIDATION_ERROR', '最高比例必须在 (0,1] 之间');
  }
  if (min > max) {
    throw new BusinessError('VALIDATION_ERROR', '最低比例不能大于最高比例');
  }
  if (min < HARD_MIN_RATE - 1e-9 || max > HARD_MAX_RATE + 1e-9) {
    throw new BusinessError(
      'VALIDATION_ERROR',
      `奖金比例必须落在 2%–5% 区间内（当前提交 ${min * 100}%–${max * 100}%）`
    );
  }
  if (def < min - 1e-9 || def > max + 1e-9) {
    throw new BusinessError('VALIDATION_ERROR', '默认比例必须落在最低/最高比例之间');
  }
  if (!(share > 0 && share < 1)) {
    throw new BusinessError('VALIDATION_ERROR', '即时发放比例必须在 (0,1) 之间');
  }

  const days = Number(next.minDays);
  const shows = Number(next.minShows);
  if (!Number.isInteger(days) || days < 1 || days > 60) {
    throw new BusinessError('VALIDATION_ERROR', '最少演出天数需为 1–60');
  }
  if (!Number.isInteger(shows) || shows < 1 || shows > 300) {
    throw new BusinessError('VALIDATION_ERROR', '最少场次需为 1–300');
  }

  if (!['tiered', 'fixed'].includes(next.drawMode)) {
    throw new BusinessError('VALIDATION_ERROR', 'drawMode 只能是 tiered 或 fixed');
  }
  if (!['balance', 'wechat', 'bank', 'cash'].includes(next.payoutChannel)) {
    throw new BusinessError('VALIDATION_ERROR', '发放渠道不合法');
  }

  if (next.maxAmountCap != null) {
    const cap = toNum(next.maxAmountCap);
    if (!Number.isFinite(cap) || cap <= 0) {
      throw new BusinessError('VALIDATION_ERROR', '奖金池封顶额须为正数（留空表示不封顶）');
    }
  }

  if (next.drawMode === 'tiered') {
    if (!Array.isArray(next.tiers) || !next.tiers.length) {
      throw new BusinessError('VALIDATION_ERROR', '抽奖档位不能为空');
    }
    next.tiers.forEach((t, i) => {
      const r = toNum(t.rate);
      const w = Number(t.weight);
      if (!(r >= min - 1e-9 && r <= max + 1e-9)) {
        throw new BusinessError(
          'VALIDATION_ERROR',
          `第 ${i + 1} 档比例 ${r * 100}% 不在 ${min * 100}%–${max * 100}% 之间`
        );
      }
      if (!(w > 0)) {
        throw new BusinessError('VALIDATION_ERROR', `第 ${i + 1} 档权重必须大于 0`);
      }
    });
  }
  return true;
}

async function ensureConfig() {
  const active = await prisma.lotteryConfig.findFirst({ where: { isActive: true }, orderBy: { version: 'desc' } });
  if (active) {
    return active;
  }

  const latest = await prisma.lotteryConfig.findFirst({ orderBy: { version: 'desc' } });
  if (latest) {
    await prisma.lotteryConfig.update({ where: { id: latest.id }, data: { isActive: true } });
    return { ...latest, isActive: true };
  }

  const data = {
    id: idByCtx('lotcfg', 10, nanoid),
    version: 1,
    isActive: true,
    minRate: DEFAULTS.minRate,
    maxRate: DEFAULTS.maxRate,
    defaultRate: DEFAULTS.defaultRate,
    instantShare: DEFAULTS.instantShare,
    drawMode: DEFAULTS.drawMode,
    tiersJson: JSON.stringify(DEFAULTS.tiers),
    minDays: DEFAULTS.minDays,
    minShows: DEFAULTS.minShows,
    packageMatch: DEFAULTS.packageMatch,
    settleGraceHours: DEFAULTS.settleGraceHours,
    payoutChannel: DEFAULTS.payoutChannel,
    maxAmountCap: null,
    updatedBy: 'system',
    ts: BigInt(nowMs())
  };
  try {
    return await prisma.lotteryConfig.create({ data });
  } catch (e) {
    // 并发下另一个进程已建好：回读
    const again = await prisma.lotteryConfig.findFirst({ where: { isActive: true }, orderBy: { version: 'desc' } });
    if (again) {
      return again;
    }
    throw e;
  }
}

async function getActiveConfig(force = false) {
  if (!force && cache.cfg && Date.now() - cache.at < 60 * 1000) {
    return cache.cfg;
  }
  const row = await ensureConfig();
  cache = { at: Date.now(), cfg: normalize(row) };
  return cache.cfg;
}

async function updateConfig(patch, operator) {
  const cur = await getActiveConfig(true);
  const next = {
    minRate: patch.minRate == null ? cur.minRate : toNum(patch.minRate),
    maxRate: patch.maxRate == null ? cur.maxRate : toNum(patch.maxRate),
    defaultRate: patch.defaultRate == null ? cur.defaultRate : toNum(patch.defaultRate),
    instantShare: patch.instantShare == null ? cur.instantShare : toNum(patch.instantShare),
    drawMode: patch.drawMode == null ? cur.drawMode : String(patch.drawMode),
    tiers: patch.tiers == null ? cur.tiers : patch.tiers,
    minDays: patch.minDays == null ? cur.minDays : Number(patch.minDays),
    minShows: patch.minShows == null ? cur.minShows : Number(patch.minShows),
    packageMatch: patch.packageMatch == null ? cur.packageMatch : String(patch.packageMatch).trim(),
    settleGraceHours: patch.settleGraceHours == null ? cur.settleGraceHours : Number(patch.settleGraceHours),
    payoutChannel: patch.payoutChannel == null ? cur.payoutChannel : String(patch.payoutChannel),
    maxAmountCap:
      patch.maxAmountCap === undefined
        ? cur.maxAmountCap
        : patch.maxAmountCap == null
          ? null
          : toNum(patch.maxAmountCap)
  };
  validate(next);

  const latest = await prisma.lotteryConfig.findFirst({ orderBy: { version: 'desc' } });
  const version = (latest ? latest.version : 0) + 1;

  const created = await prisma.$transaction(async tx => {
    await tx.lotteryConfig.updateMany({ where: { isActive: true }, data: { isActive: false } });
    return tx.lotteryConfig.create({
      data: {
        id: idByCtx('lotcfg', 10, nanoid),
        version,
        isActive: true,
        minRate: next.minRate,
        maxRate: next.maxRate,
        defaultRate: next.defaultRate,
        instantShare: next.instantShare,
        drawMode: next.drawMode,
        tiersJson: JSON.stringify(next.tiers),
        minDays: next.minDays,
        minShows: next.minShows,
        packageMatch: next.packageMatch,
        settleGraceHours: next.settleGraceHours,
        payoutChannel: next.payoutChannel,
        maxAmountCap: next.maxAmountCap,
        updatedBy: operator || 'system',
        ts: BigInt(nowMs())
      }
    });
  });

  cache = { at: Date.now(), cfg: normalize(created) };
  return { before: cur, after: normalize(created) };
}

async function listConfigs(limit = 20) {
  const rows = await prisma.lotteryConfig.findMany({ orderBy: { version: 'desc' }, take: limit });
  return rows.map(normalize);
}

module.exports = {
  HARD_MIN_RATE,
  HARD_MAX_RATE,
  DEFAULT_TIERS,
  getActiveConfig,
  updateConfig,
  listConfigs,
  ensureConfig,
  normalize,
  round2
};
