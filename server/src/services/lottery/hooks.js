'use strict';

/**
 * services/lottery/hooks.js —— 订单侧挂钩（签约即触发资格判定）
 *
 * 设计：挂钩必须"轻、异步、绝不反噬主流程"。
 * 订单接口里的三行调用都是 fire-and-forget，任何异常只写日志，
 * 不会让签约失败；真正的兜底还有 worker 的定时对账扫描。
 */

const prisma = require('../../utils/prisma');
const logger = require('../../utils/logger');
const service = require('./service');

let inflight = 0;
const MAX_INFLIGHT = 20;

async function handle(orderId) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, orderNo: true, status: true }
  });
  if (!order) {
    return;
  }

  if (['cancelled', 'refunded'].includes(order.status)) {
    const acc = await prisma.lotteryAccount.findUnique({ where: { orderId } });
    if (acc && acc.status !== 'void') {
      await service.voidAccount(acc.id, {
        operator: 'order-hook',
        reason: order.status === 'cancelled' ? '订单已取消' : '订单已退款'
      });
    }
    return;
  }

  await service.activate(orderId, { operator: 'order-hook', silent: true });
}

/** 订单创建/变更/状态流转后调用（不 await） */
function onOrderChanged(orderId) {
  if (!orderId) {
    return;
  }
  if (inflight >= MAX_INFLIGHT) {
    return;
  }
  inflight++;
  setImmediate(() => {
    handle(orderId)
      .catch(e => logger.warn({ err: e.message, orderId }, '[lottery] 资格判定失败（不影响订单主流程）'))
      .finally(() => {
        inflight--;
      });
  });
}

module.exports = { onOrderChanged };
