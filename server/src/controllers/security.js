'use strict';
/**
 * 安全与风控接口控制器
 * 职责边界：只做参数解析、调用服务、响应封装；判定逻辑全部在 services/risk 与 security 内
 */
const prisma = require('../utils/prisma');
const { success, fail, pageMeta } = require('../utils/response');
const signature = require('../security/signature');
const stepup = require('../security/stepup');
const riskConfig = require('../security/risk-config');
const intrusion = require('../security/intrusion');
const sink = require('../security/sink');
const fingerprint = require('../services/risk/fingerprint');
const conflict = require('../services/risk/conflict');
const village = require('../services/risk/village');
const geo = require('../services/risk/geo');

const ipOf = ctx => (ctx.ip || '').replace(/^::ffff:/, '');
const opName = ctx => (ctx.state.user && (ctx.state.user.realName || ctx.state.user.sub)) || 'system';
const int = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

/* ------------------------------ 握手 / 签名 ------------------------------ */
const handshake = async ctx => {
  const keyId = String(ctx.request.body && ctx.request.body.keyId ? ctx.request.body.keyId : 'web').slice(0, 32);
  if (!['web', 'wxmp', 'admin'].includes(keyId)) {
    return fail(ctx, 'BAD_KEY_ID', '不支持的客户端标识', null, 400);
  }
  const info = signature.issueHandshake(keyId, ipOf(ctx), ctx.get('user-agent') || '');
  success(ctx, info);
};

/* ------------------------------ 二次验证 ------------------------------ */
const stepupIssue = async ctx => {
  const scene = String((ctx.request.body && ctx.request.body.scene) || '').slice(0, 64);
  if (!scene) {
    return fail(ctx, 'SCENE_REQUIRED', '缺少场景参数', null, 400);
  }
  const userId = ctx.state.user && ctx.state.user.sub;
  if (!userId) {
    return fail(ctx, 'UNAUTHORIZED', '请先登录', null, 401);
  }
  const r = await stepup.issue({
    userId,
    scene,
    channel: 'demo',
    target: (ctx.state.user && ctx.state.user.phone) || null
  });
  success(ctx, r);
};

const stepupVerify = async ctx => {
  const body = ctx.request.body || {};
  const userId = ctx.state.user && ctx.state.user.sub;
  if (!userId) {
    return fail(ctx, 'UNAUTHORIZED', '请先登录', null, 401);
  }
  const r = await stepup.verify({
    userId,
    scene: String(body.scene || ''),
    challengeId: body.challengeId,
    code: body.code
  });
  if (!r.ok) {
    return fail(ctx, r.code, '二次验证未通过', { attempts: r.attempts }, 401);
  }
  success(ctx, r);
};

/* ------------------------------ 设备指纹 ------------------------------ */
/** 前台匿名上报：返回风险等级与剩余额度，供气泡组件决定是否展示抽奖入口 */
const deviceRegister = async ctx => {
  const b = ctx.request.body || {};
  const ip = ipOf(ctx);
  const cfg = await riskConfig.getActive();
  const t = await fingerprint.touch({
    fingerprint: b.fingerprint,
    ip,
    ua: ctx.get('user-agent') || '',
    platform: b.platform,
    screen: b.screen,
    cfg
  });
  fingerprint.noteRequest(t.fingerprint);
  const q = await fingerprint.quotaCheck({ fingerprint: t.fingerprint, ip, ua: ctx.get('user-agent') || '', cfg });
  const beh = fingerprint.behaviorScore(t.fingerprint, cfg);
  success(ctx, {
    fingerprint: t.fingerprint,
    riskLevel: q.riskLevel || 'low',
    allowed: q.allowed,
    reason: q.reason,
    used: q.used == null ? 0 : q.used,
    limit: q.limit,
    behavior: beh
  });
};

const devices = async ctx => {
  const q = ctx.query || {};
  const r = await fingerprint.listDevices({
    riskLevel: q.riskLevel,
    page: int(q.page, 1),
    pageSize: int(q.pageSize, 20)
  });
  success(ctx, r.rows, pageMeta(r.page, r.pageSize, r.total));
};

const deviceDetail = async ctx => {
  const d = await fingerprint.detail(ctx.params.fingerprint);
  if (!d) {
    return fail(ctx, 'NOT_FOUND', '设备指纹不存在', null, 404);
  }
  const accs = await prisma.lotteryAccount.findMany({
    where: { fingerprint: ctx.params.fingerprint },
    orderBy: { createdAt: 'desc' },
    take: 20
  });
  success(ctx, { ...d, accounts: accs });
};

const deviceUnblock = async ctx => {
  await fingerprint.unblock(ctx.params.fingerprint);
  success(ctx, { fingerprint: ctx.params.fingerprint, blocked: false });
};

/* ------------------------------ 冲突处置 ------------------------------ */
const conflicts = async ctx => {
  const q = ctx.query || {};
  const r = await conflict.list({
    status: q.status || undefined,
    severity: q.severity || undefined,
    type: q.type || undefined,
    page: int(q.page, 1),
    pageSize: int(q.pageSize, 20)
  });
  success(ctx, r.rows, pageMeta(r.page, r.pageSize, r.total));
};

const conflictSummary = async ctx => {
  const [s, openHeld] = await Promise.all([
    conflict.summary(),
    prisma.lotteryAccount.count({ where: { conflictStatus: 'held' } })
  ]);
  success(ctx, { ...s, heldAccounts: openHeld });
};

const conflictDetail = async ctx => {
  const row = await prisma.lotteryConflict.findUnique({ where: { id: ctx.params.id } });
  if (!row) {
    return fail(ctx, 'NOT_FOUND', '冲突单不存在', null, 404);
  }
  let accIds;
  try {
    accIds = JSON.parse(row.accountIds || '[]');
  } catch (_e) {
    accIds = [];
  }
  const accounts = accIds.length ? await prisma.lotteryAccount.findMany({ where: { id: { in: accIds } } }) : [];
  const orders = await prisma.order.findMany({ where: { id: { in: accounts.map(a => a.orderId) } } });
  success(ctx, { conflict: row, accounts, orders });
};

const resolveConflict = async ctx => {
  const b = ctx.request.body || {};
  const allowed = ['cleared', 'voided', 'merged', 'false_positive'];
  if (!allowed.includes(b.resolution)) {
    return fail(ctx, 'BAD_RESOLUTION', '裁定结果不合法', { allowed }, 400);
  }
  const row = await conflict.resolve({
    conflictId: ctx.params.id,
    resolution: b.resolution,
    note: b.note,
    operator: opName(ctx),
    releaseHold: b.releaseHold !== false
  });
  success(ctx, row);
};

/** 手动触发某个账户的冲突检测（后台排查用） */
const detectConflict = async ctx => {
  const cfg = await riskConfig.getActive();
  const r = await conflict.detect(ctx.params.accountId, cfg, opName(ctx));
  success(ctx, r);
};

/* ------------------------------ 村庙绑定 ------------------------------ */
/** 前台/后台：按村查询绑定庙会（匿名可用，供预约页联动） */
const villageLookup = async ctx => {
  const q = ctx.query || {};
  if (!q.village) {
    return fail(ctx, 'VILLAGE_REQUIRED', '缺少村名参数', null, 400);
  }
  const binding = await village.findVillage({
    province: q.province || '',
    city: q.city || '',
    district: q.district || '',
    villageName: q.village
  });
  if (!binding) {
    const suggestions = await village.suggest({ district: q.district || '', villageName: q.village });
    return success(ctx, { bound: false, templeName: null, suggestions });
  }
  success(ctx, {
    bound: true,
    villageName: binding.villageName,
    templeName: binding.templeName,
    status: binding.status,
    templeAliases: binding.templeAliases
  });
};

const villageSuggest = async ctx => {
  const q = ctx.query || {};
  const rows = await village.suggest({
    district: q.district || '',
    villageName: q.village || '',
    limit: int(q.limit, 5)
  });
  success(ctx, rows);
};

const villages = async ctx => {
  const q = ctx.query || {};
  const r = await village.list({
    keyword: q.keyword,
    district: q.district,
    status: q.status,
    page: int(q.page, 1),
    pageSize: int(q.pageSize, 20)
  });
  success(ctx, r.rows, pageMeta(r.page, r.pageSize, r.total));
};

const villageCreate = async ctx => {
  try {
    const row = await village.create(ctx.request.body || {}, opName(ctx));
    success(ctx, row, undefined, 201);
  } catch (e) {
    if (e.code && /^[A-Z_]+$/.test(e.code)) {
      const status = e.code === 'VILLAGE_ALREADY_BOUND' ? 409 : 400;
      return fail(ctx, e.code, e.message, e.detail, status);
    }
    throw e;
  }
};

const villageUpdate = async ctx => {
  try {
    const row = await village.update(ctx.params.id, ctx.request.body || {}, opName(ctx));
    success(ctx, row);
  } catch (e) {
    if (e.code && /^[A-Z_]+$/.test(e.code)) {
      const status = e.code === 'NOT_FOUND' ? 404 : e.code === 'VILLAGE_ALREADY_BOUND' ? 409 : 400;
      return fail(ctx, e.code, e.message, e.detail, status);
    }
    throw e;
  }
};

const villageImport = async ctx => {
  const rows = (ctx.request.body && ctx.request.body.rows) || [];
  if (!Array.isArray(rows) || !rows.length) {
    return fail(ctx, 'EMPTY_ROWS', '导入数据为空', null, 400);
  }
  if (rows.length > 500) {
    return fail(ctx, 'TOO_MANY_ROWS', '单次最多导入 500 条', null, 400);
  }
  const r = await village.importBatch(rows, opName(ctx));
  success(ctx, r);
};

const villageStats = async ctx => success(ctx, await village.stats());

/** 签约前强校验（前台可调，返回是否允许提交） */
const villageValidate = async ctx => {
  const b = ctx.request.body || {};
  const r = await village.validateBinding({
    province: b.province,
    city: b.city,
    district: b.district,
    villageName: b.villageName,
    templeName: b.templeName,
    autoCreate: false
  });
  const suggestions = r.ok ? [] : await village.suggest({ district: b.district, villageName: b.villageName });
  success(ctx, { ...r, suggestions });
};

/* ------------------------------ 安全事件 ------------------------------ */
const events = async ctx => {
  const q = ctx.query || {};
  const where = {};
  if (q.category) {
    where.category = q.category;
  }
  if (q.type) {
    where.type = q.type;
  }
  if (q.severity) {
    where.severity = q.severity;
  }
  if (q.ip) {
    where.sourceIp = q.ip;
  }
  if (q.from || q.to) {
    where.createdAt = {};
    if (q.from) {
      where.createdAt.gte = new Date(q.from);
    }
    if (q.to) {
      where.createdAt.lte = new Date(q.to);
    }
  }
  const page = int(q.page, 1);
  const pageSize = Math.min(100, int(q.pageSize, 20));
  const [total, rows] = await Promise.all([
    prisma.securityEvent.count({ where }),
    prisma.securityEvent.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize
    })
  ]);
  success(ctx, rows, pageMeta(page, pageSize, total));
};

const securitySummary = async ctx => {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [total24, byCategory, bySeverity, topIps] = await Promise.all([
    prisma.securityEvent.count({ where: { createdAt: { gte: since } } }),
    prisma.securityEvent.groupBy({ by: ['category'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.securityEvent.groupBy({ by: ['severity'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.securityEvent.groupBy({
      by: ['sourceIp'],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
      orderBy: { _count: { sourceIp: 'desc' } },
      take: 10
    })
  ]);
  const cfg = await riskConfig.getActive();
  success(ctx, {
    windowHours: 24,
    total: total24,
    byCategory: byCategory.map(x => ({ category: x.category, count: x._count._all })),
    bySeverity: bySeverity.map(x => ({ severity: x.severity, count: x._count._all })),
    topIps: topIps.map(x => ({ ip: x.sourceIp, count: x._count._all })),
    intrusionRuntime: intrusion.getStats(),
    sinkFallback: sink.stats(),
    configVersion: cfg.version
  });
};

const blockedIps = async ctx => {
  const s = intrusion.getStats();
  success(ctx, s);
};

const unblockIpHandler = async ctx => {
  const ip = ctx.request.body && ctx.request.body.ip;
  if (!ip) {
    return fail(ctx, 'IP_REQUIRED', '缺少 IP', null, 400);
  }
  intrusion.unblockIp(String(ip));
  success(ctx, { ip: String(ip), blocked: intrusion.isIpBlocked(String(ip)) });
};

/* ------------------------------ 风控配置 ------------------------------ */
const getRiskConfig = async ctx => {
  const cfg = await riskConfig.getActive(true);
  success(ctx, cfg);
};

const putRiskConfig = async ctx => {
  try {
    const row = await riskConfig.update(ctx.request.body || {}, opName(ctx));
    // 变更后立即清空限流计数，避免新额度被旧计数干扰
    success(ctx, row);
  } catch (e) {
    if (e && e.message) {
      return fail(ctx, 'BAD_CONFIG', e.message, null, 400);
    }
    throw e;
  }
};

/* ------------------------------ 地理校验（独立试算） ------------------------------ */
/** 后台试算：给定签约点与场馆点，返回判定结果（不落库，便于调参） */
const geoEvaluate = async ctx => {
  const b = ctx.request.body || {};
  const cfg = await riskConfig.getActive();
  const r = geo.evaluateGeo({
    sign: { lat: b.lat, lng: b.lng, accuracy: b.accuracy },
    venue: { lat: b.venueLat, lng: b.venueLng },
    sameDistrict: b.sameDistrict,
    sameCity: b.sameCity,
    cfg
  });
  success(ctx, r);
};

module.exports = {
  handshake,
  stepupIssue,
  stepupVerify,
  deviceRegister,
  devices,
  deviceDetail,
  deviceUnblock,
  conflicts,
  conflictSummary,
  conflictDetail,
  resolveConflict,
  detectConflict,
  villageLookup,
  villageSuggest,
  villages,
  villageCreate,
  villageUpdate,
  villageImport,
  villageStats,
  villageValidate,
  events,
  securitySummary,
  blockedIps,
  unblockIpHandler,
  getRiskConfig,
  putRiskConfig,
  geoEvaluate
};
