'use strict';

/**
 * services/lottery/draw-flow.js —— 抽奖转盘两阶段流程控制
 *
 * 1) start：点击起转时创建 spinning attempt，占用单号/用户流程锁，预留展示档位；
 * 2) complete：完整动画结束后提交，重新校验登录、单号、周期资格，才允许落奖/触发财务。
 *
 * 未登录访客、本期已参与用户仍会完成转盘并留下完整日志，但 financeTriggered=false。
 */

const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../../utils/prisma');
const { idByCtx, nowMs } = require('../../config');
const { BusinessError } = require('../../middleware/error-handler');
const config = require('./config');
const eligibility = require('./eligibility');
const service = require('./service');
const attemptReconciler = require('./attempt-reconciler');

const FLOW_TTL_MS = 10 * 60 * 1000;
// 与前端完整动画时长对齐；服务端拒绝动画未结束就提交完成，堵住绕过前端直接调用接口的路径。
const FLOW_MIN_DURATION_MS = 3200;
const FLOW_SECRET =
  process.env.LOTTERY_FLOW_SECRET || process.env.JWT_ACCESS_SECRET || 'qaxqjt-lottery-draw-flow-secret';

const digits = s => String(s == null ? '' : s).replace(/\D/g, '');

function currentPeriodKey(date = new Date()) {
  const cn = new Date(date.getTime() + 8 * 3600 * 1000);
  return `${cn.getUTCFullYear()}-${String(cn.getUTCMonth() + 1).padStart(2, '0')}`;
}

function tokenFor(attemptId, requestId) {
  return crypto.createHmac('sha256', FLOW_SECRET).update(`${attemptId}:${requestId}`).digest('base64url');
}

const hashToken = token =>
  crypto
    .createHash('sha256')
    .update(String(token || ''))
    .digest('hex');

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function parseJson(value, fallback = null) {
  if (!value) {
    return fallback;
  }
  try {
    return JSON.parse(value);
  } catch (_e) {
    return fallback;
  }
}

function identityOf(user) {
  if (user && user.sub) {
    return { userId: String(user.sub), userType: String(user.role || 'user') };
  }
  return { userId: null, userType: 'anonymous' };
}

function publicAttempt(row, spinToken = null) {
  return {
    attemptId: row.id,
    requestId: row.requestId,
    periodKey: row.periodKey,
    orderNo: row.orderNo,
    userId: row.userId,
    userType: row.userType,
    status: row.status,
    financeEligible: !!row.financeEligible,
    financeTriggered: !!row.financeTriggered,
    reservedTier: parseJson(row.reservedTierJson),
    result: parseJson(row.resultJson),
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    expiredAt: row.expiredAt,
    ...(spinToken ? { spinToken } : {})
  };
}

async function writeLog({ accountId = null, orderId = null, event, level = 'info', payload = {}, operator = null }) {
  try {
    await prisma.lotteryEventLog.create({
      data: {
        id: idByCtx('lotevt', 12, nanoid),
        accountId,
        orderId,
        event,
        level,
        payloadJson: JSON.stringify(payload),
        operator,
        ts: BigInt(nowMs())
      }
    });
  } catch (e) {
    try {
      require('../../utils/logger').warn({ err: e.message, event }, '[lottery] 抽奖流程日志写入失败');
    } catch (_e) {}
  }
}

function validateInput({ orderNo, phone, requestId }) {
  const no = String(orderNo || '').trim();
  const phoneDigits = digits(phone);
  const rid = String(requestId || '').trim();
  if (!no) {
    throw new BusinessError('VALIDATION_ERROR', '请填写预约单号');
  }
  if (!phoneDigits) {
    throw new BusinessError('VALIDATION_ERROR', '请填写签约手机号');
  }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(rid)) {
    throw new BusinessError('VALIDATION_ERROR', '抽奖请求号无效，请刷新页面后重试');
  }
  return { no, phone: phoneDigits, requestId: rid };
}

async function loadOrderContext(no, phone, cfg) {
  const order = await prisma.order.findUnique({ where: { orderNo: no } });
  if (!order) {
    throw new BusinessError('NOT_FOUND', '未找到该预约单号，请核对后重试');
  }
  if (digits(order.phone) !== digits(phone)) {
    throw new BusinessError('FORBIDDEN', '手机号与该预约单不匹配');
  }

  let account = await prisma.lotteryAccount.findUnique({ where: { orderId: order.id } });
  if (!account) {
    await service.activate(order.id, { operator: 'public-draw-flow', config: cfg, silent: true });
    account = await prisma.lotteryAccount.findUnique({ where: { orderId: order.id } });
  }
  return { order, account };
}

/**
 * 财务触发资格：必须已登录 + 单号/手机号有效 + 订单资格有效 + 当前周期未参与。
 * 任一不满足都只返回原因，不抛错；调用方仍完成转盘并记录日志。
 */
async function assessFinance({ no, phone, user, periodKey, excludeAttemptId = null }) {
  const { userId } = identityOf(user);
  if (!userId) {
    return { eligible: false, reason: 'LOGIN_REQUIRED', message: '当前未登录，本次仅完成转盘体验，不触发奖金或财务' };
  }

  const cfg = await config.getActiveConfig();
  const { order, account } = await loadOrderContext(no, phone, cfg);
  if (!account) {
    const snapshot = await eligibility.loadOrder(prisma, order.id);
    const evaluated = eligibility.evaluate(snapshot, cfg);
    return {
      eligible: false,
      reason: 'NOT_ELIGIBLE',
      message: `暂不满足抽奖条件：${eligibility.rejectText(evaluated) || '资格未通过'}`,
      orderId: order.id,
      accountId: null
    };
  }
  if (account.status === 'void') {
    return {
      eligible: false,
      reason: 'ORDER_VOID',
      message: '该订单奖金权益已作废',
      orderId: order.id,
      accountId: account.id
    };
  }
  if (account.status !== 'eligible' || account.poolAmount != null) {
    return {
      eligible: false,
      reason: 'ALREADY_DRAWN',
      message: '该订单已于此前完成抽奖，本次不重复触发财务',
      orderId: order.id,
      accountId: account.id
    };
  }

  const snapshot = await eligibility.loadOrder(prisma, order.id);
  const evaluated = eligibility.evaluate(snapshot, cfg);
  if (!evaluated.pass) {
    return {
      eligible: false,
      reason: 'NOT_ELIGIBLE',
      message: `暂不满足抽奖条件：${eligibility.rejectText(evaluated) || '资格未通过'}`,
      orderId: order.id,
      accountId: account.id
    };
  }

  const completed = await prisma.lotteryDrawAttempt.findFirst({
    where: {
      periodKey,
      orderNo: no,
      status: 'completed',
      ...(excludeAttemptId ? { id: { not: excludeAttemptId } } : {})
    }
  });
  if (completed) {
    return {
      eligible: false,
      reason: 'PERIOD_ALREADY_PARTICIPATED',
      message: '该单号在本周期内已完成过抽奖，本次不触发财务',
      orderId: order.id,
      accountId: account.id
    };
  }

  const financeUserPeriodKey = `${periodKey}:${userId}`;
  const userDone = await prisma.lotteryDrawAttempt.findUnique({ where: { financeUserPeriodKey } });
  if (userDone) {
    return {
      eligible: false,
      reason: 'USER_PERIOD_ALREADY_DRAWN',
      message: '当前用户在本周期内已完成过抽奖，本次不触发财务',
      orderId: order.id,
      accountId: account.id
    };
  }

  return { eligible: true, reason: null, message: '已获得本周期抽奖资格', orderId: order.id, accountId: account.id };
}

async function expireStale({ no, userId }) {
  const cutoff = new Date(Date.now() - FLOW_TTL_MS);
  const or = [{ orderNo: no }];
  if (userId) {
    or.push({ userId });
  }
  await prisma.lotteryDrawAttempt.updateMany({
    where: { status: 'spinning', startedAt: { lt: cutoff }, OR: or },
    data: {
      status: 'expired',
      expiredAt: new Date(),
      activeOrderKey: null,
      activeUserKey: null,
      errorCode: 'DRAW_EXPIRED',
      errorMessage: '抽奖流程超时，未提交开奖',
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
}

function reservedTierOf(cfg) {
  return cfg.drawMode === 'fixed' ? { rate: cfg.defaultRate, label: '固定比例' } : service.sampleTier(cfg.tiers);
}

async function start({ orderNo, phone, requestId, user, ip, ua, fingerprint }) {
  const { no, phone: phoneDigits, requestId: rid } = validateInput({ orderNo, phone, requestId });
  const identity = identityOf(user);
  const periodKey = currentPeriodKey();
  const cfg = await config.getActiveConfig();

  const existing = await prisma.lotteryDrawAttempt.findUnique({ where: { requestId: rid } });
  if (existing && existing.orderNo !== no) {
    throw new BusinessError('IDEMPOTENCY_CONFLICT', '该抽奖请求号已用于其它单号，请勿重放');
  }
  if (existing && (existing.userId || null) !== identity.userId) {
    throw new BusinessError('FORBIDDEN', '该抽奖请求号与当前登录身份不匹配，请勿重放');
  }
  if (existing && existing.status === 'completed') {
    return { ...publicAttempt(existing), replayed: true };
  }
  if (existing && existing.status === 'spinning' && Date.now() - new Date(existing.startedAt).getTime() < FLOW_TTL_MS) {
    return {
      ...publicAttempt(existing, tokenFor(existing.id, existing.requestId)),
      replayed: true
    };
  }

  await expireStale({ no, userId: identity.userId });

  let assessment;
  let context = { order: null, account: null };
  try {
    context = await loadOrderContext(no, phoneDigits, cfg);
    assessment = await assessFinance({ no, phone: phoneDigits, user, periodKey });
  } catch (e) {
    const now = new Date();
    const token = tokenFor(`failed-${rid}`, rid);
    await prisma.lotteryDrawAttempt.upsert({
      where: { requestId: rid },
      create: {
        id: idByCtx('lotatt', 14, nanoid),
        requestId: rid,
        periodKey,
        orderNo: no,
        userId: identity.userId,
        userType: identity.userType,
        status: 'failed',
        financeEligible: false,
        financeTriggered: false,
        spinTokenHash: hashToken(token),
        errorCode: e.key || 'DRAW_START_FAILED',
        errorMessage: String(e.message || '抽奖初始化失败').slice(0, 500),
        startedAt: now,
        completedAt: now,
        clientIp: ip || null,
        userAgent: ua ? String(ua).slice(0, 300) : null,
        fingerprint: fingerprint || null,
        ts: BigInt(nowMs())
      },
      update: {
        status: 'failed',
        financeEligible: false,
        financeTriggered: false,
        activeOrderKey: null,
        activeUserKey: null,
        financeUserPeriodKey: null,
        spinTokenHash: hashToken(token),
        errorCode: e.key || 'DRAW_START_FAILED',
        errorMessage: String(e.message || '抽奖初始化失败').slice(0, 500),
        startedAt: now,
        completedAt: now,
        expiredAt: null,
        resultJson: null,
        updatedAt: now,
        ts: BigInt(nowMs())
      }
    });
    await writeLog({
      accountId: context.account && context.account.id,
      orderId: context.order && context.order.id,
      event: 'draw_start_failed',
      level: 'warn',
      payload: { userId: identity.userId, orderNo: no, periodKey, requestId: rid, errorCode: e.key, error: e.message },
      operator: identity.userId
    });
    throw e;
  }

  const activeOrderKey = `${periodKey}:${no}`;
  const activeUserKey = identity.userId ? `${periodKey}:${identity.userId}` : null;
  const activeOrder = await prisma.lotteryDrawAttempt.findUnique({ where: { activeOrderKey } });
  const activeUser = activeUserKey ? await prisma.lotteryDrawAttempt.findUnique({ where: { activeUserKey } }) : null;
  if (
    (activeOrder && activeOrder.id !== (existing && existing.id)) ||
    (activeUser && activeUser.id !== (existing && existing.id))
  ) {
    throw new BusinessError('DRAW_IN_PROGRESS', '该单号或当前用户已有进行中的抽奖，请等待完整动画结束后再试', {
      retryAfter: 2
    });
  }

  const reservedTier = reservedTierOf(cfg);
  const attemptId = (existing && existing.id) || idByCtx('lotatt', 14, nanoid);
  const spinToken = tokenFor(attemptId, rid);
  const now = new Date();
  const data = {
    requestId: rid,
    periodKey,
    orderNo: no,
    orderId: context.order.id,
    accountId: context.account && context.account.id,
    userId: identity.userId,
    userType: identity.userType,
    status: 'spinning',
    financeEligible: !!assessment.eligible,
    financeTriggered: false,
    activeOrderKey,
    activeUserKey,
    financeUserPeriodKey: null,
    spinTokenHash: hashToken(spinToken),
    reservedTierJson: JSON.stringify(reservedTier),
    resultJson: null,
    errorCode: assessment.eligible ? null : assessment.reason,
    errorMessage: assessment.eligible ? null : assessment.message,
    startedAt: now,
    completedAt: null,
    expiredAt: null,
    clientIp: ip || null,
    userAgent: ua ? String(ua).slice(0, 300) : null,
    fingerprint: fingerprint || null,
    updatedAt: now,
    ts: BigInt(nowMs())
  };

  let attempt;
  try {
    attempt = existing
      ? await prisma.lotteryDrawAttempt.update({ where: { id: existing.id }, data })
      : await prisma.lotteryDrawAttempt.create({ data: { id: attemptId, ...data } });
  } catch (e) {
    if (e && e.code === 'P2002') {
      throw new BusinessError('DRAW_IN_PROGRESS', '该单号或当前用户已有进行中的抽奖，请勿重复提交');
    }
    throw e;
  }

  await writeLog({
    accountId: attempt.accountId,
    orderId: attempt.orderId,
    event: 'draw_started',
    payload: {
      userId: identity.userId,
      userType: identity.userType,
      orderNo: no,
      periodKey,
      requestId: rid,
      attemptId: attempt.id,
      status: 'spinning',
      financeEligible: attempt.financeEligible,
      financeTriggered: false,
      reason: assessment.reason
    },
    operator: identity.userId
  });

  return { ...publicAttempt(attempt, spinToken), replayed: false };
}

async function markNoFinance(attempt, result, identity) {
  const now = new Date();
  const updated = await prisma.lotteryDrawAttempt.update({
    where: { id: attempt.id },
    data: {
      status: 'completed',
      financeTriggered: false,
      activeOrderKey: null,
      activeUserKey: null,
      financeUserPeriodKey: null,
      resultJson: JSON.stringify(result),
      errorCode: result.reason || null,
      errorMessage: result.message || null,
      completedAt: now,
      updatedAt: now,
      ts: BigInt(nowMs())
    }
  });
  await writeLog({
    accountId: updated.accountId,
    orderId: updated.orderId,
    event: 'draw_completed',
    level: result.reason === 'LOGIN_REQUIRED' ? 'info' : 'warn',
    payload: {
      userId: identity.userId,
      userType: identity.userType,
      orderNo: updated.orderNo,
      periodKey: updated.periodKey,
      requestId: updated.requestId,
      attemptId: updated.id,
      status: 'completed',
      financeEligible: updated.financeEligible,
      financeTriggered: false,
      reason: result.reason || null
    },
    operator: identity.userId
  });
  return result;
}

async function complete({ attemptId, requestId, spinToken, user, ip, ua, fingerprint }) {
  const id = String(attemptId || '').trim();
  const rid = String(requestId || '').trim();
  const token = String(spinToken || '').trim();
  if (!id || !rid || !token) {
    throw new BusinessError('VALIDATION_ERROR', '抽奖流程参数不完整');
  }

  const attempt = await prisma.lotteryDrawAttempt.findUnique({ where: { id } });
  if (!attempt) {
    throw new BusinessError('NOT_FOUND', '抽奖流程不存在，请重新开始');
  }
  if (attempt.requestId !== rid || !safeEqual(attempt.spinTokenHash, hashToken(token))) {
    throw new BusinessError('FORBIDDEN', '抽奖流程校验失败，请勿重放请求');
  }

  const identity = identityOf(user);
  if ((attempt.userId || null) !== identity.userId) {
    throw new BusinessError('FORBIDDEN', '登录身份与抽奖发起时不一致，请重新开始');
  }
  if (attempt.status === 'completed') {
    return (
      parseJson(attempt.resultJson) || {
        attemptId: attempt.id,
        requestId: attempt.requestId,
        periodKey: attempt.periodKey,
        orderNo: attempt.orderNo,
        status: 'completed',
        financeTriggered: !!attempt.financeTriggered,
        alreadyDrawn: true
      }
    );
  }
  if (attempt.status !== 'spinning') {
    throw new BusinessError('CONFLICT', '该抽奖流程已结束或失效，请勿重复提交');
  }
  const elapsed = Date.now() - new Date(attempt.startedAt).getTime();
  if (elapsed < FLOW_MIN_DURATION_MS) {
    throw new BusinessError('DRAW_NOT_FINISHED', '抽奖动画尚未完成，请等待转盘停止后再提交', {
      retryAfterMs: FLOW_MIN_DURATION_MS - elapsed
    });
  }
  if (elapsed > FLOW_TTL_MS) {
    const now = new Date();
    await prisma.lotteryDrawAttempt.update({
      where: { id },
      data: {
        status: 'expired',
        expiredAt: now,
        activeOrderKey: null,
        activeUserKey: null,
        errorCode: 'DRAW_EXPIRED',
        errorMessage: '抽奖流程超时，未提交开奖',
        updatedAt: now,
        ts: BigInt(nowMs())
      }
    });
    throw new BusinessError('DRAW_EXPIRED', '抽奖流程已超时，请重新点击转盘');
  }

  let assessment;
  try {
    assessment = await assessFinance({
      no: attempt.orderNo,
      phone: digits(
        attempt.accountId ? (await prisma.lotteryAccount.findUnique({ where: { id: attempt.accountId } })).phone : null
      ),
      user,
      periodKey: attempt.periodKey,
      excludeAttemptId: attempt.id
    });
  } catch (e) {
    const now = new Date();
    await prisma.lotteryDrawAttempt.update({
      where: { id },
      data: {
        status: 'failed',
        activeOrderKey: null,
        activeUserKey: null,
        errorCode: e.key || 'DRAW_COMPLETE_FAILED',
        errorMessage: String(e.message || '抽奖提交失败').slice(0, 500),
        completedAt: now,
        updatedAt: now,
        ts: BigInt(nowMs())
      }
    });
    throw e;
  }

  const reservedTier = parseJson(attempt.reservedTierJson);
  if (!assessment.eligible) {
    return markNoFinance(
      attempt,
      {
        attemptId: attempt.id,
        requestId: attempt.requestId,
        periodKey: attempt.periodKey,
        orderNo: attempt.orderNo,
        status: 'completed',
        financeTriggered: false,
        alreadyDrawn: assessment.reason === 'ALREADY_DRAWN',
        tierLabel: reservedTier ? reservedTier.label : '体验开奖',
        reason: assessment.reason,
        message: assessment.message,
        completedAt: new Date().toISOString()
      },
      identity
    );
  }

  try {
    const result = await service.draw({
      orderNo: attempt.orderNo,
      phone: digits((await prisma.lotteryAccount.findUnique({ where: { id: attempt.accountId } })).phone),
      ip,
      ua,
      fingerprint,
      reservedTier,
      attemptId: attempt.id,
      flowMeta: { periodKey: attempt.periodKey, userId: identity.userId }
    });
    const out = {
      ...result,
      attemptId: attempt.id,
      requestId: attempt.requestId,
      periodKey: attempt.periodKey,
      financeTriggered: result.alreadyDrawn ? false : true
    };
    // L1 兜底自愈：落奖成功后校验 attempt 终态。
    // 历史缺陷（2026-12-10 真机盯测）：service.draw 事务回调内曾出现一句提前 return，
    // 使其后的 attempt 回写成为不可达死代码，造成「钱已发、派息已落，但流程永远卡 spinning」。
    // 此处不信任上游一定写成功：终态缺失即按"钱已发"的事实幂等补写，保证流程与资金始终一致。
    await attemptReconciler.ensureTerminalAttempt({
      prisma,
      attemptId: attempt.id,
      expected: {
        status: 'completed',
        financeEligible: true,
        financeTriggered: true,
        resultJson: result,
        financeUserPeriodKey: attempt.userId ? `${attempt.periodKey}:${attempt.userId}` : null
      },
      operator: identity.userId,
      reason: 'complete_post_draw_guard'
    });
    if (result.alreadyDrawn) {
      return markNoFinance(
        attempt,
        { ...out, reason: 'ALREADY_DRAWN', message: '该订单已由其它流程完成抽奖，本次不重复触发财务' },
        identity
      );
    }
    await writeLog({
      accountId: attempt.accountId,
      orderId: attempt.orderId,
      event: 'draw_flow_completed',
      payload: {
        userId: identity.userId,
        userType: identity.userType,
        orderNo: attempt.orderNo,
        periodKey: attempt.periodKey,
        requestId: attempt.requestId,
        attemptId: attempt.id,
        status: 'completed',
        financeEligible: true,
        financeTriggered: true
      },
      operator: identity.userId
    });
    return out;
  } catch (e) {
    if (
      e &&
      e.code === 'P2002' &&
      /finance_user_period_key|idx_lotatt_fin_user_period/i.test(String(e.message || ''))
    ) {
      return markNoFinance(
        attempt,
        {
          attemptId: attempt.id,
          requestId: attempt.requestId,
          periodKey: attempt.periodKey,
          orderNo: attempt.orderNo,
          status: 'completed',
          financeTriggered: false,
          tierLabel: reservedTier ? reservedTier.label : '体验开奖',
          reason: 'USER_PERIOD_ALREADY_DRAWN',
          message: '当前用户在本周期内已完成过抽奖，本次不触发财务',
          completedAt: new Date().toISOString()
        },
        identity
      );
    }
    const now = new Date();
    await prisma.lotteryDrawAttempt.update({
      where: { id },
      data: {
        status: 'failed',
        activeOrderKey: null,
        activeUserKey: null,
        errorCode: e.key || 'DRAW_COMPLETE_FAILED',
        errorMessage: String(e.message || '抽奖提交失败').slice(0, 500),
        completedAt: now,
        updatedAt: now,
        ts: BigInt(nowMs())
      }
    });
    await writeLog({
      accountId: attempt.accountId,
      orderId: attempt.orderId,
      event: 'draw_complete_failed',
      level: 'error',
      payload: {
        userId: identity.userId,
        orderNo: attempt.orderNo,
        periodKey: attempt.periodKey,
        requestId: attempt.requestId,
        attemptId: attempt.id,
        status: 'failed',
        financeTriggered: false,
        errorCode: e.key,
        error: e.message
      },
      operator: identity.userId
    });
    throw e;
  }
}

async function listAttempts({ page = 1, pageSize = 20, orderNo, userId, status } = {}) {
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.min(200, Math.max(1, Number(pageSize) || 20));
  const where = {};
  if (orderNo) {
    where.orderNo = { contains: String(orderNo).trim() };
  }
  if (userId) {
    where.userId = String(userId).trim();
  }
  if (status && status !== 'all') {
    where.status = String(status).trim();
  }
  const [rows, total] = await Promise.all([
    prisma.lotteryDrawAttempt.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (p - 1) * ps, take: ps }),
    prisma.lotteryDrawAttempt.count({ where })
  ]);
  return { rows: rows.map(row => publicAttempt(row)), total, page: p, pageSize: ps };
}

module.exports = {
  start,
  complete,
  listAttempts,
  assessFinance,
  currentPeriodKey,
  tokenFor,
  hashToken,
  FLOW_TTL_MS,
  FLOW_MIN_DURATION_MS
};
