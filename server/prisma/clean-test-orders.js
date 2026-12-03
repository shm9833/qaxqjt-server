'use strict';

/**
 * 测试订单彻底清理（默认 dry-run，--execute 才落库）
 *
 * 目标订单：ORD2612030039FTHJ、ORD26120300363RWD
 *
 * 安全策略：
 *   1. 仅处理订单号精确匹配的记录；
 *   2. 存在收款/退款流水、档期演员表等资金或演出关联时，拒绝执行并输出明细；
 *   3. 客户仅在“无其他订单、无其他预约”时删除，否则保留并告警；
 *   4. 执行前用 SQLite VACUUM INTO 生成一致性备份；
 *   5. 全部删除在同一事务内完成；
 *   6. 执行后逐表校验并在 server/logs 写入审计 JSON。
 *
 * 用法（C:\qaxqjt-server 下）：
 *   C:\nodejs24\node.exe C:\qaxqjt-server\prisma\clean-test-orders.js --dry-run
 *   C:\nodejs24\node.exe C:\qaxqjt-server\prisma\clean-test-orders.js --execute
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const ORDER_NOS = ['ORD2612030039FTHJ', 'ORD26120300363RWD'];
const EXECUTE = process.argv.includes('--execute');
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const REL = ['cancelled', 'canceled', 'rejected'];

function log(...args) {
  console.log(...args);
}

async function counts() {
  const models = {
    orders: 'order',
    orderItems: 'orderItem',
    payments: 'finPaymentV1',
    refunds: 'orderRefund',
    schedules: 'scheduleV2',
    scheduleVenues: 'scheduleVenue',
    castSheets: 'castSheetsV1',
    rosters: 'orderRosterV1',
    appointments: 'appointment',
    appointmentPlays: 'appointmentPlay',
    appointmentAudits: 'appointmentAudit',
    appointmentCallbacks: 'appointmentCallback',
    customers: 'customersV1',
    customerContacts: 'customerContact',
    customerTags: 'customerTag',
    messages: 'message',
    deliveries: 'messageDelivery',
    auditLogs: 'auditLog',
    ticketUsers: 'ticketWxUserV1',
    ticketOrders: 'ticketOrderV1'
  };
  const out = {};
  for (const [key, model] of Object.entries(models)) {
    try {
      out[key] = await prisma[model].count();
    } catch (e) {
      out[key] = -1;
    }
  }
  return out;
}

async function main() {
  log('=== 测试订单清理 ' + (EXECUTE ? '[EXECUTE]' : '[DRY-RUN]') + ' ===');
  log('订单号：' + ORDER_NOS.join(', '));

  const orders = await prisma.order.findMany({
    where: { orderNo: { in: ORDER_NOS } },
    include: {
      items: true,
      payments: true,
      refunds: true,
      schedules: { include: { venues: true, castSheet: true } },
      customer: { include: { customerContacts: true, customerTags: true } },
      appointment: { include: { plays: true, appointmentAudits: true, callbacks: true } }
    }
  });

  if (!orders.length) {
    log('未找到目标订单，无需清理。完成（无需清理）');
    return;
  }

  const orderIds = orders.map(o => o.id);
  const apptIds = orders.map(o => o.appointment && o.appointment.id).filter(Boolean);
  const plan = [];

  for (const order of orders) {
    const appointment = order.appointment || null;
    const customer = order.customer;
    const others = await prisma.order.count({
      where: { customerId: order.customerId, id: { notIn: orderIds } }
    });
    const otherAppts = await prisma.appointment.count({
      where: { customerId: order.customerId, id: { notIn: apptIds } }
    });
    const roster = await prisma.orderRosterV1.findMany({ where: { orderId: order.id } });
    const messages = await prisma.message.findMany({
      where: {
        OR: [
          { bizId: order.id },
          { bizId: appointment ? appointment.id : '__none__' },
          { userType: 'customer', userId: order.customerId },
          { userType: 'customer', userId: order.phone || '__none__' }
        ]
      }
    });
    const deliveries = messages.length
      ? await prisma.messageDelivery.findMany({ where: { messageId: { in: messages.map(m => m.id) } } })
      : [];
    const audits = await prisma.auditLog.findMany({
      where: {
        OR: [
          { targetId: order.id },
          { targetId: order.orderNo },
          { targetId: order.customerId },
          { targetId: appointment ? appointment.id : '__none__' },
          { targetId: appointment ? appointment.appointmentNo : '__none__' },
          { detailJson: { contains: order.orderNo } }
        ]
      }
    });

    const blockers = [];
    if (order.payments.length) blockers.push('存在收款流水 ' + order.payments.length + ' 条');
    if (order.refunds.length) blockers.push('存在退款流水 ' + order.refunds.length + ' 条');
    if (order.schedules.some(s => s.castSheet.length > 0)) blockers.push('档期存在演员表');
    if (order.schedules.some(s => s.status === 'completed')) blockers.push('档期已完成');

    plan.push({
      order,
      appointment,
      customer,
      roster,
      messages,
      deliveries,
      audits,
      deleteCustomer: others === 0 && otherAppts === 0,
      others,
      otherAppts,
      blockers
    });
  }

  log('\n--- 清理计划 ---');
  for (const p of plan) {
    const o = p.order;
    log(
      '- ' +
        o.orderNo +
        ' | ' +
        o.customerName +
        ' | ' +
        (o.phone || '-') +
        ' | 状态 ' +
        o.status +
        ' | 客户 ' +
        o.customerId +
        ' | 预约 ' +
        (p.appointment ? p.appointment.appointmentNo + ' / ' + p.appointment.status : '无')
    );
    log(
      '    删除：订单项 ' +
        o.items.length +
        '，收款 ' +
        o.payments.length +
        '，退款 ' +
        o.refunds.length +
        '，档期 ' +
        o.schedules.length +
        '，花名册 ' +
        p.roster.length +
        '，预约回访 ' +
        (p.appointment ? p.appointment.callbacks.length : 0) +
        '，预约剧目 ' +
        (p.appointment ? p.appointment.plays.length : 0) +
        '，预约审计 ' +
        (p.appointment ? p.appointment.appointmentAudits.length : 0) +
        '，消息 ' +
        p.messages.length +
        '，消息投递 ' +
        p.deliveries.length +
        '，应用审计 ' +
        p.audits.length
    );
    log(
      '    客户：其他订单 ' +
        p.others +
        '，其他预约 ' +
        p.otherAppts +
        ' => ' +
        (p.deleteCustomer ? '删除客户及其联系人/标签' : '保留客户（存在其他业务数据）')
    );
    if (p.blockers.length) log('   阻断项：' + p.blockers.join('；'));
  }

  if (!EXECUTE) {
    log('\n[DRY-RUN] 未修改任何数据；确认无误后加 --execute。完成（DRY-RUN）');
    return;
  }

  const blocked = plan.filter(p => p.blockers.length);
  if (blocked.length) {
    log('\n[ABORT] 存在阻断项，未执行删除：');
    blocked.forEach(p => log('  ' + p.order.orderNo + ' => ' + p.blockers.join('；')));
    log('完成（已阻断）');
    process.exitCode = 1;
    return;
  }

  // 一致性备份
  const backupDir = path.join(__dirname, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, 'dev.db.bak-clean-' + STAMP);
  await prisma.$executeRawUnsafe(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
  log('\n备份完成：' + backupPath);

  const before = await counts();

  await prisma.$transaction(async tx => {
    for (const p of plan) {
      const o = p.order;
      const a = p.appointment;

      if (p.messages.length) {
        await tx.messageDelivery.deleteMany({ where: { messageId: { in: p.messages.map(m => m.id) } } });
        await tx.message.deleteMany({ where: { id: { in: p.messages.map(m => m.id) } } });
      }
      if (p.audits.length) {
        await tx.auditLog.deleteMany({ where: { id: { in: p.audits.map(x => x.id) } } });
      }

      for (const s of o.schedules) {
        await tx.scheduleVenue.deleteMany({ where: { scheduleId: s.id } });
        await tx.scheduleV2.delete({ where: { id: s.id } });
      }

      if (p.roster.length) {
        await tx.orderRosterV1.deleteMany({ where: { orderId: o.id } });
      }
      await tx.orderItem.deleteMany({ where: { orderId: o.id } });
      await tx.finPaymentV1.deleteMany({ where: { orderId: o.id } });
      await tx.orderRefund.deleteMany({ where: { orderId: o.id } });
      await tx.order.delete({ where: { id: o.id } });

      if (a) {
        if (a.scheduleId && !REL.includes(a.status)) {
          await tx.scheduleV2.updateMany({
            where: { id: a.scheduleId, ticketBooked: { gte: a.ticketCount || 1 } },
            data: { ticketBooked: { decrement: a.ticketCount || 1 } }
          });
        }
        await tx.appointmentCallback.deleteMany({ where: { appointmentId: a.id } });
        await tx.appointmentPlay.deleteMany({ where: { appointmentId: a.id } });
        await tx.appointmentAudit.deleteMany({ where: { appointmentId: a.id } });
        await tx.appointment.delete({ where: { id: a.id } });
      }

      if (p.deleteCustomer) {
        await tx.customerContact.deleteMany({ where: { customerId: o.customerId } });
        await tx.customerTag.deleteMany({ where: { customerId: o.customerId } });
        await tx.customersV1.delete({ where: { id: o.customerId } });
      }
    }
  });

  const after = await counts();

  const checks = [];
  for (const no of ORDER_NOS) {
    const n = await prisma.order.count({ where: { orderNo: no } });
    checks.push({ name: 'order:' + no, before: 1, after: n, ok: n === 0 });
  }
  for (const p of plan) {
    const id = p.order.id;
    const n = await prisma.order.count({ where: { id } });
    checks.push({ name: 'order-id:' + id, before: 1, after: n, ok: n === 0 });
    if (p.deleteCustomer) {
      const c = await prisma.customersV1.count({ where: { id: p.order.customerId } });
      checks.push({ name: 'customer:' + p.order.customerId, before: 1, after: c, ok: c === 0 });
    }
  }

  const deltas = {};
  for (const key of Object.keys(before)) {
    if (before[key] >= 0 && after[key] >= 0) deltas[key] = before[key] - after[key];
  }

  const audit = {
    operatedAt: new Date().toISOString(),
    operator: process.env.USERNAME || 'server',
    orderNos: ORDER_NOS,
    backupPath,
    found: orders.length,
    deleted: plan.map(p => ({
      orderNo: p.order.orderNo,
      orderId: p.order.id,
      customerId: p.order.customerId,
      customerDeleted: p.deleteCustomer,
      appointmentId: p.appointment ? p.appointment.id : null,
      counts: {
        items: p.order.items.length,
        payments: p.order.payments.length,
        refunds: p.order.refunds.length,
        schedules: p.order.schedules.length,
        roster: p.roster.length,
        messages: p.messages.length,
        deliveries: p.deliveries.length,
        audits: p.audits.length
      }
    })),
    checks,
    deltas,
    success: checks.every(c => c.ok)
  };

  const logDir = path.join(__dirname, '..', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const auditPath = path.join(logDir, 'data-cleanup-' + STAMP + '.json');
  fs.writeFileSync(auditPath, JSON.stringify(audit, null, 2), 'utf8');

  log('\n--- 校验 ---');
  checks.forEach(c => log((c.ok ? '[OK] ' : '[FAIL] ') + c.name + ' => ' + c.after));
  log('数据变化：' + JSON.stringify(deltas));
  log('审计记录：' + auditPath);
  log(audit.success ? '完成（EXECUTE，校验通过）' : '完成（EXECUTE，存在校验失败）');
  if (!audit.success) process.exitCode = 1;
}

main()
  .catch(err => {
    console.error('清理失败：', err && err.message ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
