'use strict';
/**
 * 设备指纹与额度控制
 *
 * 指纹来源分两层：
 *   1) 客户端上报 x-device-fp（canvas/webgl/字体/时区/屏幕等组合哈希）—— 可被伪造，仅作弱标识
 *   2) 服务端 compositeKey = sha256(ip|ua|fp) —— 伪造 fp 但 IP/UA 不变的换指纹行为仍能归一
 *
 * 额度控制维度：
 *   - 单设备单日抽奖次数（默认 1，业务规则「一单一次」的设备侧兜底）
 *   - 单设备单日资格查询次数（防脚本枚举订单号）
 *   - 单 IP 单日抽奖次数（跨设备羊毛）
 *   - 行为特征（请求间隔变异系数、IP 跳变次数）
 */
const crypto = require('crypto');
const prisma = require('../../utils/prisma');
const logger = require('../../utils/logger');
const { nowMs } = require('../../config');
const {
  sha256,
  dayKey,
  normalizeFingerprint,
  composeComposite,
  noteRequest,
  requestIntervals,
  behaviorScore
} = require('./pure');

const shortId = p => p + '_' + crypto.randomBytes(6).toString('hex');

/** 写入/更新设备指纹 */
async function touch({ fingerprint, ip, ua, platform, screen, orderId, phone, cfg: _cfg }) {
  const fp = normalizeFingerprint(fingerprint, ip, ua);
  const compositeKey = composeComposite(ip, ua, fp);
  const today = dayKey();
  const now = new Date();

  let row = await prisma.deviceFingerprint.findUnique({ where: { fingerprint: fp } });

  if (!row) {
    try {
      row = await prisma.deviceFingerprint.create({
        data: {
          id: shortId('dev'),
          fingerprint: fp,
          compositeKey,
          ipHash: sha256(ip || '').slice(0, 32),
          uaHash: sha256(ua || '').slice(0, 32),
          platform: platform ? String(platform).slice(0, 32) : null,
          screen: screen ? String(screen).slice(0, 32) : null,
          firstIp: ip || null,
          lastIp: ip || null,
          ipCount: 1,
          dayKey: today,
          lastSeenAt: now,
          linkedOrders: orderId ? JSON.stringify([orderId]) : null,
          linkedPhones: phone ? String(phone) : null,
          ts: BigInt(nowMs())
        }
      });
    } catch (e) {
      if (e && e.code === 'P2002') {
        row = await prisma.deviceFingerprint.findUnique({ where: { fingerprint: fp } });
      } else {
        throw e;
      }
    }
  }

  if (row) {
    const patch = { lastSeenAt: now, updatedAt: now, ts: BigInt(nowMs()) };
    if (row.dayKey !== today) {
      patch.dayKey = today;
      patch.drawCountToday = 0;
      patch.checkCountToday = 0;
    }
    if (ip && row.lastIp !== ip) {
      patch.ipCount = { increment: 1 };
      patch.lastIp = ip;
    }
    if (platform && !row.platform) {
      patch.platform = String(platform).slice(0, 32);
    }

    if (orderId) {
      let arr;
      try {
        arr = JSON.parse(row.linkedOrders || '[]');
      } catch (_e) {
        arr = [];
      }
      if (!arr.includes(orderId)) {
        arr.push(orderId);
        patch.linkedOrders = JSON.stringify(arr.slice(-20));
      }
    }
    if (phone) {
      const set = new Set(
        String(row.linkedPhones || '')
          .split('|')
          .filter(Boolean)
      );
      set.add(String(phone));
      patch.linkedPhones = Array.from(set).slice(0, 10).join('|');
    }

    await prisma.deviceFingerprint.update({ where: { fingerprint: fp }, data: patch }).catch(e => {
      logger.warn({ err: e && e.message }, '设备指纹更新失败');
    });
    row = { ...row, ...patch };
  }

  return { fingerprint: fp, compositeKey, row };
}

/** 额度检查（不消耗额度） */
async function quotaCheck({ fingerprint, ip, ua, cfg, scene = 'draw' }) {
  const fp = normalizeFingerprint(fingerprint, ip, ua);
  const row = await prisma.deviceFingerprint.findUnique({ where: { fingerprint: fp } });
  const today = dayKey();
  const c = cfg || {};

  if (row && row.blockedUntil && row.blockedUntil.getTime() > Date.now()) {
    return { allowed: false, reason: 'DEVICE_BLOCKED', fingerprint: fp, blockedUntil: row.blockedUntil };
  }

  if (!row) {
    return {
      allowed: true,
      reason: 'NEW_DEVICE',
      fingerprint: fp,
      used: 0,
      limit: scene === 'draw' ? Number(c.deviceDailyDrawLimit || 1) : Number(c.deviceDailyCheckLimit || 20)
    };
  }

  const sameDay = row.dayKey === today;
  const used = sameDay ? (scene === 'draw' ? row.drawCountToday : row.checkCountToday) : 0;
  const limit = scene === 'draw' ? Number(c.deviceDailyDrawLimit || 1) : Number(c.deviceDailyCheckLimit || 20);

  if (used >= limit) {
    return {
      allowed: false,
      reason: scene === 'draw' ? 'DEVICE_DAILY_DRAW_LIMIT' : 'DEVICE_DAILY_CHECK_LIMIT',
      fingerprint: fp,
      used,
      limit,
      riskLevel: row.riskLevel
    };
  }
  return {
    allowed: true,
    reason: 'OK',
    fingerprint: fp,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    riskLevel: row.riskLevel
  };
}

/** 记录一次消耗（抽奖/查询） */
async function consume({ fingerprint, ip, ua, scene = 'draw', orderId, phone }) {
  const t = await touch({ fingerprint, ip, ua, orderId, phone });
  const today = dayKey();
  const patch = { lastSeenAt: new Date(), updatedAt: new Date(), ts: BigInt(nowMs()) };
  if (scene === 'draw') {
    patch.drawCountTotal = { increment: 1 };
    if (t.row && t.row.dayKey !== today) {
      patch.dayKey = today;
      patch.drawCountToday = 1;
      patch.checkCountToday = 0;
    } else {
      patch.drawCountToday = { increment: 1 };
    }
    patch.lastDrawAt = new Date();
  } else {
    if (t.row && t.row.dayKey !== today) {
      patch.dayKey = today;
      patch.checkCountToday = 1;
      patch.drawCountToday = 0;
    } else {
      patch.checkCountToday = { increment: 1 };
    }
  }
  await prisma.deviceFingerprint.update({ where: { fingerprint: t.fingerprint }, data: patch }).catch(() => {});
  return t;
}

/** 超限若干次后封禁设备 */
const violations = new Map();

async function penalize({ fingerprint, ip, ua, cfg, reason }) {
  const fp = normalizeFingerprint(fingerprint, ip, ua);
  const v = (violations.get(fp) || 0) + 1;
  violations.set(fp, v);
  if (violations.size > 20000) {
    violations.clear();
  }

  const hours = Number((cfg && cfg.deviceBlockHours) || 24);
  if (v >= 3) {
    const until = new Date(Date.now() + hours * 3600 * 1000);
    await prisma.deviceFingerprint
      .update({
        where: { fingerprint: fp },
        data: {
          blockedUntil: until,
          blockReason: reason,
          riskLevel: 'critical',
          riskScore: 100,
          updatedAt: new Date(),
          ts: BigInt(nowMs())
        }
      })
      .catch(() => {});
    violations.delete(fp);
    return { blocked: true, until, attempts: v };
  }
  return { blocked: false, attempts: v };
}

/** 聚合风险分（用于后台展示与冲突评分） */
function riskScoreOf(row) {
  if (!row) {
    return { score: 0, level: 'low' };
  }
  let s = 0;
  if (row.ipCount > 1) {
    s += Math.min(30, (row.ipCount - 1) * 15);
  }
  if (row.drawCountToday > 1) {
    s += Math.min(30, (row.drawCountToday - 1) * 15);
  }
  if (row.blockedUntil) {
    s += 40;
  }
  const level = s >= 70 ? 'critical' : s >= 40 ? 'high' : s >= 20 ? 'medium' : 'low';
  return { score: Math.min(100, s), level };
}

async function detail(fingerprint) {
  const fp = String(fingerprint || '');
  const row = await prisma.deviceFingerprint.findUnique({ where: { fingerprint: fp } });
  if (!row) {
    return null;
  }
  let orders;
  try {
    orders = JSON.parse(row.linkedOrders || '[]');
  } catch (_e) {
    orders = [];
  }
  const draws = await prisma.lotteryDraw
    .findMany({ where: { fingerprint: fp }, orderBy: { createdAt: 'desc' }, take: 20 })
    .catch(() => []);
  return { ...row, linkedOrderList: orders, recentDraws: draws, behavior: behaviorScore(fp) };
}

async function listDevices({ riskLevel, page = 1, pageSize = 20 } = {}) {
  const where = {};
  if (riskLevel) {
    where.riskLevel = riskLevel;
  }
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const [total, rows] = await Promise.all([
    prisma.deviceFingerprint.count({ where }),
    prisma.deviceFingerprint.findMany({
      where,
      orderBy: [{ riskScore: 'desc' }, { lastSeenAt: 'desc' }],
      skip: (p - 1) * ps,
      take: ps
    })
  ]);
  return { total, page: p, pageSize: ps, rows };
}

const unblock = async fingerprint => {
  await prisma.deviceFingerprint.update({
    where: { fingerprint: String(fingerprint) },
    data: {
      blockedUntil: null,
      blockReason: null,
      riskLevel: 'low',
      riskScore: 0,
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  violations.delete(String(fingerprint));
};

module.exports = {
  dayKey,
  normalizeFingerprint,
  composeComposite,
  touch,
  quotaCheck,
  consume,
  penalize,
  behaviorScore,
  noteRequest,
  requestIntervals,
  riskScoreOf,
  detail,
  listDevices,
  unblock
};
