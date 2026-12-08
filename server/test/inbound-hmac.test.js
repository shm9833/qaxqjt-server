'use strict';

/**
 * 外部入站签名（HMAC-SHA256）单元测试
 * 覆盖：有效签名、篡改报文、时间戳过期、nonce 重放、密钥标识错误
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'file:./test-inbound-hmac.db';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.JWT_ISSUER = process.env.JWT_ISSUER || 'qaxqjt-cloud';
process.env.JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'qaxqjt-admin-front';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
process.env.INBOUND_HMAC_SECRET = 'test-inbound-secret';
process.env.INBOUND_HMAC_KEY_ID = 'partner-test';
process.env.INBOUND_HMAC_TOLERANCE_MS = '300000';

const crypto = require('crypto');
const { test } = require('node:test');
const assert = require('node:assert');
const { verifySignature, _resetNonceCache } = require('../src/services/inbound-message/hmac');

function sign({ key = 'partner-test', ts = Date.now(), nonce, body, secret = 'test-inbound-secret' }) {
  return crypto.createHmac('sha256', secret).update(`${key}\n${ts}\n${nonce}\n${body}`).digest('hex');
}

test('有效签名通过校验', () => {
  _resetNonceCache();
  const ts = Date.now();
  const nonce = 'n-ok-1';
  const body = '{"type":"external.event"}';
  const r = verifySignature({
    keyId: 'partner-test',
    timestamp: String(ts),
    nonce,
    signature: sign({ ts, nonce, body }),
    rawBody: body
  });
  assert.equal(r.ok, true);
});

test('报文被篡改 → 签名失败', () => {
  _resetNonceCache();
  const ts = Date.now();
  const nonce = 'n-bad-1';
  const sig = sign({ ts, nonce, body: '{"a":1}' });
  assert.throws(
    () => verifySignature({ keyId: 'partner-test', timestamp: String(ts), nonce, signature: sig, rawBody: '{"a":2}' }),
    err => err.key === 'INBOUND_SIGNATURE_INVALID'
  );
});

test('时间戳超出窗口 → 拒绝', () => {
  _resetNonceCache();
  const ts = Date.now() - 10 * 60 * 1000;
  const nonce = 'n-old-1';
  const body = '{}';
  assert.throws(
    () =>
      verifySignature({
        keyId: 'partner-test',
        timestamp: String(ts),
        nonce,
        signature: sign({ ts, nonce, body }),
        rawBody: body
      }),
    err => err.key === 'INBOUND_TIMESTAMP_INVALID'
  );
});

test('nonce 重放 → 拒绝', () => {
  _resetNonceCache();
  const ts = Date.now();
  const nonce = 'n-replay-1';
  const body = '{}';
  const sig = sign({ ts, nonce, body });
  verifySignature({ keyId: 'partner-test', timestamp: String(ts), nonce, signature: sig, rawBody: body });
  assert.throws(
    () => verifySignature({ keyId: 'partner-test', timestamp: String(ts), nonce, signature: sig, rawBody: body }),
    err => err.key === 'INBOUND_REPLAY'
  );
});

test('密钥标识错误 → 拒绝', () => {
  _resetNonceCache();
  const ts = Date.now();
  const nonce = 'n-key-1';
  const body = '{}';
  assert.throws(
    () =>
      verifySignature({
        keyId: 'other',
        timestamp: String(ts),
        nonce,
        signature: sign({ key: 'other', ts, nonce, body }),
        rawBody: body
      }),
    err => err.key === 'INBOUND_SIGNATURE_INVALID'
  );
});
