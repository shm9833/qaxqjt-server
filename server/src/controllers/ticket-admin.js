'use strict';

/**
 * src/controllers/ticket-admin.js —— 演出票务管理端接口
 * 路径前缀：/v1/ticket（需登录，角色：super_admin / ops / director）
 */
const prisma = require('../utils/prisma');
const { success, created, pagedSuccess } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const service = require('../services/ticket-service');
const wxSubscribe = require('../services/wx-subscribe');
const { nowMs } = require('../config');

async function listVenues(ctx) {
  const rows = await prisma.ticketVenueV1.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
  success(
    ctx,
    rows.map(v => ({
      ...v,
      facilities: v.facilitiesJson ? JSON.parse(v.facilitiesJson) : [],
      transport: v.transportJson ? JSON.parse(v.transportJson) : [],
      layout: v.layoutJson ? JSON.parse(v.layoutJson) : null
    }))
  );
}

async function saveVenue(ctx) {
  const body = ctx.request.body || {};
  const row = await service.upsertVenue(body);
  if (body.id) {
    return success(ctx, row);
  }
  return created(ctx, row);
}

async function listEvents(ctx) {
  const where = {};
  if (ctx.query.type) {
    where.type = ctx.query.type;
  }
  if (ctx.query.status) {
    where.status = ctx.query.status;
  }
  const rows = await prisma.ticketEventV1.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 });
  const sessions = await prisma.ticketSessionV1.findMany({
    where: { eventId: { in: rows.map(r => r.id) } },
    orderBy: { startAt: 'asc' }
  });
  success(
    ctx,
    rows.map(e => ({
      ...e,
      feeRate: Number(e.feeRate),
      splitRate: Number(e.splitRate),
      sessions: sessions
        .filter(s => s.eventId === e.id)
        .map(s => ({
          id: s.id,
          sessionNo: s.sessionNo,
          startAt: s.startAt,
          endAt: s.endAt,
          status: s.status,
          totalSeats: s.totalSeats,
          soldSeats: s.soldSeats,
          heldSeats: s.heldSeats
        }))
    }))
  );
}

async function createEvent(ctx) {
  const row = await service.createEvent(ctx.request.body || {});
  created(ctx, row);
}

async function setEventStatus(ctx) {
  const body = ctx.request.body || {};
  const row = await service.updateEventStatus(ctx.params.id, body.status);
  success(ctx, { id: row.id, status: row.status });
}

async function updateEvent(ctx) {
  const row = await service.updateEvent(ctx.params.id, ctx.request.body || {});
  success(ctx, row);
}

async function listSessions(ctx) {
  const where = {};
  if (ctx.query.eventId) {
    where.eventId = ctx.query.eventId;
  }
  const rows = await prisma.ticketSessionV1.findMany({ where, orderBy: { startAt: 'desc' }, take: 200 });
  const types = await prisma.ticketTypeV1.findMany({ where: { sessionId: { in: rows.map(r => r.id) } } });
  success(
    ctx,
    rows.map(s => ({
      ...s,
      layout: s.layoutJson ? JSON.parse(s.layoutJson) : null,
      ticketTypes: types
        .filter(t => t.sessionId === s.id)
        .map(t => ({ ...t, price: Number(t.price), remaining: Math.max(0, t.inventory - t.sold) }))
    }))
  );
}

async function createSession(ctx) {
  const row = await service.createSession(ctx.request.body || {});
  created(ctx, row);
}

async function setSessionStatus(ctx) {
  const body = ctx.request.body || {};
  const row = await service.updateSessionStatus(ctx.params.id, body.status);
  success(ctx, { id: row.id, status: row.status });
}

async function updateSession(ctx) {
  const row = await service.updateSession(ctx.params.id, ctx.request.body || {});
  success(ctx, row);
}

async function updateSessionPricing(ctx) {
  const data = await service.updateSessionPricing(ctx.params.id, ctx.request.body || {});
  success(ctx, data);
}

async function listOrders(ctx) {
  const result = await service.listOrders({
    status: ctx.query.status,
    phone: ctx.query.phone,
    eventId: ctx.query.eventId,
    sessionId: ctx.query.sessionId,
    page: ctx.query.page,
    pageSize: ctx.query.pageSize
  });
  pagedSuccess(ctx, result.rows, result.total, ctx.query.page || 1, ctx.query.pageSize || 20);
}

/** 线下收款确认：工作人员核对到账后确认，订单按与微信支付相同的流程出票 */
async function confirmPayment(ctx) {
  const body = ctx.request.body || {};
  const data = await service.adminConfirmPayment(ctx.params.orderNo, {
    transactionId: body.transactionId,
    operator: (ctx.state.user && (ctx.state.user.accountId || ctx.state.user.username)) || 'admin'
  });
  success(ctx, {
    orderNo: data.order.orderNo,
    status: data.order.status,
    duplicated: !!data.duplicated,
    tickets: data.tickets.map(t => ({ ticketNo: t.ticketNo, seatLabel: t.seatLabel, qrPayload: t.qrPayload }))
  });
}

/** 管理端取消待支付订单（释放座位） */
async function cancelOrder(ctx) {
  const order = await service.cancelOrderByAdmin(ctx.params.orderNo);
  success(ctx, { orderNo: order.orderNo, status: order.status });
}

async function checkIn(ctx) {
  const body = ctx.request.body || {};
  if (!body.qrPayload) {
    throw new BusinessError('TICKET_QR_INVALID', '请扫描电子票二维码');
  }
  const data = await service.checkIn(body.qrPayload, {
    operator: (ctx.state.user && (ctx.state.user.accountId || ctx.state.user.username)) || 'admin',
    gate: body.gate
  });
  success(ctx, {
    ticketNo: data.ticket.ticketNo,
    seatLabel: data.seatLabel,
    usedAt: data.ticket.usedAt,
    sessionId: data.session.id
  });
}

async function checkInLogs(ctx) {
  const where = {};
  if (ctx.query.sessionId) {
    where.sessionId = ctx.query.sessionId;
  }
  if (ctx.query.result) {
    where.result = ctx.query.result;
  }
  const rows = await prisma.ticketCheckInV1.findMany({ where, orderBy: { checkedAt: 'desc' }, take: 100 });
  success(ctx, rows);
}

/** 撤销核销（异常处理）：仅成功记录可撤销 */
async function revokeCheckIn(ctx) {
  const body = ctx.request.body || {};
  const ticket = await service.revokeCheckIn(ctx.params.id, {
    operator: (ctx.state.user && (ctx.state.user.accountId || ctx.state.user.username)) || 'admin',
    reason: body.reason
  });
  success(ctx, { ticketNo: ticket.ticketNo, status: ticket.status });
}

/** 场次座位池：按场次/场馆布局生成或补齐（幂等） */
async function generateSeats(ctx) {
  const body = ctx.request.body || {};
  const data = await service.generateSeats(ctx.params.id, { layout: body.layout });
  success(ctx, data);
}

/** 后台座位图：含购票客户详情（手机号脱敏） */
async function seatMap(ctx) {
  success(ctx, await service.adminSeatMap(ctx.params.id));
}

async function financeSummary(ctx) {
  success(
    ctx,
    await service.financeSummary(ctx.query.period, {
      dimension: ctx.query.dimension || 'month',
      date: ctx.query.date
    })
  );
}

async function financeReconcile(ctx) {
  const body = ctx.request.body || {};
  success(ctx, await service.reconcile(body.period || ctx.query.period));
}

async function financeStatus(ctx) {
  const [pending, failed, latest] = await Promise.all([
    prisma.ticketFinanceEntryV1.count({ where: { status: 'pending' } }),
    prisma.ticketFinanceEntryV1.count({ where: { status: 'failed' } }),
    prisma.ticketReconcileV1.findFirst({ orderBy: { checkedAt: 'desc' } })
  ]);
  success(ctx, { pending, failed, latestReconcile: latest || null, ts: nowMs() });
}

/** 订阅消息配置与最近记录（只读） */
async function subscribeStatus(ctx) {
  success(ctx, await wxSubscribe.status());
}

/**
 * 人工触发一条订阅消息（排查用）
 * body: { openid, scene: order|payment|reminder, orderNo? }
 * 不传 orderNo 时用内置示例数据，可在真实推送前先验证字段拼装。
 */
async function subscribeTest(ctx) {
  const body = ctx.request.body || {};
  success(ctx, await wxSubscribe.sendTest({ openid: body.openid, scene: body.scene, orderNo: body.orderNo }));
}

/** 退款冲正：已核销不可退；未开演释放座位，已开演只做财务冲正 */
async function refundOrder(ctx) {
  const body = ctx.request.body || {};
  const data = await service.refundTicketOrder(ctx.params.orderNo, {
    reason: body.reason,
    channel: body.channel,
    operator: (ctx.state.user && (ctx.state.user.accountId || ctx.state.user.username)) || 'admin'
  });
  success(ctx, {
    refundNo: data.refund.refundNo,
    orderNo: data.refund.orderNo,
    status: data.refund.status,
    amount: data.refund.amount,
    feeAmount: data.refund.feeAmount,
    splitAmount: data.refund.splitAmount,
    netAmount: data.refund.netAmount,
    seatsReleased: data.refund.seatsReleased,
    duplicated: !!data.duplicated,
    orderStatus: 'refunded'
  });
}

async function listRefunds(ctx) {
  const result = await service.listRefunds({
    status: ctx.query.status,
    orderNo: ctx.query.orderNo,
    page: ctx.query.page,
    pageSize: ctx.query.pageSize
  });
  pagedSuccess(ctx, result.rows, result.total, ctx.query.page || 1, ctx.query.pageSize || 20);
}

async function getRefund(ctx) {
  success(ctx, await service.getRefund(ctx.params.refundNo));
}

// ---------------------------------------------------------------- 分账方案
function operatorOf(ctx) {
  return (ctx.state.user && (ctx.state.user.accountId || ctx.state.user.username)) || 'admin';
}

async function listSplitSchemes(ctx) {
  success(
    ctx,
    await service.listSplitSchemes({
      status: ctx.query.status,
      page: ctx.query.page,
      pageSize: ctx.query.pageSize
    })
  );
}

async function activeSplitScheme(ctx) {
  success(ctx, { active: await service.getActiveSplitScheme() });
}

async function getSplitScheme(ctx) {
  success(ctx, await service.getSplitScheme(ctx.params.id));
}

async function createSplitScheme(ctx) {
  created(ctx, await service.createSplitScheme(ctx.request.body || {}, operatorOf(ctx)));
}

async function updateSplitScheme(ctx) {
  success(ctx, await service.updateSplitScheme(ctx.params.id, ctx.request.body || {}, operatorOf(ctx)));
}

async function publishSplitScheme(ctx) {
  success(ctx, await service.publishSplitScheme(ctx.params.id, operatorOf(ctx)));
}

async function archiveSplitScheme(ctx) {
  success(ctx, await service.archiveSplitScheme(ctx.params.id, operatorOf(ctx)));
}

module.exports = {
  listVenues,
  saveVenue,
  listEvents,
  createEvent,
  updateEvent,
  setEventStatus,
  listSessions,
  createSession,
  updateSession,
  updateSessionPricing,
  setSessionStatus,
  listOrders,
  refundOrder,
  listRefunds,
  getRefund,
  listSplitSchemes,
  activeSplitScheme,
  getSplitScheme,
  createSplitScheme,
  updateSplitScheme,
  publishSplitScheme,
  archiveSplitScheme,
  confirmPayment,
  cancelOrder,
  checkIn,
  checkInLogs,
  revokeCheckIn,
  generateSeats,
  seatMap,
  financeSummary,
  financeReconcile,
  financeStatus,
  subscribeStatus,
  subscribeTest
};
