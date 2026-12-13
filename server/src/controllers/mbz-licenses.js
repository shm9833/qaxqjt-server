'use strict';

/**
 * controllers/mbz-licenses.js —— 明白账授权后台管理
 *
 * 授权码全部由后台生成并入库，软件端不持有生成/校验算法。
 * 后台可随时停用授权（revoke），设备下次启动或定时轮询即被拦截。
 */
const crypto = require('crypto');
const prisma = require('../utils/prisma');
const { nowMs } = require('../config');
const { success, created, pagedSuccess, parsePage } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');

const READ_ROLES = ['super_admin', 'ops', 'director', 'finance_view', 'finance_admin', 'finance_cashier'];
const WRITE_ROLES = ['super_admin', 'ops'];

const TRIAL_HOURS = 72;
const STATUS_TEXT = { issued: '已生成', sent: '已发放', activated: '已激活', revoked: '已停用', void: '已作废' };
const SEND_CHANNELS = ['email', 'wechat', 'qq', 'copy'];
const CHANNEL_TEXT = { email: '邮件', wechat: '微信', qq: 'QQ', copy: '复制外发' };
const PLANS = {
  STD: { key: 'STD', name: '标准版', yearPrice: '¥98/年', permPrice: '¥198', deviceLimit: 1 },
  SME: { key: 'SME', name: '小微企业版', yearPrice: '¥398/年', permPrice: '¥898', deviceLimit: 5 }
};
const DEVICE_STATUS_TEXT = { trial: '试用中', active: '已激活', blocked: '已拦截' };
const ORDER_STATUS_TEXT = { pending: '待确认付款', paid: '已付款待发码', issued: '已发码', canceled: '已取消' };
const ORDER_CONTACT_TEXT = { wechat: '微信', qq: 'QQ', email: '邮箱', phone: '电话' };

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
}

function newCodeNo() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `MBZ-${ymd}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function randomTail(len) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) out += chars[bytes[i] % chars.length];
  return out;
}

async function generateCode(plan, validity) {
  for (let i = 0; i < 20; i += 1) {
    const code = `MBZ-${plan}-${validity}-${randomTail(6)}`;
    const hit = await prisma.mbzLicenseV1.findUnique({ where: { code } });
    if (!hit) return code;
  }
  throw new Error('授权码生成冲突，请重试');
}

async function uniqueCodeNo() {
  for (let i = 0; i < 20; i += 1) {
    const no = newCodeNo();
    const hit = await prisma.mbzLicenseV1.findUnique({ where: { codeNo: no } });
    if (!hit) return no;
  }
  throw new Error('授权编号生成冲突，请重试');
}

function resolveExpiry(body) {
  const validity = String(body.validity || 'PERM').toUpperCase();
  if (validity !== 'PERM' && validity !== 'YEAR') {
    throw new BusinessError('VALIDATION_ERROR', '期限类型只能是 PERM（永久）或 YEAR（年度）');
  }
  if (validity === 'PERM') return { validity, days: 0, expiryDate: null, expiryAt: null };

  let dateStr = String(body.expiryDate || '').trim();
  if (!dateStr && Number(body.days) > 0) {
    const d = new Date();
    d.setDate(d.getDate() + Number(body.days));
    dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new BusinessError('VALIDATION_ERROR', '年度授权须填写到期日 YYYY-MM-DD');
  const expiryAt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
  if (expiryAt.getTime() <= Date.now()) throw new BusinessError('VALIDATION_ERROR', '到期日必须晚于今天');
  const days = Math.ceil((expiryAt.getTime() - Date.now()) / 86400000);
  return { validity, days, expiryDate: dateStr, expiryAt };
}

function rowView(r) {
  return {
    id: r.id,
    codeNo: r.codeNo,
    code: r.code,
    plan: r.plan,
    planName: r.planName || (PLANS[r.plan] || {}).name || r.plan,
    validity: r.validity,
    days: r.days,
    expiryDate: r.expiryDate || '',
    customerName: r.customerName || '',
    contactEmail: r.contactEmail || '',
    remark: r.remark || '',
    status: r.status,
    statusText: STATUS_TEXT[r.status] || r.status,
    sentChannel: r.sentChannel || '',
    sentChannelText: CHANNEL_TEXT[r.sentChannel] || r.sentChannel || '',
    sentAt: r.sentAt || null,
    activatedAt: r.activatedAt || null,
    revokedAt: r.revokedAt || null,
    revokeReason: r.revokeReason || '',
    deviceCount: (r.devices || []).length,
    devices: (r.devices || []).map(d => ({
      deviceId: d.deviceId,
      status: d.status,
      statusText: DEVICE_STATUS_TEXT[d.status] || d.status,
      lastSeenAt: d.lastSeenAt
    })),
    createdBy: r.createdBy || '',
    createdAt: r.createdAt
  };
}

function deviceView(d) {
  return {
    id: d.id,
    deviceId: d.deviceId,
    appVersion: d.appVersion || '',
    status: d.status,
    statusText: DEVICE_STATUS_TEXT[d.status] || d.status,
    trialStartedAt: d.trialStartedAt,
    lastSeenAt: d.lastSeenAt,
    licenseId: d.licenseId || '',
    licenseCode: d.license ? d.license.code : '',
    planName: d.license ? d.license.planName || (PLANS[d.license.plan] || {}).name || d.license.plan : '',
    licenseStatus: d.license ? d.license.status : ''
  };
}

function buildSendMessage(r) {
  const validity = r.validity === 'PERM' ? '永久有效' : `有效期至 ${r.expiryDate}`;
  return [
    '【秦安县秦剧团 · 明白账授权码】',
    `尊敬的客户${r.customerName ? `（${r.customerName}）` : ''}：`,
    '您的明白账授权码已签发，信息如下：',
    `授权码：${r.code}`,
    `授权版本：${r.planName || (PLANS[r.plan] || {}).name || r.plan}`,
    `授权期限：${validity}`,
    '激活方式：打开明白账 → 点顶栏「试用 / 授权」→ 粘贴授权码 → 验证并解锁。',
    '注意：首次试用登记与授权校验需要联网；账目数据仍保存在本机浏览器。',
    '如有疑问请通过官网「咨询与购买授权」渠道联系客服。'
  ].join('\n');
}

async function mustGet(id) {
  const row = await prisma.mbzLicenseV1.findUnique({ where: { id }, include: { devices: true } });
  if (!row) throw new BusinessError('NOT_FOUND', '授权记录不存在');
  return row;
}

function orderView(o) {
  return {
    id: o.id,
    orderNo: o.orderNo,
    plan: o.plan,
    planName: o.planName,
    validity: o.validity,
    validityText: o.validity === 'PERM' ? '永久' : '年度',
    amountText: o.amountText,
    customerName: o.customerName || '',
    contactType: o.contactType,
    contactTypeText: ORDER_CONTACT_TEXT[o.contactType] || o.contactType,
    contact: o.contact,
    note: o.note || '',
    status: o.status,
    statusText: ORDER_STATUS_TEXT[o.status] || o.status,
    licenseId: o.licenseId || '',
    licenseCode: o.licenseCode || '',
    paidAt: o.paidAt || null,
    issuedAt: o.issuedAt || null,
    paidBy: o.paidBy || '',
    source: o.source || '',
    createdAt: o.createdAt
  };
}

async function mustGetOrder(id) {
  const row = await prisma.mbzOrderV1.findUnique({ where: { id }, include: { license: true } });
  if (!row) throw new BusinessError('NOT_FOUND', '购买申请不存在');
  return row;
}

const mbzLicensesController = {
  READ_ROLES,
  WRITE_ROLES,

  config: async ctx => {
    success(ctx, {
      trialHours: TRIAL_HOURS,
      plans: Object.values(PLANS),
      sendChannels: SEND_CHANNELS.map(ch => ({ key: ch, label: CHANNEL_TEXT[ch] })),
      statusText: STATUS_TEXT
    });
  },

  create: async ctx => {
    const user = ctx.state.user || {};
    const body = ctx.request.body || {};
    const plan = String(body.plan || '').toUpperCase();
    if (!PLANS[plan]) throw new BusinessError('VALIDATION_ERROR', '授权版本必须是 STD 或 SME');
    const exp = resolveExpiry(body);
    const code = await generateCode(plan, exp.validity);
    const codeNo = await uniqueCodeNo();
    const row = await prisma.mbzLicenseV1.create({
      data: {
        id: newId('mbzl'),
        codeNo,
        code,
        plan,
        planName: PLANS[plan].name,
        validity: exp.validity,
        days: exp.days,
        expiryDate: exp.expiryDate,
        expiryAt: exp.expiryAt,
        customerName: String(body.customerName || '').trim() || null,
        contactEmail: String(body.contactEmail || '').trim() || null,
        remark: String(body.remark || '').trim() || null,
        status: 'issued',
        createdBy: user.username || user.sub || null,
        ts: BigInt(nowMs())
      },
      include: { devices: true }
    });
    await audit({
      ctx,
      module: 'mbz',
      action: 'create_license',
      targetType: 'MbzLicenseV1',
      targetId: row.id,
      detail: { code: row.code, plan }
    });
    created(ctx, rowView(row));
  },

  list: async ctx => {
    const { page, pageSize, skip, take } = parsePage(ctx.query);
    const q = ctx.query || {};
    const where = {};
    if (q.keyword) {
      where.OR = [
        { code: { contains: String(q.keyword) } },
        { codeNo: { contains: String(q.keyword) } },
        { customerName: { contains: String(q.keyword) } },
        { contactEmail: { contains: String(q.keyword) } }
      ];
    }
    if (q.status) where.status = String(q.status);
    if (q.plan) where.plan = String(q.plan).toUpperCase();
    const [rows, total] = await Promise.all([
      prisma.mbzLicenseV1.findMany({
        where,
        include: { devices: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take
      }),
      prisma.mbzLicenseV1.count({ where })
    ]);
    pagedSuccess(ctx, rows.map(rowView), total, page, pageSize);
  },

  detail: async ctx => {
    const row = await mustGet(ctx.params.id);
    success(ctx, rowView(row));
  },

  devices: async ctx => {
    const { page, pageSize, skip, take } = parsePage(ctx.query);
    const q = ctx.query || {};
    const where = {};
    if (q.keyword) where.deviceId = { contains: String(q.keyword) };
    if (q.status) where.status = String(q.status);
    const [rows, total] = await Promise.all([
      prisma.mbzDeviceV1.findMany({
        where,
        include: { license: true },
        orderBy: { lastSeenAt: 'desc' },
        skip,
        take
      }),
      prisma.mbzDeviceV1.count({ where })
    ]);
    pagedSuccess(ctx, rows.map(deviceView), total, page, pageSize);
  },

  send: async ctx => {
    const row = await mustGet(ctx.params.id);
    const body = ctx.request.body || {};
    const channel = String(body.channel || '').toLowerCase();
    if (!SEND_CHANNELS.includes(channel)) throw new BusinessError('VALIDATION_ERROR', '发放渠道不正确');
    if (row.status === 'void' || row.status === 'revoked')
      throw new BusinessError('BAD_REQUEST', '已作废或已停用的授权不能发放');
    const updated = await prisma.mbzLicenseV1.update({
      where: { id: row.id },
      data: {
        status: row.status === 'activated' ? 'activated' : 'sent',
        sentChannel: channel,
        sentAt: new Date(),
        ts: BigInt(nowMs())
      },
      include: { devices: true }
    });
    await audit({
      ctx,
      module: 'mbz',
      action: 'send_license',
      targetType: 'MbzLicenseV1',
      targetId: row.id,
      detail: { channel }
    });
    success(ctx, {
      ...rowView(updated),
      sendMessage: buildSendMessage(updated),
      target: String(body.target || row.contactEmail || '')
    });
  },

  revoke: async ctx => {
    const row = await mustGet(ctx.params.id);
    const reason = String((ctx.request.body || {}).reason || '后台手动停用');
    const updated = await prisma.$transaction(async tx => {
      const l = await tx.mbzLicenseV1.update({
        where: { id: row.id },
        data: { status: 'revoked', revokedAt: new Date(), revokeReason: reason, ts: BigInt(nowMs()) },
        include: { devices: true }
      });
      await tx.mbzDeviceV1.updateMany({
        where: { licenseId: row.id },
        data: { status: 'blocked', ts: BigInt(nowMs()) }
      });
      return l;
    });
    await audit({
      ctx,
      module: 'mbz',
      action: 'revoke_license',
      targetType: 'MbzLicenseV1',
      targetId: row.id,
      detail: { reason }
    });
    success(ctx, rowView(updated));
  },

  void: async ctx => {
    const row = await mustGet(ctx.params.id);
    const reason = String((ctx.request.body || {}).reason || '后台手动作废');
    const updated = await prisma.$transaction(async tx => {
      const l = await tx.mbzLicenseV1.update({
        where: { id: row.id },
        data: { status: 'void', revokedAt: new Date(), revokeReason: reason, ts: BigInt(nowMs()) },
        include: { devices: true }
      });
      await tx.mbzDeviceV1.updateMany({
        where: { licenseId: row.id },
        data: { status: 'blocked', ts: BigInt(nowMs()) }
      });
      return l;
    });
    await audit({
      ctx,
      module: 'mbz',
      action: 'void_license',
      targetType: 'MbzLicenseV1',
      targetId: row.id,
      detail: { reason }
    });
    success(ctx, rowView(updated));
  },

  resetTrial: async ctx => {
    const deviceId = String(ctx.params.deviceId || '');
    const device = await prisma.mbzDeviceV1.findUnique({ where: { deviceId } });
    if (!device) throw new BusinessError('NOT_FOUND', '设备不存在');
    const updated = await prisma.mbzDeviceV1.update({
      where: { deviceId },
      data: { trialStartedAt: new Date(), status: device.licenseId ? device.status : 'trial', ts: BigInt(nowMs()) },
      include: { license: true }
    });
    await audit({
      ctx,
      module: 'mbz',
      action: 'reset_trial',
      targetType: 'MbzDeviceV1',
      targetId: device.id,
      detail: { deviceId }
    });
    success(ctx, deviceView(updated));
  },

  // ============ 购买申请（官网提交 → 确认收款一键自动发码）============

  orders: async ctx => {
    const { page, pageSize, skip, take } = parsePage(ctx.query);
    const q = ctx.query || {};
    const where = {};
    if (q.status) where.status = String(q.status);
    if (q.plan) where.plan = String(q.plan).toUpperCase();
    if (q.keyword) {
      where.OR = [
        { orderNo: { contains: String(q.keyword) } },
        { contact: { contains: String(q.keyword) } },
        { customerName: { contains: String(q.keyword) } },
        { licenseCode: { contains: String(q.keyword) } }
      ];
    }
    const [rows, total] = await Promise.all([
      prisma.mbzOrderV1.findMany({ where, include: { license: true }, orderBy: { createdAt: 'desc' }, skip, take }),
      prisma.mbzOrderV1.count({ where })
    ]);
    pagedSuccess(ctx, rows.map(orderView), total, page, pageSize);
  },

  // 确认已付款：一键自动生成授权码并绑定订单
  orderPaid: async ctx => {
    const user = ctx.state.user || {};
    const order = await mustGetOrder(ctx.params.id);
    if (order.status !== 'pending')
      throw new BusinessError(
        'BAD_REQUEST',
        `当前状态为「${ORDER_STATUS_TEXT[order.status]}」，只有待确认付款的申请可执行此操作`
      );

    const validity = order.validity === 'YEAR' ? 'YEAR' : 'PERM';
    let expiryDate = null;
    let expiryAt = null;
    if (validity === 'YEAR') {
      const d = new Date();
      d.setFullYear(d.getFullYear() + 1);
      expiryDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      expiryAt = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
    }
    const code = await generateCode(order.plan, validity);
    const codeNo = await uniqueCodeNo();

    const result = await prisma.$transaction(async tx => {
      const lic = await tx.mbzLicenseV1.create({
        data: {
          id: newId('mbzl'),
          codeNo,
          code,
          plan: order.plan,
          planName: order.planName,
          validity,
          days: validity === 'YEAR' ? Math.ceil((expiryAt.getTime() - Date.now()) / 86400000) : 0,
          expiryDate,
          expiryAt,
          customerName: order.customerName || order.contact,
          contactEmail: order.contactType === 'email' ? order.contact : null,
          remark: `官网购买申请自动发码 · ${order.orderNo}`,
          status: 'issued',
          createdBy: user.username || user.sub || 'order-auto',
          ts: BigInt(nowMs())
        }
      });
      const upd = await tx.mbzOrderV1.update({
        where: { id: order.id },
        data: {
          status: 'issued',
          licenseId: lic.id,
          licenseCode: lic.code,
          paidAt: new Date(),
          issuedAt: new Date(),
          paidBy: user.username || user.sub || '',
          ts: BigInt(nowMs())
        },
        include: { license: true }
      });
      return { lic, upd };
    });

    await audit({
      ctx,
      module: 'mbz',
      action: 'order_paid_issue',
      targetType: 'MbzOrderV1',
      targetId: order.id,
      detail: { orderNo: order.orderNo, code: result.lic.code, plan: order.plan }
    });
    success(ctx, {
      order: orderView(result.upd),
      license: rowView({ ...result.lic, devices: [] }),
      sendMessage: buildSendMessage({ ...result.lic, customerName: order.customerName || order.contact })
    });
  },

  orderCancel: async ctx => {
    const order = await mustGetOrder(ctx.params.id);
    if (order.status !== 'pending') throw new BusinessError('BAD_REQUEST', '只有待确认付款的申请可取消');
    const updated = await prisma.mbzOrderV1.update({
      where: { id: order.id },
      data: { status: 'canceled', ts: BigInt(nowMs()) },
      include: { license: true }
    });
    await audit({
      ctx,
      module: 'mbz',
      action: 'order_cancel',
      targetType: 'MbzOrderV1',
      targetId: order.id,
      detail: { orderNo: order.orderNo }
    });
    success(ctx, orderView(updated));
  }
};

module.exports = mbzLicensesController;
