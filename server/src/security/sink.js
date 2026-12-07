'use strict';
/**
 * 安全事件落库（唯一写入口）
 * 约束：
 *   1) 取证优先：先落库再断连，即使落库失败也降级到内存队列 + 日志，绝不静默丢失
 *   2) 脱敏：Authorization / Cookie / 密码类字段一律掩码
 *   3) 截断：body 样本 512 字符、headers 2KB，防事件表膨胀
 *   4) 只追加：任何更新都走独立字段，不改写已采集的证据
 */
const crypto = require('crypto');
const prisma = require('../utils/prisma');
const logger = require('../utils/logger');
const { nowMs } = require('../config');

/** 本地 ID 生成，前缀保持短（不污染 config 的 idPrefixes） */
const shortId = (prefix, bytes = 6) => prefix + '_' + crypto.randomBytes(bytes).toString('hex');

const BODY_SAMPLE_MAX = 512;
const HEADERS_MAX = 2048;
const MASK_KEYS = /(authorization|cookie|set-cookie|password|passwd|pwd|secret|token|api[-_]?key|signature|sign)/i;
const MASK_VALUE = v => {
  const s = String(v == null ? '' : v);
  if (s.length <= 8) {
    return '***';
  }
  return s.slice(0, 4) + '***' + s.slice(-2);
};

const pad2 = n => String(n).padStart(2, '0');
/** 东八区事件编号：SEC-YYYYMMDD-HHMMSS-xxxx */
function nextEventNo(d = new Date()) {
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  const day = '' + t.getUTCFullYear() + pad2(t.getUTCMonth() + 1) + pad2(t.getUTCDate());
  const sec = '' + pad2(t.getUTCHours()) + pad2(t.getUTCMinutes()) + pad2(t.getUTCSeconds());
  return 'SEC-' + day + '-' + sec + '-' + crypto.randomBytes(2).toString('hex');
}

function sanitizeHeaders(headers = {}) {
  const out = {};
  for (const k of Object.keys(headers)) {
    const key = k.toLowerCase();
    if (key === 'x-forwarded-for' || key === 'x-real-ip') {
      out[key] = String(headers[k]).slice(0, 128);
      continue;
    }
    out[key] = MASK_KEYS.test(key) ? MASK_VALUE(headers[k]) : String(headers[k]).slice(0, 200);
  }
  const json = JSON.stringify(out);
  return json.length > HEADERS_MAX ? json.slice(0, HEADERS_MAX) + '…' : json;
}

/** body 脱敏 + 截断：只保留字符串/数字叶子，敏感键掩码 */
function sampleBody(body) {
  if (body == null || body === '') {
    return null;
  }
  const walk = (obj, depth = 0) => {
    if (depth > 4 || obj == null) {
      return undefined;
    }
    if (typeof obj === 'string') {
      return obj;
    }
    if (typeof obj === 'number' || typeof obj === 'boolean') {
      return obj;
    }
    if (Array.isArray(obj)) {
      return obj.slice(0, 5).map(v => walk(v, depth + 1));
    }
    if (typeof obj === 'object') {
      const o = {};
      for (const k of Object.getOwnPropertyNames(obj).slice(0, 20)) {
        o[k] = MASK_KEYS.test(k) ? MASK_VALUE(obj[k]) : walk(obj[k], depth + 1);
      }
      return o;
    }
    return undefined;
  };
  let json;
  try {
    json = JSON.stringify(walk(body));
  } catch (_e) {
    return '[unserializable]';
  }
  if (json == null) {
    return null;
  }
  return json.length > BODY_SAMPLE_MAX ? json.slice(0, BODY_SAMPLE_MAX) + '…' : json;
}

const sha256 = v =>
  crypto
    .createHash('sha256')
    .update(String(v == null ? '' : v))
    .digest('hex');

// 落库失败时的内存降级队列（最多 200 条，进程内）
const FALLBACK = [];
const FALLBACK_MAX = 200;
let fallbackWarned = false;

function pushFallback(event) {
  if (FALLBACK.length >= FALLBACK_MAX) {
    FALLBACK.shift();
  }
  FALLBACK.push(event);
  if (!fallbackWarned) {
    fallbackWarned = true;
    logger.warn(
      { type: 'security_sink_fallback', size: FALLBACK.length },
      '安全事件落库失败，已转内存队列（取证可能不完整）'
    );
  }
}

/**
 * 写入安全事件
 * @param {object} e 事件字段（未填的自动补齐）
 * @returns {Promise<{id:string,eventNo:string}|null>}
 */
async function record(e = {}) {
  const now = new Date();
  const row = {
    id: e.id || shortId('sec'),
    eventNo: e.eventNo || nextEventNo(now),
    category: e.category || 'intrusion',
    type: e.type || 'unknown',
    severity: e.severity || 'medium',
    action: e.action || 'logged',
    sourceIp: e.sourceIp ? String(e.sourceIp).slice(0, 64) : null,
    method: e.method ? String(e.method).slice(0, 10) : null,
    path: e.path ? String(e.path).slice(0, 1024) : null,
    queryString: e.queryString ? String(e.queryString).slice(0, 1024) : null,
    userAgent: e.userAgent ? String(e.userAgent).slice(0, 512) : null,
    referer: e.referer ? String(e.referer).slice(0, 512) : null,
    fingerprint: e.fingerprint ? String(e.fingerprint).slice(0, 128) : null,
    userId: e.userId ? String(e.userId).slice(0, 64) : null,
    matchedRule: e.matchedRule ? String(e.matchedRule).slice(0, 512) : null,
    headersJson: e.headersJson || null,
    bodySample: e.bodySample || null,
    payloadDigest: e.payloadDigest || null,
    traceId: e.traceId ? String(e.traceId).slice(0, 64) : null,
    disconnectMs: Number.isFinite(e.disconnectMs) ? Math.round(e.disconnectMs) : null,
    extraJson: e.extraJson || null,
    createdAt: now,
    ts: BigInt(nowMs())
  };
  try {
    await prisma.securityEvent.create({ data: row });
    return { id: row.id, eventNo: row.eventNo };
  } catch (err) {
    pushFallback(row);
    logger.error({ err: err && err.message, eventNo: row.eventNo, type: row.type }, 'security_event 写入失败');
    return null;
  }
}

/** 异步补写断开耗时（不阻塞响应路径） */
function patchDisconnectMs(id, ms) {
  if (!id) {
    return;
  }
  setImmediate(() => {
    prisma.securityEvent.update({ where: { id }, data: { disconnectMs: Math.round(ms) } }).catch(() => {});
  });
}

/** 冲刷降级队列（由 worker 定时调用） */
async function flushFallback(limit = 50) {
  if (!FALLBACK.length) {
    return 0;
  }
  const batch = FALLBACK.splice(0, limit);
  let ok = 0;
  for (const row of batch) {
    try {
      await prisma.securityEvent.create({ data: row });
      ok++;
    } catch (_e) {
      pushFallback(row);
    }
  }
  return ok;
}

const stats = () => ({ fallback: FALLBACK.length });

module.exports = {
  record,
  patchDisconnectMs,
  flushFallback,
  stats,
  sanitizeHeaders,
  sampleBody,
  sha256,
  nextEventNo,
  MASK_VALUE,
  shortId
};
