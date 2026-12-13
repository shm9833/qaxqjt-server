'use strict';

/**
 * controllers/lottery.js —— 签约抽奖激励接口
 *
 * 前台（匿名，需单号+手机号双因子）：查资格 / 抽奖 / 读取规则
 * 后台（角色鉴权）：配置、账户列表与详情、人工结算、作废、打款确认、对账、金额校验
 */

const { success, pagedSuccess } = require('../utils/response');
const prisma = require('../utils/prisma');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const service = require('../services/lottery/service');
const attemptReconciler = require('../services/lottery/attempt-reconciler');
const drawFlow = require('../services/lottery/draw-flow');
const config = require('../services/lottery/config');
const worker = require('../services/lottery/worker');
const openControl = require('../services/lottery/open-control');
const { pct } = require('../services/lottery/money');

/* ---------------- 简易限流（进程内，防止暴力试单号） ---------------- */
const buckets = new Map();
// 仅测试实例使用：关闭限流以便自动化用例连续执行。生产不得设置该变量。
const RATE_LIMIT_OFF = String(process.env.LOTTERY_RATE_LIMIT_DISABLED || '').toLowerCase() === 'true';
function hit(key, limit, windowMs) {
  if (RATE_LIMIT_OFF) {
    return true;
  }
  const now = Date.now();
  const rec = buckets.get(key);
  if (!rec || now - rec.start > windowMs) {
    buckets.set(key, { start: now, count: 1 });
    return true;
  }
  rec.count++;
  if (rec.count > limit) {
    return false;
  }
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) {
      if (now - v.start > windowMs) {
        buckets.delete(k);
      }
    }
  }
  return true;
}

const clientIp = ctx =>
  (ctx.headers['x-forwarded-for'] || '').split(',')[0].trim() || ctx.headers['x-real-ip'] || ctx.ip || 'unknown';

/* ---------------- 前台 ---------------- */

const rule = async ctx => {
  const cfg = await config.getActiveConfig();
  let participants = 0;
  let totalPool = 0;
  if (ctx.query.stats !== '0') {
    const [count, agg] = await Promise.all([
      prisma.lotteryAccount.count(),
      prisma.lotteryAccount.aggregate({ _sum: { poolAmount: true } })
    ]);
    participants = count;
    totalPool = Number(agg._sum.poolAmount || 0);
  }
  success(ctx, {
    ...service.publicRule(cfg),
    instantText: pct(cfg.instantShare),
    finalText: pct(1 - cfg.instantShare),
    participants,
    totalPool,
    configVersion: cfg.version
  });
};

const check = async ctx => {
  const ip = clientIp(ctx);
  if (!hit(`check:${ip}`, 30, 60 * 1000)) {
    throw new BusinessError('RATE_LIMITED', '查询过于频繁，请稍后再试');
  }
  const { orderNo, phone } = ctx.request.body || {};
  const data = await service.lookup({ orderNo, phone });
  // 附带开放状态：前端据此展示「活动未开放」引导
  success(ctx, Object.assign({}, data, { openState: openControl.currentState() }));
};

/**
 * 签约单模糊查询：手机号 + 名称关键字，返回脱敏候选单号（供确认单弹窗下拉）。
 * 与 /check 同一套限流口径，避免被用来穷举单号。
 */
const suggest = async ctx => {
  const ip = clientIp(ctx);
  if (!hit(`suggest:${ip}`, 40, 60 * 1000)) {
    throw new BusinessError('RATE_LIMITED', '查询过于频繁，请稍后再试');
  }
  const { phone, keyword } = ctx.request.body || {};
  const data = await service.suggestOrders({ phone, keyword });
  success(ctx, data);
};

const startDraw = async ctx => {
  const ip = clientIp(ctx);
  if (!hit(`draw-start:${ip}`, 20, 60 * 1000)) {
    throw new BusinessError('RATE_LIMITED', '操作过于频繁，请稍后再试');
  }
  openControl.ensureOpen(); // 手动开关/自动开放日判定：未开放直接拒绝（服务端兜底，前端只是引导）
  const { orderNo, phone, requestId } = ctx.request.body || {};
  const data = await drawFlow.start({
    orderNo,
    phone,
    requestId,
    user: ctx.state.user || null,
    ip,
    ua: ctx.headers['user-agent'],
    fingerprint: ctx.get('x-device-fp') || null
  });
  success(ctx, data);
};

const completeDraw = async ctx => {
  const ip = clientIp(ctx);
  if (!hit(`draw-complete:${ip}`, 20, 60 * 1000)) {
    throw new BusinessError('RATE_LIMITED', '操作过于频繁，请稍后再试');
  }
  openControl.ensureOpen(); // 动画期间被关闭也拦截（如手动关闭/零点判定切换）
  const { attemptId, requestId, spinToken } = ctx.request.body || {};
  const data = await drawFlow.complete({
    attemptId,
    requestId,
    spinToken,
    user: ctx.state.user || null,
    ip,
    ua: ctx.headers['user-agent'],
    fingerprint: ctx.get('x-device-fp') || null
  });
  success(ctx, data);
};

// 兼容旧路径：仍要求新版两阶段凭证，杜绝旧客户端绕过动画/流程锁直接落奖。
const draw = async ctx => {
  const body = ctx.request.body || {};
  if (!body.attemptId || !body.requestId || !body.spinToken) {
    throw new BusinessError('DRAW_FLOW_REQUIRED', '请使用新版抽奖流程：先开始转盘，动画结束后再提交开奖');
  }
  const ip = clientIp(ctx);
  openControl.ensureOpen();
  const data = await drawFlow.complete({
    attemptId: body.attemptId,
    requestId: body.requestId,
    spinToken: body.spinToken,
    user: ctx.state.user || null,
    ip,
    ua: ctx.headers['user-agent'],
    fingerprint: ctx.get('x-device-fp') || null
  });
  success(ctx, data);
};

const drawAttempts = async ctx => {
  const { page, pageSize, orderNo, userId, status } = ctx.query;
  const r = await drawFlow.listAttempts({ page, pageSize, orderNo, userId, status });
  pagedSuccess(ctx, r.rows, r.total, r.page, r.pageSize);
};

/**
 * 抽奖开放状态（公开）：前端抽奖页加载时调用，未开放时展示引导而非转动转盘。
 * 顺带返回最近一次每日零点判定快照（后台/前端均可见「为什么开放/未开放」）。
 */
const openState = async ctx => {
  const state = openControl.currentState();
  let snapshot = null;
  try {
    snapshot = await openControl.lastSnapshot();
  } catch (_e) {
    /* 快照读取失败不影响主响应 */
  }
  success(ctx, {
    open: state.open,
    mode: state.mode,
    manualState: state.manualState,
    isFixedOpenDay: state.isFixedOpenDay,
    dayName: state.dayName,
    reason: state.reason,
    reasonText: state.reasonText,
    judgedAt: state.judgedAt,
    lastDailyJudge: snapshot
  });
};

/* ---------------- 后台：概览 / 列表 ---------------- */

const summary = async ctx => {
  success(ctx, await service.summary());
};

const accounts = async ctx => {
  const { page, pageSize, status, keyword, orderNo } = ctx.query;
  const r = await service.listAccounts({ page, pageSize, status, keyword, orderNo });
  pagedSuccess(ctx, r.rows, r.total, r.page, r.pageSize);
};

const accountDetail = async ctx => {
  success(ctx, await service.accountDetail(ctx.params.id));
};

/* ---------------- 后台：操作 ---------------- */

const settle = async ctx => {
  const { force, reason } = ctx.request.body || {};
  const r = await service.settle(ctx.params.id, {
    force: force !== false,
    operator: ctx.state.user?.realName || ctx.state.user?.sub || 'admin',
    reason: reason || '后台人工结算'
  });
  await audit({
    ctx,
    module: 'lottery',
    action: 'LOTTERY_SETTLE',
    targetId: ctx.params.id,
    detail: { amount: r.amount, already: r.already, force: force !== false }
  });
  success(ctx, { already: r.already, amount: r.amount, payoutStatus: r.payout && r.payout.status });
};

const voidAccount = async ctx => {
  const { reason } = ctx.request.body || {};
  if (!reason || !String(reason).trim()) {
    throw new BusinessError('VALIDATION_ERROR', '作废必须填写原因');
  }
  const r = await service.voidAccount(ctx.params.id, {
    operator: ctx.state.user?.realName || ctx.state.user?.sub || 'admin',
    reason: String(reason).trim()
  });
  await audit({
    ctx,
    module: 'lottery',
    action: 'LOTTERY_VOID',
    targetId: ctx.params.id,
    detail: { reason, already: r.already }
  });
  success(ctx, { already: r.already });
};

const markPaid = async ctx => {
  const { payRef, note } = ctx.request.body || {};
  const r = await service.markPayoutPaid(ctx.params.id, {
    operator: ctx.state.user?.realName || ctx.state.user?.sub || 'admin',
    payRef,
    note
  });
  await audit({ ctx, module: 'lottery', action: 'LOTTERY_PAYOUT_PAID', targetId: ctx.params.id, detail: { payRef } });
  success(ctx, r);
};

const retryPayout = async ctx => {
  const { note } = ctx.request.body || {};
  const r = await service.retryPayout(ctx.params.id, {
    operator: ctx.state.user?.realName || ctx.state.user?.sub || 'admin',
    note
  });
  await audit({ ctx, module: 'lottery', action: 'LOTTERY_PAYOUT_RETRY', targetId: ctx.params.id, detail: { note } });
  success(ctx, r);
};

/* ---------------- 后台：配置 ---------------- */

const getConfig = async ctx => {
  const active = await config.getActiveConfig(true);
  const history = await config.listConfigs(10);
  success(ctx, { active, history });
};

const putConfig = async ctx => {
  const body = ctx.request.body || {};
  const operator = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
  const r = await config.updateConfig(body, operator);
  await audit({
    ctx,
    module: 'lottery',
    action: 'LOTTERY_CONFIG_UPDATE',
    detail: { fromVersion: r.before.version, toVersion: r.after.version, patch: body }
  });
  success(ctx, r.after);
};

/* ---------------- 后台：对账 / 校验 / 任务状态 ---------------- */

const reconcile = async ctx => {
  const { full } = ctx.request.body || {};
  const stat = await service.reconcile({
    operator: ctx.state.user?.realName || ctx.state.user?.sub || 'admin',
    full: !!full
  });
  await audit({ ctx, module: 'lottery', action: 'LOTTERY_RECONCILE', detail: stat });
  success(ctx, stat);
};

const integrity = async ctx => {
  const { accountId, fix } = ctx.query;
  success(ctx, await service.verifyIntegrity({ accountId: accountId || null, fix: String(fix) === '1' }));
};

/**
 * 抽奖流程终态对账：扫描长期停留 spinning 的流程并按账户/派息事实修正终态。
 * dryRun=true 只体检不落库（用于上线前预演）。
 */
const reconcileAttempts = async ctx => {
  const body = ctx.request.body || {};
  const olderThanMs = Math.max(1000, Number(body.olderThanMs) || 60000);
  const limit = Math.min(1000, Math.max(1, Number(body.limit) || 200));
  const dryRun = body.dryRun === true || String(body.dryRun) === 'true';
  const stat = await attemptReconciler.sweepStaleAttempts({
    prisma,
    olderThanMs,
    limit,
    dryRun,
    operator: ctx.state.user?.realName || ctx.state.user?.sub || 'admin'
  });
  // L3 只读巡检：把"账户已开奖但流程仍在跑"的明细一并返回，后台可直接展示、人工核对。
  // 注意变量名不能用 audit —— 该作用域已绑定审计写入函数（下方 await audit({...})）。
  const consistency = await attemptReconciler.auditAttemptConsistency({ prisma, limit: 500 });
  await audit({ ctx, module: 'lottery', action: 'LOTTERY_ATTEMPT_RECONCILE', detail: stat });
  success(ctx, { ...stat, consistency });
};

/* ---------------- 后台：抽奖开放控制（手动开关 / 手动开放） ---------------- */

/** 把前端传来的开关值规整为布尔（避免 "false" 字符串被当成真） */
function toBool(v) {
  if (v === true || v === false) return v;
  const s = String(v).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
  throw new BusinessError('VALIDATION_ERROR', '开关值必须是 true/false');
}

/** 读取当前开放控制配置 + 判定结果（后台展示用） */
const openControlGet = async ctx => {
  const runtimeConfig = require('../services/runtime-config');
  const state = openControl.currentState({ forceRefresh: true });
  let snapshot = null;
  try {
    snapshot = await openControl.lastSnapshot();
  } catch (_e) {
    /* 快照读取失败不影响主响应 */
  }
  success(ctx, {
    manualControlEnabled: runtimeConfig.getBool('LOTTERY_MANUAL_CONTROL_ENABLED'),
    manualOpen: runtimeConfig.getBool('LOTTERY_MANUAL_OPEN'),
    state: {
      open: state.open,
      mode: state.mode,
      manualState: state.manualState,
      isFixedOpenDay: state.isFixedOpenDay,
      dayName: state.dayName,
      reason: state.reason,
      reasonText: state.reasonText,
      judgeDate: state.judgeDate,
      judgedAt: state.judgedAt
    },
    lastDailyJudge: snapshot
  });
};

/**
 * 修改开放控制开关：写注册表两个键 → 立即失效判定缓存 → 重新判定并落快照。
 * 不走 10 秒 TTL 缓存，否则"改了配置但前台仍显示旧状态"会被当成没生效。
 */
const openControlSet = async ctx => {
  const body = ctx.request.body || {};
  const runtimeConfig = require('../services/runtime-config');
  const items = [];
  if (body.manualControlEnabled !== undefined && body.manualControlEnabled !== null) {
    items.push({ key: 'LOTTERY_MANUAL_CONTROL_ENABLED', value: toBool(body.manualControlEnabled) });
  }
  if (body.manualOpen !== undefined && body.manualOpen !== null) {
    items.push({ key: 'LOTTERY_MANUAL_OPEN', value: toBool(body.manualOpen) });
  }
  if (!items.length) {
    throw new BusinessError('VALIDATION_ERROR', '未指定要修改的开关');
  }
  const operator = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
  const before = {
    manualControlEnabled: runtimeConfig.getBool('LOTTERY_MANUAL_CONTROL_ENABLED'),
    manualOpen: runtimeConfig.getBool('LOTTERY_MANUAL_OPEN')
  };
  const changes = await runtimeConfig.saveBatch(items, operator);
  // 强制重新判定（不走缓存），并把新状态写回快照
  const state = openControl.currentState({ forceRefresh: true });
  await openControl.persistSnapshot(state);
  const after = {
    manualControlEnabled: runtimeConfig.getBool('LOTTERY_MANUAL_CONTROL_ENABLED'),
    manualOpen: runtimeConfig.getBool('LOTTERY_MANUAL_OPEN')
  };
  await audit({
    ctx,
    module: 'lottery',
    action: 'LOTTERY_OPEN_CONTROL',
    detail: { before, after, changes, open: state.open, mode: state.mode, reason: state.reason }
  });
  success(ctx, {
    manualControlEnabled: after.manualControlEnabled,
    manualOpen: after.manualOpen,
    state: {
      open: state.open,
      mode: state.mode,
      manualState: state.manualState,
      reason: state.reason,
      reasonText: state.reasonText,
      judgeDate: state.judgeDate,
      judgedAt: state.judgedAt
    },
    changes
  });
};

const workerStatus = async ctx => {
  // 必须真正触发一次结算扫描：之前写成 getLastStat() || tick()，|| 短路会让手动触发永远不执行，
  // 只回显上一次结果（后台“立即执行”看似成功实则没跑）。
  const run = await worker.tick('manual');
  if (run && run.skipped) {
    success(ctx, { last: worker.getLastStat(), skipped: run.skipped });
    return;
  }
  success(ctx, { last: run });
};

module.exports = {
  rule,
  check,
  suggest,
  startDraw,
  completeDraw,
  draw,
  drawAttempts,
  openState,
  summary,
  accounts,
  accountDetail,
  settle,
  voidAccount,
  markPaid,
  retryPayout,
  getConfig,
  putConfig,
  reconcile,
  reconcileAttempts,
  openControlGet,
  openControlSet,
  integrity,
  workerStatus
};
