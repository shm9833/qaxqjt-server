'use strict';
/**
 * 请求签名校验（HMAC-SHA256 + 时间戳 + nonce 防重放）
 *
 * 设计要点：
 *   1) 密钥不落库、不下发长期密钥：handshake 下发的是短期派生密钥（默认 300s 轮换），
 *      由 master + keyId + ip + ua + 时间窗 派生，服务端无状态可重算
 *   2) nonce 双层去重：进程内 LRU（快）+ DB 唯一索引（跨进程/重启兜底）
 *   3) 模式可切：monitor（默认，只记录不拦）/ enforce（强制校验）
 *      —— 生产环境在没有前端灰度完成前强制拦截会打挂业务，故默认 monitor
 *   4) 只保护写操作，GET 不参与签名（无副作用）
 */
const crypto = require('crypto');
const prisma = require('../utils/prisma');
const riskConfig = require('./risk-config');
const sink = require('./sink');
const logger = require('../utils/logger');
const { env, nowMs } = require('../config');

const MASTER = process.env.SECURITY_SIGN_MASTER || env.JWT_ACCESS_SECRET || 'qaxqjt-sign-master-fallback';
const SECRET_TTL_SEC = 300;
const NONCE_MEM_MAX = 50000;

const sha256 = v =>
  crypto
    .createHash('sha256')
    .update(String(v == null ? '' : v))
    .digest('hex');

function timingSafeEqualHex(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) {
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

/** 派生短期签名密钥 */
function deriveSecret(keyId, ip, ua, slot) {
  const material = [keyId, sha256(ip).slice(0, 16), sha256(ua).slice(0, 16), slot].join('|');
  return crypto.createHmac('sha256', MASTER).update(material).digest('hex');
}

/** 下发握手密钥 */
function issueHandshake(keyId, ip, ua) {
  const slot = Math.floor(Date.now() / 1000 / SECRET_TTL_SEC);
  return {
    keyId,
    secret: deriveSecret(keyId, ip, ua, slot),
    alg: 'HMAC-SHA256',
    ttl: SECRET_TTL_SEC,
    expireAt: (slot + 1) * SECRET_TTL_SEC
  };
}

/** 客户端签名载荷：method \n path \n ts \n nonce \n sha256(body) */
function buildPayload(method, path, ts, nonce, bodyHash) {
  return [String(method).toUpperCase(), path, String(ts), String(nonce), bodyHash].join('\n');
}

function signWith(secret, payload) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * 校验签名（纯计算部分，DB nonce 由中间件负责）
 */
function verifySignature(input) {
  const { keyId, ip, ua, ts, nonce, sign, method, path, body, skewSec } = input;
  if (!keyId || !ts || !nonce || !sign) {
    return { ok: false, code: 'SIGN_MISSING' };
  }
  const now = Math.floor(Date.now() / 1000);
  const skew = Number(skewSec) || 300;
  if (!Number.isFinite(Number(ts)) || Math.abs(now - Number(ts)) > skew) {
    return { ok: false, code: 'SIGN_TS_SKEW' };
  }

  const bodyHash = sha256(typeof body === 'string' ? body : JSON.stringify(body == null ? '' : body));
  const payload = buildPayload(method, path, ts, nonce, bodyHash);
  const slot = Math.floor(Number(ts) / SECRET_TTL_SEC);
  for (const s of [slot, slot - 1, slot + 1]) {
    const secret = deriveSecret(keyId, ip, ua, s);
    if (timingSafeEqualHex(signWith(secret, payload), sign)) {
      return { ok: true };
    }
  }
  return { ok: false, code: 'SIGN_INVALID' };
}

// ---------------- nonce 去重 ----------------
const nonceMem = new Map();

function rememberNonce(key, ttlMs) {
  const t = Date.now();
  if (nonceMem.size > NONCE_MEM_MAX) {
    let i = 0;
    for (const [k, exp] of nonceMem) {
      if (exp <= t || i > 5000) {
        nonceMem.delete(k);
        i++;
      }
    }
  }
  nonceMem.set(key, t + ttlMs);
}

function seenNonce(key) {
  const exp = nonceMem.get(key);
  if (!exp) {
    return false;
  }
  if (exp <= Date.now()) {
    nonceMem.delete(key);
    return false;
  }
  return true;
}

async function claimNonceDb(nonce, clientId, path, ttlSec) {
  const exp = new Date(Date.now() + ttlSec * 1000);
  try {
    await prisma.requestNonce.create({
      data: {
        id: sink.shortId('nonce'),
        nonce: String(nonce).slice(0, 128),
        clientId: clientId ? String(clientId).slice(0, 64) : null,
        path: path ? String(path).slice(0, 256) : null,
        expiresAt: exp,
        ts: BigInt(nowMs())
      }
    });
    return true;
  } catch (e) {
    // P2002 = 唯一键冲突 → 重放
    if (e && e.code === 'P2002') {
      return false;
    }
    // 其他错误不阻断主链路（fail-open 仅在 DB 故障时），但记录
    logger.warn({ err: e && e.message }, 'nonce 落库失败，降级为内存判重');
    return true;
  }
}

async function purgeExpiredNonces() {
  const r = await prisma.requestNonce
    .deleteMany({ where: { expiresAt: { lt: new Date() } } })
    .catch(() => ({ count: 0 }));
  return r.count;
}

// 路由实际挂载为 /v1，外部反代可能带 /api 前缀，故 (?:\/api)? 必须可选
const DEFAULT_SCOPE = [
  /^(?:\/api)?\/v1\/lottery\/(draw|accounts\/[^/]+\/(settle|void)|payouts\/[^/]+\/(mark-paid|retry)|config|conflicts\/[^/]+\/resolve)/
];

/**
 * @param {object} opts { scope: RegExp[], mode: 'monitor'|'enforce', disabled: boolean }
 */
function signatureMiddleware(opts = {}) {
  const scope = opts.scope || DEFAULT_SCOPE;
  const forcedMode = opts.mode || process.env.SECURITY_SIGNATURE_MODE || 'monitor';
  const disabled = opts.disabled != null ? opts.disabled : process.env.SECURITY_SIGNATURE_DISABLED === '1';

  return async function signature(ctx, next) {
    if (disabled) {
      return next();
    }
    if (ctx.method === 'GET' || ctx.method === 'HEAD' || ctx.method === 'OPTIONS') {
      return next();
    }
    if (!scope.some(re => re.test(ctx.path))) {
      return next();
    }

    let cfg;
    try {
      cfg = await riskConfig.getActive();
    } catch (_e) {
      cfg = null;
    }
    if (cfg && cfg.signatureEnabled === false) {
      return next();
    }

    const mode = forcedMode;
    const ip = (ctx.ip || '').replace(/^::ffff:/, '');
    const ua = ctx.get('user-agent') || '';
    const keyId = ctx.get('x-sign-key') || '';
    const ts = ctx.get('x-sign-ts') || '';
    const nonce = ctx.get('x-sign-nonce') || '';
    const sign = ctx.get('x-sign') || '';

    const body = ctx.request ? ctx.request.body : undefined;

    const recordFail = async (code, severity) => {
      await sink
        .record({
          category: 'signature',
          type: code === 'SIGN_TS_SKEW' ? 'ts_skew' : code === 'SIGN_REPLAY' ? 'replay' : 'bad_signature',
          severity,
          action: mode === 'enforce' ? 'blocked' : 'logged',
          sourceIp: ip,
          method: ctx.method,
          path: String(ctx.path || '').slice(0, 1024),
          queryString: String(ctx.querystring || '').slice(0, 512),
          userAgent: ua.slice(0, 512),
          fingerprint: ctx.get('x-device-fp') || null,
          userId: (ctx.state && ctx.state.user && ctx.state.user.sub) || null,
          matchedRule: code,
          headersJson: sink.sanitizeHeaders(ctx.headers || {}),
          bodySample: sink.sampleBody(body),
          traceId: (ctx.state && ctx.state.traceId) || null,
          extraJson: JSON.stringify({ keyId: keyId || null, ts: ts || null, nonce: nonce || null })
        })
        .catch(() => {});
    };

    if (!keyId || !ts || !nonce || !sign) {
      await recordFail('SIGN_MISSING', 'low');
      if (mode === 'enforce') {
        ctx.status = 401;
        ctx.body = { ok: false, error: { code: 'SIGN_REQUIRED', message: '该操作需要请求签名' } };
        return;
      }
      return next();
    }

    const v = verifySignature({
      keyId,
      ip,
      ua,
      ts,
      nonce,
      sign,
      method: ctx.method,
      path: ctx.path,
      body,
      skewSec: cfg ? cfg.signatureSkewSec : 300
    });
    if (!v.ok) {
      await recordFail(v.code, v.code === 'SIGN_TS_SKEW' ? 'medium' : 'high');
      if (mode === 'enforce') {
        ctx.status = 401;
        ctx.body = { ok: false, error: { code: v.code, message: '请求签名校验未通过' } };
        return;
      }
      return next();
    }

    // nonce 防重放
    const nonceKey = keyId + ':' + nonce;
    if (seenNonce(nonceKey)) {
      await recordFail('SIGN_REPLAY', 'high');
      if (mode === 'enforce') {
        ctx.status = 401;
        ctx.body = { ok: false, error: { code: 'SIGN_REPLAY', message: '请求已被处理过（nonce 重复）' } };
        return;
      }
      return next();
    }
    const ttlSec = cfg ? cfg.nonceTtlSec : 600;
    rememberNonce(nonceKey, ttlSec * 1000);
    const claimed = await claimNonceDb(nonce, keyId, ctx.path, ttlSec);
    if (!claimed) {
      await recordFail('SIGN_REPLAY', 'high');
      if (mode === 'enforce') {
        ctx.status = 401;
        ctx.body = { ok: false, error: { code: 'SIGN_REPLAY', message: '请求已被处理过（nonce 重复）' } };
        return;
      }
    }

    ctx.state.signVerified = true;
    return next();
  };
}

module.exports = {
  signatureMiddleware,
  verifySignature,
  issueHandshake,
  deriveSecret,
  buildPayload,
  signWith,
  sha256,
  purgeExpiredNonces,
  seenNonce,
  rememberNonce,
  SECRET_TTL_SEC
};
