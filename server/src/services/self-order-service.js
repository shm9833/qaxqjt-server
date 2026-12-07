'use strict';

/**
 * src/services/self-order-service.js —— 客户自助下单全自动链路编排
 *
 * 链路：客户自助下单 → 微信支付 Native 扫码（或静态收款码人工确认）
 *      → 支付回调 / 主动查单确认 → 自动签发注册码 → 自动邮件发送
 *      → 失败指数退避重试 + 超限人工告警
 *
 * 订单落 software_self_orders_v1，节点日志落 software_self_order_logs_v1。
 * 注册码签发复用 vendor-lib/license-tool/issue.js，字段口径与 controllers/license-codes.js 一致。
 */

const crypto = require('crypto');
const { env } = require('../config');
// 业务参数走运行时配置（后台可改、保存即生效），env 仅保留启动依赖与密钥
const runtimeConfig = require('./runtime-config');
const prisma = require('../utils/prisma');
const logger = require('../utils/logger');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('./audit-service');
const issueCore = require('../../vendor-lib/license-tool/issue');
const codec = require('../../vendor-lib/license/codec');
const smtp = require('./smtp-sender');
const wxpay = require('./wechat-pay');

/* 失败重试退避（秒）：60 / 300 / 900 / 3600 / 10800 */
const BACKOFF_SEC = [60, 300, 900, 3600, 10800];
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const ORDER_STATUS_TEXT = {
  payStatus: { pending: '待支付', paid: '已支付', closed: '已关闭' },
  issueStatus: { pending: '待发码', issued: '已发码', failed: '发码失败' },
  mailStatus: { pending: '待发送', sent: '已发送', failed: '发送失败', skipped: '未配置邮件' },
  alertStatus: { none: '无告警', raised: '已告警', acknowledged: '已确认' }
};

function expireMin() {
  return runtimeConfig.getNum('SOFTWARE_SELF_ORDER_EXPIRE_MIN') || 120;
}

function maxRetry() {
  return Math.max(1, runtimeConfig.getNum('SOFTWARE_SELF_ORDER_MAX_RETRY') || 5);
}

function newOrderId() {
  return `sso_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

function newLogId() {
  return `ssol_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

function newCodeNo() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `RC-${ymd}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function formatMachineCode(code) {
  const groups = String(code || '').match(/.{1,4}/g);
  return groups ? groups.join('-') : String(code || '');
}

function maskedEmail(email) {
  const text = String(email || '');
  const at = text.indexOf('@');
  if (at <= 0) {
    return text ? `${text.slice(0, 1)}***` : '';
  }
  const name = text.slice(0, at);
  const keep = name.slice(0, Math.min(2, name.length));
  return `${keep}***${text.slice(at)}`;
}

function _expiresAtOf(order) {
  return new Date(new Date(order.createdAt).getTime() + expireMin() * 60000);
}

/** 查询状态令牌（防遍历）：HMAC-SHA256(密钥=JWT_ACCESS_SECRET) 前 32 位 hex */
function pollTokenOf(order) {
  return crypto
    .createHmac('sha256', String(env.JWT_ACCESS_SECRET || ''))
    .update(`${order.orderNo}|${order.machineCode}`)
    .digest('hex')
    .slice(0, 32);
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

/** 价格档位表 */
function priceTable() {
  const daysRaw = runtimeConfig.getNum('SOFTWARE_SELF_ORDER_DEFAULT_DAYS');
  const days = daysRaw === null ? 365 : daysRaw;
  return [
    {
      value: 1,
      label: codec.editionNameOf(1),
      amountFen: runtimeConfig.getNum('SOFTWARE_SELF_ORDER_PRICE_BASIC_FEN') || 198000,
      days
    },
    {
      value: 2,
      label: codec.editionNameOf(2),
      amountFen: runtimeConfig.getNum('SOFTWARE_SELF_ORDER_PRICE_STANDARD_FEN') || 298000,
      days
    },
    {
      value: 3,
      label: codec.editionNameOf(3),
      amountFen: runtimeConfig.getNum('SOFTWARE_SELF_ORDER_PRICE_FLAGSHIP_FEN') || 498000,
      days
    }
  ];
}

/** 写订单节点日志（失败不影响主流程，照抄 writeFlowLog 风格） */
async function writeOrderLog(order, node, level, message, detail, operator) {
  try {
    return await prisma.softwareSelfOrderLogV1.create({
      data: {
        id: newLogId(),
        orderId: order.id,
        orderNo: order.orderNo || null,
        node,
        level: level || 'info',
        message: message || null,
        operator: operator || null,
        detailJson: detail ? JSON.stringify(detail) : null,
        ts: BigInt(Date.now())
      }
    });
  } catch (err) {
    logger.warn({ err: err.message, node, orderNo: order && order.orderNo }, '写自助订单日志失败');
    return null;
  }
}

/** 系统侧审计（无请求上下文，构造最小 ctx 供 audit-service 使用） */
function auditOf(order, action, detail, operator) {
  const ctx = {
    state: { user: { sub: null, username: operator || 'system' } },
    ip: order && order.clientIp ? order.clientIp : null,
    request: {},
    get: () => ''
  };
  return audit({ ctx, module: 'self-orders', action, targetType: 'selfOrder', targetId: order.id, detail });
}

/** 告警 Webhook（fire-and-forget，5s 超时，失败仅 warn） */
function postAlertWebhook(payload) {
  const url = runtimeConfig.getStr('SOFTWARE_ALERT_WEBHOOK').trim();
  if (!url) {
    return Promise.resolve(false);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: controller.signal
  })
    .then(res => {
      if (!res.ok) {
        logger.warn({ status: res.status, url }, '自助订单告警 Webhook 返回非 2xx');
      }
      return res.ok;
    })
    .catch(err => {
      logger.warn({ err: err.message }, '自助订单告警 Webhook 推送失败');
      return false;
    })
    .finally(() => clearTimeout(timer));
}

/** 人工告警：置 alertStatus=raised + 错误日志 + 审计 + Webhook */
async function raiseAlert(order, node, error, reason) {
  if (!order) {
    return null;
  }
  if (order.alertStatus === 'raised') {
    return order;
  } // 已告警不重复刷屏
  const reasonText = String(reason || (error && error.message) || '自助订单处理失败').slice(0, 480);
  const updated = await prisma.softwareSelfOrderV1.update({
    where: { id: order.id },
    data: { alertStatus: 'raised', alertReason: reasonText }
  });
  await writeOrderLog(
    updated,
    'alert',
    'error',
    `自助订单告警：${reasonText}`,
    { node, error: error && error.message },
    'system'
  );
  logger.error(
    {
      orderNo: updated.orderNo,
      machineCode: updated.machineCode,
      email: updated.contactEmail,
      node,
      err: error && error.message
    },
    '自助订单处理失败告警'
  );
  await auditOf(updated, 'alert', { orderNo: updated.orderNo, node, reason: reasonText });
  postAlertWebhook({
    type: 'self_order_failed',
    orderNo: updated.orderNo,
    machineCode: updated.machineCode,
    email: updated.contactEmail,
    node,
    error: error && error.message ? error.message : reasonText
  });
  return updated;
}

/** 生成唯一订单号 SO-YYYYMMDD-XXXX（4 位大写 hex） */
async function generateOrderNo() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  for (let i = 0; i < 10; i++) {
    const no = `SO-${ymd}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const hit = await prisma.softwareSelfOrderV1.findUnique({ where: { orderNo: no } });
    if (!hit) {
      return no;
    }
  }
  throw new Error('订单号生成冲突，请重试');
}

/** 生成唯一注册码台账编号 RC-YYYYMMDD-XXXX */
async function generateCodeNo() {
  for (let i = 0; i < 10; i++) {
    const no = newCodeNo();

    const hit = await prisma.softwareLicenseCodeV1.findUnique({ where: { codeNo: no } });
    if (!hit) {
      return no;
    }
  }
  throw new Error('注册码编号生成冲突，请重试');
}

/** 下单：复用未过期待支付订单 / 新建订单（微信 Native 或静态收款码回退） */
async function createOrder(input) {
  if (!runtimeConfig.getBool('SOFTWARE_SELF_ORDER_ENABLED')) {
    throw new BusinessError('UNPROCESSABLE', '自助下单暂未开放，请联系客服');
  }
  const src = input || {};
  const machineCode = issueCore.normalizeMachineCode(src.machineCode || '');
  if (!/^[0-9A-Z]{32}$/.test(machineCode)) {
    throw new BusinessError('VALIDATION_ERROR', '机器码应为 32 位，请从软件「激活 / 版本升级」页完整复制');
  }
  const contactEmail = String(src.contactEmail || '').trim();
  if (!RE_EMAIL.test(contactEmail)) {
    throw new BusinessError('VALIDATION_ERROR', '联系邮箱格式不正确');
  }
  const edition = src.edition === undefined || src.edition === null || src.edition === '' ? 2 : Number(src.edition);
  if (!codec.VALID_EDITIONS.includes(edition)) {
    throw new BusinessError('VALIDATION_ERROR', '授权档位必须是 1(基础版)/2(标准版)/3(旗舰版)');
  }
  const contactName =
    String(src.contactName || '')
      .trim()
      .slice(0, 100) || null;
  const contactPhone =
    String(src.contactPhone || '')
      .trim()
      .slice(0, 30) || null;
  const clientIp = String(src.clientIp || '').slice(0, 64) || null;

  const expireBefore = new Date(Date.now() - expireMin() * 60000);
  const existing = await prisma.softwareSelfOrderV1.findFirst({
    where: {
      machineCode,
      contactEmail,
      payStatus: 'pending',
      createdAt: { gt: expireBefore }
    },
    orderBy: { createdAt: 'desc' }
  });
  if (existing) {
    const refreshed = await ensureNativeQr(existing, edition);
    return { order: refreshed, pollToken: pollTokenOf(refreshed) };
  }

  const price = priceTable().find(p => p.value === edition) || priceTable()[1];
  const amountFen = price.amountFen;
  const days = price.days;
  const orderNo = await generateOrderNo();
  const payEnabled = wxpay.isPayEnabled();
  let payChannel = payEnabled ? 'wechat_native' : 'qr_manual';
  let payQrContent = null;
  let lastError = null;

  if (payEnabled) {
    try {
      const { codeUrl } = await wxpay.createNativeOrder({
        outTradeNo: orderNo,
        description: `秦安县秦剧团云端系统 ${price.label} 授权`,
        amountFen,
        attach: `edition=${edition}`
      });
      payQrContent = codeUrl || null;
    } catch (err) {
      // 微信下单失败不阻断客户下单：回退官方静态收款码 + 人工确认
      payChannel = 'qr_manual';
      lastError = `WXPAY_CREATE_FAILED: ${err.message}`.slice(0, 500);
      logger.warn({ err: err.message, orderNo }, '微信 Native 下单失败，回退静态收款码');
    }
  }

  const order = await prisma.softwareSelfOrderV1.create({
    data: {
      id: newOrderId(),
      orderNo,
      machineCode,
      contactEmail,
      contactName,
      contactPhone,
      edition,
      editionName: price.label,
      days,
      amountFen,
      payChannel,
      payStatus: 'pending',
      payQrContent,
      payQrUrl: runtimeConfig.getStr('SOFTWARE_SELF_ORDER_QR_URL'),
      issueStatus: 'pending',
      mailStatus: 'pending',
      lastError,
      clientIp,
      ts: BigInt(Date.now())
    }
  });

  await writeOrderLog(
    order,
    'order_created',
    'info',
    `客户下单成功（${price.label}，￥${(amountFen / 100).toFixed(2)}）`,
    {
      edition,
      amountFen,
      payChannel,
      contactEmail
    },
    'customer'
  );
  await auditOf(order, 'create', { orderNo, edition, amountFen, payChannel, contactEmail }, 'customer');

  return { order, pollToken: pollTokenOf(order) };
}

/** 复用订单时补下单：微信支付已启用但缺少 codeUrl */
async function ensureNativeQr(order, edition) {
  if (!wxpay.isPayEnabled()) {
    return order;
  }
  if (order.payQrContent) {
    return order;
  }
  try {
    const { codeUrl } = await wxpay.createNativeOrder({
      outTradeNo: order.orderNo,
      description: `秦安县秦剧团云端系统 ${order.editionName} 授权`,
      amountFen: order.amountFen,
      attach: `edition=${edition || order.edition}`
    });
    return await prisma.softwareSelfOrderV1.update({
      where: { id: order.id },
      data: { payChannel: 'wechat_native', payQrContent: codeUrl || null, lastError: null }
    });
  } catch (err) {
    logger.warn({ err: err.message, orderNo: order.orderNo }, '复用订单补下单失败');
    return order;
  }
}

/** 按订单号读取（必须带正确 token，否则一律视为不存在，防遍历） */
async function getOrderByNo(orderNo, token) {
  const order = await prisma.softwareSelfOrderV1.findUnique({ where: { orderNo: String(orderNo || '') } });
  if (!order) {
    throw new BusinessError('NOT_FOUND', '订单不存在');
  }
  if (!safeEqual(token, pollTokenOf(order))) {
    throw new BusinessError('NOT_FOUND', '订单不存在');
  }
  return order;
}

/**
 * 标记已支付（幂等）
 * 金额不符视为异常：不标记 paid，写 error 日志 + 告警，并抛错（回调侧返回 FAIL 由微信重试）
 */
async function markPaid(orderNo, opts) {
  const options = opts || {};
  const order = await prisma.softwareSelfOrderV1.findUnique({ where: { orderNo: String(orderNo || '') } });
  if (!order) {
    throw new BusinessError('NOT_FOUND', '订单不存在');
  }
  if (order.payStatus === 'paid') {
    return order;
  }

  if (options.amountFen !== undefined && options.amountFen !== null && Number(options.amountFen) !== order.amountFen) {
    await writeOrderLog(
      order,
      'payment_confirmed',
      'error',
      '支付金额与订单金额不符，未确认收款',
      {
        expected: order.amountFen,
        actual: Number(options.amountFen),
        confirmBy: options.confirmBy
      },
      options.confirmBy
    );
    await raiseAlert(
      order,
      'payment',
      new Error(`金额不符：应付 ${order.amountFen} 分，实付 ${Number(options.amountFen)} 分`),
      '支付金额与订单金额不符'
    );
    throw new BusinessError('UNPROCESSABLE', '支付金额与订单金额不符，请联系客服核对');
  }

  const paidAt = new Date();
  const updated = await prisma.softwareSelfOrderV1.update({
    where: { id: order.id },
    data: {
      payStatus: 'paid',
      paidAt,
      payTxnId: options.txnId ? String(options.txnId).slice(0, 128) : order.payTxnId,
      payRef: options.raw && options.raw.payRef ? String(options.raw.payRef).slice(0, 128) : order.payRef,
      paidConfirmBy: String(options.confirmBy || 'system').slice(0, 64),
      lastError: null
    }
  });
  await writeOrderLog(
    updated,
    'payment_confirmed',
    'info',
    '支付已确认，开始自动发码',
    {
      txnId: options.txnId || null,
      amountFen: order.amountFen,
      confirmBy: options.confirmBy || 'system'
    },
    options.confirmBy
  );
  await auditOf(
    updated,
    'confirm_paid',
    { orderNo: updated.orderNo, txnId: options.txnId || null, confirmBy: options.confirmBy },
    options.confirmBy
  );

  // 立即发码发信（无延迟）；processOrder 内部自行处理失败重试，不向外抛
  return processOrder(updated.id);
}

/**
 * 发码 + 发信（幂等）
 * @param {string|object} orderOrId
 */
async function processOrder(orderOrId) {
  const order =
    typeof orderOrId === 'string'
      ? await prisma.softwareSelfOrderV1.findUnique({ where: { id: orderOrId } })
      : orderOrId;
  if (!order) {
    return null;
  }
  if (order.payStatus !== 'paid') {
    return order;
  }
  if (order.issueStatus === 'issued' && order.mailStatus === 'sent') {
    return order;
  }

  let current = order;
  if (current.issueStatus !== 'issued') {
    try {
      current = await issueLicense(current);
    } catch (err) {
      return handleFailure(current, 'issue', err);
    }
  }
  if (current.mailStatus !== 'sent') {
    try {
      current = await sendLicenseMail(current);
    } catch (err) {
      return handleFailure(current, 'mail', err);
    }
  }
  return current;
}

/** 签发注册码并落库（幂等：同一订单已签发过则复用） */
async function issueLicense(order) {
  const remark = `自助订单 ${order.orderNo}`;
  const exist = await prisma.softwareLicenseCodeV1.findFirst({ where: { remark } });
  if (exist) {
    return prisma.softwareSelfOrderV1.update({
      where: { id: order.id },
      data: {
        issueStatus: 'issued',
        licenseCodeId: exist.id,
        licenseCode: exist.code,
        lastError: null,
        nextRetryAt: null
      }
    });
  }

  const agg = await prisma.softwareLicenseCodeV1.aggregate({ _max: { licenseCustomerId: true } });
  const licenseCustomerId = Math.max(1000, agg._max.licenseCustomerId || 1000) + 1;

  let issued;
  try {
    issued = issueCore.issue({
      machineCode: order.machineCode,
      customerId: licenseCustomerId,
      customerName: order.contactName || '',
      days: order.days,
      edition: order.edition,
      passphrase: env.QAXQJT_VENDOR_PASSPHRASE
    });
  } catch (err) {
    if (err.code === 'VENDOR_KEY_MISSING') {
      throw new Error('未配置厂商签名私钥 QAXQJT_VENDOR_KEY（加密私钥需同时配置 QAXQJT_VENDOR_PASSPHRASE）', {
        cause: err
      });
    }
    throw err;
  }

  const licenseRow = await prisma.softwareLicenseCodeV1.create({
    data: {
      id: `slc_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`,
      codeNo: await generateCodeNo(),
      code: issued.code,
      customerId: null,
      customerNo: '',
      customerName: order.contactName || '',
      licenseCustomerId,
      machineCode: issued.machineCode,
      edition: issued.edition,
      editionName: issued.editionName,
      days: order.days,
      issueDay: issued.issueDay,
      expiryDay: issued.expiryDay,
      expiryDate: issued.expiryDay === 0 ? '永久' : issued.expiryDate,
      status: 'issued',
      remark,
      createdBy: 'auto:self-order',
      ts: BigInt(Date.now())
    }
  });

  const updated = await prisma.softwareSelfOrderV1.update({
    where: { id: order.id },
    data: {
      issueStatus: 'issued',
      licenseCodeId: licenseRow.id,
      licenseCode: licenseRow.code,
      lastError: null,
      nextRetryAt: null
    }
  });
  await writeOrderLog(
    updated,
    'code_issued',
    'info',
    `注册码已签发（${licenseRow.codeNo}）`,
    {
      codeNo: licenseRow.codeNo,
      editionName: licenseRow.editionName,
      expiryDate: licenseRow.expiryDate
    },
    'system'
  );
  return updated;
}

/** 组装注册码邮件正文 */
function buildLicenseMail(order) {
  const validity = order.days > 0 ? `${codec.formatDay(codec.dayNow() + order.days)}（${order.days} 天）` : '永久授权';
  const lines = [
    '【秦安县秦剧团云端系统 · 软件授权注册码】',
    '',
    `尊敬的客户${order.contactName ? `（${order.contactName}）` : ''}：`,
    `您的订单 ${order.orderNo} 已完成支付，软件授权注册码如下：`,
    '',
    `注册码：${order.licenseCode}`,
    `授权版本：${order.editionName}`,
    `有效期至：${validity}`,
    `绑定机器码：${formatMachineCode(order.machineCode)}`,
    `订单金额：￥${(order.amountFen / 100).toFixed(2)}`,
    '',
    '激活指引：打开软件 → 进入「激活 / 版本升级」页面 → 完整粘贴上方注册码 → 完成激活。',
    `如有疑问请联系客服：${runtimeConfig.getStr('QAXQJT_SUPPLIER_PHONE') || '0938-0000000'}。`,
    '',
    '（本邮件由系统自动发送，请勿直接回复）'
  ];
  return lines.join('\n');
}

/** 发送注册码邮件（未配置 SMTP 时标记 skipped 并告警） */
async function sendLicenseMail(order) {
  if (!smtp.isMailerReady()) {
    const updated = await prisma.softwareSelfOrderV1.update({
      where: { id: order.id },
      data: { mailStatus: 'skipped', lastError: 'MAIL_NOT_CONFIGURED：未配置 SMTP 账号', nextRetryAt: null }
    });
    await writeOrderLog(updated, 'mail_failed', 'warn', '邮件服务未配置，注册码未发送，请人工联系客户', null, 'system');
    return raiseAlert(updated, 'mail', new Error('MAIL_NOT_CONFIGURED'), '邮件服务未配置，注册码未发送');
  }

  const { messageId } = await smtp.sendMail({
    to: order.contactEmail,
    subject: `软件授权注册码（${order.editionName}）· 订单 ${order.orderNo}`,
    text: buildLicenseMail(order)
  });

  const updated = await prisma.softwareSelfOrderV1.update({
    where: { id: order.id },
    data: {
      mailStatus: 'sent',
      mailSentAt: new Date(),
      mailMessageId: messageId,
      lastError: null,
      nextRetryAt: null
    }
  });
  await writeOrderLog(
    updated,
    'mail_sent',
    'info',
    `注册码邮件已发送至 ${maskedEmail(order.contactEmail)}`,
    {
      messageId
    },
    'system'
  );
  return updated;
}

/** 失败登记：attempts++ / 指数退避 / 超限告警 */
async function handleFailure(order, kind, error) {
  const isIssue = kind === 'issue';
  const attempts = (isIssue ? order.issueAttempts : order.mailAttempts) + 1;
  const delaySec = BACKOFF_SEC[Math.min(attempts - 1, BACKOFF_SEC.length - 1)];
  const nextRetryAt = new Date(Date.now() + delaySec * 1000);
  const lastError = `${isIssue ? 'ISSUE' : 'MAIL'}_FAILED: ${error.message}`.slice(0, 500);

  const updated = await prisma.softwareSelfOrderV1.update({
    where: { id: order.id },
    data: {
      ...(isIssue
        ? { issueStatus: 'failed', issueAttempts: attempts }
        : { mailStatus: 'failed', mailAttempts: attempts }),
      lastError,
      nextRetryAt
    }
  });
  await writeOrderLog(
    updated,
    isIssue ? 'retry' : 'mail_failed',
    'warn',
    `${isIssue ? '发码' : '发信'}失败（第 ${attempts} 次），${Math.round(delaySec / 60)} 分钟后重试`,
    { error: error.message, attempts, nextRetryAt }
  );

  if (attempts >= maxRetry()) {
    return raiseAlert(updated, kind, error, `${isIssue ? '发码' : '发信'}连续失败 ${attempts} 次`);
  }
  return updated;
}

/** 关闭超时未支付订单（微信订单先调关闭接口） */
async function closeExpired() {
  const before = new Date(Date.now() - expireMin() * 60000);
  const rows = await prisma.softwareSelfOrderV1.findMany({
    where: { payStatus: 'pending', createdAt: { lt: before } },
    take: 50
  });
  let closed = 0;
  for (const order of rows) {
    if (order.payChannel === 'wechat_native' && order.payQrContent && wxpay.isPayEnabled()) {
      try {
        await wxpay.closeOrder(order.orderNo);
      } catch (err) {
        logger.warn({ err: err.message, orderNo: order.orderNo }, '微信关闭订单失败（忽略并本地关闭）');
      }
    }
    try {
      const updated = await prisma.softwareSelfOrderV1.update({
        where: { id: order.id },
        data: { payStatus: 'closed' }
      });
      closed += 1;

      await writeOrderLog(
        updated,
        'order_closed',
        'info',
        `订单超过 ${expireMin()} 分钟未支付，已自动关闭`,
        null,
        'system'
      );
    } catch (err) {
      logger.warn({ err: err.message, orderNo: order.orderNo }, '关闭超时订单失败');
    }
  }
  return closed;
}

/** 单轮扫描：主动查单 → 处理待发码/待发信（含重试）→ 关闭超时订单 */
async function scanOnce() {
  const summary = { queried: 0, paid: 0, processed: 0, closed: 0, errors: 0 };

  if (wxpay.isPayEnabled()) {
    const since = new Date(Date.now() - 2 * 3600000);
    const pending = await prisma.softwareSelfOrderV1.findMany({
      where: { payStatus: 'pending', payChannel: 'wechat_native', createdAt: { gt: since } },
      orderBy: { createdAt: 'desc' },
      take: 10
    });
    for (const order of pending) {
      summary.queried += 1;
      try {
        const res = await wxpay.queryOrder(order.orderNo);
        if (res.tradeState === 'SUCCESS') {
          await markPaid(order.orderNo, {
            txnId: res.transactionId,
            amountFen: res.amountFen,
            confirmBy: 'wechat_query',
            raw: res.raw
          });
          summary.paid += 1;
        }
      } catch (err) {
        summary.errors += 1;
        logger.warn({ err: err.message, orderNo: order.orderNo }, '主动查单失败');
      }
    }
  }

  const now = new Date();
  const due = await prisma.softwareSelfOrderV1.findMany({
    where: {
      payStatus: 'paid',
      AND: [
        { OR: [{ issueStatus: { in: ['pending', 'failed'] } }, { mailStatus: { in: ['pending', 'failed'] } }] },
        { OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }] }
      ]
    },
    orderBy: { updatedAt: 'asc' },
    take: 20
  });
  for (const order of due) {
    try {
      await processOrder(order);
      summary.processed += 1;
    } catch (err) {
      summary.errors += 1;
      logger.warn({ err: err.message, orderNo: order.orderNo }, '自助订单处理失败');
    }
  }

  summary.closed = await closeExpired();
  return summary;
}

let scanTimer = null;
let scanRunning = false;

/** 启动后台任务（setInterval + unref；启动即跑一次，异常不崩进程） */
function startSelfOrderWorker() {
  if (!runtimeConfig.getBool('SOFTWARE_SELF_ORDER_WORKER_ENABLED')) {
    return null;
  }
  if (scanTimer) {
    return scanTimer;
  }
  const run = async () => {
    if (scanRunning) {
      return;
    }
    scanRunning = true;
    try {
      const summary = await scanOnce();
      if (summary.queried || summary.processed || summary.closed || summary.errors) {
        logger.info(summary, '自助订单后台扫描完成');
      }
    } catch (err) {
      logger.warn({ err: err.message }, '自助订单后台扫描失败');
    } finally {
      scanRunning = false;
    }
  };
  // 自续期定时：每轮结束后重新读取扫描间隔，后台改配置后下一轮立即生效（无需重启）
  const tick = async () => {
    await run();
    if (!scanTimer) {
      return;
    }
    const interval = runtimeConfig.getNum('SOFTWARE_SELF_ORDER_SCAN_INTERVAL_MS') || 30000;
    scanTimer = setTimeout(tick, interval);
    if (typeof scanTimer.unref === 'function') {
      scanTimer.unref();
    }
  };
  scanTimer = setTimeout(tick, 0);
  if (typeof scanTimer.unref === 'function') {
    scanTimer.unref();
  }
  logger.info(
    {
      interval: runtimeConfig.getNum('SOFTWARE_SELF_ORDER_SCAN_INTERVAL_MS') || 30000,
      maxRetry: maxRetry(),
      expireMin: expireMin()
    },
    '自助订单后台任务已启动'
  );
  return scanTimer;
}

/** 停止后台任务 */
function stopSelfOrderWorker() {
  if (scanTimer) {
    clearInterval(scanTimer);
    scanTimer = null;
    logger.info('自助订单后台任务已停止');
  }
  return null;
}

module.exports = {
  createOrder,
  getOrderByNo,
  markPaid,
  processOrder,
  closeExpired,
  scanOnce,
  startSelfOrderWorker,
  stopSelfOrderWorker,
  priceTable,
  ORDER_STATUS_TEXT,
  writeOrderLog
};
