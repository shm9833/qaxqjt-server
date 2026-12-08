'use strict';

/**
 * 外部系统入站签名校验（HMAC-SHA256）
 *
 * 约定请求头：
 *   x-inbound-key       密钥标识（默认 default）
 *   x-inbound-timestamp 毫秒时间戳
 *   x-inbound-nonce     一次性随机串（≤128）
 *   x-inbound-signature hex(HMAC-SHA256(secret, `${key}\n${timestamp}\n${nonce}\n${rawBody}`))
 *
 * 说明：nonce 防重放为进程内缓存，单实例（PM2 fork）下有效；
 * 若后续改 cluster 多实例，需要改为集中式存储（如 Redis/表）。
 */
const crypto = require('crypto');
const { env } = require('../../config');
const { BusinessError } = require('../../middleware/error-handler');

const _nonces = new Map();
const MAX_NONCE_ENTRIES = 5000;

function _fail(key, message) {
  throw new BusinessError(key, message);
}

function _prune(now) {
  if (_nonces.size < MAX_NONCE_ENTRIES) {
    return;
  }
  for (const [k, exp] of _nonces) {
    if (exp <= now) {
      _nonces.delete(k);
    }
  }
}

function verifySignature({ keyId, timestamp, nonce, signature, rawBody } = {}) {
  const secret = env.INBOUND_HMAC_SECRET;
  if (!secret) {
    _fail('INBOUND_HMAC_DISABLED', '入站签名未配置（INBOUND_HMAC_SECRET）');
  }
  const expectKey = env.INBOUND_HMAC_KEY_ID || 'default';
  if (String(keyId || '') !== expectKey) {
    _fail('INBOUND_SIGNATURE_INVALID', '密钥标识不匹配');
  }

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) {
    _fail('INBOUND_TIMESTAMP_INVALID', '缺少或非法的时间戳');
  }
  const tolerance = Number(env.INBOUND_HMAC_TOLERANCE_MS) || 300000;
  const now = Date.now();
  if (Math.abs(now - ts) > tolerance) {
    _fail('INBOUND_TIMESTAMP_INVALID', '时间戳超出允许窗口');
  }

  const n = String(nonce || '').trim();
  if (!n || n.length > 128) {
    _fail('INBOUND_SIGNATURE_INVALID', '缺少或过长的 nonce');
  }

  const sig = String(signature || '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sig)) {
    _fail('INBOUND_SIGNATURE_INVALID', '签名格式非法');
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${expectKey}\n${timestamp}\n${n}\n${rawBody || ''}`)
    .digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    _fail('INBOUND_SIGNATURE_INVALID', '签名校验失败');
  }

  _prune(now);
  const cacheKey = expectKey + ':' + n;
  if (_nonces.has(cacheKey)) {
    _fail('INBOUND_REPLAY', '重复请求（nonce 已使用）');
  }
  _nonces.set(cacheKey, now + tolerance);

  return { ok: true, keyId: expectKey };
}

function _resetNonceCache() {
  _nonces.clear();
}

module.exports = { verifySignature, _resetNonceCache };
