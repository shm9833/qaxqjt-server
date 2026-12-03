'use strict';

/**
 * controllers/self-order.js —— 客户自助下单（公开）与后台运维接口
 *
 * 公开接口挂在 /v1/public/self-order*（middleware/auth.js 白名单免鉴权）：
 *   下单、查询状态、声明已支付、微信支付回调。
 *   注意：注册码明文只通过邮件发送，任何公开接口都不回传。
 *
 * 后台接口挂在 /v1/self-orders*（需鉴权）：
 *   列表 / 详情 / 节点日志 / 人工确认收款 / 手动重试 / 告警确认 / 关闭订单。
 *   后台详情允许回传注册码明文，便于客服人工补发。
 */
const prisma = require('../utils/prisma');
const { success, created, pagedSuccess, parsePage } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const logger = require('../utils/logger');
const runtimeConfig = require('../services/runtime-config');
const service = require('../services/self-order-service');
const wxpay = require('../services/wechat-pay');
const smtp = require('../services/smtp-sender');

/* 权限口径与 license-codes 保持一致 */
const READ_ROLES = ['super_admin', 'ops', 'director', 'finance_view', 'finance_admin', 'finance_cashier'];
const WRITE_ROLES = ['super_admin', 'ops'];
/* 财务/管理员可人工确认收款 */
const FINANCE_ROLES = ['super_admin', 'ops', 'finance_admin', 'finance_cashier'];

function expiresAtOf(order) {
  const minutes = runtimeConfig.getNum('SOFTWARE_SELF_ORDER_EXPIRE_MIN') || 120;
  return new Date(new Date(order.createdAt).getTime() + minutes * 60000);
}

function maskEmail(email) {
  const text = String(email || '');
  const at = text.indexOf('@');
  if (at <= 0) {
    return text ? `${text.slice(0, 1)}***` : '';
  }
  return `${text.slice(0, Math.min(2, at))}***${text.slice(at)}`;
}

/** 公开侧状态文案（不含任何敏感信息） */
function publicMessage(order) {
  if (order.payStatus === 'closed') {
    return '订单已超时关闭，请重新下单';
  }
  if (order.payStatus === 'pending') {
    return '等待支付，请使用微信扫码完成支付';
  }
  if (order.payStatus === 'paid' && order.mailStatus === 'sent') {
    return '注册码已发送至您的邮箱，请查收（如未收到请检查垃圾邮件箱）';
  }
  if (order.payStatus === 'paid' && order.issueStatus === 'failed') {
    return '支付已确认，注册码签发中，请稍候';
  }
  if (order.payStatus === 'paid' && order.issueStatus === 'issued' && order.mailStatus === 'failed') {
    return '注册码已生成，正在重试发送邮件，请稍候';
  }
  if (order.payStatus === 'paid') {
    return '支付已确认，正在处理，请稍候';
  }
  return '';
}

/** 公开订单视图 */
function publicView(order) {
  return {
    orderNo: order.orderNo,
    payStatus: order.payStatus,
    issueStatus: order.issueStatus,
    mailStatus: order.mailStatus,
    codeSent: order.mailStatus === 'sent',
    maskedEmail: maskEmail(order.contactEmail),
    amountFen: order.amountFen,
    expiresAt: expiresAtOf(order),
    paidAt: order.paidAt,
    alertRaised: order.alertStatus === 'raised',
    message: publicMessage(order)
  };
}

/** 后台列表/详情视图；详情可带注册码明文（管理员排障/人工补发） */
function adminView(row, withCode) {
  const view = {
    id: row.id,
    orderNo: row.orderNo,
    machineCode: row.machineCode,
    contactEmail: row.contactEmail,
    contactName: row.contactName || '',
    contactPhone: row.contactPhone || '',
    edition: row.edition,
    editionName: row.editionName,
    days: row.days,
    amountFen: row.amountFen,
    payChannel: row.payChannel,
    payStatus: row.payStatus,
    payQrContent: row.payQrContent || '',
    payQrUrl: row.payQrUrl || '',
    payTxnId: row.payTxnId || '',
    payRef: row.payRef || '',
    paidAt: row.paidAt,
    paidConfirmBy: row.paidConfirmBy || '',
    claimAt: row.claimAt,
    issueStatus: row.issueStatus,
    licenseCodeId: row.licenseCodeId || '',
    issueAttempts: row.issueAttempts,
    mailStatus: row.mailStatus,
    mailAttempts: row.mailAttempts,
    mailSentAt: row.mailSentAt,
    mailMessageId: row.mailMessageId || '',
    lastError: row.lastError || '',
    nextRetryAt: row.nextRetryAt,
    alertStatus: row.alertStatus,
    alertReason: row.alertReason || '',
    clientIp: row.clientIp || '',
    remark: row.remark || '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: expiresAtOf(row),
    statusText: {
      payStatus: service.ORDER_STATUS_TEXT.payStatus[row.payStatus] || row.payStatus,
      issueStatus: service.ORDER_STATUS_TEXT.issueStatus[row.issueStatus] || row.issueStatus,
      mailStatus: service.ORDER_STATUS_TEXT.mailStatus[row.mailStatus] || row.mailStatus,
      alertStatus: service.ORDER_STATUS_TEXT.alertStatus[row.alertStatus] || row.alertStatus
    }
  };
  if (withCode) {
    view.licenseCode = row.licenseCode || '';
  } else {
    view.hasLicenseCode = Boolean(row.licenseCode);
  }
  return view;
}

async function findOrderById(id) {
  const row = await prisma.softwareSelfOrderV1.findUnique({ where: { id: String(id || '') } });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '订单不存在');
  }
  return row;
}

/* ============================ 公开接口 ============================ */

/** GET /v1/public/self-order/config */
async function config(ctx) {
  const payEnabled = wxpay.isPayEnabled();
  const editions = service.priceTable().map(p => ({ value: p.value, label: p.label, amountFen: p.amountFen }));
  const defaultDaysRaw = runtimeConfig.getNum('SOFTWARE_SELF_ORDER_DEFAULT_DAYS');
  success(ctx, {
    payEnabled,
    payMode: payEnabled ? 'wechat_native' : 'qr_manual',
    fallbackQrUrl: runtimeConfig.getStr('SOFTWARE_SELF_ORDER_QR_URL').trim(),
    mailEnabled: smtp.isMailerReady(),
    supplierPhone: runtimeConfig.getStr('QAXQJT_SUPPLIER_PHONE') || '0938-0000000',
    defaultDays: defaultDaysRaw === null ? 365 : defaultDaysRaw,
    editions
  });
}

/** POST /v1/public/self-order —— 客户自助下单 */
async function create(ctx) {
  const body = ctx.request.body || {};
  const { order, pollToken } = await service.createOrder({
    machineCode: body.machineCode,
    contactEmail: body.contactEmail,
    contactName: body.contactName,
    contactPhone: body.contactPhone,
    edition: body.edition,
    clientIp: ctx.ip
  });
  created(ctx, {
    orderNo: order.orderNo,
    pollToken,
    amountFen: order.amountFen,
    payMode: order.payChannel === 'wechat_native' ? 'wechat_native' : 'qr_manual',
    qrContent: order.payQrContent || null,
    fallbackQrUrl: order.payQrUrl || '',
    expiresAt: expiresAtOf(order),
    payStatus: order.payStatus,
    editions: service.priceTable().map(p => ({ value: p.value, label: p.label, amountFen: p.amountFen }))
  });
}

/** GET /v1/public/self-order/:orderNo?token= —— 轮询支付/发码状态 */
async function detail(ctx) {
  const order = await service.getOrderByNo(ctx.params.orderNo, ctx.query.token);
  success(ctx, publicView(order));
}

/** POST /v1/public/self-order/:orderNo/claim —— 客户点“我已支付” */
async function claim(ctx) {
  const body = ctx.request.body || {};
  const order = await prisma.softwareSelfOrderV1.findUnique({ where: { orderNo: String(ctx.params.orderNo || '') } });
  if (!order) {
    throw new BusinessError('NOT_FOUND', '订单不存在');
  }
  const updated = await prisma.softwareSelfOrderV1.update({
    where: { id: order.id },
    data: { claimAt: new Date() }
  });
  await service.writeOrderLog(
    updated,
    'payment_claimed',
    'info',
    '客户标记为已支付，等待对账确认',
    {
      payerNote: String(body.payerNote || '').slice(0, 200) || null
    },
    'customer'
  );
  success(ctx, { payStatus: updated.payStatus });
}

/** 取回调原始报文：优先 rawBody，其次 Buffer/字符串，最后兜底 JSON 序列化 */
function rawBodyOf(ctx) {
  const req = ctx.request;
  if (req.rawBody) {
    return Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody);
  }
  const body = req.body;
  if (Buffer.isBuffer(body)) {
    return body.toString('utf8');
  }
  if (typeof body === 'string') {
    return body;
  }
  if (body && typeof body === 'object') {
    return JSON.stringify(body);
  }
  return '';
}

/** POST /v1/public/self-order/wxpay/notify —— 微信支付回调（验签 + 解密 + 确认收款） */
async function wxpayNotify(ctx) {
  const raw = rawBodyOf(ctx);
  try {
    if (!wxpay.isPayEnabled()) {
      throw new Error('WXPAY_NOT_ENABLED');
    }
    await wxpay.verifyNotify(ctx.headers, raw);
    const info = wxpay.parseNotify(raw);
    if (info.tradeState === 'SUCCESS') {
      await service.markPaid(info.outTradeNo, {
        txnId: info.transactionId,
        amountFen: info.amountFen,
        confirmBy: 'wechat_notify',
        raw: info
      });
    } else {
      logger.warn({ outTradeNo: info.outTradeNo, tradeState: info.tradeState }, '微信支付回调非成功状态');
    }
    ctx.status = 200;
    ctx.body = { code: 'SUCCESS', message: '成功' };
  } catch (err) {
    logger.error({ err: err.message }, '微信支付回调处理失败');
    ctx.status = 500;
    ctx.body = { code: 'FAIL', message: err.message || '处理失败' };
  }
}

/* ============================ 后台接口 ============================ */

/** GET /v1/self-orders */
async function list(ctx) {
  const { page, pageSize, skip, take } = parsePage(ctx.query);
  const q = ctx.query || {};
  const where = {};
  if (q.payStatus) {
    where.payStatus = String(q.payStatus);
  }
  if (q.issueStatus) {
    where.issueStatus = String(q.issueStatus);
  }
  if (q.mailStatus) {
    where.mailStatus = String(q.mailStatus);
  }
  if (q.alertStatus) {
    where.alertStatus = String(q.alertStatus);
  }
  if (q.dateFrom || q.dateTo) {
    where.createdAt = {};
    if (q.dateFrom) {
      where.createdAt.gte = new Date(`${q.dateFrom}T00:00:00.000Z`);
    }
    if (q.dateTo) {
      where.createdAt.lte = new Date(`${q.dateTo}T23:59:59.999Z`);
    }
  }
  const keyword = String(q.keyword || '').trim();
  if (keyword) {
    where.OR = [
      { orderNo: { contains: keyword } },
      { machineCode: { contains: keyword.toUpperCase() } },
      { contactEmail: { contains: keyword } },
      { contactName: { contains: keyword } }
    ];
  }

  const [total, rows] = await Promise.all([
    prisma.softwareSelfOrderV1.count({ where }),
    prisma.softwareSelfOrderV1.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take })
  ]);
  pagedSuccess(
    ctx,
    rows.map(r => adminView(r, false)),
    total,
    page,
    pageSize
  );
}

/** GET /v1/self-orders/:id —— 后台详情（含注册码明文） */
async function orderDetail(ctx) {
  const row = await findOrderById(ctx.params.id);
  success(ctx, adminView(row, true));
}

/** GET /v1/self-orders/:id/logs —— 节点日志 */
async function logs(ctx) {
  const row = await findOrderById(ctx.params.id);
  const rows = await prisma.softwareSelfOrderLogV1.findMany({
    where: { orderId: row.id },
    orderBy: { createdAt: 'desc' },
    take: 200
  });
  success(
    ctx,
    rows.map(l => ({
      id: l.id,
      node: l.node,
      level: l.level,
      message: l.message || '',
      operator: l.operator || '',
      detail: l.detailJson ? safeJson(l.detailJson) : null,
      createdAt: l.createdAt
    }))
  );
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    return String(text || '');
  }
}

/** POST /v1/self-orders/:id/confirm-paid —— 人工确认收款（财务/管理员） */
async function confirmPaid(ctx) {
  const row = await findOrderById(ctx.params.id);
  const body = ctx.request.body || {};
  const username = (ctx.state.user && ctx.state.user.username) || 'admin';
  const updated = await service.markPaid(row.orderNo, {
    confirmBy: `admin:${username}`,
    raw: { payRef: body.payRef }
  });
  success(ctx, adminView(updated || row, true));
}

/** POST /v1/self-orders/:id/retry —— 清空重试时间后立即重跑发码/发信 */
async function retry(ctx) {
  const row = await findOrderById(ctx.params.id);
  if (row.payStatus !== 'paid') {
    throw new BusinessError('UNPROCESSABLE', '订单未支付，无法发码');
  }
  await prisma.softwareSelfOrderV1.update({ where: { id: row.id }, data: { nextRetryAt: null } });
  const username = (ctx.state.user && ctx.state.user.username) || 'admin';
  await service.writeOrderLog(row, 'retry', 'info', '后台手动触发重试', null, username);
  const updated = await service.processOrder(row.id);
  success(ctx, adminView(updated || row, true));
}

/** POST /v1/self-orders/:id/ack-alert —— 确认告警（停止人工提醒） */
async function ackAlert(ctx) {
  const row = await findOrderById(ctx.params.id);
  const username = (ctx.state.user && ctx.state.user.username) || 'admin';
  const updated = await prisma.softwareSelfOrderV1.update({
    where: { id: row.id },
    data: { alertStatus: 'acknowledged' }
  });
  await service.writeOrderLog(updated, 'alert', 'info', '告警已人工确认', { reason: row.alertReason || '' }, username);
  success(ctx, adminView(updated, true));
}

/** POST /v1/self-orders/:id/close —— 关闭订单（未支付） */
async function close(ctx) {
  const row = await findOrderById(ctx.params.id);
  if (row.payStatus === 'paid') {
    throw new BusinessError('UNPROCESSABLE', '已支付订单不能关闭');
  }
  const username = (ctx.state.user && ctx.state.user.username) || 'admin';
  if (row.payChannel === 'wechat_native' && row.payQrContent && wxpay.isPayEnabled()) {
    try {
      await wxpay.closeOrder(row.orderNo);
    } catch (err) {
      logger.warn({ err: err.message, orderNo: row.orderNo }, '微信关闭订单失败（忽略并本地关闭）');
    }
  }
  const updated = await prisma.softwareSelfOrderV1.update({
    where: { id: row.id },
    data: { payStatus: 'closed' }
  });
  await service.writeOrderLog(updated, 'order_closed', 'info', '后台手动关闭订单', null, username);
  success(ctx, adminView(updated, true));
}

module.exports = {
  READ_ROLES,
  WRITE_ROLES,
  FINANCE_ROLES,
  config,
  create,
  detail,
  claim,
  wxpayNotify,
  list,
  orderDetail,
  logs,
  confirmPaid,
  retry,
  ackAlert,
  close
};
