'use strict';
/**
 * 入侵检测与实时响应中间件
 *
 * 响应策略（按风险分级）：
 *   - 命中 sqli / scanner / path_traversal / command_injection 或评分达阈值 → 采集快照 + 落库 → socket.destroy()
 *   - 命中 xss / ssti / prototype_pollution（可能来自正常富文本）→ 采集 + 落库 → 403 拒绝，不断连
 *   - 已封禁 IP 再次访问 → 极速断连（不重复解析，避免攻击者消耗 CPU）
 *
 * 断连耗时口径：t0=进入中间件 → destroy 调用返回，单位毫秒，写入 security_events.disconnect_ms
 */
const { inspectRequest } = require('./rules');
const sink = require('./sink');
const logger = require('../utils/logger');

const BLOCK_TTL_MS = 10 * 60 * 1000;
const BLOCK_MAX = 20000;
const blockedIps = new Map();

const stat = { total: 0, disconnected: 0, blocked: 0, lastAt: null, lastMs: null };

const getStats = () => ({ ...stat, blacklistSize: blockedIps.size });

function pruneBlacklist() {
  const t = Date.now();
  for (const [ip, exp] of blockedIps) {
    if (exp <= t) {
      blockedIps.delete(ip);
    }
  }
}

function isIpBlocked(ip) {
  if (!ip) {
    return false;
  }
  const exp = blockedIps.get(ip);
  if (!exp) {
    return false;
  }
  if (exp <= Date.now()) {
    blockedIps.delete(ip);
    return false;
  }
  return true;
}

function blockIp(ip, ttlMs = BLOCK_TTL_MS) {
  if (!ip) {
    return;
  }
  if (blockedIps.size >= BLOCK_MAX) {
    pruneBlacklist();
  }
  if (blockedIps.size >= BLOCK_MAX) {
    let i = 0;
    for (const k of blockedIps.keys()) {
      blockedIps.delete(k);
      if (++i >= 1000) {
        break;
      }
    }
  }
  blockedIps.set(ip, Date.now() + ttlMs);
}

const unblockIp = ip => blockedIps.delete(ip);

const IP_RE = /^[0-9a-fA-F:.]{3,64}$/;

/** 回环地址：反代未透传 XFF 时所有请求都会显示为回环，不能据此封禁 */
const isLoopback = ip => {
  const s = String(ip || '');
  return s === '' || s === '127.0.0.1' || s === '::1' || s.startsWith('127.') || s === '::ffff:127.0.0.1';
};

function resolveIp(ctx) {
  const xff = ctx.get ? ctx.get('x-forwarded-for') : '';
  let ip = '';
  if (xff) {
    ip = String(xff).split(',')[0].trim();
  }
  if (!ip) {
    ip = ctx.ip || (ctx.req && ctx.req.socket && ctx.req.socket.remoteAddress) || '';
  }
  return IP_RE.test(ip) ? ip : '';
}

function capture(ctx, result, willDisconnect) {
  const req = (ctx.req && ctx.req.raw) || ctx.req || {};
  const headers = req.headers || {};
  const body = ctx.request ? ctx.request.body : undefined;
  const rawForDigest = [ctx.method, ctx.originalUrl || ctx.url, JSON.stringify(safe(body))].join(' ');
  return {
    category: 'intrusion',
    type: result.hits[0] ? result.hits[0].type : 'unknown',
    severity: result.severity,
    action: willDisconnect ? 'disconnected' : 'blocked',
    sourceIp: resolveIp(ctx),
    method: ctx.method,
    path: String(ctx.path || '').slice(0, 1024),
    queryString: String(ctx.querystring || '').slice(0, 1024),
    userAgent: String(headers['user-agent'] || '').slice(0, 512),
    referer: String(headers.referer || headers.referrer || '').slice(0, 512),
    fingerprint: ctx.get ? ctx.get('x-device-fp') || null : null,
    userId: (ctx.state && ctx.state.user && ctx.state.user.sub) || null,
    matchedRule: result.hits.map(h => h.ruleId).join(','),
    headersJson: sink.sanitizeHeaders(headers),
    bodySample: sink.sampleBody(body),
    payloadDigest: sink.sha256(rawForDigest),
    traceId: (ctx.state && ctx.state.traceId) || null,
    extraJson: JSON.stringify({
      score: result.score,
      hits: result.hits,
      xffRaw: String(headers['x-forwarded-for'] || '').slice(0, 200)
    })
  };
}

function safe(v) {
  try {
    return JSON.parse(JSON.stringify(v == null ? null : v));
  } catch (_e) {
    return '[unserializable]';
  }
}

/**
 * 立即断开连接。返回 true 表示已通过 socket 销毁（客户端将收到连接重置）
 */
function hardClose(ctx) {
  let sock;
  try {
    sock = (ctx.req && ctx.req.socket) || ctx.socket || null;
  } catch (_e) {
    sock = null;
  }
  try {
    ctx.respond = false;
  } catch (_e) {
    /* ignore */
  }
  try {
    if (sock && !sock.destroyed) {
      if (typeof sock.setNoDelay === 'function') {
        sock.setNoDelay(true);
      }
      // 直接销毁，不发 FIN 正常关闭：攻击者拿到的是连接重置，无可利用的响应体
      sock.destroy();
      return true;
    }
  } catch (e) {
    logger.warn({ err: e && e.message }, 'socket destroy 失败');
  }
  try {
    ctx.status = 403;
    ctx.body = {
      ok: false,
      error: { code: 'INTRUSION_BLOCKED', message: '请求已被安全策略终止' },
      _trace: ctx.state && ctx.state.traceId
    };
  } catch (_e) {
    /* ignore */
  }
  return false;
}

/**
 * @param {object} [options] { disabled?:boolean, enabled?:()=>Promise<boolean> }
 */
function intrusionMiddleware(options = {}) {
  const envDisabled = process.env.SECURITY_INTRUSION_DISABLED === '1';
  const disabled = options.disabled != null ? options.disabled : envDisabled;

  return async function intrusion(ctx, next) {
    if (disabled) {
      return next();
    }

    // 开关来自风控配置时必须不阻塞主链路：读取失败按开启处理（安全优先 fail-closed）
    let cfgOn = true;
    let cfgDisconnect = true;
    try {
      if (typeof options.enabled === 'function') {
        const c = await options.enabled();
        if (c) {
          cfgOn = c.intrusionEnabled !== false;
          cfgDisconnect = c.intrusionDisconnect !== false;
        }
      }
    } catch (_e) {
      cfgOn = true;
    }
    if (!cfgOn) {
      return next();
    }

    const ip = resolveIp(ctx);

    // 已封禁：最快路径，不解析规则
    if (isIpBlocked(ip)) {
      const t0 = process.hrtime.bigint();
      sink
        .record({
          category: 'intrusion',
          type: 'ip_blocked',
          severity: 'high',
          action: 'disconnected',
          sourceIp: ip,
          method: ctx.method,
          path: String(ctx.path || '').slice(0, 1024),
          userAgent: String(ctx.get('user-agent') || '').slice(0, 512),
          matchedRule: 'blacklist',
          traceId: (ctx.state && ctx.state.traceId) || null
        })
        .catch(() => {});
      hardClose(ctx);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      stat.total++;
      stat.disconnected++;
      stat.lastAt = Date.now();
      stat.lastMs = Math.round(ms * 100) / 100;
      return;
    }

    const t0 = process.hrtime.bigint();
    const result = inspectRequest({
      method: ctx.method,
      path: ctx.path,
      query: ctx.querystring,
      body: ctx.request ? ctx.request.body : undefined,
      userAgent: ctx.get('user-agent'),
      referer: ctx.get('referer')
    });

    if (!result.hits.length) {
      return next();
    }

    // 回环且无 XFF：视为本机/运维流量（含健康检查、反代未透传场景），只记录并拒绝，不销毁连接也不封禁
    const xff = ctx.get('x-forwarded-for') || '';
    const trustedLoopback = isLoopback(ip) && !xff;
    const willDisconnect = result.disconnect && cfgDisconnect && !trustedLoopback;

    const snap = capture(ctx, result, willDisconnect);
    const t1 = process.hrtime.bigint();
    const saved = await sink.record({ ...snap, disconnectMs: Number(t1 - t0) / 1e6 });

    stat.total++;
    stat.lastAt = Date.now();

    if (willDisconnect) {
      blockIp(ip, BLOCK_TTL_MS);
      const t2 = process.hrtime.bigint();
      hardClose(ctx);
      const ms = Number(t2 - t0) / 1e6;
      stat.disconnected++;
      stat.lastMs = Math.round(ms * 100) / 100;
      if (saved) {
        sink.patchDisconnectMs(saved.id, ms);
      }
      logger.warn(
        { type: 'intrusion_disconnect', ip, rules: snap.matchedRule, score: result.score, ms: Math.round(ms) },
        '检测到入侵特征，已断开连接'
      );
      return;
    }

    // 记录但不断连：明确拒绝该请求
    stat.blocked++;
    stat.lastMs = Math.round((Number(process.hrtime.bigint() - t0) / 1e6) * 100) / 100;
    ctx.status = 403;
    ctx.body = {
      ok: false,
      error: { code: 'REQUEST_REJECTED', message: '请求包含不安全内容，已被拒绝' },
      _trace: (ctx.state && ctx.state.traceId) || undefined
    };
    logger.warn({ type: 'intrusion_blocked', ip, rules: snap.matchedRule }, '请求被安全策略拒绝');
    return;
  };
}

module.exports = {
  intrusionMiddleware,
  hardClose,
  blockIp,
  unblockIp,
  isIpBlocked,
  getStats,
  resolveIp,
  pruneBlacklist,
  isLoopback
};
