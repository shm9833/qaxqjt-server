'use strict';

/**
 * 入站消息 worker：DB 轮询 + 有限并发
 * - setTimeout 链，避免 setInterval 重入
 * - 每轮先回收僵死 processing，再 CAS 抢占一批 pending
 * - 并发上限由 options.concurrency 控制，禁止无界 Promise
 */
const os = require('os');
const logger = require('../../utils/logger');
const { claimBatch, processRecord, recoverStale } = require('./service');

const DEFAULTS = {
  intervalMs: 5000,
  concurrency: 3,
  batchSize: 10,
  staleMs: 5 * 60 * 1000
};

let timer = null;
let activeTick = null;
let stopping = false;
let options = null;

function _workerId() {
  return `${os.hostname()}:${process.pid}:${process.env.NODE_APP_INSTANCE || '0'}`;
}

function _normalize(opts = {}) {
  return {
    intervalMs: Math.max(1000, Number(opts.intervalMs) || DEFAULTS.intervalMs),
    concurrency: Math.min(20, Math.max(1, Number(opts.concurrency) || DEFAULTS.concurrency)),
    batchSize: Math.min(50, Math.max(1, Number(opts.batchSize) || DEFAULTS.batchSize)),
    staleMs: Math.max(60000, Number(opts.staleMs) || DEFAULTS.staleMs),
    workerId: opts.workerId ? String(opts.workerId) : _workerId()
  };
}

/**
 * 执行一轮：回收 → 抢占 → 有限并发处理
 * @param {object} overrides 覆盖 worker 默认参数（测试用）
 * @returns {Promise<number>} 本轮抢占条数
 */
async function tickOnce(overrides = {}) {
  const opts = _normalize({ ...(options || DEFAULTS), ...overrides });
  await recoverStale({ staleMs: opts.staleMs });
  const batch = await claimBatch({ limit: opts.batchSize, workerId: opts.workerId });
  if (batch.length === 0) {
    return 0;
  }

  const queue = batch.slice();
  const runners = [];
  const width = Math.min(opts.concurrency, queue.length);
  for (let i = 0; i < width; i += 1) {
    runners.push(
      (async () => {
        while (queue.length > 0) {
          const record = queue.shift();
          await processRecord(record);
        }
      })()
    );
  }
  await Promise.allSettled(runners);
  return batch.length;
}

function _schedule(delay) {
  if (stopping) {
    return;
  }
  timer = setTimeout(
    () => {
      timer = null;
      _tick();
    },
    Math.max(0, Number(delay) || 0)
  );
  if (timer.unref) {
    timer.unref();
  }
}

async function _tick() {
  if (stopping) {
    return;
  }
  try {
    activeTick = tickOnce();
    await activeTick;
  } catch (err) {
    logger.warn({ err: err.message }, '[inbound] worker 轮询异常');
  } finally {
    activeTick = null;
  }
  if (!stopping) {
    _schedule(options.intervalMs);
  }
}

/**
 * 启动 worker（重复调用幂等）
 * @param {{intervalMs?:number, concurrency?:number, batchSize?:number, staleMs?:number, workerId?:string}} opts
 */
function startWorker(opts = {}) {
  if (timer || activeTick) {
    return { already: true, options };
  }
  options = _normalize(opts);
  stopping = false;
  _schedule(0);
  logger.info(
    {
      intervalMs: options.intervalMs,
      concurrency: options.concurrency,
      batchSize: options.batchSize,
      staleMs: options.staleMs,
      workerId: options.workerId
    },
    '[inbound] worker 已启动'
  );
  return { already: false, options };
}

/** 优雅停止：清定时器并等待在途批次，超时放弃 */
async function stopWorker({ timeoutMs = 5000 } = {}) {
  stopping = true;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (activeTick) {
    const timeout = Math.max(100, Number(timeoutMs) || 5000);
    await Promise.race([
      activeTick.catch(() => {}),
      new Promise(resolve => {
        const t = setTimeout(resolve, timeout);
        if (t.unref) {
          t.unref();
        }
      })
    ]);
  }
  logger.info('[inbound] worker 已停止');
}

function isRunning() {
  return !!(timer || activeTick) && !stopping;
}

module.exports = { startWorker, stopWorker, tickOnce, isRunning, DEFAULTS, _workerId };
