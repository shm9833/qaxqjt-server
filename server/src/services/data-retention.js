'use strict';

/**
 * src/services/data-retention.js —— 归档与过期清理
 *
 * 口径：
 *   1. 预约 / 订单进入作废态（cancelled / rejected / expired）时立即归档：
 *      写入 archivedAt，并计算 purgeAfter = archivedAt + RETENTION_DAYS
 *   2. 后台默认视图只查 archivedAt = null（取消后立即从默认列表消失）
 *   3. 定时任务扫描 purgeAfter <= now 的记录做物理删除；删除前先写 audit_logs
 *   4. 已支付或有收/退款流水、或存在下游财务/排期依赖的订单，只归档不删除
 *   5. 全部动作幂等：重复扫描不会二次删除，也不会重复写审计
 */
const prisma = require('../utils/prisma');
const runtimeConfig = require('./runtime-config');
const { idByCtx, nowMs } = require('../config');
const { nanoid } = require('nanoid');
const logger = require('../utils/logger');

const APPT_VOID = ['cancelled', 'rejected'];
const ORDER_VOID = ['cancelled', 'expired'];

/** 当前保留天数（毫秒） */
function retentionMs() {
  const days = runtimeConfig.getNum('RETENTION_DAYS');
  return (days === null || days === undefined ? 7 : days) * 24 * 60 * 60 * 1000;
}

function purgeTimeFrom(now) {
  return new Date(now.getTime() + retentionMs());
}

/** 写一条系统审计（不依赖 ctx） */
async function writeSystemAudit({ module, action, targetType, targetId, detail }) {
  const record = {
    id: idByCtx('audit', 12, nanoid),
    accountId: null,
    username: 'system:retention',
    module,
    action,
    targetType,
    targetId: targetId || null,
    actionTs: new Date(),
    ipAddress: null,
    userAgent: 'data-retention-worker',
    detailJson: detail ? JSON.stringify(detail) : null,
    ts: BigInt(nowMs())
  };
  await prisma.auditLog.create({ data: record });
}

/** 预约归档（在调用方事务内执行，避免与状态更新分离） */
async function archiveAppointment(client, id, now = new Date()) {
  const db = client || prisma;
  return db.appointment.updateMany({
    where: { id, archivedAt: null },
    data: { archivedAt: now, purgeAfter: purgeTimeFrom(now), updatedAt: now }
  });
}

/** 订单归档 */
async function archiveOrder(client, id, now = new Date()) {
  const db = client || prisma;
  return db.order.updateMany({
    where: { id, archivedAt: null },
    data: { archivedAt: now, purgeAfter: purgeTimeFrom(now), updatedAt: now }
  });
}

/** 订单是否允许物理删除（有资金流水/下游依赖则拒绝） */
async function orderPurgeBlocker(orderId) {
  const [pay, refund, sched, roster, ledger, invoice, debt] = await Promise.all([
    prisma.finPaymentV1.count({ where: { orderId } }),
    prisma.orderRefund.count({ where: { orderId } }),
    prisma.scheduleV2.count({ where: { orderId } }),
    prisma.orderRosterV1.count({ where: { orderId } }),
    prisma.finLedgerV1.count({ where: { orderId } }),
    prisma.finInvoicesV1.count({ where: { orderId } }),
    prisma.finDebtsV1.count({ where: { orderId } })
  ]);
  if (pay > 0) {
    return 'has_payment_records';
  }
  if (refund > 0) {
    return 'has_refund_records';
  }
  if (sched > 0) {
    return 'has_schedules';
  }
  if (roster > 0) {
    return 'has_roster';
  }
  if (ledger > 0) {
    return 'has_fin_ledger';
  }
  if (invoice > 0) {
    return 'has_invoices';
  }
  if (debt > 0) {
    return 'has_debts';
  }
  return null;
}

/**
 * 扫描并删除到期数据
 * @param {{ now?: Date, dryRun?: boolean }} opts
 */
async function sweep(opts = {}) {
  const now = opts.now || new Date();
  const dryRun = opts.dryRun === true;
  if (!runtimeConfig.getBool('RETENTION_ENABLED')) {
    return { enabled: false, appointmentsDeleted: 0, ordersDeleted: 0, ordersSkipped: 0, dryRun };
  }

  const stat = {
    enabled: true,
    appointmentsDeleted: 0,
    ordersDeleted: 0,
    ordersSkipped: 0,
    dryRun,
    skippedReasons: []
  };

  // ---- 预约 ----
  const appts = await prisma.appointment.findMany({
    where: { status: { in: APPT_VOID }, purgeAfter: { not: null, lte: now } },
    select: {
      id: true,
      appointmentNo: true,
      customerName: true,
      phone: true,
      status: true,
      ticketCount: true,
      scheduleId: true,
      archivedAt: true
    }
  });
  for (const a of appts) {
    const linkedOrders = await prisma.order.count({ where: { appointmentId: a.id } });
    if (linkedOrders > 0) {
      stat.skippedReasons.push({ kind: 'appointment', no: a.appointmentNo, reason: 'has_linked_orders' });
      continue;
    }
    if (dryRun) {
      stat.appointmentsDeleted += 1;
      continue;
    }
    await writeSystemAudit({
      module: 'appointment',
      action: 'RETENTION_PURGE',
      targetType: 'appointment',
      targetId: a.appointmentNo,
      detail: {
        id: a.id,
        appointmentNo: a.appointmentNo,
        customerName: a.customerName,
        phone: a.phone,
        status: a.status,
        ticketCount: a.ticketCount,
        scheduleId: a.scheduleId,
        archivedAt: a.archivedAt,
        purgeAfter: now
      }
    });
    await prisma.$transaction([
      prisma.appointmentPlay.deleteMany({ where: { appointmentId: a.id } }),
      prisma.appointmentAudit.deleteMany({ where: { appointmentId: a.id } }),
      prisma.appointment.delete({ where: { id: a.id } })
    ]);
    stat.appointmentsDeleted += 1;
  }

  // ---- 订单 ----
  const orders = await prisma.order.findMany({
    where: { status: { in: ORDER_VOID }, purgeAfter: { not: null, lte: now } },
    select: {
      id: true,
      orderNo: true,
      status: true,
      totalAmount: true,
      paidAmount: true,
      customerName: true,
      phone: true,
      archivedAt: true
    }
  });
  for (const o of orders) {
    if (Number(o.paidAmount || 0) > 0) {
      stat.ordersSkipped += 1;
      stat.skippedReasons.push({ kind: 'order', no: o.orderNo, reason: 'paid_amount_gt_zero' });
      continue;
    }
    const blocker = await orderPurgeBlocker(o.id);
    if (blocker) {
      stat.ordersSkipped += 1;
      stat.skippedReasons.push({ kind: 'order', no: o.orderNo, reason: blocker });
      continue;
    }
    if (dryRun) {
      stat.ordersDeleted += 1;
      continue;
    }
    await writeSystemAudit({
      module: 'order',
      action: 'RETENTION_PURGE',
      targetType: 'order',
      targetId: o.orderNo,
      detail: {
        id: o.id,
        orderNo: o.orderNo,
        status: o.status,
        totalAmount: String(o.totalAmount),
        paidAmount: String(o.paidAmount),
        customerName: o.customerName,
        phone: o.phone,
        archivedAt: o.archivedAt,
        purgeAfter: now
      }
    });
    await prisma.$transaction([
      prisma.orderItem.deleteMany({ where: { orderId: o.id } }),
      prisma.order.delete({ where: { id: o.id } })
    ]);
    stat.ordersDeleted += 1;
  }

  if (stat.appointmentsDeleted || stat.ordersDeleted) {
    logger.info(stat, '归档清理完成');
  }
  return stat;
}

let timer = null;
let running = false;

async function tick() {
  if (running) {
    return;
  }
  running = true;
  try {
    await sweep();
  } catch (e) {
    logger.error({ err: e.message }, '归档清理任务异常');
  } finally {
    running = false;
    const minutes = runtimeConfig.getNum('RETENTION_SCAN_INTERVAL_MIN');
    const ms = Math.max(1, minutes === null || minutes === undefined ? 60 : minutes) * 60 * 1000;
    timer = setTimeout(tick, ms);
    if (timer.unref) {
      timer.unref();
    }
  }
}

function startWorker() {
  if (timer) {
    return;
  }
  const minutes = runtimeConfig.getNum('RETENTION_SCAN_INTERVAL_MIN');
  const ms = Math.max(1, minutes === null || minutes === undefined ? 60 : minutes) * 60 * 1000;
  timer = setTimeout(tick, ms);
  if (timer.unref) {
    timer.unref();
  }
  logger.info({ intervalMin: ms / 60000 }, '归档清理任务已启动');
}

function stopWorker() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

module.exports = { retentionMs, archiveAppointment, archiveOrder, sweep, startWorker, stopWorker, orderPurgeBlocker };
