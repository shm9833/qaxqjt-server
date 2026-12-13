'use strict';

/**
 * services/lottery/worker.js —— 抽奖激励后台任务
 *
 * 每轮做三件事（全部幂等，多进程并发也不会重复发钱）：
 *   1. 到期尾款结算（演出结束后自动付清 80%）
 *   2. 对账扫描（补开漏掉的资格、作废已取消订单的权益、重算结算日）
 *   3. 每日一次金额校验（发现不符立即置 pending_review 并告警留痕）
 */

const logger = require('../../utils/logger');
const prisma = require('../../utils/prisma');
const service = require('./service');
const attemptReconciler = require('./attempt-reconciler');
const financePosting = require('./finance-posting');

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

let timer = null;
let running = false;
let lastVerifyDay = '';
let lastStat = null;

const isOwner = () => {
  const inst = process.env.NODE_APP_INSTANCE;
  return inst == null || inst === '' || inst === '0';
};

const enabled = () => String(process.env.LOTTERY_WORKER_ENABLED || 'true').toLowerCase() !== 'false';

async function tick(reason = 'timer') {
  if (running) {
    return { skipped: 'BUSY' };
  }
  running = true;
  const startedAt = Date.now();
  const stat = { reason, at: new Date().toISOString() };
  try {
    stat.settle = await service.settleDueBatch({ limit: 50 });
    stat.reconcile = await service.reconcile({ limit: 200, operator: 'worker' });

    // 抽奖流程终态对账：清理"钱已发但流程仍 spinning"的中间态并释放流程锁。
    // 独立于 service.reconcile 执行，保证不同版本服务代码下后台任务始终具备自愈能力。
    try {
      stat.attempts = await attemptReconciler.sweepStaleAttempts({ prisma, limit: 200, operator: 'worker' });
    } catch (e) {
      stat.attempts = { scanned: 0, repairedCompleted: 0, repairedFailed: 0, errors: [{ error: e.message }] };
    }

    // 财务兜底补记：奖金已发但总账没凭证时自动补上（借 管理费用 / 贷 应付账款，
    // 现金渠道已打款的再补 借 应付账款 / 贷 银行存款）。
    try {
      stat.finance = await financePosting.sweepUnpostedPayouts({ prisma, limit: 100 });
    } catch (e) {
      stat.finance = { scanned: 0, awarded: 0, paid: 0, skipped: 0, errors: [{ error: e.message }] };
    }

    const today = new Date().toISOString().slice(0, 10);
    if (lastVerifyDay !== today) {
      stat.verify = await service.verifyIntegrity({ limit: 1000, fix: true });
      lastVerifyDay = today;
    }

    lastStat = { ...stat, ms: Date.now() - startedAt };
    if (stat.settle.settled || stat.settle.queued || stat.reconcile.activated || (stat.verify && stat.verify.failed)) {
      logger.info({ stat: lastStat }, '[lottery] 后台任务完成');
    }
    return lastStat;
  } catch (e) {
    logger.error({ err: e.message, reason }, '[lottery] 后台任务异常');
    lastStat = { ...stat, error: e.message, ms: Date.now() - startedAt };
    return lastStat;
  } finally {
    running = false;
  }
}

function startWorker() {
  if (!enabled()) {
    logger.warn('[lottery] 抽奖结算任务已通过 LOTTERY_WORKER_ENABLED=false 关闭');
    return null;
  }
  if (!isOwner()) {
    logger.info({ inst: process.env.NODE_APP_INSTANCE }, '[lottery] 非 0 号实例，不启动抽奖结算任务');
    return null;
  }
  if (timer) {
    return timer;
  }

  const interval = Math.max(30 * 1000, Number(process.env.LOTTERY_WORKER_INTERVAL_MS) || DEFAULT_INTERVAL_MS);
  // 启动即自检一次（延迟 20s，避开服务启动瞬间的数据库压力）
  setTimeout(() => {
    tick('boot').catch(() => {});
  }, 20000).unref?.();

  timer = setInterval(() => {
    tick('timer').catch(() => {});
  }, interval);
  timer.unref?.();
  logger.info({ interval }, '[lottery] 抽奖结算任务已启动');
  return timer;
}

function stopWorker() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { startWorker, stopWorker, tick, getLastStat: () => lastStat };
