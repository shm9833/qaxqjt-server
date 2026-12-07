'use strict';

/**
 * src/controllers/forgot.js —— 邮箱验证码找回密码（无鉴权）
 *
 * POST /v1/admin/forgot/send-email  { email, scene }
 * POST /v1/admin/forgot/reset       { email, sceneToken, emailCode, newPassword, confirmPassword }
 *
 * 安全约束：
 *   - 验证码仅存哈希，5 分钟有效，一次性使用，最多 5 次尝试；
 *   - 同邮箱 60 秒 1 次、同 IP 每天 20 次（内存计数，进程重启清零）；
 *   - 无论邮箱是否存在均返回相同结构，避免账号枚举；
 *   - 重置成功后吊销该账号全部会话，并写审计（不含验证码/密码）。
 */

const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { success } = require('../utils/response');
const { hashPassword } = require('../utils/crypto');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const { sendMail, isMailerReady } = require('../services/smtp-sender');
const logger = require('../utils/logger');
const { nowMs } = require('../config');

const CODE_TTL_MS = 5 * 60 * 1000;
const EMAIL_INTERVAL_MS = 60 * 1000;
const IP_DAILY_LIMIT = 20;
const MAX_ATTEMPTS = 5;

/** sceneToken -> { email, accountId, codeHash, expiresAt, attempts, usedAt } */
const codes = new Map();
/** email -> lastSentAt */
const lastByEmail = new Map();
/** email -> lastUsernameSentAt */
const lastUsernameByEmail = new Map();
/** ip -> { day, count } */
const ipDaily = new Map();

setInterval(
  () => {
    const now = Date.now();
    for (const [k, v] of codes) {
      if (v.expiresAt + 60 * 1000 < now) {
        codes.delete(k);
      }
    }
    for (const [k, ts] of lastByEmail) {
      if (ts + 10 * 60 * 1000 < now) {
        lastByEmail.delete(k);
      }
    }
    for (const [k, ts] of lastUsernameByEmail) {
      if (ts + 10 * 60 * 1000 < now) {
        lastUsernameByEmail.delete(k);
      }
    }
  },
  10 * 60 * 1000
).unref();

function normalizeEmail(v) {
  return String(v || '')
    .trim()
    .toLowerCase();
}
function isEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 120;
}
function hashCode(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}
function maskEmail(v) {
  const [n, d] = String(v).split('@');
  if (!d) {
    return '***';
  }
  return (n.length <= 2 ? n[0] + '*' : n.slice(0, 2) + '***') + '@' + d;
}
function clientIp(ctx) {
  const xff = String(ctx.get('x-forwarded-for') || '')
    .split(',')[0]
    .trim();
  return xff || ctx.ip || 'unknown';
}
function today() {
  return new Date().toISOString().slice(0, 10);
}
function hitIp(ip) {
  const d = today();
  const rec = ipDaily.get(ip);
  if (!rec || rec.day !== d) {
    ipDaily.set(ip, { day: d, count: 1 });
    return true;
  }
  if (rec.count >= IP_DAILY_LIMIT) {
    return false;
  }
  rec.count += 1;
  return true;
}

/**
 * 发信失败时归还本次占用的限流配额。
 * 服务端故障期间没有真正发出邮件，不应消耗用户 60 秒冷却与每日 20 次配额；
 * 否则管理员刚修好授权码，用户仍被「请 60 秒后再试 / 今日次数已达上限」挡住。
 */
function rollbackRateLimit(ip, email, lastMap) {
  const rec = ipDaily.get(ip);
  if (rec && rec.day === today()) {
    rec.count = Math.max(0, rec.count - 1);
    if (rec.count === 0) {
      ipDaily.delete(ip);
    }
  }
  if (lastMap && email) {
    lastMap.delete(email);
  }
}
async function findAccountsByEmail(email) {
  const rows = await prisma.accountsV2.findMany({
    where: { status: 'active', email: { not: null } },
    select: { id: true, username: true, email: true }
  });
  return rows.filter(r => normalizeEmail(r.email) === email);
}
async function findAccountByEmail(email) {
  const rows = await findAccountsByEmail(email);
  return rows[0] || null;
}
/** 邮件中的站点地址：桌面端指向本机，生产端指向官网 */
function publicBaseUrl() {
  const explicit = String(process.env.QAXQJT_PUBLIC_URL || '').trim();
  if (explicit) {
    return explicit.replace(/\/+$/, '');
  }
  const base = String(process.env.APP_BASE_URL || '').trim();
  if (base) {
    return base.replace(/\/+$/, '');
  }
  return 'https://www.qaxqjt.cn';
}
function resetLink(email, sceneToken) {
  return (
    publicBaseUrl() +
    '/admin/login.html?reset=1&email=' +
    encodeURIComponent(email) +
    '&token=' +
    encodeURIComponent(sceneToken)
  );
}
async function revokeSessions(accountId) {
  try {
    await prisma.adminSession.deleteMany({ where: { accountId } });
  } catch (_) {
    /* 会话清理失败不阻断改密主流程 */
  }
}

const sendEmail = async ctx => {
  const email = normalizeEmail(ctx.request.body && ctx.request.body.email);
  if (!isEmail(email)) {
    throw new BusinessError('VALIDATION_ERROR', '请输入有效的邮箱地址');
  }

  const ip = clientIp(ctx);
  if (!hitIp(ip)) {
    throw new BusinessError('RATE_LIMITED', '今日发送次数已达上限，请明天再试');
  }

  const last = lastByEmail.get(email) || 0;
  if (Date.now() - last < EMAIL_INTERVAL_MS) {
    throw new BusinessError('RATE_LIMITED', '发送过于频繁，请 60 秒后再试');
  }
  lastByEmail.set(email, Date.now());

  if (!isMailerReady()) {
    rollbackRateLimit(ip, email, lastByEmail);
    ctx.status = 503;
    ctx.body = { ok: false, error: { code: 'MAIL_NOT_CONFIGURED', message: '邮件服务未配置，请联系系统管理员' } };
    return;
  }

  const account = await findAccountByEmail(email);
  const sceneToken = 'sct_' + nanoid(24);
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const expiresAt = Date.now() + CODE_TTL_MS;
  codes.set(sceneToken, {
    email,
    accountId: account ? account.id : null,
    codeHash: hashCode(code),
    expiresAt,
    attempts: 0,
    usedAt: 0
  });

  if (account) {
    try {
      await sendMail({
        to: email,
        subject: '秦安县秦剧团 · 找回密码验证码',
        text: [
          '您好：',
          '',
          '您正在找回秦安县秦剧团云端预约系统的登录密码。',
          '验证码：' + code,
          '有效期：5 分钟，仅可使用一次。',
          '',
          '也可以直接点击下面的链接设置新密码（5 分钟内有效）：',
          resetLink(email, sceneToken),
          '',
          '如非本人操作，请忽略本邮件，您的密码不会被修改。',
          '',
          '秦安县秦剧团文化演出有限公司'
        ].join('\n')
      });
    } catch (e) {
      codes.delete(sceneToken);
      rollbackRateLimit(ip, email, lastByEmail);
      logger.warn(
        { code: e.code || 'MAIL_SEND_FAILED', phase: e.smtpPhase || '', err: e.message },
        '找回密码验证码邮件发送失败'
      );
      ctx.status = 503;
      ctx.body = { ok: false, error: { code: 'MAIL_SEND_FAILED', message: '验证码邮件发送失败，请稍后再试' } };
      return;
    }
  }

  return success(ctx, { sceneToken, expiresAt });
};

/** 通过登记邮箱找回用户名（无论邮箱是否存在均返回同一结构） */
const sendUsername = async ctx => {
  const email = normalizeEmail(ctx.request.body && ctx.request.body.email);
  if (!isEmail(email)) {
    throw new BusinessError('VALIDATION_ERROR', '请输入有效的邮箱地址');
  }

  const ip = clientIp(ctx);
  if (!hitIp(ip)) {
    throw new BusinessError('RATE_LIMITED', '今日发送次数已达上限，请明天再试');
  }
  const last = lastUsernameByEmail.get(email) || 0;
  if (Date.now() - last < EMAIL_INTERVAL_MS) {
    throw new BusinessError('RATE_LIMITED', '发送过于频繁，请 60 秒后再试');
  }
  lastUsernameByEmail.set(email, Date.now());

  if (!isMailerReady()) {
    rollbackRateLimit(ip, email, lastUsernameByEmail);
    ctx.status = 503;
    ctx.body = { ok: false, error: { code: 'MAIL_NOT_CONFIGURED', message: '邮件服务未配置，请联系系统管理员' } };
    return;
  }

  const accounts = await findAccountsByEmail(email);
  if (accounts.length) {
    try {
      await sendMail({
        to: email,
        subject: '秦安县秦剧团 · 用户名找回',
        text: [
          '您好：',
          '',
          '您正在找回秦安县秦剧团云端预约系统的登录用户名。',
          '已登记该邮箱的账号：',
          ...accounts.map(a => '  · 用户名：' + a.username),
          '',
          '请使用以上用户名登录；如忘记密码，可在登录页点击「找回密码」。',
          '',
          '如非本人操作，请忽略本邮件。',
          '',
          '秦安县秦剧团文化演出有限公司'
        ].join('\n')
      });
    } catch (e) {
      rollbackRateLimit(ip, email, lastUsernameByEmail);
      logger.warn(
        { code: e.code || 'MAIL_SEND_FAILED', phase: e.smtpPhase || '', err: e.message },
        '用户名找回邮件发送失败'
      );
      ctx.status = 503;
      ctx.body = { ok: false, error: { code: 'MAIL_SEND_FAILED', message: '用户名邮件发送失败，请稍后再试' } };
      return;
    }
  }

  return success(ctx, { sent: true });
};

const reset = async ctx => {
  const body = ctx.request.body || {};
  const email = normalizeEmail(body.email);
  const sceneToken = String(body.sceneToken || '').trim();
  const linkToken = String(body.linkToken || '').trim();
  const emailCode = String(body.emailCode || '').trim();
  const newPassword = String(body.newPassword || '');
  const confirmPassword = String(body.confirmPassword || '');
  const viaLink = Boolean(linkToken && linkToken === sceneToken);

  if (!isEmail(email) || !sceneToken) {
    throw new BusinessError('VALIDATION_ERROR', '参数不完整');
  }
  if (!viaLink && !/^\d{6}$/.test(emailCode)) {
    throw new BusinessError('VALIDATION_ERROR', '请输入 6 位邮箱验证码');
  }
  if (newPassword.length < 8 || newPassword.length > 64) {
    throw new BusinessError('VALIDATION_ERROR', '新密码长度需为 8~64 位');
  }
  if (!/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
    throw new BusinessError('VALIDATION_ERROR', '新密码需同时包含字母和数字');
  }
  if (newPassword !== confirmPassword) {
    throw new BusinessError('VALIDATION_ERROR', '两次输入的密码不一致');
  }

  const entry = codes.get(sceneToken);
  if (!entry || entry.usedAt || entry.email !== email) {
    throw new BusinessError('VALIDATION_ERROR', '验证码已失效，请重新获取');
  }
  if (Date.now() > entry.expiresAt) {
    codes.delete(sceneToken);
    throw new BusinessError('VALIDATION_ERROR', '验证码已过期，请重新获取');
  }
  if (!viaLink) {
    if (entry.attempts >= MAX_ATTEMPTS) {
      codes.delete(sceneToken);
      throw new BusinessError('RATE_LIMITED', '尝试次数过多，请重新获取验证码');
    }
    entry.attempts += 1;

    const actual = Buffer.from(hashCode(emailCode), 'hex');
    const expect = Buffer.from(entry.codeHash, 'hex');
    if (actual.length !== expect.length || !crypto.timingSafeEqual(actual, expect)) {
      throw new BusinessError('VALIDATION_ERROR', '验证码错误');
    }
  }
  if (!entry.accountId) {
    throw new BusinessError('VALIDATION_ERROR', '验证码已失效，请重新获取');
  }

  const passwordHash = await hashPassword(newPassword);
  await prisma.accountsV2.update({
    where: { id: entry.accountId },
    data: {
      passwordHash,
      forcePwdChange: false,
      failedLoginCount: 0,
      lockedUntil: null,
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  await revokeSessions(entry.accountId);
  entry.usedAt = Date.now();
  codes.delete(sceneToken);

  await audit({
    ctx,
    module: 'iam',
    action: 'ACCOUNT_FORGOT_PWD',
    targetId: entry.accountId,
    detail: { via: viaLink ? 'email_link' : 'email', emailMasked: maskEmail(email) }
  });

  return success(ctx, { goLoginIn: 3 });
};

module.exports = { sendEmail, sendUsername, reset };
