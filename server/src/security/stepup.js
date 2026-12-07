'use strict';
/**
 * 敏感操作二次验证（Step-up）
 *
 * 适用场景（可配置开启，默认关闭以免影响既有流程）：
 *   lottery.draw            抽奖（防代抽/脚本抽）
 *   lottery.payout.paid     奖金发放确认
 *   lottery.config.update   奖金规则变更
 *   conflict.resolve        刷奖冲突人工裁定
 *
 * 流程：
 *   1) POST /security/stepup/issue  → 生成 6 位码（生产应经短信网关下发），返回 challengeId
 *   2) POST /security/stepup/verify → 校验码，成功返回一次性 token（默认 5 分钟）
 *   3) 业务请求携带 X-StepUp-Token，中间件校验签名与场景匹配
 */
const crypto = require('crypto');
const prisma = require('../utils/prisma');
const riskConfig = require('./risk-config');
const sink = require('./sink');
const { env, nowMs } = require('../config');

const MASTER = process.env.SECURITY_SIGN_MASTER || env.JWT_ACCESS_SECRET || 'qaxqjt-sign-master-fallback';
const CODE_TTL_SEC = 300;
const TOKEN_TTL_SEC = 300;

const hash = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const genCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

function issueToken(userId, scene, ttlSec = TOKEN_TTL_SEC) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `${userId}|${scene}|${exp}`;
  const sig = crypto.createHmac('sha256', MASTER).update(payload).digest('hex').slice(0, 32);
  return Buffer.from(payload, 'utf8').toString('base64url') + '.' + sig;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') {
    return { ok: false, code: 'TOKEN_MISSING' };
  }
  const [b64, sig] = token.split('.');
  if (!b64 || !sig) {
    return { ok: false, code: 'TOKEN_MALFORMED' };
  }
  let payload;
  try {
    payload = Buffer.from(b64, 'base64url').toString('utf8');
  } catch (_e) {
    return { ok: false, code: 'TOKEN_MALFORMED' };
  }
  const expect = crypto.createHmac('sha256', MASTER).update(payload).digest('hex').slice(0, 32);
  if (!timingEq(expect, sig)) {
    return { ok: false, code: 'TOKEN_BAD_SIGN' };
  }
  const [userId, scene, exp] = payload.split('|');
  if (!exp || Number(exp) * 1000 < Date.now()) {
    return { ok: false, code: 'TOKEN_EXPIRED' };
  }
  return { ok: true, userId, scene };
}

function timingEq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) {
    return false;
  }
  return crypto.timingSafeEqual(x, y);
}

/** 生成挑战 */
async function issue({ userId, scene, channel = 'sms', target = null }) {
  const code = genCode();
  const salt = crypto.randomBytes(8).toString('hex');
  const row = await prisma.stepUpChallenge.create({
    data: {
      id: sink.shortId('stepup'),
      userId: String(userId),
      scene: String(scene),
      channel: String(channel),
      codeHash: salt + ':' + hash(salt + ':' + code),
      target: target ? String(target).slice(0, 64) : null,
      attempts: 0,
      maxAttempts: 5,
      expiresAt: new Date(Date.now() + CODE_TTL_SEC * 1000),
      ts: BigInt(nowMs())
    }
  });
  return {
    challengeId: row.id,
    expireAt: row.expiresAt,
    channel,
    // 仅演示/开发通道回传明文码；生产短信网关下发后应为 false
    delivered: channel !== 'demo',
    code: channel === 'demo' ? code : undefined
  };
}

/** 校验挑战码 */
async function verify({ userId, scene, challengeId, code }) {
  const ch = await prisma.stepUpChallenge.findFirst({
    where: { id: String(challengeId || ''), userId: String(userId || ''), scene: String(scene || '') }
  });
  if (!ch) {
    return { ok: false, code: 'CHALLENGE_NOT_FOUND' };
  }
  if (ch.consumedAt) {
    return { ok: false, code: 'CHALLENGE_CONSUMED' };
  }
  if (ch.expiresAt.getTime() < Date.now()) {
    return { ok: false, code: 'CHALLENGE_EXPIRED' };
  }
  if (ch.attempts >= ch.maxAttempts) {
    return { ok: false, code: 'CHALLENGE_LOCKED' };
  }

  const [salt, expect] = String(ch.codeHash).split(':');
  const got = hash(salt + ':' + String(code || ''));
  if (!timingEq(expect, got)) {
    await prisma.stepUpChallenge.update({ where: { id: ch.id }, data: { attempts: { increment: 1 } } });
    return { ok: false, code: 'CODE_INVALID', attempts: ch.attempts + 1 };
  }
  await prisma.stepUpChallenge.update({ where: { id: ch.id }, data: { consumedAt: new Date() } });
  return { ok: true, token: issueToken(userId, scene), expireIn: TOKEN_TTL_SEC };
}

/**
 * 中间件：要求已通过二次验证
 * @param {string|function} scene 场景名或 (ctx)=>scene
 * @param {object} opts { disabled:boolean }
 */
function requireStepUp(scene, opts = {}) {
  const disabled = opts.disabled != null ? opts.disabled : process.env.SECURITY_STEPUP_DISABLED === '1';
  return async function stepUpMw(ctx, next) {
    if (disabled) {
      return next();
    }
    const name = typeof scene === 'function' ? scene(ctx) : scene;
    if (!name) {
      return next();
    }

    let cfg;
    try {
      cfg = await riskConfig.getActive();
    } catch (_e) {
      cfg = null;
    }
    const scenes = cfg ? cfg.stepUpSceneList : [];
    if (!scenes.length || !scenes.includes(name)) {
      return next();
    }

    const token = ctx.get('x-stepup-token');
    const v = verifyToken(token);
    if (!v.ok) {
      sink
        .record({
          category: 'stepup',
          type: 'stepup_required',
          severity: 'low',
          action: 'blocked',
          sourceIp: (ctx.ip || '').replace(/^::ffff:/, ''),
          method: ctx.method,
          path: String(ctx.path || '').slice(0, 512),
          userId: (ctx.state && ctx.state.user && ctx.state.user.sub) || null,
          matchedRule: name + ':' + v.code,
          traceId: (ctx.state && ctx.state.traceId) || null
        })
        .catch(() => {});
      ctx.status = 401;
      ctx.body = { ok: false, error: { code: v.code, message: '该操作需要二次验证', scene: name } };
      return;
    }
    if (v.scene !== name) {
      ctx.status = 401;
      ctx.body = { ok: false, error: { code: 'TOKEN_SCENE_MISMATCH', message: '二次验证场景不匹配' } };
      return;
    }
    ctx.state.stepUp = { userId: v.userId, scene: v.scene };
    return next();
  };
}

async function purgeExpired() {
  const r = await prisma.stepUpChallenge
    .deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 3600_000) } } })
    .catch(() => ({ count: 0 }));
  return r.count;
}

module.exports = { issue, verify, requireStepUp, issueToken, verifyToken, purgeExpired, CODE_TTL_SEC, TOKEN_TTL_SEC };
