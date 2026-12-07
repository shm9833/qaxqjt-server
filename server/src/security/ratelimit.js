'use strict';
/**
 * 分级频率限制（固定窗口，进程内）
 *
 * 分层设计（与业务控制器内的细粒度限流互补，不重复计数同一维度）：
 *   global        300/min/IP   兜底，防整体洪水
 *   read          180/min/IP   查询类
 *   write          60/min/IP   写操作
 *   auth           10/min/IP   登录/验证码，配合暴力破解判定
 *   lotteryCheck   30/min/IP   抽奖资格查询
 *   lotteryDraw    15/min/IP   抽奖提交（另有单订单 8/10min 由控制器负责）
 *
 * 命中限流同样写 security_events（category=ratelimit），便于关联分析。
 */
const sink = require('./sink');
const riskConfig = require('./risk-config');

const SCOPES = {
  global: { windowMs: 60_000, max: 300 },
  read: { windowMs: 60_000, max: 180 },
  write: { windowMs: 60_000, max: 60 },
  auth: { windowMs: 60_000, max: 10 },
  lotteryCheck: { windowMs: 3_600_000, max: 120 },
  lotteryDraw: { windowMs: 60_000, max: 15 }
};

const buckets = new Map();
const MAX_KEYS = 100000;

function prune(now) {
  for (const [k, b] of buckets) {
    if (b.resetAt <= now) {
      buckets.delete(k);
    }
  }
}

function hit(key, max, windowMs) {
  const now = Date.now();
  if (buckets.size > MAX_KEYS) {
    prune(now);
  }
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + windowMs };
    buckets.set(key, b);
  }
  b.count += 1;
  return {
    allowed: b.count <= max,
    count: b.count,
    max,
    remaining: Math.max(0, max - b.count),
    retryAfter: Math.max(1, Math.ceil((b.resetAt - now) / 1000))
  };
}

function resolveScope(ctx, forced) {
  if (forced) {
    return forced;
  }
  const p = ctx.path || '';
  const m = ctx.method;
  // 注意：服务路由挂载为 Router({ prefix: '/v1' })，外部反代可能再加 /api，
  // 故前缀必须是可选的 (?:\/api)?，否则专用档位永远匹配不到而退化成 read/write。
  if (/^(?:\/api)?\/v1\/auth\/(login|sms|code|verify)/.test(p)) {
    return 'auth';
  }
  if (/^(?:\/api)?\/v1\/lottery\/draw/.test(p)) {
    return 'lotteryDraw';
  }
  if (/^(?:\/api)?\/v1\/lottery\/(check|rule)/.test(p)) {
    return 'lotteryCheck';
  }
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') {
    return 'read';
  }
  return 'write';
}

function clientKey(ctx, scopeName) {
  const ip = (ctx.ip || '').replace(/^::ffff:/, '') || 'unknown';
  // global 是兜底洪水防护，必须只按来源 IP 计数：
  // 若也按指纹分桶，攻击者每次请求换一个 x-device-fp 即可把 global 桶拆散，兜底形同虚设。
  if (scopeName === 'global') {
    return 'ip:' + ip;
  }
  const fp = ctx.get ? ctx.get('x-device-fp') : '';
  // 业务档位设备维度优先：同一设备换 IP 仍受限；无指纹时退回 IP
  return fp ? 'fp:' + String(fp).slice(0, 64) + '|ip:' + ip : 'ip:' + ip;
}

/**
 * @param {object} opts { disabled?:boolean, scope?:string, max?:number, windowMs?:number, writeEvent?:boolean }
 */
function rateLimit(opts = {}) {
  const disabled = opts.disabled != null ? opts.disabled : process.env.RATE_LIMIT_DISABLED === '1';

  return async function rateLimitMw(ctx, next) {
    if (disabled) {
      return next();
    }

    const scopeName = resolveScope(ctx, opts.scope);
    const preset = SCOPES[scopeName] || SCOPES.write;

    // 抽奖额度允许被风控配置覆盖（单设备单日额度在风控服务里更严格地判定）
    let max = opts.max != null ? opts.max : preset.max;
    let windowMs = opts.windowMs != null ? opts.windowMs : preset.windowMs;
    if (scopeName === 'lotteryCheck' || scopeName === 'lotteryDraw') {
      try {
        const cfg = await riskConfig.getActive();
        if (cfg) {
          if (scopeName === 'lotteryCheck') {
            // 按小时粒度：正常用户个位数，脚本枚举秒级撞墙
            max = Math.max(20, Number(cfg.ipHourlyCheckLimit) || 120);
            windowMs = 3_600_000;
          } else {
            max = Math.max(5, Number(cfg.ipDailyDrawLimit) * 2 || 6);
            windowMs = 60_000;
          }
        }
      } catch (_e) {
        /* 配置不可用时用预设值 */
      }
    }

    const key = scopeName + '|' + clientKey(ctx, scopeName);
    const r = hit(key, max, windowMs);

    ctx.set('X-RateLimit-Limit', String(r.max));
    ctx.set('X-RateLimit-Remaining', String(r.remaining));
    ctx.set('X-RateLimit-Scope', scopeName);

    if (!r.allowed) {
      ctx.set('Retry-After', String(r.retryAfter));
      if (opts.writeEvent !== false) {
        sink
          .record({
            category: 'ratelimit',
            type: 'rate_exceeded',
            severity: r.count > max * 2 ? 'high' : 'medium',
            action: 'throttled',
            sourceIp: (ctx.ip || '').replace(/^::ffff:/, ''),
            method: ctx.method,
            path: String(ctx.path || '').slice(0, 512),
            queryString: String(ctx.querystring || '').slice(0, 256),
            userAgent: String(ctx.get('user-agent') || '').slice(0, 256),
            fingerprint: ctx.get('x-device-fp') || null,
            matchedRule: scopeName + ':' + r.count + '>' + max,
            traceId: (ctx.state && ctx.state.traceId) || null
          })
          .catch(() => {});
      }
      ctx.status = 429;
      ctx.body = {
        ok: false,
        error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试', retryAfter: r.retryAfter },
        _trace: (ctx.state && ctx.state.traceId) || undefined
      };
      return;
    }

    return next();
  };
}

const stats = () => ({ keys: buckets.size, scopes: SCOPES });
const reset = () => buckets.clear();

// 定时清理，避免长尾 key 占用内存
let timer = null;
function startCleanup(intervalMs = 300_000) {
  if (timer) {
    return;
  }
  timer = setInterval(() => prune(Date.now()), intervalMs);
  if (timer.unref) {
    timer.unref();
  }
}
function stopCleanup() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { rateLimit, hit, clientKey, resolveScope, SCOPES, stats, reset, startCleanup, stopCleanup };
