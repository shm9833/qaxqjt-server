'use strict';

/**
 * services/lottery/service.js —— 签约抽奖激励核心业务
 *
 * 生命周期：
 *   （签约）──► eligible ──抽奖──► drawn ──演出结束自动结算──► settled / settling
 *                  │                              │
 *                  └──── 订单取消/退款 ────────────┴──► void
 *
 * 三条不可让步的约束：
 *   1. 抽奖幂等：同一账户只能中奖一次（DB 唯一键 + 条件更新双重保护）
 *   2. 金额可复算：账户内固化 base/rate/pool/instant/final，任何时候都能重算比对
 *   3. 异常不静默：任何阻塞、失败、校验不符都写 lottery_event_logs，并置 pending_review
 */

const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../../utils/prisma');
const { idByCtx, nowMs } = require('../../config');
const { BusinessError } = require('../../middleware/error-handler');

const { getActiveConfig, normalize } = require('./config');
const { toNum, computePool, verifyAccount, pct } = require('./money');
const eligibility = require('./eligibility');
// attempt 终态对账与自愈：防止"钱已发但流程仍 spinning"的中间态（详见模块头注释）
const attemptReconciler = require('./attempt-reconciler');
const financePosting = require('./finance-posting');

// 风控（设备额度 / 行为特征 / 冲突检测）。配置不可用时降级为不拦截，保证抽奖主链路可用。
const riskConfig = require('../../security/risk-config');
const fpSvc = require('../risk/fingerprint');
const conflictSvc = require('../risk/conflict');

const PUBLIC_STATUS_TEXT = {
  eligible: '已获抽奖资格',
  drawn: '已抽奖（尾款待结算）',
  settling: '已结算，待财务打款',
  settled: '已全部结清',
  void: '已作废',
  pending_review: '待人工复核'
};

/* ------------------------------------------------------------------ */
/* 基础工具                                                             */
/* ------------------------------------------------------------------ */

const digits = s => String(s == null ? '' : s).replace(/\D/g, '');

const maskName = name => {
  const s = String(name || '');
  if (s.length <= 1) {
    return s || '签约人';
  }
  if (s.length === 2) {
    return s[0] + '*';
  }
  return s[0] + '*'.repeat(Math.max(1, s.length - 2)) + s[s.length - 1];
};

const maskPhone = phone => {
  const d = digits(phone);
  if (d.length < 7) {
    return d ? '***' : '';
  }
  return d.slice(0, 3) + '****' + d.slice(-4);
};

async function log(tx, { accountId = null, orderId = null, event, level = 'info', payload = null, operator = null }) {
  try {
    await tx.lotteryEventLog.create({
      data: {
        id: idByCtx('lotevt', 12, nanoid),
        accountId,
        orderId,
        event,
        level,
        payloadJson: payload ? JSON.stringify(payload) : null,
        operator,
        ts: BigInt(nowMs())
      }
    });
  } catch (e) {
    // 日志失败绝不能影响主流程，但要留痕
    try {
      require('../../utils/logger').warn({ err: e.message, event }, '[lottery] 事件日志写入失败');
    } catch (_) {}
  }
}

const isUniqueError = e => e && (e.code === 'P2002' || /unique constraint/i.test(String(e.message)));

const num = toNum;

/* ------------------------------------------------------------------ */
/* 1. 签约即开通抽奖资格                                                 */
/* ------------------------------------------------------------------ */

/**
 * 对单笔订单尝试开通（幂等）。返回 { created, account, result }
 */
async function activate(orderId, { operator = 'system', config = null, silent = false } = {}) {
  const cfg = config || (await getActiveConfig());
  const order = await eligibility.loadOrder(prisma, orderId);
  if (!order) {
    if (!silent) {
      throw new BusinessError('NOT_FOUND', '订单不存在');
    }
    return { created: false, reason: 'ORDER_NOT_FOUND' };
  }

  const result = eligibility.evaluate(order, cfg);

  if (!result.pass) {
    // 只对「庙会」单记录未通过原因，避免把无关订单刷进日志
    if (result.packageType && String(result.packageType).indexOf(cfg.packageMatch || '庙会') >= 0) {
      await log(prisma, {
        orderId,
        event: 'eligibility_rejected',
        level: 'info',
        payload: { orderNo: order.orderNo, reasons: result.checks.filter(c => !c.pass) },
        operator
      });
    }
    return { created: false, reason: 'NOT_ELIGIBLE', result };
  }

  const existing = await prisma.lotteryAccount.findUnique({ where: { orderId } });
  if (existing) {
    // 合同/档期变更后刷新快照（已抽奖的不动金额）
    if (existing.status === 'eligible') {
      const fresh = await refreshSnapshot(existing, order, cfg, result);
      return { created: false, account: fresh, result };
    }
    return { created: false, account: existing, result };
  }

  const estimated = computePool(result.baseAmount, cfg.defaultRate, cfg.instantShare, cfg.maxAmountCap);
  const settleDueAt = computeSettleDueAt(order, result, cfg);

  try {
    const account = await prisma.lotteryAccount.create({
      data: {
        id: idByCtx('lotacct', 12, nanoid),
        orderId,
        orderNo: order.orderNo,
        customerId: order.customerId,
        customerName: order.customerName,
        phone: order.phone || (order.appointment && order.appointment.phone) || null,
        status: 'eligible',
        eligibilityJson: JSON.stringify({
          evaluatedAt: new Date().toISOString(),
          configId: cfg.id,
          checks: result.checks,
          days: result.days,
          shows: result.shows,
          baseAmount: result.baseAmount,
          packageType: result.packageType
        }),
        packageType: result.packageType,
        performanceDays: result.days,
        performanceCount: result.shows,
        baseAmount: result.baseAmount,
        configId: cfg.id,
        estimatedPool: estimated.poolAmount,
        performanceStartDate: result.performanceStartDate ? new Date(result.performanceStartDate) : null,
        performanceEndDate: result.performanceEndDate ? new Date(result.performanceEndDate) : null,
        settleDueAt,
        createdBy: operator,
        ts: BigInt(nowMs())
      }
    });

    await log(prisma, {
      accountId: account.id,
      orderId,
      event: 'activated',
      payload: {
        orderNo: order.orderNo,
        days: result.days,
        shows: result.shows,
        baseAmount: result.baseAmount,
        estimatedPool: estimated.poolAmount,
        configId: cfg.id,
        configVersion: cfg.version
      },
      operator
    });

    return { created: true, account, result };
  } catch (e) {
    if (isUniqueError(e)) {
      const again = await prisma.lotteryAccount.findUnique({ where: { orderId } });
      return { created: false, account: again, result };
    }
    throw e;
  }
}

function computeSettleDueAt(order, result, cfg) {
  const end = result.performanceEndDate || order.performanceEndDate;
  if (!end) {
    return null;
  }
  return new Date(new Date(end).getTime() + (Number(cfg.settleGraceHours) || 0) * 3600 * 1000);
}

async function refreshSnapshot(account, order, cfg, result) {
  const estimated = computePool(result.baseAmount, cfg.defaultRate, cfg.instantShare, cfg.maxAmountCap);
  return prisma.lotteryAccount.update({
    where: { id: account.id },
    data: {
      baseAmount: result.baseAmount,
      estimatedPool: estimated.poolAmount,
      performanceDays: result.days,
      performanceCount: result.shows,
      performanceStartDate: result.performanceStartDate ? new Date(result.performanceStartDate) : null,
      performanceEndDate: result.performanceEndDate ? new Date(result.performanceEndDate) : null,
      settleDueAt: computeSettleDueAt(order, result, cfg),
      eligibilityJson: JSON.stringify({
        evaluatedAt: new Date().toISOString(),
        configId: cfg.id,
        checks: result.checks,
        days: result.days,
        shows: result.shows,
        baseAmount: result.baseAmount,
        packageType: result.packageType
      }),
      ts: BigInt(nowMs())
    }
  });
}

/* ------------------------------------------------------------------ */
/* 2. 查询资格（前台，不抽奖）                                           */
/* ------------------------------------------------------------------ */

async function lookup({ orderNo, phone }) {
  const cfg = await getActiveConfig();
  const no = String(orderNo || '').trim();
  if (!no) {
    throw new BusinessError('VALIDATION_ERROR', '请填写预约单号');
  }
  if (!digits(phone)) {
    throw new BusinessError('VALIDATION_ERROR', '请填写签约手机号');
  }

  const order = await prisma.order.findUnique({ where: { orderNo: no } });
  if (!order) {
    throw new BusinessError('NOT_FOUND', '未找到该预约单号，请核对后重试');
  }

  const orderPhone = digits(order.phone || '');
  const inputPhone = digits(phone);
  if (!orderPhone || (orderPhone !== inputPhone && !orderPhone.endsWith(inputPhone.slice(-11)))) {
    throw new BusinessError('FORBIDDEN', '手机号与该预约单不匹配');
  }

  let account = await prisma.lotteryAccount.findUnique({ where: { orderId: order.id } });
  let evaluated = null;

  if (!account) {
    const r = await activate(order.id, { operator: 'public-lookup', config: cfg, silent: true });
    account = r.account || null;
    evaluated = r.result || null;
  }

  if (!account) {
    const snapshot = await eligibility.loadOrder(prisma, order.id);
    const result = evaluated || eligibility.evaluate(snapshot, cfg);
    return {
      eligible: false,
      orderNo: no,
      customerName: maskName(order.customerName),
      phoneMasked: maskPhone(order.phone),
      reasons: result.checks.filter(c => !c.pass).map(c => ({ label: c.label, detail: c.detail })),
      rule: publicRule(cfg)
    };
  }

  if (account.status === 'void') {
    return {
      eligible: false,
      orderNo: no,
      customerName: maskName(account.customerName),
      phoneMasked: maskPhone(account.phone),
      reasons: [{ label: '订单已取消/退款', detail: account.voidReason || '奖金权益已终止' }],
      rule: publicRule(cfg)
    };
  }

  const [payouts, drawRow] = await Promise.all([
    prisma.lotteryPayout.findMany({
      where: { accountId: account.id },
      orderBy: { createdAt: 'asc' }
    }),
    prisma.lotteryDraw.findUnique({ where: { accountId: account.id } })
  ]);
  return {
    eligible: true,
    drawn: account.status !== 'eligible',
    orderNo: account.orderNo,
    tierLabel: drawRow ? drawRow.tierLabel : null,
    customerName: maskName(account.customerName),
    phoneMasked: maskPhone(account.phone),
    packageType: account.packageType,
    days: account.performanceDays,
    shows: account.performanceCount,
    baseAmount: num(account.baseAmount),
    estimatedPool: num(account.estimatedPool),
    status: account.status,
    statusText: PUBLIC_STATUS_TEXT[account.status] || account.status,
    detail: publicDetail(account, payouts),
    rule: publicRule(cfg)
  };
}

/**
 * 签约单模糊查询（前台，手机号二次因子）
 *
 * 用途：用户在「签约抽奖确认单」弹窗里输入名称/标题关键字，快速找到自己的签约单号。
 * 安全边界：
 *   1. 必须提供签约手机号，且只返回与该手机号匹配的订单 —— 未持手机号者查不到任何数据；
 *   2. 客户名称一律脱敏（maskName），不返回金额、地址等敏感字段；
 *   3. 单次最多 8 条，供输入框下拉候选使用，不做翻页，避免被当成批量导出接口。
 */
async function suggestOrders({ phone, keyword }) {
  const p = digits(phone);
  if (p.length < 7) {
    throw new BusinessError('VALIDATION_ERROR', '请先填写签约手机号，再使用名称模糊查询');
  }
  const kw = String(keyword || '').trim();
  if (!kw) {
    return { items: [], keyword: '' };
  }
  if (kw.length > 30) {
    throw new BusinessError('VALIDATION_ERROR', '查询关键字过长，请控制在 30 字以内');
  }

  const last11 = p.slice(-11);
  const rows = await prisma.order.findMany({
    where: {
      AND: [
        { phone: { contains: last11 } },
        {
          OR: [
            { customerName: { contains: kw } },
            { organization: { contains: kw } },
            { templeName: { contains: kw } },
            { villageName: { contains: kw } },
            { orderNo: { contains: kw } }
          ]
        }
      ]
    },
    orderBy: [{ orderDate: 'desc' }],
    take: 24,
    select: {
      orderNo: true,
      customerName: true,
      organization: true,
      templeName: true,
      villageName: true,
      phone: true,
      orderDate: true,
      status: true
    }
  });

  // Prisma 的 contains 只做子串匹配，这里再用归一化手机号复核，避免历史脏数据（带分隔符）误命中他人订单
  const items = rows
    .filter(r => digits(r.phone).endsWith(last11))
    .slice(0, 8)
    .map(r => ({
      orderNo: r.orderNo,
      title: r.templeName || r.organization || r.customerName || '签约订单',
      customerName: maskName(r.customerName),
      dateText: r.orderDate ? new Date(r.orderDate).toISOString().slice(0, 10) : '',
      status: r.status
    }));

  return { items, keyword: kw };
}

function publicRule(cfg) {
  const sorted = (cfg.tiers || []).slice().sort((a, b) => a.rate - b.rate);
  const weightSum = sorted.reduce((s, t) => s + Number(t.weight || 0), 0);
  // 档位连同权重/概率一并公开，保证"抽奖算法可溯源"（概率 = 档位权重 / 权重合计）
  const tiers = sorted.map(t => {
    const w = Number(t.weight || 0);
    const prob = weightSum > 0 ? w / weightSum : 0;
    return { label: t.label, rate: t.rate, rateText: pct(t.rate), weight: w, prob, probText: pct(prob) };
  });
  return {
    minRate: cfg.minRate,
    maxRate: cfg.maxRate,
    minRateText: pct(cfg.minRate),
    maxRateText: pct(cfg.maxRate),
    instantShare: cfg.instantShare,
    instantText: pct(cfg.instantShare),
    finalText: pct(1 - cfg.instantShare),
    minDays: cfg.minDays,
    minShows: cfg.minShows,
    packageMatch: cfg.packageMatch,
    drawMode: cfg.drawMode,
    maxAmountCap: cfg.maxAmountCap == null ? null : num(cfg.maxAmountCap),
    tiers:
      cfg.drawMode === 'tiered' ? tiers : [{ label: '固定比例', rate: cfg.defaultRate, rateText: pct(cfg.defaultRate) }]
  };
}

function publicDetail(account, payouts) {
  const baseAmount = num(account.baseAmount);
  if (!account.poolAmount) {
    return {
      baseAmount,
      estimatedPool: num(account.estimatedPool),
      note: '抽奖后金额锁定'
    };
  }
  const instant = payouts.find(p => p.stage === 'instant');
  const final = payouts.find(p => p.stage === 'final');
  return {
    baseAmount,
    rate: num(account.poolRate),
    rateText: pct(account.poolRate),
    poolAmount: num(account.poolAmount),
    instantAmount: num(account.instantAmount),
    finalAmount: num(account.finalAmount),
    drawnAt: account.drawnAt,
    instant: instant
      ? { amount: num(instant.amount), status: instant.status, paidAt: instant.paidAt, channel: instant.channel }
      : null,
    final: final
      ? { amount: num(final.amount), status: final.status, paidAt: final.paidAt, channel: final.channel }
      : null,
    settleDueAt: account.settleDueAt,
    settledAt: account.settledAt
  };
}

/* ------------------------------------------------------------------ */
/* 3. 抽奖                                                              */
/* ------------------------------------------------------------------ */

function sampleTier(tiers) {
  const total = tiers.reduce((s, t) => s + Number(t.weight), 0);
  if (!(total > 0)) {
    return tiers[0];
  }
  const r = crypto.randomInt(0, 1e6) / 1e6;
  let acc = 0;
  for (const t of tiers) {
    acc += Number(t.weight) / total;
    if (r < acc) {
      return t;
    }
  }
  return tiers[tiers.length - 1];
}

/**
 * 抽奖（幂等）：同一订单重复调用返回首次结果，不重复发奖
 */
async function draw({
  orderNo,
  phone,
  ip,
  ua,
  fingerprint: fpRaw,
  reservedTier = null,
  attemptId = null,
  flowMeta = null
}) {
  const cfg = await getActiveConfig();
  const no = String(orderNo || '').trim();
  if (!no) {
    throw new BusinessError('VALIDATION_ERROR', '请填写预约单号');
  }
  if (!digits(phone)) {
    throw new BusinessError('VALIDATION_ERROR', '请填写签约手机号');
  }

  const order = await prisma.order.findUnique({ where: { orderNo: no } });
  if (!order) {
    throw new BusinessError('NOT_FOUND', '未找到该预约单号，请核对后重试');
  }
  if (digits(order.phone) !== digits(phone)) {
    throw new BusinessError('FORBIDDEN', '手机号与该预约单不匹配');
  }

  let account = await prisma.lotteryAccount.findUnique({ where: { orderId: order.id } });
  if (!account) {
    await activate(order.id, { operator: 'public-draw', config: cfg, silent: true });
    account = await prisma.lotteryAccount.findUnique({ where: { orderId: order.id } });
  }
  if (!account) {
    const snapshot = await eligibility.loadOrder(prisma, order.id);
    const result = eligibility.evaluate(snapshot, cfg);
    throw new BusinessError('UNPROCESSABLE', `暂不满足抽奖条件：${eligibility.rejectText(result) || '资格未通过'}`);
  }
  if (account.status === 'void') {
    throw new BusinessError('CONFLICT', '该订单奖金权益已作废');
  }

  // 已抽过 → 原样返回（前端据此展示，不重复发钱）
  if (account.status !== 'eligible' && account.poolAmount != null) {
    const payouts = await prisma.lotteryPayout.findMany({
      where: { accountId: account.id },
      orderBy: { createdAt: 'asc' }
    });
    const drawRow = await prisma.lotteryDraw.findUnique({ where: { accountId: account.id } });
    return {
      alreadyDrawn: true,
      orderNo: account.orderNo,
      customerName: maskName(account.customerName),
      tierLabel: drawRow ? drawRow.tierLabel : '已开奖',
      draw: publicDetail(account, payouts),
      rule: publicRule(cfg)
    };
  }

  // ---------------- 设备维度防刷闸门 ----------------
  // 业务规则：一单一次；此处为设备侧兜底，防止「换单号/换账号」在同一设备上重复抽奖。
  let riskCfg = null;
  let riskFp = null;
  try {
    riskCfg = await riskConfig.getActive();
    riskFp = fpSvc.normalizeFingerprint(fpRaw, ip, ua);
    const quota = await fpSvc.quotaCheck({ fingerprint: riskFp, ip, ua, cfg: riskCfg, scene: 'draw' });
    if (!quota.allowed) {
      const msg =
        quota.reason === 'DEVICE_BLOCKED'
          ? '该设备已被限制参与抽奖，如有异议请联系客服'
          : '该设备今日抽奖次数已达上限（每单仅一次），请勿重复参与';
      throw new BusinessError('RATE_LIMITED', msg, { reason: quota.reason, limit: quota.limit, used: quota.used });
    }
    const beh = fpSvc.behaviorScore(riskFp, riskCfg);
    if (beh.score >= 70) {
      throw new BusinessError('RATE_LIMITED', '检测到异常操作节奏，本次抽奖已暂停，请稍后重试', {
        reason: 'BOT_BEHAVIOR',
        score: beh.score,
        reasons: beh.reasons
      });
    }
  } catch (e) {
    if (e instanceof BusinessError) {
      throw e;
    }
    riskCfg = null; // 风控配置/设备表异常时放行，避免影响正常签约人
  }

  const tier =
    reservedTier || (cfg.drawMode === 'fixed' ? { rate: cfg.defaultRate, label: '固定比例' } : sampleTier(cfg.tiers));
  const amounts = computePool(num(account.baseAmount), tier.rate, cfg.instantShare, cfg.maxAmountCap);
  const now = new Date();
  const accountId = account.id;
  const seed = `${accountId}:${tier.rate}:${crypto.randomBytes(6).toString('hex')}`;

  const result = await prisma.$transaction(async tx => {
    // 条件更新：只有 eligible 才能落到 drawn，抢跑/重复点击都只会有一个成功
    const upd = await tx.lotteryAccount.updateMany({
      where: { id: accountId, status: 'eligible' },
      data: {
        status: 'drawn',
        poolRate: amounts.rate,
        poolAmount: amounts.poolAmount,
        instantAmount: amounts.instantAmount,
        finalAmount: amounts.finalAmount,
        drawnAt: now,
        fingerprint: riskFp || null,
        updatedAt: now,
        ts: BigInt(nowMs())
      }
    });
    if (upd.count === 0) {
      return { raced: true };
    }

    await tx.lotteryDraw.create({
      data: {
        id: idByCtx('lotdraw', 12, nanoid),
        accountId,
        orderId: account.orderId,
        orderNo: account.orderNo,
        tierLabel: tier.label,
        rate: amounts.rate,
        baseAmount: amounts.baseAmount,
        poolAmount: amounts.poolAmount,
        instantAmount: amounts.instantAmount,
        finalAmount: amounts.finalAmount,
        randomSeed: seed,
        clientIp: ip || null,
        userAgent: ua ? String(ua).slice(0, 300) : null,
        fingerprint: riskFp || null,
        ts: BigInt(nowMs())
      }
    });

    // 即时发放：默认 balance 渠道 → 即时入账且状态 paid；其它渠道进入待打款
    const instantPaid = cfg.payoutChannel === 'balance';
    const instantPayout = await tx.lotteryPayout.create({
      data: {
        id: idByCtx('lotpay', 12, nanoid),
        accountId,
        orderId: account.orderId,
        stage: 'instant',
        amount: amounts.instantAmount,
        status: instantPaid ? 'paid' : 'pending',
        channel: cfg.payoutChannel,
        idempotencyKey: `instant:${accountId}`,
        paidAt: instantPaid ? now : null,
        operator: 'system',
        note: instantPaid ? '即时奖励已入账（可抵扣演出尾款或申请提现）' : '待财务打款',
        ts: BigInt(nowMs())
      }
    });

    // 奖金入账：借 管理费用 / 贷 应付账款（失败不回滚抽奖主流程，由兜底巡检补记）
    await financePosting.postBonusAwarded({
      client: tx,
      payout: instantPayout,
      order: order,
      operator: 'system',
      occurredAt: now
    });

    await log(tx, {
      accountId,
      orderId: account.orderId,
      event: 'draw',
      payload: {
        tier: tier.label,
        rate: amounts.rate,
        baseAmount: amounts.baseAmount,
        poolAmount: amounts.poolAmount,
        instantAmount: amounts.instantAmount,
        finalAmount: amounts.finalAmount,
        configId: cfg.id
      },
      operator: 'signer'
    });

    await log(tx, {
      accountId,
      orderId: account.orderId,
      event: instantPaid ? 'instant_issued' : 'instant_queued',
      payload: { amount: amounts.instantAmount, channel: cfg.payoutChannel }
    });

    let flowResult = null;
    if (attemptId) {
      // 流程完成与奖金落账在同一事务内提交，避免“钱已发但流程仍 spinning”的中间态。
      const freshTx = await tx.lotteryAccount.findUnique({ where: { id: accountId } });
      const payoutsTx = await tx.lotteryPayout.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' } });
      flowResult = {
        alreadyDrawn: false,
        orderNo: freshTx.orderNo,
        customerName: maskName(freshTx.customerName),
        tierLabel: tier.label,
        draw: publicDetail(freshTx, payoutsTx),
        rule: publicRule(cfg),
        financeTriggered: true
      };
      await tx.lotteryDrawAttempt.update({
        where: { id: attemptId },
        data: {
          status: 'completed',
          financeEligible: true,
          financeTriggered: true,
          activeOrderKey: null,
          activeUserKey: null,
          financeUserPeriodKey: flowMeta && flowMeta.userId ? `${flowMeta.periodKey}:${flowMeta.userId}` : null,
          resultJson: JSON.stringify(flowResult),
          errorCode: null,
          errorMessage: null,
          completedAt: now,
          updatedAt: now,
          ts: BigInt(nowMs())
        }
      });
    }

    return { raced: false, flowResult };
  });

  const fresh = await prisma.lotteryAccount.findUnique({ where: { id: accountId } });
  // 防御：账户在事务提交后被删除（运维清理/回滚脚本）时，避免后续空指针 500
  if (!fresh) {
    throw new BusinessError('NOT_FOUND', '奖金账户不存在或已被删除，请联系管理员核对订单');
  }
  const payouts = await prisma.lotteryPayout.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' } });

  if (!result.raced && riskCfg && riskFp) {
    // 额度消耗与冲突检测均为旁路：失败不影响已完成的抽奖结果
    fpSvc
      .consume({ fingerprint: riskFp, ip, ua, scene: 'draw', orderId: account.orderId, phone: account.phone })
      .catch(() => {});
    setImmediate(() => {
      conflictSvc.detect(accountId, riskCfg, 'system').catch(() => {});
    });
  }

  if (!result.raced && result.flowResult) {
    return result.flowResult;
  }

  if (result.raced) {
    return {
      alreadyDrawn: true,
      orderNo: fresh.orderNo,
      customerName: maskName(fresh.customerName),
      tierLabel: '已开奖',
      draw: publicDetail(fresh, payouts),
      rule: publicRule(cfg)
    };
  }

  return {
    alreadyDrawn: false,
    orderNo: fresh.orderNo,
    customerName: maskName(fresh.customerName),
    tierLabel: tier.label,
    draw: publicDetail(fresh, payouts),
    rule: publicRule(cfg)
  };
}

/* ------------------------------------------------------------------ */
/* 4. 演出结束自动结算（幂等）                                            */
/* ------------------------------------------------------------------ */

function performanceEnded(order, account) {
  if (order && order.status === 'completed') {
    return { ended: true, by: 'ORDER_COMPLETED' };
  }
  if (order && ['cancelled', 'refunded'].includes(order.status)) {
    return { ended: false, by: 'ORDER_VOID' };
  }
  const now = Date.now();
  if (account.settleDueAt && now >= new Date(account.settleDueAt).getTime()) {
    return { ended: true, by: 'SETTLE_DUE' };
  }
  return { ended: false, by: 'NOT_ENDED' };
}

/**
 * 结算尾款。force=true 用于后台人工提前/补救结算。
 */
async function settle(accountId, { force = false, operator = 'system', reason = null } = {}) {
  const account = await prisma.lotteryAccount.findUnique({ where: { id: accountId } });
  if (!account) {
    throw new BusinessError('NOT_FOUND', '奖金账户不存在');
  }
  if (account.status === 'settled') {
    return { already: true, account };
  }
  if (account.status === 'void') {
    throw new BusinessError('CONFLICT', '账户已作废，不能结算');
  }
  if (account.poolAmount == null) {
    throw new BusinessError('UNPROCESSABLE', '尚未抽奖，无尾款可结算');
  }

  const order = await prisma.order.findUnique({ where: { id: account.orderId } });
  if (order && ['cancelled', 'refunded'].includes(order.status)) {
    await voidAccount(accountId, { operator, reason: `订单状态 ${order.status}` });
    throw new BusinessError('CONFLICT', '订单已取消/退款，奖金权益已终止');
  }

  const ended = performanceEnded(order, account);
  if (!force && !ended.ended) {
    throw new BusinessError(
      'UNPROCESSABLE',
      `演出尚未结束，尾款将于 ${account.settleDueAt ? new Date(account.settleDueAt).toLocaleDateString('zh-CN') : '演出结束后'} 自动结算`
    );
  }

  const cfgRow = await prisma.lotteryConfig.findUnique({ where: { id: account.configId } });
  const cfg = cfgRow ? normalize(cfgRow) : await getActiveConfig();
  const amount = num(account.finalAmount);
  const autoPaid = cfg.payoutChannel === 'balance';
  const now = new Date();

  const out = await prisma
    .$transaction(async tx => {
      const existing = await tx.lotteryPayout.findUnique({ where: { idempotencyKey: `final:${accountId}` } });
      let payout = existing;
      let created = false;
      if (!existing) {
        payout = await tx.lotteryPayout.create({
          data: {
            id: idByCtx('lotpay', 12, nanoid),
            accountId,
            orderId: account.orderId,
            stage: 'final',
            amount,
            status: autoPaid ? 'paid' : 'pending',
            channel: cfg.payoutChannel,
            idempotencyKey: `final:${accountId}`,
            paidAt: autoPaid ? now : null,
            operator,
            note: force ? `人工结算：${reason || '后台触发'}` : '演出结束自动结算',
            ts: BigInt(nowMs())
          }
        });
        created = true;
      }

      // 奖金入账：借 管理费用 / 贷 应付账款（失败不回滚结算主流程，由兜底巡检补记）
      if (created) {
        await financePosting.postBonusAwarded({
          client: tx,
          payout,
          order,
          operator,
          occurredAt: now
        });
      }

      await tx.lotteryAccount.update({
        where: { id: accountId },
        data: {
          status: autoPaid ? 'settled' : 'settling',
          settledAt: autoPaid ? now : null,
          lastError: null,
          updatedAt: now,
          ts: BigInt(nowMs())
        }
      });

      await log(tx, {
        accountId,
        orderId: account.orderId,
        event: autoPaid ? 'final_settled' : 'final_queued',
        payload: {
          amount,
          channel: cfg.payoutChannel,
          force,
          reason: reason || null,
          trigger: ended.by,
          payoutId: payout.id
        },
        operator
      });

      return payout;
    })
    .catch(async e => {
      // 并发结算（后台人工触发 + worker 定时同时到达）会在 idempotencyKey 唯一约束上撞车：
      // 另一路已完成发放，此处回读既有发放单并返回幂等结果，避免把 500 抛给运营人员
      if (e && e.code === 'P2002') {
        const existing = await prisma.lotteryPayout.findUnique({ where: { idempotencyKey: `final:${accountId}` } });
        if (existing) {
          return { idem: true, payout: existing };
        }
      }
      throw e;
    });

  if (out && out.idem) {
    return { already: true, payout: out.payout, amount };
  }

  return { already: false, payout: out, amount };
}

/* ------------------------------------------------------------------ */
/* 5. 作废                                                              */
/* ------------------------------------------------------------------ */

async function voidAccount(accountId, { operator = 'system', reason = '' } = {}) {
  const account = await prisma.lotteryAccount.findUnique({ where: { id: accountId } });
  if (!account) {
    throw new BusinessError('NOT_FOUND', '奖金账户不存在');
  }
  if (account.status === 'void') {
    return { already: true, account };
  }

  const now = new Date();
  const hasPaidInstant = await prisma.lotteryPayout.count({
    where: { accountId, stage: 'instant', status: 'paid' }
  });

  await prisma.$transaction(async tx => {
    await tx.lotteryPayout.updateMany({
      where: { accountId, status: 'pending' },
      data: { status: 'cancelled', note: `账户作废：${reason || '-'}`, updatedAt: now, ts: BigInt(nowMs()) }
    });
    await tx.lotteryAccount.update({
      where: { id: accountId },
      data: {
        status: 'void',
        voidReason: reason || '未填写原因',
        updatedAt: now,
        ts: BigInt(nowMs())
      }
    });
    await log(tx, {
      accountId,
      orderId: account.orderId,
      event: 'voided',
      level: hasPaidInstant ? 'warn' : 'info',
      payload: {
        reason: reason || null,
        instantAlreadyPaid: hasPaidInstant > 0,
        instantAmount: num(account.instantAmount)
      },
      operator
    });
  });

  return { already: false, account: await prisma.lotteryAccount.findUnique({ where: { id: accountId } }) };
}

/* ------------------------------------------------------------------ */
/* 6. 对账扫描（补偿：漏开的资格、已取消的权益、变更的结算日）              */
/* ------------------------------------------------------------------ */

async function reconcile({ limit = 300, operator = 'system', full = false } = {}) {
  const cfg = await getActiveConfig();
  const stat = { scanned: 0, activated: 0, voided: 0, rescheduled: 0, skipped: 0, errors: [] };

  const where = {
    contractNo: { not: null },
    status: { in: eligibility.ALLOWED_STATUS },
    orderType: 'performance'
  };
  if (cfg.packageMatch) {
    where.appointment = { is: { packageType: { contains: cfg.packageMatch } } };
  }

  const orders = await prisma.order.findMany({
    where,
    orderBy: { updatedAt: 'desc' },
    take: Math.min(1000, Math.max(1, limit)),
    include: { appointment: true, schedules: { select: { id: true, scheduleDateStart: true } } }
  });

  const existing = await prisma.lotteryAccount.findMany({
    where: { orderId: { in: orders.map(o => o.id) } },
    select: { orderId: true, id: true, status: true, settleDueAt: true, performanceEndDate: true }
  });
  const map = new Map(existing.map(a => [a.orderId, a]));

  for (const order of orders) {
    stat.scanned++;
    const acc = map.get(order.id);
    if (!acc) {
      try {
        const r = await activate(order.id, { operator, config: cfg, silent: true });
        if (r.created) {
          stat.activated++;
        } else {
          stat.skipped++;
        }
      } catch (e) {
        stat.errors.push({ orderNo: order.orderNo, error: e.message });
      }
      continue;
    }

    if (acc.status === 'void') {
      continue;
    }

    // 演出日期变更 → 重算结算日
    const due = computeSettleDueAt(order, { performanceEndDate: order.performanceEndDate }, cfg);
    if (due && acc.settleDueAt && Math.abs(new Date(due).getTime() - new Date(acc.settleDueAt).getTime()) > 60000) {
      await prisma.lotteryAccount.update({
        where: { id: acc.id },
        data: { settleDueAt: due, performanceEndDate: order.performanceEndDate, ts: BigInt(nowMs()) }
      });
      await log(prisma, {
        accountId: acc.id,
        orderId: order.id,
        event: 'settle_date_changed',
        payload: { from: acc.settleDueAt, to: due },
        operator
      });
      stat.rescheduled++;
    }
  }

  // 订单取消/退款 → 权益作废
  const voidCandidates = await prisma.lotteryAccount.findMany({
    where: { status: { in: ['eligible', 'drawn', 'settling', 'pending_review'] } },
    take: 500
  });
  for (const acc of voidCandidates) {
    const o = await prisma.order.findUnique({ where: { id: acc.orderId }, select: { status: true } });
    if (o && ['cancelled', 'refunded'].includes(o.status)) {
      await voidAccount(acc.id, { operator, reason: `订单已${o.status === 'cancelled' ? '取消' : '退款'}` });
      stat.voided++;
    }
  }

  // full=true：历史订单分页补齐（首次上线回溯用）
  if (full) {
    const total = await prisma.order.count({ where });
    const pages = Math.ceil(total / 500);
    for (let page = 0; page < pages; page++) {
      const rows = await prisma.order.findMany({
        where,
        skip: page * 500,
        take: 500,
        select: { id: true }
      });
      const known = await prisma.lotteryAccount.findMany({
        where: { orderId: { in: rows.map(r => r.id) } },
        select: { orderId: true }
      });
      const knownSet = new Set(known.map(k => k.orderId));
      for (const r of rows) {
        if (knownSet.has(r.id)) {
          continue;
        }
        try {
          const res = await activate(r.id, { operator, config: cfg, silent: true });
          if (res.created) {
            stat.activated++;
          }
        } catch (e) {
          stat.errors.push({ orderId: r.id, error: e.message });
        }
      }
    }
  }

  if (stat.activated || stat.voided || stat.rescheduled || stat.errors.length) {
    await log(prisma, { event: 'reconcile', level: stat.errors.length ? 'warn' : 'info', payload: stat, operator });
  }
  // 抽奖流程终态对账：清理"钱已发但流程仍 spinning"的中间态，并释放被占用的流程锁
  try {
    stat.attempts = await attemptReconciler.sweepStaleAttempts({ prisma, operator, limit: 200 });
    if (stat.attempts.repairedCompleted || stat.attempts.repairedFailed || stat.attempts.errors.length) {
      await log(prisma, {
        event: 'reconcile_attempts',
        level: stat.attempts.errors.length ? 'warn' : 'info',
        payload: stat.attempts,
        operator
      });
    }
  } catch (e) {
    stat.attempts = {
      scanned: 0,
      repairedCompleted: 0,
      repairedFailed: 0,
      errors: [{ error: String(e && e.message) }]
    };
  }
  return stat;
}

/* ------------------------------------------------------------------ */
/* 7. 到期批量结算（worker 调用）                                         */
/* ------------------------------------------------------------------ */

async function settleDueBatch({ operator = 'worker', limit = 50 } = {}) {
  const stat = { candidates: 0, settled: 0, queued: 0, failed: 0, errors: [] };
  const due = await prisma.lotteryAccount.findMany({
    where: {
      status: { in: ['drawn', 'pending_review'] },
      settleDueAt: { not: null, lte: new Date() }
    },
    orderBy: { settleDueAt: 'asc' },
    take: limit
  });

  stat.candidates = due.length;
  for (const acc of due) {
    try {
      const r = await settle(acc.id, { operator });
      if (r.already) {
        continue;
      }
      if (r.payout && r.payout.status === 'paid') {
        stat.settled++;
      } else {
        stat.queued++;
      }
    } catch (e) {
      stat.failed++;
      stat.errors.push({ accountId: acc.id, error: e.message });
      const nextAttempt = Number(acc.attemptCount || 0) + 1;
      const giveUp = nextAttempt >= 5;
      await prisma.lotteryAccount.update({
        where: { id: acc.id },
        data: {
          attemptCount: nextAttempt,
          lastError: String(e.message).slice(0, 500),
          status: giveUp ? 'pending_review' : acc.status,
          ts: BigInt(nowMs())
        }
      });
      await log(prisma, {
        accountId: acc.id,
        orderId: acc.orderId,
        event: 'settle_failed',
        level: giveUp ? 'error' : 'warn',
        payload: { error: e.message, attempt: nextAttempt }
      });
    }
  }
  return stat;
}

/* ------------------------------------------------------------------ */
/* 6.1 抽奖流程终态对账（独立入口：只处理 attempt 终态一致性）           */
/* ------------------------------------------------------------------ */

/**
 * 扫描长期停留 spinning 的抽奖流程并修正终态。
 * 判定以账户/派息事实为准：钱已发 → completed；未开奖 → failed 并释放流程锁。
 */
async function reconcileAttempts({ olderThanMs = 60 * 1000, limit = 200, operator = 'system', dryRun = false } = {}) {
  const stat = await attemptReconciler.sweepStaleAttempts({ prisma, olderThanMs, limit, operator, dryRun });
  if (stat.repairedCompleted || stat.repairedFailed || stat.errors.length) {
    await log(prisma, {
      event: 'reconcile_attempts',
      level: stat.errors.length ? 'warn' : 'info',
      payload: stat,
      operator
    });
  }
  return stat;
}

/* ------------------------------------------------------------------ */
/* 8. 金额校验（交付要求：奖金计算准确性校验）                              */
/* ------------------------------------------------------------------ */

async function verifyIntegrity({ accountId = null, limit = 1000, fix = false } = {}) {
  const accounts = accountId
    ? await prisma.lotteryAccount.findMany({ where: { id: accountId } })
    : await prisma.lotteryAccount.findMany({ where: { poolAmount: { not: null } }, take: limit });
  const configs = await prisma.lotteryConfig.findMany();
  const cfgMap = new Map(configs.map(c => [c.id, normalize(c)]));
  const active = await getActiveConfig();

  const results = [];
  for (const acc of accounts) {
    const cfg = cfgMap.get(acc.configId) || active;
    const payouts = await prisma.lotteryPayout.findMany({ where: { accountId: acc.id } });
    const v = verifyAccount(acc, cfg, payouts);
    if (!v.ok) {
      results.push({ accountId: acc.id, orderNo: acc.orderNo, status: acc.status, issues: v.issues });
      if (fix) {
        await prisma.lotteryAccount.update({
          where: { id: acc.id },
          data: {
            status: 'pending_review',
            lastError: v.issues
              .map(i => i.message)
              .join('；')
              .slice(0, 500),
            ts: BigInt(nowMs())
          }
        });
        await log(prisma, {
          accountId: acc.id,
          orderId: acc.orderId,
          event: 'verify_failed',
          level: 'error',
          payload: { issues: v.issues }
        });
      }
    }
  }

  // 抽奖流程终态一致性体检：账户已开奖但流程仍 spinning 的清单（只读）
  let attempts = { checked: 0, running: 0, inconsistent: 0, issues: [] };
  try {
    attempts = await attemptReconciler.auditAttemptConsistency({ prisma, limit });
  } catch (e) {
    attempts = { checked: 0, running: 0, inconsistent: 0, issues: [], error: String(e && e.message) };
  }

  return { checked: accounts.length, failed: results.length, results, attempts };
}

/* ------------------------------------------------------------------ */
/* 9. 后台视图                                                          */
/* ------------------------------------------------------------------ */

async function summary() {
  const [byStatus, agg, payableAgg, recent] = await Promise.all([
    prisma.lotteryAccount.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.lotteryAccount.aggregate({
      _sum: { poolAmount: true, instantAmount: true, finalAmount: true, baseAmount: true },
      _count: { _all: true }
    }),
    prisma.lotteryPayout.groupBy({ by: ['status'], _sum: { amount: true }, _count: { _all: true } }),
    prisma.lotteryEventLog.findMany({
      where: { level: { in: ['warn', 'error'] } },
      orderBy: { createdAt: 'desc' },
      take: 10
    })
  ]);

  const statusMap = {};
  byStatus.forEach(r => {
    statusMap[r.status] = r._count._all;
  });

  return {
    accounts: {
      total: agg._count._all,
      byStatus: statusMap,
      baseAmount: num(agg._sum.baseAmount),
      poolAmount: num(agg._sum.poolAmount),
      instantAmount: num(agg._sum.instantAmount),
      finalAmount: num(agg._sum.finalAmount)
    },
    payouts: payableAgg.map(p => ({ status: p.status, count: p._count._all, amount: num(p._sum.amount) })),
    alerts: recent.map(e => ({
      id: e.id,
      event: e.event,
      level: e.level,
      createdAt: e.createdAt,
      payload: safeJson(e.payloadJson)
    }))
  };
}

function safeJson(s) {
  try {
    return s ? JSON.parse(s) : null;
  } catch (_e) {
    return s;
  }
}

async function listAccounts({ page = 1, pageSize = 20, status, keyword, orderNo }) {
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.min(200, Math.max(1, Number(pageSize) || 20));
  const where = {};
  if (status && status !== 'all') {
    where.status = status;
  }
  if (orderNo) {
    where.orderNo = { contains: String(orderNo).trim() };
  }
  if (keyword) {
    const kw = String(keyword).trim();
    where.OR = [{ orderNo: { contains: kw } }, { customerName: { contains: kw } }, { phone: { contains: kw } }];
  }
  const [rows, total] = await Promise.all([
    prisma.lotteryAccount.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (p - 1) * ps, take: ps }),
    prisma.lotteryAccount.count({ where })
  ]);
  return { rows: rows.map(shapeAccount), total, page: p, pageSize: ps };
}

function shapeAccount(a) {
  return {
    id: a.id,
    orderId: a.orderId,
    orderNo: a.orderNo,
    customerName: a.customerName,
    phone: a.phone,
    packageType: a.packageType,
    days: a.performanceDays,
    shows: a.performanceCount,
    baseAmount: num(a.baseAmount),
    status: a.status,
    poolRate: a.poolRate == null ? null : num(a.poolRate),
    poolAmount: a.poolAmount == null ? null : num(a.poolAmount),
    instantAmount: a.instantAmount == null ? null : num(a.instantAmount),
    finalAmount: a.finalAmount == null ? null : num(a.finalAmount),
    estimatedPool: a.estimatedPool == null ? null : num(a.estimatedPool),
    drawnAt: a.drawnAt,
    performanceStartDate: a.performanceStartDate,
    performanceEndDate: a.performanceEndDate,
    settleDueAt: a.settleDueAt,
    settledAt: a.settledAt,
    voidReason: a.voidReason,
    lastError: a.lastError,
    attemptCount: a.attemptCount,
    createdAt: a.createdAt
  };
}

async function accountDetail(accountId) {
  const acc = await prisma.lotteryAccount.findUnique({ where: { id: accountId } });
  if (!acc) {
    throw new BusinessError('NOT_FOUND', '奖金账户不存在');
  }
  const [drawRow, payouts, events, order] = await Promise.all([
    prisma.lotteryDraw.findUnique({ where: { accountId } }),
    prisma.lotteryPayout.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' } }),
    prisma.lotteryEventLog.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' }, take: 200 }),
    prisma.order.findUnique({
      where: { id: acc.orderId },
      select: { orderNo: true, status: true, contractNo: true, contractUrl: true, completedDate: true }
    })
  ]);
  const cfgRow = await prisma.lotteryConfig.findUnique({ where: { id: acc.configId } });
  const cfg = cfgRow ? normalize(cfgRow) : null;
  const v = acc.poolAmount == null ? null : verifyAccount(acc, cfg, payouts);

  return {
    account: shapeAccount(acc),
    eligibility: safeJson(acc.eligibilityJson),
    draw: drawRow
      ? {
          ...drawRow,
          rate: num(drawRow.rate),
          baseAmount: num(drawRow.baseAmount),
          poolAmount: num(drawRow.poolAmount),
          instantAmount: num(drawRow.instantAmount),
          finalAmount: num(drawRow.finalAmount)
        }
      : null,
    payouts: payouts.map(p => ({
      id: p.id,
      stage: p.stage,
      amount: num(p.amount),
      status: p.status,
      channel: p.channel,
      paidAt: p.paidAt,
      operator: p.operator,
      note: p.note,
      failReason: p.failReason,
      createdAt: p.createdAt
    })),
    events: events.map(e => ({
      id: e.id,
      event: e.event,
      level: e.level,
      payload: safeJson(e.payloadJson),
      operator: e.operator,
      createdAt: e.createdAt
    })),
    order,
    config: cfg,
    verify: v
  };
}

async function markPayoutPaid(payoutId, { operator = 'system', payRef = null, note = null } = {}) {
  const p = await prisma.lotteryPayout.findUnique({ where: { id: payoutId } });
  if (!p) {
    throw new BusinessError('NOT_FOUND', '发放记录不存在');
  }
  if (p.status === 'paid') {
    return { already: true };
  }
  if (p.status === 'cancelled') {
    throw new BusinessError('CONFLICT', '记录已作废，不能标记已付');
  }

  const now = new Date();
  await prisma.$transaction(async tx => {
    await tx.lotteryPayout.update({
      where: { id: payoutId },
      data: {
        status: 'paid',
        paidAt: now,
        payRef: payRef || p.payRef,
        note: note || p.note,
        operator,
        updatedAt: now,
        ts: BigInt(nowMs())
      }
    });
    if (p.stage === 'final') {
      await tx.lotteryAccount.update({
        where: { id: p.accountId },
        data: { status: 'settled', settledAt: now, updatedAt: now, ts: BigInt(nowMs()) }
      });
      await log(tx, {
        accountId: p.accountId,
        orderId: p.orderId,
        event: 'final_paid',
        payload: { payoutId, payRef },
        operator
      });
    }
    // 现金打款入账：借 应付账款 / 贷 银行存款（balance 渠道无现金流出，自动跳过）
    const paidPayout = await tx.lotteryPayout.findUnique({ where: { id: payoutId } });
    const paidOrder = p.orderId
      ? await tx.order.findUnique({ where: { id: p.orderId }, select: { id: true, orderNo: true } })
      : null;
    await financePosting.postBonusPaid({
      client: tx,
      payout: paidPayout || { ...p, status: 'paid', paidAt: now },
      order: paidOrder,
      operator,
      occurredAt: now
    });
  });
  return { already: false };
}

async function retryPayout(payoutId, { operator = 'system', note = null } = {}) {
  const p = await prisma.lotteryPayout.findUnique({ where: { id: payoutId } });
  if (!p) {
    throw new BusinessError('NOT_FOUND', '发放记录不存在');
  }
  if (p.status === 'paid') {
    throw new BusinessError('CONFLICT', '已付款记录无需重试');
  }
  if (p.status === 'cancelled') {
    throw new BusinessError('CONFLICT', '已作废记录不能重试');
  }

  await prisma.lotteryPayout.update({
    where: { id: payoutId },
    data: {
      status: 'pending',
      attemptCount: Number(p.attemptCount || 0) + 1,
      failReason: null,
      note: note || '人工重试',
      operator,
      ts: BigInt(nowMs())
    }
  });
  await log(prisma, {
    accountId: p.accountId,
    orderId: p.orderId,
    event: 'payout_retry',
    payload: { payoutId },
    operator
  });
  return { ok: true };
}

module.exports = {
  activate,
  lookup,
  suggestOrders,
  draw,
  settle,
  voidAccount,
  reconcile,
  reconcileAttempts,
  settleDueBatch,
  verifyIntegrity,
  summary,
  listAccounts,
  accountDetail,
  markPayoutPaid,
  retryPayout,
  sampleTier,
  maskName,
  maskPhone,
  publicRule,
  PERFORMANCE_ENDED: performanceEnded
};
