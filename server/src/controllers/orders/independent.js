/* orders/independent.js — 无交叉依赖的 handlers（自 orders.js 拆分） */
'use strict';

/**
 * src/controllers/orders.js —— 订单 CRUD
 * GET    /v1/orders              列表（分页+keyword+status+orderType+日期区间）
 * GET    /v1/orders/stats        统计（按状态计数 + 金额汇总）
 * POST   /v1/orders              新建（手机号复用老客户或自动建档）
 * GET    /v1/orders/:id          详情（含 items/payments/refunds/schedules）
 * PATCH  /v1/orders/:id          修改（状态流转校验）
 * DELETE /v1/orders/:id          删除（仅 draft/cancelled 可删）
 * POST   /v1/orders/:id/transition  状态推进 { to, reason }
 */
const { _nanoid } = require('nanoid');
const prisma = require('../../utils/prisma');
const { success, _created, _noContent, parsePage, pagedSuccess } = require('../../utils/response');
const { _idByCtx, _nowMs } = require('../../config');
const { BusinessError } = require('../../middleware/error-handler');
const { _audit } = require('../../services/audit-service');
const { _syncOrderPayments } = require('../../services/order-payment-sync');
const { autoCompleteExpiredOrders } = require('./helpers');

// v20261029b 演出结束自动完结（惰性触发，失败隔离不阻塞查询）
const _autoCompleteSafely = async () => {
  try {
    await autoCompleteExpiredOrders();
  } catch (_) {}
};

// v20261129a：列表与统计共用同一套筛选条件，保证统计卡与列表口径一致
const _buildOrderWhere = (q = {}) => {
  const where = {};
  const kw = (q.keyword || '').trim();
  if (kw) {
    where.OR = [
      { orderNo: { contains: kw } },
      { customerName: { contains: kw } },
      { organization: { contains: kw } },
      { phone: { contains: kw } }
    ];
  }
  const statuses = String(q.statuses || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (statuses.length) {
    where.status = { in: statuses };
  } else if (q.status) {
    where.status = q.status;
  }
  if (String(q.includeArchived || '') !== '1') {
    where.archivedAt = null;
  }
  if (q.orderType) {
    where.orderType = q.orderType;
  }
  if (q.customerId) {
    where.customerId = q.customerId;
  }
  if (q.fromDate) {
    where.orderDate = { gte: new Date(q.fromDate) };
  }
  if (q.toDate) {
    where.orderDate = { ...(where.orderDate || {}), lte: new Date(q.toDate) };
  }
  return where;
};

const list = async ctx => {
  await _autoCompleteSafely();
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = _buildOrderWhere(ctx.query);
  const [rows, total] = await Promise.all([
    prisma.order.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: 'desc' },
      include: {
        customer: { select: { id: true, customerName: true, phone: true, level: true } },
        _count: { select: { items: true, payments: true, schedules: true } }
      }
    }),
    prisma.order.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

const stats = async ctx => {
  await _autoCompleteSafely();
  const where = _buildOrderWhere(ctx.query);
  const [byStatus, total, agg] = await Promise.all([
    prisma.order.groupBy({ by: ['status'], where, _count: { id: true } }),
    prisma.order.count({ where }),
    prisma.order.aggregate({
      where,
      _sum: { totalAmount: true, finalAmount: true, paidAmount: true }
    })
  ]);
  return success(ctx, {
    total,
    byStatus: Object.fromEntries(byStatus.map(s => [s.status, s._count.id])),
    totalAmount: Number(agg._sum.totalAmount || 0),
    finalAmount: Number(agg._sum.finalAmount || 0),
    paidAmount: Number(agg._sum.paidAmount || 0)
  });
};

const detail = async ctx => {
  await _autoCompleteSafely();
  const r = await prisma.order.findUnique({
    where: { id: ctx.params.id },
    include: {
      items: true,
      payments: { orderBy: { payDate: 'desc' } },
      refunds: true,
      schedules: true,
      customer: true,
      appointment: true
    }
  });
  if (!r) {
    throw new BusinessError('NOT_FOUND', '订单不存在');
  }
  return success(ctx, r);
};

module.exports = {
  list,
  stats,
  detail
};
