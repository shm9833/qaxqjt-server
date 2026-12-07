'use strict';
/**
 * 多维度冲突判定（设备 / IP / 手机号 / 村庙 / 时间聚集 / 地理异常）
 *
 * 设计原则：
 *   1) 评分制而非布尔判定：单一维度异常不足以定性，累加达到阈值才升级处置
 *   2) 纯函数负责打分（可精确单测），DB 层只负责取证与落单
 *   3) 落单幂等：同类型 + 同账户集合的 open 单不重复创建，避免告警风暴
 *   4) 处置分级：none → review（人工介入）→ hold_settlement（冻结尾款结算）
 *      任何自动处置都可被人工改判，且全过程留痕
 */
const crypto = require('crypto');
const prisma = require('../../utils/prisma');
const { nowMs } = require('../../config');
const { scoreConflict, phoneClusterSize, num } = require('./pure');

const shortId = p => p + '_' + crypto.randomBytes(6).toString('hex');

const WINDOW_MS = hours => Math.max(1, hours) * 3600 * 1000;

/**
 * 采集证据并评分
 * @param {string} accountId
 * @param {object} cfg 风控配置
 */
async function gather(accountId, cfg) {
  const acc = await prisma.lotteryAccount.findUnique({ where: { id: accountId } });
  if (!acc) {
    return null;
  }
  const order = await prisma.order.findUnique({ where: { id: acc.orderId } });
  const win = WINDOW_MS(num(cfg && cfg.conflictWindowHours, 72));
  const since = new Date(Date.now() - win);

  const village = (order && order.villageName) || null;
  const temple = (order && order.templeName) || null;

  // 1) 同设备关联的其他订单
  let deviceCount = 0;
  const deviceFp = acc.fingerprint || null;
  if (deviceFp) {
    const dev = await prisma.deviceFingerprint.findUnique({ where: { fingerprint: deviceFp } });
    let linked;
    try {
      linked = JSON.parse((dev && dev.linkedOrders) || '[]');
    } catch (_e) {
      linked = [];
    }
    deviceCount = new Set(linked.concat([acc.orderId])).size;
    // 兜底：直接查账户表
    const sameDev = await prisma.lotteryAccount.count({ where: { fingerprint: deviceFp, createdAt: { gte: since } } });
    deviceCount = Math.max(deviceCount, sameDev);
  }

  // 2) 同 IP 抽奖的不同订单
  let ipCount = 0;
  const drawRow = await prisma.lotteryDraw.findUnique({ where: { accountId } }).catch(() => null);
  const ip = drawRow ? drawRow.clientIp : null;
  if (ip) {
    const rows = await prisma.lotteryDraw.findMany({
      where: { clientIp: ip, createdAt: { gte: since } },
      select: { orderId: true }
    });
    ipCount = new Set(rows.map(r => r.orderId)).size;
  }

  // 3) 同村同庙会窗口内不同签约人
  let villageCount = 0;
  if (village) {
    const rows = await prisma.order.findMany({
      where: { villageName: village, templeName: temple || undefined, createdAt: { gte: since } },
      select: { customerId: true, id: true, createdAt: true }
    });
    villageCount = new Set(rows.map(r => r.customerId)).size;
  }

  // 4) 30 分钟内同村聚集签约
  let timingBurst = 0;
  if (village && order) {
    const burstSince = new Date(new Date(order.createdAt).getTime() - 30 * 60 * 1000);
    timingBurst = await prisma.order.count({
      where: {
        villageName: village,
        createdAt: { gte: burstSince, lte: new Date(new Date(order.createdAt).getTime() + 30 * 60 * 1000) }
      }
    });
  }

  // 5) 手机号连号
  let phoneCluster = 1;
  if (acc.phone) {
    const rows = await prisma.lotteryAccount.findMany({
      where: { createdAt: { gte: since }, phone: { not: null } },
      select: { phone: true }
    });
    phoneCluster = phoneClusterSize(
      acc.phone,
      rows.map(r => r.phone).filter(p => p !== acc.phone)
    );
  }

  return {
    account: acc,
    order,
    village,
    temple,
    deviceFp,
    ip,
    deviceCount,
    ipCount,
    villageCount,
    timingBurst,
    phoneCluster,
    geoLevel: acc.geoStatus === 'far' ? 'high' : acc.geoStatus === 'weak' ? 'medium' : 'none'
  };
}

/**
 * 检测并落冲突单（幂等）
 * @returns {object|null} conflict row
 */
async function detect(accountId, cfg, operator = 'system') {
  const ev = await gather(accountId, cfg);
  if (!ev) {
    return null;
  }

  const result = scoreConflict({
    deviceCount: ev.deviceCount,
    ipCount: ev.ipCount,
    phoneCluster: ev.phoneCluster,
    villageCount: ev.villageCount,
    timingBurst: ev.timingBurst,
    geoLevel: ev.geoLevel,
    cfg
  });

  if (!result.passed) {
    return { ...result, conflict: null };
  }

  // 同账户集合 + 同首类型视为同一冲突，避免重复告警
  const primaryType = result.types[0] || 'unknown';
  const existing = await prisma.lotteryConflict.findFirst({
    where: { type: primaryType, status: { in: ['open', 'investigating'] }, accountIds: { contains: accountId } }
  });
  if (existing) {
    await prisma.lotteryConflict.update({
      where: { id: existing.id },
      data: { score: result.score, severity: result.severity, updatedAt: new Date(), ts: BigInt(nowMs()) }
    });
    return { ...result, conflict: existing, reused: true };
  }

  // 关联同村同庙会的其他账户，便于人工一次性处理
  let relatedAccounts = [accountId];
  if (ev.village) {
    const rows = await prisma.lotteryAccount.findMany({
      where: {
        orderId: {
          in: (await prisma.order.findMany({ where: { villageName: ev.village }, select: { id: true } })).map(o => o.id)
        }
      },
      select: { id: true, orderId: true, phone: true }
    });
    relatedAccounts = Array.from(new Set([accountId, ...rows.map(r => r.id)]));
  }

  const now = new Date();
  const conflictNo =
    'CF-' +
    now.toISOString().slice(0, 10).replace(/-/g, '') +
    '-' +
    crypto.randomBytes(3).toString('hex').toUpperCase();

  const row = await prisma.lotteryConflict.create({
    data: {
      id: shortId('ltcf'),
      conflictNo,
      type: primaryType,
      ruleKey: result.types.join('+'),
      severity: result.severity,
      status: 'open',
      score: result.score,
      village: ev.village,
      templeName: ev.temple,
      accountIds: JSON.stringify(relatedAccounts),
      orderIds: JSON.stringify([ev.account.orderId]),
      fingerprints: JSON.stringify(ev.deviceFp ? [ev.deviceFp] : []),
      ipList: JSON.stringify(ev.ip ? [ev.ip] : []),
      phoneList: JSON.stringify(ev.account.phone ? [ev.account.phone] : []),
      evidenceJson: JSON.stringify({
        parts: result.parts,
        counts: {
          deviceCount: ev.deviceCount,
          ipCount: ev.ipCount,
          villageCount: ev.villageCount,
          timingBurst: ev.timingBurst,
          phoneCluster: ev.phoneCluster
        },
        geoLevel: ev.geoLevel,
        windowHours: num(cfg && cfg.conflictWindowHours, 72)
      }),
      autoAction: result.autoAction,
      ts: BigInt(nowMs())
    }
  });

  // 冻结处置：标记账户，阻止尾款自动结算（抽奖本身不受影响，已发的即时奖不追回）
  if (result.autoAction === 'hold_settlement') {
    await prisma.lotteryAccount.updateMany({
      where: { id: { in: relatedAccounts } },
      data: { conflictStatus: 'held', updatedAt: new Date(), ts: BigInt(nowMs()) }
    });
  }

  await prisma.lotteryEventLog
    .create({
      data: {
        id: shortId('ltev'),
        accountId,
        orderId: ev.account.orderId,
        event: 'conflict_detected',
        level: result.severity === 'critical' ? 'error' : 'warn',
        payloadJson: JSON.stringify({
          conflictNo,
          score: result.score,
          types: result.types,
          autoAction: result.autoAction
        }),
        operator,
        ts: BigInt(nowMs())
      }
    })
    .catch(() => {});

  return { ...result, conflict: row };
}

/** 人工裁定 */
async function resolve({ conflictId, resolution, note, operator, releaseHold = true }) {
  const row = await prisma.lotteryConflict.findUnique({ where: { id: conflictId } });
  if (!row) {
    throw new Error('冲突单不存在');
  }
  if (row.status === 'resolved' || row.status === 'dismissed') {
    return row;
  }

  const status = resolution === 'false_positive' ? 'dismissed' : 'resolved';
  const updated = await prisma.lotteryConflict.update({
    where: { id: row.id },
    data: {
      status,
      resolution,
      resolutionNote: note ? String(note).slice(0, 1000) : null,
      handledBy: operator || null,
      handledAt: new Date(),
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });

  if (releaseHold) {
    let ids;
    try {
      ids = JSON.parse(row.accountIds || '[]');
    } catch (_e) {
      ids = [];
    }
    if (ids.length) {
      await prisma.lotteryAccount.updateMany({
        where: { id: { in: ids }, conflictStatus: 'held' },
        data: {
          conflictStatus: resolution === 'voided' ? 'voided' : 'cleared',
          updatedAt: new Date(),
          ts: BigInt(nowMs())
        }
      });
    }
  }

  await prisma.lotteryEventLog
    .create({
      data: {
        id: shortId('ltev'),
        accountId: null,
        orderId: null,
        event: 'conflict_resolved',
        level: 'info',
        payloadJson: JSON.stringify({ conflictNo: row.conflictNo, resolution, note: note || '', operator }),
        operator: operator || 'system',
        ts: BigInt(nowMs())
      }
    })
    .catch(() => {});

  return updated;
}

/** 冲突单列表 */
async function list({ status, severity, type, page = 1, pageSize = 20 } = {}) {
  const where = {};
  if (status) {
    where.status = status;
  }
  if (severity) {
    where.severity = severity;
  }
  if (type) {
    where.type = type;
  }
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const [total, rows] = await Promise.all([
    prisma.lotteryConflict.count({ where }),
    prisma.lotteryConflict.findMany({ where, orderBy: { detectedAt: 'desc' }, skip: (p - 1) * ps, take: ps })
  ]);
  return { total, page: p, pageSize: ps, rows };
}

/** 汇总：按类型/等级统计未处理冲突 */
async function summary() {
  const open = await prisma.lotteryConflict.findMany({
    where: { status: { in: ['open', 'investigating'] } },
    select: { type: true, severity: true, score: true }
  });
  const byType = {};
  const bySeverity = { low: 0, medium: 0, high: 0, critical: 0 };
  for (const r of open) {
    byType[r.type] = (byType[r.type] || 0) + 1;
    if (bySeverity[r.severity] != null) {
      bySeverity[r.severity]++;
    }
  }
  return { open: open.length, byType, bySeverity };
}

module.exports = { scoreConflict, phoneClusterSize, gather, detect, resolve, list, summary };
