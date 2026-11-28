'use strict';

/**
 * prisma/seed-demo-clean.js —— 清理 prisma/seed-demo.js 写入的演示数据
 * 只删除 id 以 demo_ 开头 / 关联 demo 记录的行，幂等可重复执行。
 */

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
const like = { startsWith: 'demo_' };

function assertSafeEnv() {
  const url = process.env.DATABASE_URL || '';
  const isProdDb = /prod\.db/i.test(url);
  if ((process.env.NODE_ENV === 'production' || isProdDb) && process.env.SEED_DEMO_FORCE !== '1') {
    console.error('[seed-demo:clean] 已拒绝执行：当前为生产环境或 DATABASE_URL 指向 prod.db。');
    process.exit(1);
  }
}

async function clean() {
  const sessionIds = (await prisma.ticketSessionV1.findMany({ where: { id: like }, select: { id: true } })).map(r => r.id);
  const eventIds = (await prisma.ticketEventV1.findMany({ where: { id: like }, select: { id: true } })).map(r => r.id);
  const scheduleIds = (await prisma.scheduleV2.findMany({ where: { id: like }, select: { id: true } })).map(r => r.id);
  const orderIds = (await prisma.order.findMany({ where: { id: like }, select: { id: true } })).map(r => r.id);
  const appointmentIds = (await prisma.appointment.findMany({ where: { id: like }, select: { id: true } })).map(r => r.id);

  const result = {};
  const run = async (name, fn) => {
    const r = await fn();
    result[name] = r.count;
  };

  // 票务（先子后父）
  if (sessionIds.length) {
    await run('ticketSeat', () => prisma.ticketSeatV1.deleteMany({ where: { sessionId: { in: sessionIds } } }));
    await run('ticketType', () => prisma.ticketTypeV1.deleteMany({ where: { sessionId: { in: sessionIds } } }));
    await run('ticketSession', () => prisma.ticketSessionV1.deleteMany({ where: { id: { in: sessionIds } } }));
  }
  // 票务订单引用活动/场次时一并清理（仅演示活动下的）
  if (eventIds.length || sessionIds.length) {
    const filter = { OR: [{ eventId: { in: eventIds } }, { sessionId: { in: sessionIds } }] };
    const ticketOrders = await prisma.ticketOrderV1.findMany({ where: filter, select: { id: true } });
    const ticketOrderIds = ticketOrders.map(r => r.id);
    if (ticketOrderIds.length) {
      await run('ticketOrderItem', () => prisma.ticketOrderItemV1.deleteMany({ where: { orderId: { in: ticketOrderIds } } }));
      await run('ticketETicket', () => prisma.ticketETicketV1.deleteMany({ where: { orderId: { in: ticketOrderIds } } }));
      await run('ticketCheckIn', () => prisma.ticketCheckInV1.deleteMany({ where: { orderId: { in: ticketOrderIds } } }));
      await run('ticketOrder', () => prisma.ticketOrderV1.deleteMany({ where: { id: { in: ticketOrderIds } } }));
    }
  }
  if (eventIds.length) await run('ticketEvent', () => prisma.ticketEventV1.deleteMany({ where: { id: { in: eventIds } } }));
  await run('ticketVenue', () => prisma.ticketVenueV1.deleteMany({ where: { id: like } }));

  // 演员表
  const castSheetIds = (await prisma.castSheetsV1.findMany({ where: { id: like }, select: { id: true } })).map(r => r.id);
  if (castSheetIds.length) {
    await run('castSheetCrew', () => prisma.castSheetCrew.deleteMany({ where: { castSheetId: { in: castSheetIds } } }));
    await run('castSheetVersion', () => prisma.castSheetVersions.deleteMany({ where: { castSheetId: { in: castSheetIds } } }));
    await run('castSheet', () => prisma.castSheetsV1.deleteMany({ where: { id: { in: castSheetIds } } }));
  }

  // 档期 + 场地
  if (scheduleIds.length) {
    await run('scheduleVenue', () => prisma.scheduleVenue.deleteMany({ where: { scheduleId: { in: scheduleIds } } }));
    await run('schedule', () => prisma.scheduleV2.deleteMany({ where: { id: { in: scheduleIds } } }));
  }

  // 订单：收款、明细、退款
  if (orderIds.length) {
    await run('finPayment', () => prisma.finPaymentV1.deleteMany({ where: { orderId: { in: orderIds } } }));
    await run('orderItem', () => prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } }));
    await run('orderRefund', () => prisma.orderRefund.deleteMany({ where: { orderId: { in: orderIds } } }));
    await run('order', () => prisma.order.deleteMany({ where: { id: { in: orderIds } } }));
  }

  // 预约
  if (appointmentIds.length) {
    await run('appointmentPlay', () => prisma.appointmentPlay.deleteMany({ where: { appointmentId: { in: appointmentIds } } }));
    await run('appointmentAudit', () => prisma.appointmentAudit.deleteMany({ where: { appointmentId: { in: appointmentIds } } }));
    await run('appointment', () => prisma.appointment.deleteMany({ where: { id: { in: appointmentIds } } }));
  }

  // 客户
  const customerIds = (await prisma.customersV1.findMany({ where: { id: like }, select: { id: true } })).map(r => r.id);
  if (customerIds.length) {
    await run('customerContact', () => prisma.customerContact.deleteMany({ where: { customerId: { in: customerIds } } }));
    await run('customerTag', () => prisma.customerTag.deleteMany({ where: { customerId: { in: customerIds } } }));
    await run('customer', () => prisma.customersV1.deleteMany({ where: { id: { in: customerIds } } }));
  }

  // 内容 / 演员表 / 演员 / 分类
  await run('content', () => prisma.contentV2.deleteMany({ where: { id: like } }));
  await run('playCast', () => prisma.playCast.deleteMany({ where: { id: like } }));
  await run('play', () => prisma.play.deleteMany({ where: { id: like } }));
  await run('performer', () => prisma.performersDbV1.deleteMany({ where: { id: like } }));
  await run('playCategory', () => prisma.playCategory.deleteMany({ where: { id: { startsWith: 'pcat_demo_' } } }));

  const deleted = Object.entries(result).filter(([, n]) => n > 0);
  console.log('[seed-demo:clean] 已删除:', deleted.length ? JSON.stringify(Object.fromEntries(deleted)) : '无（数据已干净）');
}

assertSafeEnv();
clean()
  .catch(e => {
    console.error('[seed-demo:clean] FAILED:', e.message);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
