'use strict';

/**
 * controllers/mbz-public.js —— 明白账软件端公开接口（无需后台登录）
 *
 * 设备首次启动登记 → 72 小时试用由服务端计时；授权码激活走服务端库校验；
 * 软件每次启动 / 定时轮询都会取 status，后台停用授权后即时生效。
 */
const prisma = require('../utils/prisma');
const { nowMs } = require('../config');
const { success } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');

const TRIAL_MS = 72 * 60 * 60 * 1000;
const DEVICE_LIMIT = { STD: 1, SME: 5 };
const STATUS_TEXT = { trial: '试用中', active: '已激活', blocked: '已拦截' };

function normalizeDeviceId(raw) {
  const id = String(raw || '').trim();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
    throw new BusinessError('VALIDATION_ERROR', '设备标识格式不正确（16~64 位字母数字、下划线或短横线）');
  }
  return id;
}

async function statusView(device) {
  const now = Date.now();
  const lic = device.licenseId ? await prisma.mbzLicenseV1.findUnique({ where: { id: device.licenseId } }) : null;
  const trialStarted = new Date(device.trialStartedAt).getTime();
  const trialRemainingMs = Math.max(0, TRIAL_MS - (now - trialStarted));

  let status = 'trial';
  let blocked = false;
  let reason = '';
  let license = null;

  if (lic) {
    if (lic.status === 'revoked' || lic.status === 'void') {
      status = 'blocked';
      blocked = true;
      reason = lic.status === 'revoked' ? '授权已被后台停用' : '授权已作废';
    } else if (lic.expiryAt && new Date(lic.expiryAt).getTime() <= now) {
      status = 'blocked';
      blocked = true;
      reason = '授权已到期';
    } else {
      status = 'active';
      license = {
        code: lic.code,
        plan: lic.plan,
        planName: lic.planName,
        validity: lic.validity,
        expiryDate: lic.expiryDate || '',
        expiryAt: lic.expiryAt || null
      };
    }
  } else if (trialRemainingMs <= 0) {
    status = 'blocked';
    blocked = true;
    reason = '72 小时免费试用已结束';
  }

  return {
    deviceId: device.deviceId,
    status,
    statusText: STATUS_TEXT[status] || status,
    blocked,
    reason,
    trialRemainingMs,
    trialStartedAt: device.trialStartedAt,
    serverTime: now,
    license
  };
}

async function touch(deviceId, appVersion) {
  const now = new Date();
  const existing = await prisma.mbzDeviceV1.findUnique({ where: { deviceId } });
  if (existing) {
    return prisma.mbzDeviceV1.update({
      where: { deviceId },
      data: {
        appVersion: appVersion || existing.appVersion,
        lastSeenAt: now,
        ts: BigInt(nowMs())
      },
      include: { license: true }
    });
  }
  return prisma.mbzDeviceV1.create({
    data: {
      id: `mbzd_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
      deviceId,
      appVersion: appVersion || null,
      trialStartedAt: now,
      lastSeenAt: now,
      status: 'trial',
      ts: BigInt(nowMs())
    },
    include: { license: true }
  });
}

const mbzPublicController = {
  // 设备首次启动登记（幂等）；返回服务端权威状态
  register: async ctx => {
    const body = ctx.request.body || {};
    const deviceId = normalizeDeviceId(body.deviceId);
    const device = await touch(deviceId, body.appVersion);
    success(ctx, await statusView(device));
  },

  // 每次启动 / 定时轮询；设备不存在时按首次启动登记处理
  status: async ctx => {
    const deviceId = normalizeDeviceId((ctx.query || {}).deviceId);
    const device = await touch(deviceId, (ctx.query || {}).appVersion);
    success(ctx, await statusView(device));
  },

  // 授权码激活（服务端库校验，不依赖本地算法）
  activate: async ctx => {
    const body = ctx.request.body || {};
    const deviceId = normalizeDeviceId(body.deviceId);
    const code = String(body.code || '')
      .trim()
      .toUpperCase();
    if (!/^MBZ-(STD|SME)-(PERM|\d{8})-[A-Z0-9]{6}$/.test(code)) {
      throw new BusinessError('VALIDATION_ERROR', '授权码格式不正确');
    }

    const [device, lic] = await Promise.all([
      touch(deviceId, body.appVersion),
      prisma.mbzLicenseV1.findUnique({ where: { code } })
    ]);
    if (!lic) throw new BusinessError('NOT_FOUND', '授权码不存在，请核对后重试');
    if (lic.status === 'void') throw new BusinessError('BAD_REQUEST', '该授权码已作废');
    if (lic.status === 'revoked') throw new BusinessError('BAD_REQUEST', '该授权码已被后台停用');
    if (lic.expiryAt && new Date(lic.expiryAt).getTime() <= Date.now()) {
      throw new BusinessError('BAD_REQUEST', '该授权码已到期');
    }

    const bound = await prisma.mbzDeviceV1.findMany({ where: { licenseId: lic.id } });
    const already = bound.find(d => d.deviceId === deviceId);
    if (!already && bound.length >= (DEVICE_LIMIT[lic.plan] || 1)) {
      throw new BusinessError(
        'BAD_REQUEST',
        `${lic.planName || '该版本'}授权最多绑定 ${DEVICE_LIMIT[lic.plan] || 1} 台设备，如需增加请购买小微企业版`
      );
    }

    let updatedDevice = device;
    if (!already || device.licenseId !== lic.id) {
      updatedDevice = await prisma.$transaction(async tx => {
        const d = await tx.mbzDeviceV1.update({
          where: { deviceId },
          data: { licenseId: lic.id, status: 'active', ts: BigInt(nowMs()) },
          include: { license: true }
        });
        await tx.mbzLicenseV1.update({
          where: { id: lic.id },
          data: {
            status: 'activated',
            activatedAt: lic.activatedAt || new Date(),
            ts: BigInt(nowMs())
          }
        });
        return d;
      });
    }

    success(ctx, await statusView(updatedDevice));
  }
};

module.exports = mbzPublicController;
