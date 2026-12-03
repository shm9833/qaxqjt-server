'use strict';

/**
 * src/controllers/software-customers.js —— 软件购买客户管理（与演出客户 customers_v1 完全独立）
 *
 * 数据表：software_customers_v1 / software_machine_codes_v1 / software_mail_messages_v1 / software_customer_flow_logs_v1
 * 业务链路：客户录入 → 机器码邮件接收/解析/关联 → 回单登记 → 款项确认 → 交付
 *
 * 所有写操作均写 audit_logs（操作日志）与 software_customer_flow_logs_v1（流程节点日志）。
 */
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { success, created, parsePage, pagedSuccess } = require('../utils/response');
const { idByCtx, nowMs, env } = require('../config');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const flow = require('../services/software-customer-flow');
const mailbox = require('../services/software-mailbox');

const READ_ROLES = ['super_admin', 'ops', 'director', 'finance_view', 'finance_admin', 'finance_cashier'];
const WRITE_ROLES = ['super_admin', 'ops'];
const FINANCE_ROLES = ['super_admin', 'ops', 'finance_admin', 'finance_cashier'];
const STATUS = { ACTIVE: 'active', ARCHIVED: 'archived', DELETED: 'deleted' };

function uid(prefix) {
  return idByCtx(prefix, 12, nanoid);
}

function requireUser(ctx) {
  const user = ctx.state.user || {};
  return { sub: user.sub || null, username: user.username || 'system', role: user.role || null };
}

function toDate(value) {
  if (!value) {
    return null;
  }
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

function amountValue(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new BusinessError('VALIDATION_ERROR', '订单金额必须为非负数字');
  }
  return String(n.toFixed(2));
}

/** 列表/导出共用筛选条件 */
function buildWhere(query = {}) {
  const where = {};
  const status = query.status || STATUS.ACTIVE;
  if (status !== 'all') {
    where.status = status;
  }

  const kw = String(query.keyword || '').trim();
  if (kw) {
    where.OR = [
      { customerNo: { contains: kw } },
      { customerName: { contains: kw } },
      { contactPerson: { contains: kw } },
      { phone: { contains: kw } },
      { payerUnit: { contains: kw } },
      { receiptNo: { contains: kw } },
      { serialNo: { contains: kw } },
      { machineCode: { contains: kw.toUpperCase() } }
    ];
  }
  if (query.paymentStatus) {
    where.paymentStatus = query.paymentStatus;
  }
  if (query.machineCodeStatus) {
    where.machineCodeStatus = query.machineCodeStatus;
  }
  if (query.deliveryStatus) {
    where.deliveryStatus = query.deliveryStatus;
  }
  if (query.currentStep) {
    where.currentStep = query.currentStep;
  }
  if (query.customerType) {
    where.customerType = query.customerType;
  }
  if (query.dateFrom || query.dateTo) {
    where.createdAt = {};
    if (query.dateFrom) {
      where.createdAt.gte = new Date(query.dateFrom);
    }
    if (query.dateTo) {
      const end = new Date(query.dateTo);
      if (/^\d{4}-\d{2}-\d{2}$/.test(query.dateTo)) {
        end.setHours(23, 59, 59, 999);
      }
      where.createdAt.lte = end;
    }
  }
  return where;
}

async function findCustomerOrThrow(id) {
  const row = await prisma.softwareCustomerV1.findUnique({ where: { id } });
  if (!row || row.status === STATUS.DELETED) {
    throw new BusinessError('NOT_FOUND', '软件购买客户不存在');
  }
  return row;
}

function assertUniqueFields(body, current = {}) {
  const checks = [];
  if (body.receiptNo !== undefined && body.receiptNo !== current.receiptNo) {
    checks.push(['receiptNo', body.receiptNo]);
  }
  if (body.serialNo !== undefined && body.serialNo !== current.serialNo) {
    checks.push(['serialNo', body.serialNo]);
  }
  return checks;
}

/* ---------------- 列表 / 详情 ---------------- */

const list = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = buildWhere(ctx.query);
  const [rows, total] = await Promise.all([
    prisma.softwareCustomerV1.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } }),
    prisma.softwareCustomerV1.count({ where })
  ]);
  return pagedSuccess(ctx, rows.map(flow.presentCustomer), total, page, pageSize);
};

const detail = async ctx => {
  const row = await prisma.softwareCustomerV1.findUnique({
    where: { id: ctx.params.id },
    include: {
      machineCodes: { orderBy: { createdAt: 'desc' }, take: 20 },
      flowLogs: { orderBy: { createdAt: 'desc' }, take: 100 }
    }
  });
  if (!row || row.status === STATUS.DELETED) {
    throw new BusinessError('NOT_FOUND', '软件购买客户不存在');
  }
  return success(ctx, flow.presentCustomer(row));
};

const stats = async ctx => {
  const base = { status: STATUS.ACTIVE };
  const [total, unpaid, submitted, confirmed, pendingCode, linkedCode, delivered] = await Promise.all([
    prisma.softwareCustomerV1.count({ where: base }),
    prisma.softwareCustomerV1.count({ where: { ...base, paymentStatus: 'unpaid' } }),
    prisma.softwareCustomerV1.count({ where: { ...base, paymentStatus: 'submitted' } }),
    prisma.softwareCustomerV1.count({ where: { ...base, paymentStatus: 'confirmed' } }),
    prisma.softwareCustomerV1.count({ where: { ...base, machineCode: null } }),
    prisma.softwareCustomerV1.count({ where: { ...base, machineCodeStatus: 'linked' } }),
    prisma.softwareCustomerV1.count({ where: { ...base, deliveryStatus: 'delivered' } })
  ]);
  const mailboxList = mailbox.mailboxAccounts().map(a => ({
    id: a.id,
    label: a.label,
    mailbox: a.mailbox,
    configured: Boolean(a.host && a.port && a.user && a.password)
  }));
  return success(ctx, {
    total,
    payment: { unpaid, submitted, confirmed },
    machineCode: { pending: pendingCode, linked: linkedCode },
    delivered,
    mailbox: mailbox.mailboxConfig().mailbox,
    imapConfigured: mailbox.isImapConfigured(),
    mailboxes: mailboxList
  });
};

/* ---------------- 新增 / 编辑 / 删除 ---------------- */

const create = async ctx => {
  const b = ctx.request.body || {};
  const user = requireUser(ctx);
  const at = new Date();
  const customerNo = await flow.nextCustomerNo();
  const data = {
    id: uid('swcustomer'),
    customerNo,
    customerType: b.customerType || 'organization',
    customerName: b.customerName,
    contactPerson: b.contactPerson || null,
    phone: b.phone,
    email: b.email || null,
    region: b.region || null,
    address: b.address || null,
    licenseEdition: b.licenseEdition || null,
    licenseYears: b.licenseYears === undefined ? null : b.licenseYears,
    orderAmount: amountValue(b.orderAmount),
    receiptAccount: b.receiptAccount,
    receiptQrUrl: b.receiptQrUrl,
    payerUnit: b.payerUnit,
    receiptNo: b.receiptNo,
    serialNo: b.serialNo,
    paymentStatus: 'unpaid',
    deliveryStatus: 'pending',
    currentStep: 'customer_created',
    status: STATUS.ACTIVE,
    remark: b.remark || null,
    createdBy: user.sub || user.username,
    createdAt: at,
    updatedAt: at,
    ts: BigInt(nowMs())
  };

  const row = await prisma.softwareCustomerV1.create({ data });

  await flow.writeFlowLog({
    customerId: row.id,
    customerNo: row.customerNo,
    node: 'customer_created',
    status: 'done',
    message: `客户录入完成，等待客户向 ${flow.MAILBOX} 发送机器码`,
    operator: user.username,
    detail: {
      customerName: row.customerName,
      receiptNo: row.receiptNo,
      serialNo: row.serialNo,
      payerUnit: row.payerUnit
    }
  });
  await audit({
    ctx,
    module: 'software_customers',
    action: 'create',
    targetType: 'software_customer',
    targetId: row.id,
    detail: { customerNo: row.customerNo, customerName: row.customerName }
  });

  return created(ctx, flow.presentCustomer(row));
};

const update = async ctx => {
  const id = ctx.params.id;
  const b = ctx.request.body || {};
  const user = requireUser(ctx);
  const current = await findCustomerOrThrow(id);

  const patch = { updatedAt: new Date() };
  const fields = [
    'customerType',
    'customerName',
    'contactPerson',
    'phone',
    'email',
    'region',
    'address',
    'licenseEdition',
    'licenseYears',
    'receiptAccount',
    'receiptQrUrl',
    'payerUnit',
    'receiptNo',
    'serialNo',
    'remark'
  ];
  fields.forEach(key => {
    if (b[key] !== undefined) {
      patch[key] = b[key] === '' ? null : b[key];
    }
  });
  if (b.orderAmount !== undefined) {
    patch.orderAmount = amountValue(b.orderAmount);
  }

  // 唯一字段前置校验，给出比 Prisma P2002 更清晰的提示
  for (const [field, value] of assertUniqueFields(b, current)) {
    if (!value) {
      continue;
    }

    const dup = await prisma.softwareCustomerV1.findFirst({
      where: { [field]: value, id: { not: id }, status: { not: STATUS.DELETED } }
    });
    if (dup) {
      throw new BusinessError('CONFLICT', `${field === 'receiptNo' ? '回单号' : '流水号'}已存在：${value}`);
    }
  }

  const row = await prisma.softwareCustomerV1.update({ where: { id }, data: patch });
  await audit({
    ctx,
    module: 'software_customers',
    action: 'update',
    targetType: 'software_customer',
    targetId: id,
    detail: { customerNo: current.customerNo, fields: Object.keys(patch).filter(k => k !== 'updatedAt') }
  });
  return success(ctx, flow.presentCustomer(row));
};

const remove = async ctx => {
  const id = ctx.params.id;
  const user = requireUser(ctx);
  const current = await findCustomerOrThrow(id);
  // 软删除时释放唯一键：回单号/流水号追加墓碑后缀、机器码置空，
  // 否则已删记录会永久占用 uk_swc_receipt_no / uk_swc_serial_no / uk_swc_machine_code，
  // 导致同一合同或同一台设备无法重新录入（409 唯一约束冲突）。
  const tomb = `#DEL-${Date.now().toString(36).toUpperCase()}`;
  const patch = {
    status: STATUS.DELETED,
    updatedAt: new Date(),
    receiptNo: `${current.receiptNo}${tomb}`,
    serialNo: `${current.serialNo}${tomb}`
  };
  if (current.machineCode) {
    patch.machineCode = null;
  }
  const row = await prisma.softwareCustomerV1.update({
    where: { id },
    data: patch
  });
  await flow.writeFlowLog({
    customerId: id,
    customerNo: current.customerNo,
    node: 'customer_created',
    status: 'warn',
    message:
      `客户档案已被删除（软删除）；已释放流水号 ${current.serialNo}、回单号 ${current.receiptNo}` +
      (current.machineCode ? `、机器码 ${current.machineCode}` : ''),
    operator: user.username
  });
  await audit({
    ctx,
    module: 'software_customers',
    action: 'delete',
    targetType: 'software_customer',
    targetId: id,
    detail: { customerNo: current.customerNo }
  });
  return success(ctx, flow.presentCustomer(row));
};

/* ---------------- 机器码 ---------------- */

const manualMachineCode = async ctx => {
  const id = ctx.params.id;
  const b = ctx.request.body || {};
  const user = requireUser(ctx);
  const customer = await findCustomerOrThrow(id);

  const code = mailbox.normalizeMachineCode(b.machineCode);
  if (!code) {
    throw new BusinessError('VALIDATION_ERROR', '机器码格式不正确（应为 32 位字母数字，可用 4 位分组）');
  }

  const other = await prisma.softwareCustomerV1.findFirst({
    where: { machineCode: code, id: { not: id }, status: { not: STATUS.DELETED } }
  });
  if (other) {
    throw new BusinessError('CONFLICT', `该机器码已绑定客户：${other.customerName}（${other.customerNo}）`);
  }

  const at = new Date();
  const row = await prisma.softwareCustomerV1.update({
    where: { id },
    data: {
      machineCode: code,
      machineCodeStatus: 'linked',
      machineCodeSource: 'manual',
      machineCodeAt: at,
      currentStep: customer.paymentStatus === 'unpaid' ? 'machine_code_linked' : customer.currentStep,
      updatedAt: at
    }
  });

  const existing = await prisma.softwareMachineCodeV1.findFirst({ where: { machineCode: code } });
  if (existing) {
    await prisma.softwareMachineCodeV1.update({
      where: { id: existing.id },
      data: { customerId: id, customerNo: customer.customerNo, matchStatus: 'matched', linkedAt: at }
    });
  } else {
    await prisma.softwareMachineCodeV1.create({
      data: {
        id: uid('swmc'),
        customerId: id,
        customerNo: customer.customerNo,
        machineCode: code,
        source: 'manual',
        rawExcerpt: b.note || null,
        matchStatus: 'matched',
        linkedAt: at,
        ts: BigInt(nowMs())
      }
    });
  }

  await flow.writeFlowLog({
    customerId: id,
    customerNo: customer.customerNo,
    node: 'machine_code_linked',
    status: 'done',
    message: '机器码人工关联完成',
    operator: user.username,
    detail: { machineCode: mailbox.formatMachineCode(code) }
  });
  await audit({
    ctx,
    module: 'software_customers',
    action: 'link_machine_code',
    targetType: 'software_customer',
    targetId: id,
    detail: { customerNo: customer.customerNo, machineCode: mailbox.formatMachineCode(code) }
  });
  return success(ctx, flow.presentCustomer(row));
};

const machineCodeInbox = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = {};
  if (ctx.query.parseStatus) {
    where.parseStatus = ctx.query.parseStatus;
  }
  if (ctx.query.mailbox) {
    where.mailbox = ctx.query.mailbox;
  }
  if (ctx.query.account) {
    const target = mailbox.findAccount(ctx.query.account);
    if (target) {
      where.mailbox = target.mailbox;
    }
  }
  if (ctx.query.keyword) {
    const kw = String(ctx.query.keyword).trim();
    where.OR = [
      { subject: { contains: kw } },
      { fromAddress: { contains: kw } },
      { parsedCode: { contains: kw.toUpperCase() } },
      { parsedCustomerNo: { contains: kw.toUpperCase() } }
    ];
  }
  const [rows, total] = await Promise.all([
    prisma.softwareMailMessageV1.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } }),
    prisma.softwareMailMessageV1.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

/** 邮件入库：支持原始 RFC822（raw）或结构化字段（messageId/from/subject/text） */
const machineCodeInbound = async ctx => {
  assertInboundAllowed(ctx);
  const b = ctx.request.body || {};
  let raw = b.raw;
  if (!raw) {
    if (!b.text && !b.subject) {
      throw new BusinessError('VALIDATION_ERROR', '缺少邮件内容：raw 或 text 至少提供一个');
    }
    const messageId = b.messageId || `<inbound-${Date.now()}@qaxqjt>`;
    raw = [
      `Message-ID: ${messageId}`,
      `From: ${b.from || ''}`,
      `To: ${b.to || flow.MAILBOX}`,
      `Subject: ${b.subject || '机器码'}`,
      `Date: ${b.date || new Date().toUTCString()}`,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      String(b.text || '')
    ].join('\r\n');
  }
  const result = await flow.ingestMail({
    raw,
    source: b.source || 'webhook',
    operator: requireUser(ctx).username
  });
  return success(ctx, result);
};

const mailboxes = async ctx => {
  const accounts = mailbox.mailboxAccounts().map(a => ({
    id: a.id,
    label: a.label,
    mailbox: a.mailbox,
    host: a.host,
    port: a.port,
    user: a.user,
    secure: a.secure,
    enabled: a.enabled,
    configured: Boolean(a.host && a.port && a.user && a.password),
    passwordMasked: a.password ? `${a.password.slice(0, 2)}****${a.password.slice(-2)}` : ''
  }));
  return success(ctx, {
    accounts,
    total: accounts.length,
    configured: accounts.filter(a => a.configured).length,
    pollEnabled: env.SOFTWARE_MAIL_POLL_ENABLED === true,
    pollIntervalMs: Number(env.SOFTWARE_MAIL_POLL_INTERVAL_MS) || 300000
  });
};

const machineCodePoll = async ctx => {
  const user = requireUser(ctx);
  const accounts = mailbox.configuredAccounts();
  if (!accounts.length) {
    throw new BusinessError(
      'UNPROCESSABLE',
      'IMAP 未配置：请设置 SOFTWARE_IMAP_PASSWORD 或 SOFTWARE_IMAP_ACCOUNTS 后重试'
    );
  }

  const limit = Number(ctx.query.limit) || 20;
  const accountKey = String(ctx.query.account || '').trim();

  // 指定邮箱：只拉该邮箱
  if (accountKey) {
    const target = mailbox.findAccount(accountKey);
    if (!target) {
      throw new BusinessError('NOT_FOUND', `邮箱账号不存在或已禁用：${accountKey}`);
    }
    if (!mailbox.isImapConfigured(target)) {
      throw new BusinessError('UNPROCESSABLE', `邮箱 ${target.mailbox} 缺少授权码，无法拉取`);
    }
    const result = await flow.pollMailboxOnce({ limit, operator: user.username, account: target });
    await audit({
      ctx,
      module: 'software_customers',
      action: 'poll_mailbox',
      targetType: 'mailbox',
      targetId: target.mailbox,
      detail: { account: target.id, fetched: result.fetched, linked: result.linked, unmatched: result.unmatched }
    });
    return success(ctx, result);
  }

  // 未指定：轮询全部已配置邮箱（单个失败不影响其它）
  const result = await flow.pollAllMailboxes({ limit, operator: user.username });
  await audit({
    ctx,
    module: 'software_customers',
    action: 'poll_mailbox',
    targetType: 'mailbox',
    targetId: accounts.map(a => a.mailbox).join(','),
    detail: result.total
  });
  return success(ctx, result);
};

function assertInboundAllowed(ctx) {
  const token = env.SOFTWARE_MAIL_WEBHOOK_TOKEN || '';
  const provided = ctx.get('x-mail-token') || String(ctx.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (token && provided && provided === token) {
    return;
  }
  const user = ctx.state.user;
  if (user && user.role === 'super_admin') {
    return;
  }
  throw new BusinessError('FORBIDDEN', '邮件入库需提供有效的 X-Mail-Token，或以超级管理员身份登录');
}

/* ---------------- 收款 / 交付 ---------------- */

const payment = async ctx => {
  const id = ctx.params.id;
  const b = ctx.request.body || {};
  const user = requireUser(ctx);
  const customer = await findCustomerOrThrow(id);
  const action = b.action || 'submit';
  const at = new Date();

  if (!['submit', 'confirm', 'reject'].includes(action)) {
    throw new BusinessError('VALIDATION_ERROR', 'action 仅支持 submit / confirm / reject');
  }
  if (action === 'confirm' && customer.paymentStatus !== 'submitted') {
    throw new BusinessError('UNPROCESSABLE', '当前款项状态不是「已登记待核账」，无法确认');
  }
  if (!customer.machineCode && action === 'confirm') {
    throw new BusinessError('UNPROCESSABLE', '尚未关联机器码，不能确认款项');
  }

  const patch = { updatedAt: at };
  ['receiptAccount', 'receiptQrUrl', 'payerUnit', 'receiptNo', 'serialNo', 'remark'].forEach(key => {
    if (b[key] !== undefined) {
      patch[key] = b[key] === '' ? null : b[key];
    }
  });
  if (b.orderAmount !== undefined) {
    patch.orderAmount = amountValue(b.orderAmount);
  }

  let node = 'payment_submitted';
  let message = '';
  if (action === 'submit') {
    // 登记回单：必填字段缺一不可
    const missing = ['receiptAccount', 'receiptQrUrl', 'payerUnit', 'receiptNo', 'serialNo'].filter(
      key => !(patch[key] !== undefined ? patch[key] : customer[key])
    );
    if (missing.length) {
      const label = {
        receiptAccount: '收款账户',
        receiptQrUrl: '收款二维码',
        payerUnit: '付款单位',
        receiptNo: '回单号',
        serialNo: '流水号'
      };
      throw new BusinessError('VALIDATION_ERROR', `登记回单缺少必填字段：${missing.map(k => label[k]).join('、')}`);
    }
    patch.paymentStatus = 'submitted';
    patch.currentStep = 'payment_submitted';
    message = '回单信息已登记，等待财务核账';
  } else if (action === 'confirm') {
    patch.paymentStatus = 'confirmed';
    patch.paymentAt = at;
    patch.paymentBy = user.username;
    patch.currentStep = 'payment_confirmed';
    node = 'payment_confirmed';
    message = '财务核账通过，款项已确认';
  } else {
    patch.paymentStatus = 'unpaid';
    patch.currentStep = 'machine_code_linked';
    node = 'payment_submitted';
    message = b.remark ? `回单被退回：${b.remark}` : '回单被退回，请重新核对';
  }

  const row = await prisma.softwareCustomerV1.update({ where: { id }, data: patch });

  await flow.writeFlowLog({
    customerId: id,
    customerNo: customer.customerNo,
    node,
    status: action === 'reject' ? 'warn' : 'done',
    message,
    operator: user.username,
    detail: {
      action,
      receiptNo: row.receiptNo,
      serialNo: row.serialNo,
      payerUnit: row.payerUnit,
      receiptAccount: row.receiptAccount
    }
  });
  await audit({
    ctx,
    module: 'software_customers',
    action: `payment_${action}`,
    targetType: 'software_customer',
    targetId: id,
    detail: { customerNo: customer.customerNo, receiptNo: row.receiptNo, serialNo: row.serialNo }
  });
  return success(ctx, flow.presentCustomer(row));
};

const deliver = async ctx => {
  const id = ctx.params.id;
  const b = ctx.request.body || {};
  const user = requireUser(ctx);
  const customer = await findCustomerOrThrow(id);

  if (customer.paymentStatus !== 'confirmed') {
    throw new BusinessError('UNPROCESSABLE', '款项未确认，不能登记交付');
  }
  if (!customer.machineCode) {
    throw new BusinessError('UNPROCESSABLE', '尚未关联机器码，不能登记交付');
  }

  const at = new Date();
  const row = await prisma.softwareCustomerV1.update({
    where: { id },
    data: {
      deliveryStatus: 'delivered',
      deliveredAt: at,
      deliveryNote: b.deliveryNote || customer.deliveryNote || null,
      currentStep: 'delivered',
      updatedAt: at
    }
  });

  await flow.writeFlowLog({
    customerId: id,
    customerNo: customer.customerNo,
    node: 'delivered',
    status: 'done',
    message: '软件交付完成，流程结束',
    operator: user.username,
    detail: { deliveryNote: row.deliveryNote, machineCode: mailbox.formatMachineCode(customer.machineCode) }
  });
  await audit({
    ctx,
    module: 'software_customers',
    action: 'deliver',
    targetType: 'software_customer',
    targetId: id,
    detail: { customerNo: customer.customerNo }
  });
  return success(ctx, flow.presentCustomer(row));
};

/* ---------------- 提醒 / 流程字典 ---------------- */

const REMINDER_WEIGHT = { danger: 0, warning: 1, info: 2, success: 3 };

const reminders = async ctx => {
  const rows = await prisma.softwareCustomerV1.findMany({
    where: { status: STATUS.ACTIVE },
    orderBy: { createdAt: 'asc' }
  });
  const items = rows
    .map(row => {
      const reminder = flow.reminderOf(row);
      if (!reminder) {
        return null;
      }
      return {
        customerId: row.id,
        customerNo: row.customerNo,
        customerName: row.customerName,
        phone: row.phone,
        paymentStatus: row.paymentStatus,
        machineCodeStatus: row.machineCodeStatus,
        deliveryStatus: row.deliveryStatus,
        currentStep: row.currentStep,
        reminder
      };
    })
    .filter(Boolean)
    .filter(item => !ctx.query.level || item.reminder.level === ctx.query.level)
    .sort((a, b) => {
      const w = (REMINDER_WEIGHT[a.reminder.level] ?? 9) - (REMINDER_WEIGHT[b.reminder.level] ?? 9);
      return w !== 0 ? w : b.reminder.ageDays - a.reminder.ageDays;
    });
  return success(ctx, items, { total: items.length });
};

const flowNodes = async ctx => {
  const cfg = mailbox.mailboxConfig();
  return success(ctx, {
    mailbox: {
      address: cfg.mailbox,
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      configured: mailbox.isImapConfigured()
    },
    nodes: flow.FLOW_NODES,
    statuses: {
      machineCode: ['pending', 'received', 'linked', 'mismatch'],
      payment: ['unpaid', 'submitted', 'confirmed'],
      delivery: ['pending', 'delivered']
    }
  });
};

/* ---------------- 导出（CSV，Excel 可直接打开） ---------------- */

const EXPORT_COLUMNS = [
  ['customerNo', '客户编号'],
  ['customerType', '客户类型'],
  ['customerName', '客户名称'],
  ['contactPerson', '联系人'],
  ['phone', '手机号'],
  ['email', '邮箱'],
  ['region', '地区'],
  ['address', '地址'],
  ['licenseEdition', '购买版本'],
  ['licenseYears', '购买年限'],
  ['orderAmount', '订单金额'],
  ['receiptAccount', '收款账户'],
  ['receiptQrUrl', '收款二维码'],
  ['payerUnit', '付款单位'],
  ['receiptNo', '回单号'],
  ['serialNo', '流水号'],
  ['machineCode', '机器码'],
  ['machineCodeStatus', '机器码状态'],
  ['machineCodeSource', '机器码来源'],
  ['machineCodeAt', '机器码关联时间'],
  ['paymentStatus', '款项状态'],
  ['paymentAt', '款项时间'],
  ['deliveryStatus', '交付状态'],
  ['deliveredAt', '交付时间'],
  ['deliveryNote', '交付说明'],
  ['currentStep', '当前节点'],
  ['remark', '备注'],
  ['createdBy', '创建人'],
  ['createdAt', '创建时间'],
  ['updatedAt', '更新时间']
];

function csvCell(value) {
  if (value === null || value === undefined) {
    return '';
  }
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@]/.test(text)) {
    text = `'${text}`;
  } // 防 CSV 公式注入
  return `"${text.replace(/"/g, '""')}"`;
}

const exportCsv = async ctx => {
  const where = buildWhere({ ...ctx.query, status: ctx.query.status || 'all' });
  const rows = await prisma.softwareCustomerV1.findMany({ where, orderBy: { createdAt: 'desc' }, take: 5000 });
  const header = EXPORT_COLUMNS.map(([, label]) => csvCell(label)).join(',');
  const body = rows
    .map(row => {
      const presented = flow.presentCustomer(row);
      return EXPORT_COLUMNS.map(([key]) => {
        if (key === 'machineCode') {
          return csvCell(presented.machineCodeDisplay || '');
        }
        return csvCell(presented[key]);
      }).join(',');
    })
    .join('\r\n');
  const filename = `software-customers-${new Date().toISOString().slice(0, 10)}.csv`;

  ctx.status = 200;
  ctx.set('Content-Type', 'text/csv; charset=utf-8');
  ctx.set(
    'Content-Disposition',
    `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
  );
  ctx.set('Cache-Control', 'no-store');
  // BOM：确保 Excel 正确识别 UTF-8 中文
  ctx.body = Buffer.from(`\uFEFF${header}\r\n${body}`, 'utf8');

  await audit({
    ctx,
    module: 'software_customers',
    action: 'export',
    targetType: 'software_customer',
    targetId: null,
    detail: { rows: rows.length, filters: { ...ctx.query } }
  });
};

module.exports = {
  READ_ROLES,
  WRITE_ROLES,
  FINANCE_ROLES,
  list,
  detail,
  stats,
  create,
  update,
  remove,
  manualMachineCode,
  machineCodeInbox,
  machineCodeInbound,
  machineCodePoll,
  mailboxes,
  payment,
  deliver,
  reminders,
  flowNodes,
  exportCsv
};
