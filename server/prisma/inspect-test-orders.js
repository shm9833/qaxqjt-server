'use strict';

/**
 * 只读核对：ORD2612030039FTHJ / ORD26120300363RWD
 * 仅执行 findMany / count，不包含任何写操作。
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const ORDER_NOS = ['ORD2612030039FTHJ', 'ORD26120300363RWD'];
const mask = v => (v ? String(v).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '-');

(async () => {
  console.log('DB_URL=' + (process.env.DATABASE_URL || ''));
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

  console.log('MATCHED_ORDERS=' + orders.length);
  const blockers = [];

  for (const o of orders) {
    const a = o.appointment;
    const others = await prisma.order.count({
      where: { customerId: o.customerId, id: { not: o.id } }
    });
    const otherAppts = await prisma.appointment.count({
      where: { customerId: o.customerId, id: { not: a ? a.id : '__none__' } }
    });
    const roster = await prisma.orderRosterV1.count({ where: { orderId: o.id } });
    const ticketUsers = o.phone ? await prisma.ticketWxUserV1.findMany({ where: { phone: o.phone } }) : [];
    const ticketOrders = o.phone ? await prisma.ticketOrderV1.count({ where: { phone: o.phone } }) : 0;
    const messages = await prisma.message.findMany({
      where: {
        OR: [
          { bizId: o.id },
          { bizId: a ? a.id : '__none__' },
          { userType: 'customer', userId: o.customerId },
          { userType: 'customer', userId: o.phone || '__none__' }
        ]
      }
    });
    const audits = await prisma.auditLog.findMany({
      where: {
        OR: [
          { targetId: o.id },
          { targetId: o.orderNo },
          { targetId: o.customerId },
          { targetId: a ? a.id : '__none__' },
          { targetId: a ? a.appointmentNo : '__none__' },
          { detailJson: { contains: o.orderNo } }
        ]
      }
    });

    console.log('\n=== ' + o.orderNo + ' ===');
    console.log(
      JSON.stringify(
        {
          id: o.id,
          status: o.status,
          customerName: o.customerName,
          phone: mask(o.phone),
          customerId: o.customerId,
          createdAt: o.createdAt,
          items: o.items.length,
          payments: o.payments.length,
          refunds: o.refunds.length,
          roster,
          schedules: o.schedules.map(s => ({
            id: s.id,
            status: s.status,
            castSheets: s.castSheet.length,
            venues: s.venues.length
          })),
          appointment: a
            ? {
                id: a.id,
                appointmentNo: a.appointmentNo,
                status: a.status,
                scheduleId: a.scheduleId,
                ticketCount: a.ticketCount,
                plays: a.plays.length,
                callbacks: a.callbacks.length,
                audits: a.appointmentAudits.length
              }
            : null,
          customerOtherOrders: others,
          customerOtherAppointments: otherAppts,
          customerContacts: o.customer.customerContacts.length,
          customerTags: o.customer.customerTags.length,
          messages: messages.length,
          auditLogs: audits.length,
          ticketUsers: ticketUsers.length,
          ticketOrders
        },
        null,
        2
      )
    );

    if (o.payments.length) blockers.push(o.orderNo + ': 存在收款流水');
    if (o.refunds.length) blockers.push(o.orderNo + ': 存在退款流水');
    if (o.schedules.some(s => s.castSheet.length > 0)) blockers.push(o.orderNo + ': 档期存在演员表');
    if (o.schedules.some(s => s.status === 'completed')) blockers.push(o.orderNo + ': 档期已完成');
    if (ticketOrders > 0) blockers.push(o.orderNo + ': 同手机号存在票务订单，不可删票务用户');
  }

  console.log('\nBLOCKERS=' + JSON.stringify(blockers));
  console.log(
    'CONCLUSION=' + (orders.length === 2 && blockers.length === 0 ? '可进入备份与删除评审' : '存在缺失或阻断项，停止')
  );
  console.log('完成（只读核对）');
})()
  .catch(e => {
    console.error('INSPECT_FAILED', e && e.message ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
