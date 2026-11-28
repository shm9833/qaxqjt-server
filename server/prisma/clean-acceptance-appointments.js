'use strict';

/**
 * prisma/clean-acceptance-appointments.js
 * 「真机验收」测试预约清理（默认 dry-run，需显式 --execute 才落库）
 *
 * 隔离规则（真机验收期间提交预约必须遵守，命中任一即视为测试数据）：
 *   · 客户姓名以「真机验收」开头
 *   · 手机号固定为 19900000000
 *   · 备注中包含 [真机验收]
 *
 * 用法（在 C:\qaxqjt-server 下）：
 *   预览：node -r dotenv/config prisma/clean-acceptance-appointments.js
 *   执行：node -r dotenv/config prisma/clean-acceptance-appointments.js --execute
 *
 * 清理动作（与后台「作废/删除预约」规则保持一致）：
 *   1. 未作废的预约按 ticketCount 归还 scheduleV2.ticketBooked
 *   2. 删除 appointmentPlay / appointmentAudit
 *   3. 联动订单仅当仍为 draft 且无收退款流水时删除（否则整条跳过并告警）
 *   4. 删除 appointment
 */
const prisma = require('../src/utils/prisma');

const MARKER_PHONE = '19900000000';
const MARKER_NAME = '真机验收';
const MARKER_NOTE = '[真机验收]';
const RELEASED_STATUSES = ['cancelled', 'canceled', 'rejected'];
const execute = process.argv.includes('--execute');

const where = {
  OR: [
    { phone: MARKER_PHONE },
    { customerName: { startsWith: MARKER_NAME } },
    { specialRequirements: { contains: MARKER_NOTE } }
  ]
};

(async () => {
  console.log('=== 真机验收测试预约清理 ' + (execute ? '[EXECUTE]' : '[DRY-RUN]') + ' ===');
  const rows = await prisma.appointment.findMany({ where, orderBy: { createdAt: 'asc' } });
  if (!rows.length) {
    console.log('未匹配到「真机验收」测试数据，无需清理。');
    return;
  }
  console.log('匹配 ' + rows.length + ' 条：');

  let removed = 0;
  let released = 0;
  let deletedOrders = 0;
  let skipped = 0;

  for (const row of rows) {
    const linkedOrder = row.convertedOrderId
      ? await prisma.order.findUnique({
          where: { id: row.convertedOrderId },
          include: { payments: true, refunds: true }
        })
      : await prisma.order.findUnique({
          where: { appointmentId: row.id },
          include: { payments: true, refunds: true }
        });

    const hasMoneyFlow = linkedOrder
      ? linkedOrder.payments.length > 0 || linkedOrder.refunds.length > 0
      : false;
    const orderDeletable = !!linkedOrder && linkedOrder.status === 'draft' && !hasMoneyFlow;

    console.log(
      '- ' +
        row.appointmentNo +
        ' | ' +
        row.customerName +
        ' | ' +
        row.phone +
        ' | ' +
        row.status +
        ' | 票数 ' +
        row.ticketCount +
        ' | 订单 ' +
        (linkedOrder ? linkedOrder.orderNo + (orderDeletable ? '（draft，可删）' : '（已推进/有流水，跳过）') : '无')
    );

    if (linkedOrder && !orderDeletable) {
      skipped += 1;
      continue;
    }
    if (!execute) continue;

    if (row.scheduleId && !RELEASED_STATUSES.includes(row.status)) {
      const res = await prisma.scheduleV2.updateMany({
        where: { id: row.scheduleId, ticketBooked: { gte: row.ticketCount || 1 } },
        data: { ticketBooked: { decrement: row.ticketCount || 1 } }
      });
      if (res.count) released += 1;
    }

    await prisma.$transaction(async tx => {
      await tx.appointmentPlay.deleteMany({ where: { appointmentId: row.id } });
      await tx.appointmentAudit.deleteMany({ where: { appointmentId: row.id } });
      if (linkedOrder) {
        await tx.orderItem.deleteMany({ where: { orderId: linkedOrder.id } });
        await tx.order.delete({ where: { id: linkedOrder.id } });
      }
      await tx.appointment.delete({ where: { id: row.id } });
    });
    removed += 1;
    if (linkedOrder) deletedOrders += 1;
  }

  if (!execute) {
    console.log('\n[DRY-RUN] 未修改任何数据；确认无误后加 --execute 执行。');
    return;
  }
  console.log(
    '\n完成：删除预约 ' +
      removed +
      ' 条，归还票池 ' +
      released +
      ' 场，删除 draft 订单 ' +
      deletedOrders +
      ' 个，跳过 ' +
      skipped +
      ' 条（关联订单已推进或有资金流水）。'
  );
})()
  .catch(err => {
    console.error('清理失败：', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
