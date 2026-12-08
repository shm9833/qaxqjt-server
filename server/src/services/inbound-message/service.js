'use strict';

/**
 * 通用入站消息处理服务
 *
 * 状态机：
 *   pending ──claim──> processing ──成功──> done
 *                              └──异常──> pending（未达上限，指数退避）
 *                              └──异常──> failed（达到上限或不可重试）
 *
 * 语义：至少一次。崩溃/僵死回收可能导致重复执行，处理器必须幂等。
 */
const { nanoid } = require('nanoid');
const prisma = require('../../utils/prisma');
const { idByCtx, nowMs } = require('../../config');
const logger = require('../../utils/logger');
const { BusinessError } = require('../../middleware/error-handler');
const registry = require('./registry');

const TYPE_RE = registry.TYPE_RE;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_RESULT_CHARS = 4000;
const MAX_ERROR_CHARS = 500;
const DEFAULT_MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 30 * 1000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
const DEFAULT_STALE_MS = 5 * 60 * 1000;

function _ts() {
  return BigInt(nowMs());
}

function _truncate(value, max) {
  const s = String(value === undefined || value === null ? '' : value);
  return s.length > max ? s.slice(0, max) : s;
}

function _safeJson(text) {
  if (!text) {
    return {};
  }
  try {
    const obj = JSON.parse(text);
    return obj && typeof obj === 'object' ? obj : {};
  } catch (_) {
    return {};
  }
}

function _isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function _backoffMs(attempts) {
  const n = Math.max(1, Number(attempts) || 1);
  return Math.min(BASE_BACKOFF_MS * Math.pow(2, n - 1), MAX_BACKOFF_MS);
}

async function _log(messageId, attempt, status, errorCode, error, durationMs) {
  try {
    await prisma.inboundMessageLog.create({
      data: {
        id: idByCtx('inLog', 10, nanoid),
        messageId: String(messageId),
        attempt: Number(attempt) || 0,
        status: String(status),
        errorCode: errorCode ? _truncate(errorCode, 80) : null,
        error: error ? _truncate(error, MAX_ERROR_CHARS) : null,
        durationMs: durationMs === undefined || durationMs === null ? null : Number(durationMs),
        ts: _ts()
      }
    });
  } catch (err) {
    logger.warn({ err: err.message, messageId }, '[inbound] 写处理日志失败');
  }
}

/**
 * 接收一条入站消息并落库
 * @param {{type:string, payload:object, dedupeKey?:string, source?:string, maxAttempts?:number, actor?:string}} input
 * @returns {Promise<{duplicated:boolean, record:object}>}
 */
async function intake({ type, payload, dedupeKey, source, maxAttempts, actor } = {}) {
  const t = String(type === undefined || type === null ? '' : type).trim();
  if (!TYPE_RE.test(t)) {
    throw new BusinessError('VALIDATION_ERROR', 'type 格式不合法（字母数字开头，可含 . : _ -，最长 64）');
  }
  if (!_isPlainObject(payload)) {
    throw new BusinessError('VALIDATION_ERROR', 'payload 必须是 JSON 对象');
  }
  let payloadJson;
  try {
    payloadJson = JSON.stringify(payload);
  } catch (_) {
    throw new BusinessError('VALIDATION_ERROR', 'payload 无法序列化为 JSON');
  }
  if (!payloadJson || Buffer.byteLength(payloadJson, 'utf8') > MAX_PAYLOAD_BYTES) {
    throw new BusinessError('VALIDATION_ERROR', 'payload 超过 64KB 限制');
  }

  const key = dedupeKey ? _truncate(String(dedupeKey).trim(), 128) : null;
  if (key) {
    const exists = await prisma.inboundMessage.findUnique({ where: { dedupeKey: key } });
    if (exists) {
      return { duplicated: true, record: exists };
    }
  }

  const limit = Math.min(20, Math.max(1, Number(maxAttempts) || DEFAULT_MAX_ATTEMPTS));
  const now = new Date();
  const data = {
    id: idByCtx('inMsg', 12, nanoid),
    type: t,
    source: source ? _truncate(String(source).trim(), 40) : null,
    status: 'pending',
    payloadJson,
    dedupeKey: key,
    attempts: 0,
    maxAttempts: limit,
    nextRunAt: now,
    ts: _ts()
  };

  try {
    const record = await prisma.inboundMessage.create({ data });
    logger.info({ id: record.id, type: t, source: data.source, actor: actor || null }, '[inbound] 消息已接收');
    return { duplicated: false, record };
  } catch (err) {
    if (err && err.code === 'P2002' && key) {
      const exists = await prisma.inboundMessage.findUnique({ where: { dedupeKey: key } });
      if (exists) {
        return { duplicated: true, record: exists };
      }
    }
    throw err;
  }
}

/**
 * 抢占一批到期消息（CAS：仅 status=pending 才能成功）
 * @returns {Promise<object[]>} 已抢占的记录（attempts 已 +1）
 */
async function claimBatch({ limit = 10, workerId = 'worker', now = new Date() } = {}) {
  const take = Math.min(50, Math.max(1, Number(limit) || 10));
  const rows = await prisma.inboundMessage.findMany({
    where: { status: 'pending', nextRunAt: { lte: now } },
    orderBy: { nextRunAt: 'asc' },
    take
  });

  const claimed = [];
  for (const row of rows) {
    const attempt = Number(row.attempts || 0) + 1;
    const result = await prisma.inboundMessage.updateMany({
      where: { id: row.id, status: 'pending' },
      data: {
        status: 'processing',
        lockedBy: _truncate(String(workerId), 120),
        lockedAt: now,
        attempts: { increment: 1 },
        ts: _ts()
      }
    });
    if (result.count !== 1) {
      continue;
    }
    claimed.push({ ...row, status: 'processing', lockedBy: String(workerId), lockedAt: now, attempts: attempt });
    await _log(row.id, attempt, 'processing', null, null, null);
  }
  return claimed;
}

async function _markFailed(record, attempt, errorCode, message, startedAt) {
  await prisma.inboundMessage.update({
    where: { id: record.id },
    data: {
      status: 'failed',
      errorCode: _truncate(errorCode, 80),
      lastError: _truncate(message, MAX_ERROR_CHARS),
      lockedBy: null,
      lockedAt: null,
      finishedAt: new Date(),
      ts: _ts()
    }
  });
  await _log(record.id, attempt, 'failed', errorCode, message, Date.now() - startedAt);
}

/**
 * 处理一条已抢占的消息
 * @returns {Promise<{ok:boolean,status:string,errorCode?:string,nextRunAt?:Date,result?:any}>}
 */
async function processRecord(record, { now = new Date() } = {}) {
  const startedAt = Date.now();
  const attempt = Number(record.attempts) || 1;
  const handler = registry.resolve(record.type);

  if (!handler) {
    const code = 'INBOUND_TYPE_UNSUPPORTED';
    const message = `未注册的处理器：${record.type}`;
    await _markFailed(record, attempt, code, message, startedAt);
    return { ok: false, status: 'failed', errorCode: code };
  }

  try {
    const payload = _safeJson(record.payloadJson);
    const result = await handler(payload, { record, attempt, logger });
    let resultJson = null;
    if (result !== undefined) {
      try {
        resultJson = _truncate(JSON.stringify(result), MAX_RESULT_CHARS);
      } catch (_) {
        resultJson = _truncate(String(result), MAX_RESULT_CHARS);
      }
    }
    await prisma.inboundMessage.update({
      where: { id: record.id },
      data: {
        status: 'done',
        resultJson,
        errorCode: null,
        lastError: null,
        lockedBy: null,
        lockedAt: null,
        finishedAt: new Date(),
        ts: _ts()
      }
    });
    await _log(record.id, attempt, 'done', null, null, Date.now() - startedAt);
    return { ok: true, status: 'done', result };
  } catch (err) {
    const code = String((err && (err.code || err.key)) || 'INBOUND_HANDLER_ERROR');
    const message = String((err && err.message) || err || '处理失败');
    const maxAttempts = Number(record.maxAttempts) || DEFAULT_MAX_ATTEMPTS;
    const retryable = !(err && err.retryable === false) && attempt < maxAttempts;

    if (!retryable) {
      await _markFailed(record, attempt, code, message, startedAt);
      return { ok: false, status: 'failed', errorCode: code };
    }

    const nextRunAt = new Date(now.getTime() + _backoffMs(attempt));
    await prisma.inboundMessage.update({
      where: { id: record.id },
      data: {
        status: 'pending',
        errorCode: _truncate(code, 80),
        lastError: _truncate(message, MAX_ERROR_CHARS),
        lockedBy: null,
        lockedAt: null,
        nextRunAt,
        ts: _ts()
      }
    });
    await _log(record.id, attempt, 'retry', code, message, Date.now() - startedAt);
    return { ok: false, status: 'pending', errorCode: code, nextRunAt };
  }
}

/** 回收僵死 processing（进程崩溃/重启兜底） */
async function recoverStale({ staleMs = DEFAULT_STALE_MS, now = new Date() } = {}) {
  const threshold = new Date(now.getTime() - Math.max(60000, Number(staleMs) || DEFAULT_STALE_MS));
  const result = await prisma.inboundMessage.updateMany({
    where: { status: 'processing', lockedAt: { lt: threshold } },
    data: {
      status: 'pending',
      lockedBy: null,
      lockedAt: null,
      nextRunAt: now,
      ts: _ts()
    }
  });
  if (result.count > 0) {
    logger.warn({ count: result.count }, '[inbound] 回收僵死 processing 消息');
  }
  return result.count;
}

/**
 * 手动重投：仅 failed / pending 可重投；保留 attempts 便于追溯
 * @returns {Promise<object>} 更新后的记录
 */
async function manualRetry(id, actor) {
  const row = await prisma.inboundMessage.findUnique({ where: { id: String(id) } });
  if (!row) {
    throw new BusinessError('INBOUND_NOT_FOUND', '消息不存在');
  }
  if (row.status === 'done' || row.status === 'processing') {
    throw new BusinessError('INBOUND_STATUS_CONFLICT', `当前状态不可重投：${row.status}`);
  }
  if (!registry.resolve(row.type)) {
    throw new BusinessError('INBOUND_TYPE_UNSUPPORTED', `未注册的处理器：${row.type}`);
  }
  const updated = await prisma.inboundMessage.update({
    where: { id: row.id },
    data: {
      status: 'pending',
      nextRunAt: new Date(),
      lockedBy: null,
      lockedAt: null,
      errorCode: null,
      lastError: null,
      finishedAt: null,
      ts: _ts()
    }
  });
  logger.info({ id: row.id, actor: actor || null }, '[inbound] 手动重投');
  return updated;
}

async function getMessage(id) {
  return prisma.inboundMessage.findUnique({ where: { id: String(id) } });
}

async function listMessages({ status, type, source, page = 1, pageSize = 20 } = {}) {
  const where = {};
  if (status) {
    where.status = String(status);
  }
  if (type) {
    where.type = String(type);
  }
  if (source) {
    where.source = String(source);
  }
  const take = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const p = Math.max(1, Number(page) || 1);
  const skip = (p - 1) * take;
  const [rows, total] = await Promise.all([
    prisma.inboundMessage.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.inboundMessage.count({ where })
  ]);
  return { rows, total };
}

async function stats() {
  const groups = await prisma.inboundMessage.groupBy({
    by: ['status'],
    _count: { _all: true }
  });
  const counts = { pending: 0, processing: 0, done: 0, failed: 0 };
  for (const g of groups) {
    if (Object.prototype.hasOwnProperty.call(counts, g.status)) {
      counts[g.status] = Number((g._count && g._count._all) || 0);
    }
  }
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const failed24h = await prisma.inboundMessage.count({
    where: { status: 'failed', updatedAt: { gte: since } }
  });
  return {
    ...counts,
    total: counts.pending + counts.processing + counts.done + counts.failed,
    failed24h
  };
}

module.exports = {
  intake,
  claimBatch,
  processRecord,
  recoverStale,
  manualRetry,
  getMessage,
  listMessages,
  stats,
  // 供测试断言
  _backoffMs
};
