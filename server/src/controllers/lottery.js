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
const config = require('../services/lottery/config');
const worker = require('../services/lottery/worker');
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
  success(ctx, data);
};

const draw = async ctx => {
  const ip = clientIp(ctx);
  if (!hit(`draw:${ip}`, 15, 60 * 1000)) {
    throw new BusinessError('RATE_LIMITED', '操作过于频繁，请稍后再试');
  }
  const { orderNo, phone } = ctx.request.body || {};
  if (!hit(`draw:${String(orderNo || '').trim()}`, 8, 10 * 60 * 1000)) {
    throw new BusinessError('RATE_LIMITED', '该订单尝试次数过多，请 10 分钟后再试或致电剧团');
  }
  const data = await service.draw({
    orderNo,
    phone,
    ip,
    ua: ctx.headers['user-agent'],
    fingerprint: ctx.get('x-device-fp') || null
  });
  success(ctx, data);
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
  draw,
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
  integrity,
  workerStatus
};
