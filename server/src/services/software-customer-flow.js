'use strict';

/**
 * src/services/software-customer-flow.js —— 软件购买客户业务流程、提醒机制与邮件入库
 *
 * 流程节点（与《软件购买客户管理模块-操作流程与提醒机制》文档一一对应）：
 *   客户录入 → 机器码接收 → 机器码关联 → 回单登记 → 款项确认 → 交付完成
 *
 * 提醒机制：每次状态变更写入 software_customer_flow_logs_v1（流程日志），
 * 并根据客户当前状态实时推导「下一步该做什么」，供 /software-customers/reminders 汇总展示。
 */

const { env } = require('../config');
const prisma = require('../utils/prisma');
const logger = require('../utils/logger');
const {
  parseMail,
  fetchUnreadMessages,
  formatMachineCode,
  configuredAccounts,
  mailboxAccounts
} = require('./software-mailbox');

const MAILBOX = env.SOFTWARE_MAILBOX || 'qaxqjt@163.com';

const FLOW_NODES = [
  {
    node: 'customer_created',
    title: '客户录入',
    desc: '录入软件购买客户信息、收款账户、收款二维码、付款单位、回单号、流水号',
    next: '等待客户向机器码接收邮箱发送机器码'
  },
  {
    node: 'machine_code_received',
    title: '机器码接收',
    desc: `系统自动从 ${MAILBOX} 收取邮件并解析 32 位机器码`,
    next: '核对机器码归属并关联客户'
  },
  {
    node: 'machine_code_linked',
    title: '机器码关联',
    desc: '机器码已绑定到对应客户档案',
    next: '等待客户付款，登记回单号与流水号'
  },
  {
    node: 'payment_submitted',
    title: '回单登记',
    desc: '已登记回单号/流水号/付款单位，等待财务核账',
    next: '财务核账并确认款项到账'
  },
  {
    node: 'payment_confirmed',
    title: '款项确认',
    desc: '财务核账通过，款项到账',
    next: '生成注册码并完成软件交付'
  },
  {
    node: 'delivered',
    title: '交付完成',
    desc: '注册码/安装包已交付客户，流程结束',
    next: '进入售后维护，按需续费'
  }
];

const FLOW_NODE_MAP = FLOW_NODES.reduce((acc, item) => {
  acc[item.node] = item;
  return acc;
}, {});

const LEVEL = { INFO: 'info', WARN: 'warning', DANGER: 'danger', SUCCESS: 'success' };

function now() {
  return new Date();
}

function tsOf(date) {
  return BigInt((date instanceof Date ? date : now()).getTime());
}

function daysBetween(from) {
  if (!from) {
    return 0;
  }
  const start = new Date(from).getTime();
  if (!Number.isFinite(start)) {
    return 0;
  }
  return Math.floor((Date.now() - start) / 86400000);
}

/** 生成软件客户编号：SW-YYYYMM-0001（按月递增） */
async function nextCustomerNo(client) {
  const db = client || prisma;
  const d = now();
  const prefix = `SW-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}-`;
  const last = await db.softwareCustomerV1.findFirst({
    where: { customerNo: { startsWith: prefix } },
    orderBy: { customerNo: 'desc' },
    select: { customerNo: true }
  });
  const seq = last ? Number(String(last.customerNo).slice(-4)) + 1 : 1;
  return `${prefix}${String(Number.isFinite(seq) ? seq : 1).padStart(4, '0')}`;
}

/** 写流程日志（失败不影响主流程） */
async function writeFlowLog(entry, client) {
  const db = client || prisma;
  const at = entry.createdAt || now();
  try {
    return await db.softwareCustomerFlowLogV1.create({
      data: {
        id: entry.id || `swfl_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        customerId: entry.customerId || null,
        customerNo: entry.customerNo || null,
        node: entry.node,
        status: entry.status || 'done',
        message: entry.message || null,
        operator: entry.operator || null,
        detailJson: entry.detail ? JSON.stringify(entry.detail) : null,
        createdAt: at,
        ts: tsOf(at)
      }
    });
  } catch (err) {
    logger.warn({ err: err.message, node: entry.node, customerId: entry.customerId }, '写软件客户流程日志失败');
    return null;
  }
}

/**
 * 根据客户当前状态推导「下一步提醒」
 * @returns {{code:string,node:string,level:string,title:string,message:string,action:string,ageDays:number}|null}
 */
function reminderOf(customer) {
  if (!customer || customer.status === 'archived' || customer.status === 'deleted') {
    return null;
  }

  const base = { ageDays: daysBetween(customer.createdAt || customer.updatedAt) };

  if (customer.deliveryStatus === 'delivered') {
    return {
      ...base,
      code: 'flow_done',
      node: 'delivered',
      level: LEVEL.SUCCESS,
      title: '交付完成',
      message: '该客户已完成机器码关联、款项确认与交付，进入售后维护阶段。',
      action: '归档并关注续费时间'
    };
  }

  if (!customer.machineCode) {
    const age = base.ageDays;
    return {
      ...base,
      code: 'wait_machine_code',
      node: 'machine_code_received',
      level: age >= 2 ? LEVEL.WARN : LEVEL.INFO,
      title: age >= 2 ? '机器码超时未收到' : '等待机器码',
      message:
        age >= 2
          ? `客户录入已 ${age} 天仍未收到机器码邮件，请提醒客户向 ${MAILBOX} 发送机器码。`
          : `请通知客户将机器码发送至 ${MAILBOX}，系统将自动解析并关联。`,
      action: '联系客户发送机器码'
    };
  }

  if (customer.machineCodeStatus === 'received') {
    return {
      ...base,
      code: 'machine_code_pending_link',
      node: 'machine_code_received',
      level: LEVEL.WARN,
      title: '机器码待确认归属',
      message: '已收到机器码邮件，但未能自动匹配到客户，请人工确认并关联。',
      action: '在机器码收件箱中手工关联'
    };
  }

  if (customer.machineCodeStatus === 'mismatch') {
    return {
      ...base,
      code: 'machine_code_mismatch',
      node: 'machine_code_received',
      level: LEVEL.DANGER,
      title: '机器码不匹配',
      message: '收到的机器码与客户档案中已绑定的机器码不一致，请核实后重新关联。',
      action: '核实客户机器码后重新关联'
    };
  }

  if (customer.paymentStatus === 'unpaid') {
    return {
      ...base,
      code: 'wait_payment',
      node: 'machine_code_linked',
      level: LEVEL.WARN,
      title: '待付款与回单登记',
      message: '机器码已关联，等待客户付款；收到回单后请登记回单号与流水号。',
      action: '核对回单号/流水号并登记收款'
    };
  }

  if (customer.paymentStatus === 'submitted') {
    return {
      ...base,
      code: 'wait_payment_confirm',
      node: 'payment_submitted',
      level: LEVEL.INFO,
      title: '待财务核账',
      message: '回单信息已登记，等待财务确认款项到账。',
      action: '财务核账并确认款项'
    };
  }

  if (customer.paymentStatus === 'confirmed') {
    return {
      ...base,
      code: 'wait_delivery',
      node: 'payment_confirmed',
      level: LEVEL.WARN,
      title: '待交付',
      message: '款项已确认，请生成注册码并交付客户。',
      action: '生成注册码并登记交付'
    };
  }

  return null;
}

/** 金额转字符串（Prisma Decimal / number / string） */
function amountText(value) {
  if (value === null || value === undefined) {
    return null;
  }
  return value.toString();
}

/** 客户对外输出（补充提醒、机器码展示格式） */
function presentCustomer(customer) {
  if (!customer) {
    return null;
  }
  return {
    ...customer,
    orderAmount: amountText(customer.orderAmount),
    machineCodeDisplay: customer.machineCode ? formatMachineCode(customer.machineCode) : null,
    reminder: reminderOf(customer)
  };
}

/* ---------------- 机器码邮件入库与客户关联 ---------------- */

function maskMail(text) {
  return String(text || '').slice(0, 2000);
}

/**
 * 在客户库中匹配机器码归属
 * 规则优先级：客户编号 > 发件邮箱 > 邮件正文手机号 > 邮件正文客户名称（唯一命中）
 */
async function matchCustomer(mail, client) {
  const db = client || prisma;

  if (mail.customerNo) {
    const byNo = await db.softwareCustomerV1.findFirst({
      where: { customerNo: mail.customerNo, status: 'active' }
    });
    if (byNo) {
      return { customer: byNo, rule: 'customer_no' };
    }
  }

  if (mail.fromAddress) {
    const byMail = await db.softwareCustomerV1.findFirst({
      where: { email: mail.fromAddress, status: 'active' }
    });
    if (byMail) {
      return { customer: byMail, rule: 'email' };
    }
  }

  const phones = String(mail.bodyText || '').match(/1[3-9]\d{9}/g) || [];
  for (const phone of [...new Set(phones)]) {
    const byPhone = await db.softwareCustomerV1.findFirst({ where: { phone, status: 'active' } });
    if (byPhone) {
      return { customer: byPhone, rule: 'phone' };
    }
  }

  const text = `${mail.subject || ''}\n${mail.bodyText || ''}`;
  const named = await db.softwareCustomerV1.findMany({ where: { status: 'active' }, take: 200 });
  const hits = named.filter(c => c.customerName && text.includes(c.customerName));
  if (hits.length === 1) {
    return { customer: hits[0], rule: 'customer_name' };
  }

  return { customer: null, rule: null };
}

/**
 * 处理一封机器码邮件：入库（按 messageId 幂等）→ 解析 → 关联客户 → 写流程日志
 * @param {{raw?:Buffer|string, parsed?:object, source?:string, operator?:string}} input
 */
async function ingestMail(input, client) {
  const db = client || prisma;
  const source = input.source || 'webhook';
  const operator = input.operator || null;
  // 多邮箱场景：记录这封邮件实际到达的收件邮箱（Webhook 手工推送时回退为主邮箱）
  const mailboxAddr = input.mailbox || MAILBOX;
  let mail;
  try {
    mail = input.parsed || parseMail(input.raw);
  } catch (err) {
    return { ok: false, status: 'failed', error: `MAIL_PARSE_FAILED: ${err.message}` };
  }

  if (!mail.messageId) {
    return { ok: false, status: 'failed', error: 'MISSING_MESSAGE_ID' };
  }

  const exists = await db.softwareMailMessageV1.findUnique({ where: { messageId: mail.messageId } });
  if (exists) {
    return {
      ok: true,
      duplicate: true,
      status: exists.parseStatus,
      mailId: exists.id,
      messageId: mail.messageId,
      machineCode: exists.parsedCode,
      customerId: exists.linkedCustomerId
    };
  }

  const receivedAt = mail.receivedAt || now();
  const mailRow = await db.softwareMailMessageV1.create({
    data: {
      id: `swmm_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      mailbox: mailboxAddr,
      messageId: mail.messageId,
      fromAddress: mail.fromAddress || null,
      toAddress: mail.toAddress || mailboxAddr,
      subject: mail.subject || null,
      bodyText: maskMail(mail.bodyText),
      receivedAt,
      parsedCode: mail.machineCode || null,
      parsedCustomerNo: mail.customerNo || null,
      parseStatus: mail.machineCode ? 'parsed' : 'failed',
      parseError: mail.machineCode ? null : 'NO_MACHINE_CODE',
      source,
      processedAt: now(),
      ts: tsOf(receivedAt)
    }
  });

  if (!mail.machineCode) {
    return { ok: false, status: 'failed', mailId: mailRow.id, messageId: mail.messageId, error: 'NO_MACHINE_CODE' };
  }

  const { customer, rule } = await matchCustomer(mail, db);

  const existingCode = await db.softwareMachineCodeV1.findFirst({
    where: { machineCode: mail.machineCode }
  });

  if (!customer) {
    if (!existingCode) {
      await db.softwareMachineCodeV1.create({
        data: {
          id: `swmc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
          machineCode: mail.machineCode,
          source,
          mailMessageId: mail.messageId,
          fromAddress: mail.fromAddress || null,
          subject: mail.subject || null,
          rawExcerpt: maskMail(mail.bodyText),
          matchStatus: 'unmatched',
          ts: tsOf(now())
        }
      });
    }
    await db.softwareMailMessageV1.update({
      where: { id: mailRow.id },
      data: { parseStatus: 'unmatched', linkedCustomerId: null }
    });
    return {
      ok: true,
      status: 'unmatched',
      mailId: mailRow.id,
      messageId: mail.messageId,
      machineCode: mail.machineCode,
      customerId: null
    };
  }

  // 机器码已属于其他客户，或与该客户既有机器码冲突 → 标记不匹配，等待人工核实
  const conflict = existingCode && existingCode.customerId && existingCode.customerId !== customer.id;
  const mismatched = customer.machineCode && customer.machineCode !== mail.machineCode;

  if (conflict || mismatched) {
    if (!existingCode) {
      await db.softwareMachineCodeV1.create({
        data: {
          id: `swmc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
          customerId: customer.id,
          customerNo: customer.customerNo,
          machineCode: mail.machineCode,
          source,
          mailMessageId: mail.messageId,
          fromAddress: mail.fromAddress || null,
          subject: mail.subject || null,
          rawExcerpt: maskMail(mail.bodyText),
          matchStatus: 'mismatch',
          ts: tsOf(now())
        }
      });
    }
    await db.softwareCustomerV1.update({
      where: { id: customer.id },
      data: { machineCodeStatus: 'mismatch', updatedAt: now() }
    });
    await db.softwareMailMessageV1.update({
      where: { id: mailRow.id },
      data: { parseStatus: 'mismatch', linkedCustomerId: customer.id }
    });
    await writeFlowLog(
      {
        customerId: customer.id,
        customerNo: customer.customerNo,
        node: 'machine_code_received',
        status: 'warn',
        message: '收到的机器码与客户档案不一致，需人工核实',
        operator,
        detail: { machineCode: mail.machineCode, rule, messageId: mail.messageId }
      },
      db
    );
    return {
      ok: true,
      status: 'mismatch',
      mailId: mailRow.id,
      messageId: mail.messageId,
      machineCode: mail.machineCode,
      customerId: customer.id,
      customerName: customer.customerName
    };
  }

  const linkedAt = now();
  await db.softwareCustomerV1.update({
    where: { id: customer.id },
    data: {
      machineCode: mail.machineCode,
      machineCodeStatus: 'linked',
      machineCodeSource: source,
      machineCodeAt: linkedAt,
      currentStep: customer.paymentStatus === 'unpaid' ? 'machine_code_linked' : customer.currentStep,
      updatedAt: linkedAt
    }
  });

  if (existingCode) {
    await db.softwareMachineCodeV1.update({
      where: { id: existingCode.id },
      data: {
        customerId: customer.id,
        customerNo: customer.customerNo,
        matchStatus: 'matched',
        linkedAt
      }
    });
  } else {
    await db.softwareMachineCodeV1.create({
      data: {
        id: `swmc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        customerId: customer.id,
        customerNo: customer.customerNo,
        machineCode: mail.machineCode,
        source,
        mailMessageId: mail.messageId,
        fromAddress: mail.fromAddress || null,
        subject: mail.subject || null,
        rawExcerpt: maskMail(mail.bodyText),
        matchStatus: 'matched',
        linkedAt,
        ts: tsOf(linkedAt)
      }
    });
  }

  await db.softwareMailMessageV1.update({
    where: { id: mailRow.id },
    data: { parseStatus: 'linked', linkedCustomerId: customer.id }
  });

  await writeFlowLog(
    {
      customerId: customer.id,
      customerNo: customer.customerNo,
      node: 'machine_code_linked',
      status: 'done',
      message: `机器码已自动关联（匹配规则：${rule}）`,
      operator: operator || 'system',
      detail: {
        machineCode: formatMachineCode(mail.machineCode),
        rule,
        messageId: mail.messageId,
        from: mail.fromAddress
      }
    },
    db
  );

  return {
    ok: true,
    status: 'linked',
    mailId: mailRow.id,
    messageId: mail.messageId,
    machineCode: mail.machineCode,
    customerId: customer.id,
    customerNo: customer.customerNo,
    customerName: customer.customerName,
    rule
  };
}

/** 拉取单个邮箱一次并入库 */
async function pollMailboxOnce({ limit = 20, operator = 'system', account = null } = {}, client) {
  const target = account || mailboxAccounts()[0];
  const messages = await fetchUnreadMessages({ limit, account: target });
  const results = [];
  for (const item of messages) {
    results.push(
      await ingestMail({ raw: item.raw, source: 'imap', operator, mailbox: item.mailbox || target.mailbox }, client)
    );
  }
  return {
    account: target.id,
    mailbox: target.mailbox,
    fetched: messages.length,
    linked: results.filter(r => r.status === 'linked').length,
    unmatched: results.filter(r => r.status === 'unmatched').length,
    failed: results.filter(r => r.status === 'failed').length,
    results
  };
}

/**
 * 轮询全部已配置邮箱（逐个串行，单个邮箱失败不影响其它邮箱）
 * @returns {Promise<{accounts:object[], total:{accounts:number,fetched:number,linked:number,unmatched:number,failed:number,failedAccounts:number}}>}
 */
async function pollAllMailboxes({ limit = 20, operator = 'system' } = {}, client) {
  const accounts = configuredAccounts();
  const runs = [];
  for (const account of accounts) {
    try {
      const result = await pollMailboxOnce({ limit, operator, account }, client);
      runs.push({ ok: true, ...result });
    } catch (err) {
      logger.warn({ account: account.id, mailbox: account.mailbox, err: err.message }, '单邮箱轮询失败');
      runs.push({ ok: false, account: account.id, mailbox: account.mailbox, error: err.message, fetched: 0 });
    }
  }
  const sum = key => runs.reduce((n, r) => n + (Number(r[key]) || 0), 0);
  return {
    accounts: runs,
    total: {
      accounts: accounts.length,
      fetched: sum('fetched'),
      linked: sum('linked'),
      unmatched: sum('unmatched'),
      failed: sum('failed'),
      failedAccounts: runs.filter(r => !r.ok).length
    }
  };
}

let pollTimer = null;
let pollRunning = false;

/** 启动后台轮询（仅 SOFTWARE_MAIL_POLL_ENABLED=true 时生效，覆盖全部已配置邮箱） */
function startMailPoller() {
  if (!env.SOFTWARE_MAIL_POLL_ENABLED) {
    return null;
  }
  if (pollTimer) {
    return pollTimer;
  }
  const interval = Number(env.SOFTWARE_MAIL_POLL_INTERVAL_MS) || 300000;
  const run = async () => {
    if (pollRunning) {
      return;
    } // 上一轮未结束则跳过，避免多邮箱串行时堆叠
    pollRunning = true;
    try {
      const result = await pollAllMailboxes({ limit: 20 });
      if (result.total.fetched) {
        logger.info(result.total, '软件客户机器码邮件轮询完成');
      }
      if (result.total.failedAccounts) {
        logger.warn({ accounts: result.accounts.filter(a => !a.ok) }, '部分邮箱轮询失败');
      }
    } catch (err) {
      logger.warn({ err: err.message }, '软件客户机器码邮件轮询失败');
    } finally {
      pollRunning = false;
    }
  };
  pollTimer = setInterval(run, interval);
  if (typeof pollTimer.unref === 'function') {
    pollTimer.unref();
  }
  run();
  logger.info({ accounts: configuredAccounts().map(a => a.mailbox), interval }, '软件客户机器码邮件轮询已启动');
  return pollTimer;
}

module.exports = {
  MAILBOX,
  FLOW_NODES,
  FLOW_NODE_MAP,
  LEVEL,
  nextCustomerNo,
  writeFlowLog,
  reminderOf,
  presentCustomer,
  matchCustomer,
  ingestMail,
  pollMailboxOnce,
  pollAllMailboxes,
  startMailPoller
};
