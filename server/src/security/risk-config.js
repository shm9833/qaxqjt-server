'use strict';
/**
 * 风控配置（版本化）
 * - 与 lottery_configs 同构：只新增版本，不原地改，保证历史事件可复算
 * - 60s 内存缓存，避免每请求读库；force=true 可穿透（配置变更后立即生效）
 */
const crypto = require('crypto');
const prisma = require('../utils/prisma');
const logger = require('../utils/logger');
const { nowMs } = require('../config');

const shortId = p => p + '_' + crypto.randomBytes(6).toString('hex');
const TTL_MS = 60 * 1000;

const DEFAULTS = {
  deviceDailyDrawLimit: 1,
  deviceDailyCheckLimit: 20,
  deviceBlockHours: 24,
  ipDailyDrawLimit: 3,
  ipHourlyCheckLimit: 120,
  minIntervalMs: 1500,
  intervalCvThreshold: 0.12,
  requireUaConsistency: true,
  maxIpJumpPerDay: 3,
  signatureEnabled: true,
  signatureSkewSec: 300,
  nonceTtlSec: 600,
  geoEnabled: true,
  geoSameDistrictKm: 50,
  geoSameCityKm: 150,
  geoAccuracyMaxM: 2000,
  geoAction: 'flag',
  conflictWindowHours: 72,
  conflictAutoBlockScore: 80,
  conflictDeviceWeight: 35,
  conflictIpWeight: 20,
  conflictPhoneWeight: 15,
  conflictVillageWeight: 20,
  conflictTimingWeight: 10,
  intrusionEnabled: true,
  intrusionDisconnect: true,
  bruteForceWindowMin: 10,
  bruteForceMaxFail: 8,
  stepUpScenes: ''
};

let cache = null;
let cacheAt = 0;

const num = (v, d) => {
  if (v == null) {
    return d;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const bool = (v, d) => (v == null ? d : Boolean(v));

function normalize(row) {
  const o = { ...DEFAULTS, id: row.id, version: row.version };
  for (const k of Object.keys(DEFAULTS)) {
    if (k === 'geoAction' || k === 'stepUpScenes') {
      o[k] = row[k] == null ? DEFAULTS[k] : String(row[k]);
      continue;
    }
    if (typeof DEFAULTS[k] === 'boolean') {
      o[k] = bool(row[k], DEFAULTS[k]);
      continue;
    }
    if (typeof DEFAULTS[k] === 'number') {
      o[k] = num(row[k], DEFAULTS[k]);
      continue;
    }
    o[k] = row[k] == null ? DEFAULTS[k] : row[k];
  }
  o.stepUpSceneList = String(o.stepUpScenes || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return o;
}

async function createVersion(data, operator) {
  const last = await prisma.riskConfig.findFirst({ orderBy: { version: 'desc' }, select: { version: true } });
  const version = (last ? last.version : 0) + 1;
  const row = await prisma.$transaction(async tx => {
    await tx.riskConfig.updateMany({ where: { isActive: true }, data: { isActive: false } });
    return tx.riskConfig.create({
      data: {
        id: shortId('riskcfg'),
        version,
        isActive: true,
        updatedBy: operator || null,
        ts: BigInt(nowMs()),
        ...data
      }
    });
  });
  cache = null;
  cacheAt = 0;
  return row;
}

async function ensure() {
  const existing = await prisma.riskConfig.findFirst({ where: { isActive: true }, orderBy: { version: 'desc' } });
  if (existing) {
    return existing;
  }
  logger.info({ type: 'risk_config_init' }, '初始化风控配置 v1');
  return createVersion({ ...DEFAULTS }, 'system');
}

/** 读取当前生效配置（带缓存） */
async function getActive(force = false) {
  if (!force && cache && Date.now() - cacheAt < TTL_MS) {
    return cache;
  }
  const row = await ensure();
  cache = normalize(row);
  cacheAt = Date.now();
  return cache;
}

/** 更新配置：写新版本（部分字段覆盖） */
async function update(patch, operator) {
  const cur = await getActive(true);
  const next = {};
  for (const k of Object.keys(DEFAULTS)) {
    if (patch[k] === undefined) {
      next[k] = cur[k];
      continue;
    }
    if (k === 'geoAction' || k === 'stepUpScenes') {
      next[k] = String(patch[k]);
      continue;
    }
    if (typeof DEFAULTS[k] === 'boolean') {
      next[k] = Boolean(patch[k]);
      continue;
    }
    if (typeof DEFAULTS[k] === 'number') {
      const n = Number(patch[k]);
      if (!Number.isFinite(n)) {
        throw new Error('配置项 ' + k + ' 必须为数字');
      }
      next[k] = n;
    } else {
      next[k] = patch[k];
    }
  }
  // 边界保护：日额度不允许为 0（否则等同于全禁）
  if (next.deviceDailyDrawLimit < 1) {
    throw new Error('单设备单日抽奖次数不得小于 1');
  }
  if (next.intervalCvThreshold < 0 || next.intervalCvThreshold > 1) {
    throw new Error('间隔变异系数阈值需在 0–1 之间');
  }
  const row = await createVersion(next, operator);
  return normalize(row);
}

const invalidate = () => {
  cache = null;
  cacheAt = 0;
};

module.exports = { getActive, update, ensure, invalidate, normalize, DEFAULTS };
