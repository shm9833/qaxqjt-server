'use strict';

/**
 * src/controllers/accounts.js —— 账号 CRUD
 * GET    /v1/accounts         列表（分页+关键字）
 * POST   /v1/accounts         新建（密码必填，bcrypt 存储）
 * GET    /v1/accounts/:id     详情
 * PATCH  /v1/accounts/:id     修改（密码不传则不改）
 * DELETE /v1/accounts/:id     软删 = status=deleted
 * POST   /v1/accounts/:id/reset-password   管理员重置密码
 * PATCH  /v1/accounts/me/password           自己改密码（M-14 强制改密后走这里）
 */
const { nanoid } = require('nanoid');
const crypto = require('crypto');
const prisma = require('../utils/prisma');
const { success, created, parsePage, pagedSuccess } = require('../utils/response');
const { idByCtx, nowMs } = require('../config');
const { hashPassword, verifyPassword } = require('../utils/crypto');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeEmail(v) {
  return String(v || '')
    .trim()
    .toLowerCase();
}

/** 邮箱必填 + 格式校验（新增/编辑统一口径） */
function requireEmail(v) {
  const email = normalizeEmail(v);
  if (!email) {
    throw new BusinessError('VALIDATION_ERROR', '邮箱为必填项');
  }
  if (email.length > 120 || !EMAIL_RE.test(email)) {
    throw new BusinessError('VALIDATION_ERROR', '邮箱格式不正确');
  }
  return email;
}

/** 邮箱唯一性：排除已删除账号与自身，比较时忽略大小写 */
async function assertEmailAvailable(email, excludeId) {
  const rows = await prisma.accountsV2.findMany({
    where: { status: { not: 'deleted' }, email: { not: null } },
    select: { id: true, email: true }
  });
  const dup = rows.find(r => r.id !== excludeId && normalizeEmail(r.email) === email);
  if (dup) {
    throw new BusinessError('VALIDATION_ERROR', '该邮箱已被其他账号使用');
  }
}

const list = async ctx => {
  const { page, pageSize, skip, take } = parsePage(ctx.query);
  const kw = (ctx.query.keyword || '').trim();
  const where = {};
  if (kw) {
    where.OR = [
      { username: { contains: kw } },
      { realName: { contains: kw } },
      { phone: { contains: kw } },
      { email: { contains: kw } }
    ];
  }
  if (ctx.query.role) {
    where.role = String(ctx.query.role);
  }
  // 软删账号默认从列表排除（纵深防御：即使前端漏过滤也不泄漏）；
  // 仅审计用途显式传 status=deleted 查软删、status=all 查全部状态
  const statusQ = ctx.query.status ? String(ctx.query.status) : '';
  if (statusQ === 'all') {
    // 不加状态条件：全部状态（含 deleted）
  } else if (statusQ === 'deleted') {
    where.status = 'deleted';
  } else if (statusQ) {
    where.status = statusQ;
  } else {
    where.status = { not: 'deleted' };
  }
  const [rows, count] = await Promise.all([
    prisma.accountsV2.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        username: true,
        realName: true,
        role: true,
        phone: true,
        email: true,
        avatarUrl: true,
        status: true,
        forcePwdChange: true,
        lastLoginAt: true,
        lastLoginIp: true,
        failedLoginCount: true,
        lockedUntil: true,
        createdAt: true,
        updatedAt: true
      }
    }),
    prisma.accountsV2.count({ where })
  ]);
  // AC-6：lastLoginIp/failedLoginCount/lockedUntil 属敏感运维字段，仅 super_admin 可见
  const isSuper = ctx.state.user?.role === 'super_admin';
  const safeRows = isSuper
    ? rows
    : rows.map(r => {
        const {
          lastLoginIp: _lastLoginIp,
          failedLoginCount: _failedLoginCount,
          lockedUntil: _lockedUntil,
          ...rest
        } = r;
        return rest;
      });
  return pagedSuccess(ctx, safeRows, count, page, pageSize);
};

const create = async ctx => {
  const b = ctx.request.body;
  if (!b.password || String(b.password).length < 8) {
    throw new BusinessError('VALIDATION_ERROR', '密码至少 8 位');
  }
  const email = requireEmail(b.email);
  await assertEmailAvailable(email);
  const data = {
    id: b.id || idByCtx('account', 12, nanoid),
    username: b.username,
    passwordHash: await hashPassword(String(b.password)),
    realName: b.realName,
    role: b.role || 'staff',
    phone: b.phone || null,
    email,
    avatarUrl: b.avatarUrl || null,
    forcePwdChange: b.forcePwdChange !== false,
    status: b.status || 'active',
    createdBy: ctx.state.user?.sub || 'system',
    ts: BigInt(nowMs())
  };
  const row = await prisma.accountsV2.create({ data });
  await audit({
    ctx,
    module: 'iam',
    action: 'ACCOUNT_CREATE',
    targetId: row.id,
    detail: { username: row.username, role: row.role }
  });
  return created(ctx, _stripPwd(row));
};

const detail = async ctx => {
  const row = await prisma.accountsV2.findUnique({
    where: { id: ctx.params.id },
    include: { userRoles: { include: { role: true } } }
  });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '账号不存在');
  }
  const data = { ..._stripPwd(row) };
  // AC-6：敏感运维字段仅 super_admin 可见
  if (ctx.state.user?.role !== 'super_admin') {
    delete data.lastLoginIp;
    delete data.failedLoginCount;
    delete data.lockedUntil;
  }
  return success(ctx, {
    ...data,
    roles: (row.userRoles || []).map(ur => ({ id: ur.role.id, name: ur.role.name }))
  });
};

const update = async ctx => {
  const b = ctx.request.body;
  const patch = {};
  ['realName', 'role', 'phone', 'avatarUrl', 'status', 'forcePwdChange'].forEach(k => {
    if (b[k] !== undefined) {
      patch[k] = b[k];
    }
  });
  if (b.email !== undefined) {
    const email = requireEmail(b.email);
    await assertEmailAvailable(email, ctx.params.id);
    patch.email = email;
  }
  if (b.password) {
    if (String(b.password).length < 8) {
      throw new BusinessError('VALIDATION_ERROR', '密码至少 8 位');
    }
    patch.passwordHash = await hashPassword(String(b.password));
  }
  patch.updatedAt = new Date();
  patch.ts = BigInt(nowMs());
  const row = await prisma.accountsV2.update({ where: { id: ctx.params.id }, data: patch });
  if (b.password) {
    // 改密即吊销该账号全部 refresh 会话（access token 30 分钟内自然过期）
    await _revokeSessions(row.id);
  }
  await audit({ ctx, module: 'iam', action: 'ACCOUNT_UPDATE', targetId: row.id, detail: Object.keys(patch) });
  return success(ctx, _stripPwd(row));
};

const remove = async ctx => {
  if (ctx.params.id === ctx.state.user?.sub) {
    throw new BusinessError('FORBIDDEN', '不能删除自己');
  }
  const row = await prisma.accountsV2.update({
    where: { id: ctx.params.id },
    data: { status: 'deleted', updatedAt: new Date(), ts: BigInt(nowMs()) }
  });
  await audit({ ctx, module: 'iam', action: 'ACCOUNT_DELETE', targetId: row.id });
  return success(ctx, { id: row.id, status: 'deleted' });
};

// 生成一次性临时密码：服务端生成，不接受前端传入明文（E-2 §6 规范）
function generateTempPassword() {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*_-+=?'];
  const chars = sets.map(s => s[crypto.randomInt(s.length)]);
  const all = sets.join('');
  while (chars.length < 16) {
    chars.push(all[crypto.randomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const t = chars[i];
    chars[i] = chars[j];
    chars[j] = t;
  }
  return chars.join('');
}

const resetPwd = async ctx => {
  const tempPassword = generateTempPassword();
  const row = await prisma.accountsV2.update({
    where: { id: ctx.params.id },
    data: {
      passwordHash: await hashPassword(tempPassword),
      forcePwdChange: true,
      failedLoginCount: 0,
      lockedUntil: null,
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  await _revokeSessions(row.id);
  await audit({
    ctx,
    module: 'iam',
    action: 'ACCOUNT_RESET_PWD',
    targetId: row.id,
    detail: { generated: true, forcePwdChange: true }
  });
  ctx.set('Cache-Control', 'no-store');
  return success(ctx, { id: row.id, forcePwdChange: true, temporaryPassword: tempPassword });
};

/** 当前登录账号：读取个人资料 */
const myProfile = async ctx => {
  const meId = ctx.state.user.sub;
  const row = await prisma.accountsV2.findUnique({ where: { id: meId } });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '账号不存在');
  }
  return success(ctx, _stripPwd(row));
};

/** 当前登录账号：修改个人资料（不允许改角色/状态/密码） */
const updateMyProfile = async ctx => {
  const meId = ctx.state.user.sub;
  const b = ctx.request.body || {};
  const patch = {};
  ['realName', 'phone', 'email', 'avatarUrl'].forEach(k => {
    if (b[k] !== undefined) {
      patch[k] = b[k] === '' ? null : b[k];
    }
  });
  if (!Object.keys(patch).length) {
    throw new BusinessError('VALIDATION_ERROR', '没有可更新的字段');
  }
  patch.updatedAt = new Date();
  patch.ts = BigInt(nowMs());
  const row = await prisma.accountsV2.update({ where: { id: meId }, data: patch });
  await audit({
    ctx,
    module: 'iam',
    action: 'ACCOUNT_UPDATE_MY_PROFILE',
    targetId: meId,
    detail: Object.keys(patch)
  });
  return success(ctx, _stripPwd(row));
};

const changeMyPwd = async ctx => {
  const meId = ctx.state.user.sub;
  const { oldPassword, newPassword } = ctx.request.body;
  if (!oldPassword || !newPassword || String(newPassword).length < 8) {
    throw new BusinessError('VALIDATION_ERROR', 'newPassword 至少 8 位');
  }
  const me = await prisma.accountsV2.findUnique({ where: { id: meId } });
  if (!(await verifyPassword(oldPassword, me.passwordHash))) {
    throw new BusinessError('FORBIDDEN', '原密码错误');
  }
  await prisma.accountsV2.update({
    where: { id: meId },
    data: {
      passwordHash: await hashPassword(String(newPassword)),
      forcePwdChange: false,
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  await _revokeSessions(meId);
  await audit({ ctx, module: 'iam', action: 'ACCOUNT_CHANGE_MY_PWD', targetId: meId });
  return success(ctx, { ok: true, forcePwdChange: false, reloginRequired: true });
};

// 改密后吊销该账号全部服务端会话，旧 refresh token 立即不能换新 access
async function _revokeSessions(accountId) {
  try {
    await prisma.adminSession.deleteMany({ where: { accountId } });
  } catch (_) {
    /* 会话清理失败不阻断改密主流程 */
  }
}

function _stripPwd(r) {
  const { passwordHash: _passwordHash, ...rest } = r;
  return rest;
}

module.exports = { list, create, detail, update, remove, resetPwd, myProfile, updateMyProfile, changeMyPwd };
