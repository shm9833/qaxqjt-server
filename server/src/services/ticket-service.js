'use strict';

/**
 * src/services/ticket-service.js —— 演出票务核心服务
 *
 * 覆盖：票池座位锁定、订单创建、支付出票、电子票签名、验票核销、财务台账联动、月度对账。
 * 一致性策略：
 *   1) 座位状态变更全部在数据库事务内完成，并以 updateMany + 条件状态做乐观并发控制；
 *   2) 同一场次的座位状态变化统一递增 rowVersion，前端按版本增量拉取；
 *   3) 订单支付成功后，出票、座位转已售、票种销量、财务分录、台账凭证在同一事务内提交；
 *   4) 票务收入写入既有 fin_ledger_v1（草稿态），直接进入财务模块台账，无需二次导入。
 */

const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { env, nowMs, idByCtx } = require('../config');
const { BusinessError } = require('../middleware/error-handler');
const realtime = require('./realtime');
const runtimeConfig = require('./runtime-config');
const wxSubscribe = require('./wx-subscribe');
const { postJournalLines } = require('./finance-accounting');
const voucherNoSvc = require('./finance-voucher-no');

const EPS = 0.001;
/**
 * 统一事务执行器：生产为 2C2G 单机 SQLite，冷启动时单次查询可达数秒，
 * Prisma 默认 5s 交互事务超时会被击穿（P2028），故放宽到 20s / 等待 15s。
 */
const txRun = (fn, opts) => prisma.$transaction(fn, { timeout: 20000, maxWait: 15000, ...(opts || {}) });

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const fen = n => Math.round(Number(n) * 100);
/** 金额字段统一转为 number（Prisma Decimal 默认序列化为字符串，前端契约要求 number） */
const plainOrder = o => ({
  ...o,
  totalAmount: Number(o.totalAmount),
  discountAmount: Number(o.discountAmount),
  payableAmount: Number(o.payableAmount),
  paidAmount: Number(o.paidAmount),
  feeAmount: Number(o.feeAmount),
  splitRate: Number(o.splitRate),
  splitAmount: Number(o.splitAmount),
  netAmount: Number(o.netAmount)
});
const plainRefund = r => ({
  ...r,
  amount: Number(r.amount),
  feeAmount: Number(r.feeAmount),
  splitRate: Number(r.splitRate),
  splitAmount: Number(r.splitAmount),
  netAmount: Number(r.netAmount)
});
const parseJson = (text, fallback) => {
  if (!text) {
    return fallback;
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    return fallback;
  }
};
const TYPE_LABEL = { temple_fair: '庙会演出', commercial: '商业演出', public_welfare: '公益性演出' };
const HOLD_MINUTES = Math.max(1, Number(env.TICKET_HOLD_MINUTES) || 10);
const ORDER_TTL_MINUTES = 15;
/** 线下收款订单保留时长（微信支付未开通时的兜底收款方式） */
const MANUAL_PAY_TTL_MINUTES = Math.max(30, Number(env.TICKET_MANUAL_PAY_TTL_MINUTES) || 24 * 60);

const qrSecret = () => String(env.TICKET_QR_SECRET || env.JWT_SECRET || 'qaxqjt-ticket-qr-2026');

const stamp = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return (
    d.getUTCFullYear() +
    p(d.getUTCMonth() + 1) +
    p(d.getUTCDate()) +
    p(d.getUTCHours()) +
    p(d.getUTCMinutes()) +
    p(d.getUTCSeconds())
  );
};

const newId = (prefix, size = 10) => idByCtx(prefix, size, nanoid);

/** 电子票二维码内容：QAXT1.<ticketNo>.<sessionId>.<expireMs>.<sign> */
const signTicket = (ticketNo, sessionId, expireMs) =>
  crypto.createHmac('sha256', qrSecret()).update(`${ticketNo}|${sessionId}|${expireMs}`).digest('hex');

const buildQrPayload = (ticketNo, sessionId, expireMs) =>
  ['QAXT1', ticketNo, sessionId, String(expireMs), signTicket(ticketNo, sessionId, expireMs)].join('.');

const parseQrPayload = payload => {
  const parts = String(payload || '').split('.');
  if (parts.length !== 5 || parts[0] !== 'QAXT1') {
    throw new BusinessError('TICKET_QR_INVALID', '票码格式不正确');
  }
  const [, ticketNo, sessionId, expireMs, sign] = parts;
  const expect = signTicket(ticketNo, sessionId, Number(expireMs));
  if (sign !== expect) {
    throw new BusinessError('TICKET_QR_INVALID', '票码签名校验失败');
  }
  if (Number(expireMs) && Date.now() > Number(expireMs)) {
    throw new BusinessError('TICKET_QR_EXPIRED', '票码已过期');
  }
  return { ticketNo, sessionId, expireMs: Number(expireMs) };
};

/** GB 11643-1999 身份证校验（公益性演出实名核验） */
const isValidIdCard = id => {
  const value = String(id || '')
    .trim()
    .toUpperCase();
  if (!/^\d{17}[\dX]$/.test(value)) {
    return false;
  }
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const codes = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    sum += Number(value[i]) * weights[i];
  }
  return codes[sum % 11] === value[17];
};

const hashIdCard = id =>
  crypto
    .createHash('sha256')
    .update(`qaxqjt:${String(id).trim().toUpperCase()}`)
    .digest('hex');
const maskIdCard = id => {
  const v = String(id || '');
  return v.length >= 8 ? `${v.slice(0, 4)}**********${v.slice(-4)}` : v;
};

const seatLabelOf = (areaName, rowLabel, seatNo) => `${areaName || ''}${rowLabel}排${seatNo}号`;

const seatKey = s => `${s.areaCode}|${s.rowLabel}|${s.seatNo}`;

/** 释放已过期锁定（座位级） */
async function releaseExpiredHolds(client = prisma) {
  const now = new Date();
  const expired = await client.ticketSeatV1.findMany({
    where: { status: 'held', holdExpireAt: { lt: now }, orderId: null },
    select: { id: true, sessionId: true }
  });
  if (!expired.length) {
    return 0;
  }
  await client.ticketSeatV1.updateMany({
    where: { id: { in: expired.map(s => s.id) } },
    data: { status: 'available', holdToken: null, holdExpireAt: null, ts: BigInt(nowMs()) }
  });
  const bySession = new Map();
  expired.forEach(s => bySession.set(s.sessionId, (bySession.get(s.sessionId) || 0) + 1));
  for (const [sessionId, count] of bySession) {
    await client.ticketSessionV1.update({
      where: { id: sessionId },
      data: { heldSeats: { decrement: count }, rowVersion: { increment: 1 }, ts: BigInt(nowMs()) }
    });
  }
  realtime.bump('seat', { reason: 'hold_released' });
  return expired.length;
}

/** 过期未支付订单：关单并归还座位（可按场次限定，供座位图实时刷新） */
async function expirePendingOrders(sessionId) {
  const now = new Date();
  const where = { status: 'pending_payment', expireAt: { lt: now } };
  if (sessionId) {
    where.sessionId = sessionId;
  }
  const rows = await prisma.ticketOrderV1.findMany({
    where,
    select: { id: true, orderNo: true, sessionId: true }
  });
  for (const order of rows) {
    await txRun(async tx => {
      const seats = await tx.ticketSeatV1.findMany({ where: { orderId: order.id, status: 'held' } });
      if (seats.length) {
        await tx.ticketSeatV1.updateMany({
          where: { id: { in: seats.map(s => s.id) }, status: 'held' },
          data: { status: 'available', orderId: null, holdToken: null, holdExpireAt: null, ts: BigInt(nowMs()) }
        });
        await tx.ticketSessionV1.update({
          where: { id: order.sessionId },
          data: { heldSeats: { decrement: seats.length }, rowVersion: { increment: 1 }, ts: BigInt(nowMs()) }
        });
      }
      const updated = await tx.ticketOrderV1.updateMany({
        where: { id: order.id, status: 'pending_payment' },
        data: { status: 'expired', cancelledAt: now, ts: BigInt(nowMs()) }
      });
      if (updated.count) {
        await tx.ticketOrderItemV1.updateMany({ where: { orderId: order.id }, data: { ts: BigInt(nowMs()) } });
      }
    });
  }
  if (rows.length) {
    realtime.bump('seat', { reason: 'order_expired' });
    realtime.bump('ticket', { reason: 'order_expired' });
  }
  return rows.length;
}

async function seatStats(sessionId, client = prisma) {
  const rows = await client.ticketSeatV1.groupBy({
    by: ['status'],
    where: { sessionId },
    _count: { _all: true }
  });
  const stats = { total: 0, available: 0, held: 0, sold: 0, blocked: 0 };
  rows.forEach(row => {
    const n = row._count._all;
    stats.total += n;
    if (stats[row.status] !== undefined) {
      stats[row.status] = n;
    }
  });
  return stats;
}

/** 将布局 JSON 展开为座位行，供场次创建时批量落库 */
function buildSeatRows(layout, ticketTypes) {
  const areas = Array.isArray(layout && layout.areas) ? layout.areas : [];
  const byName = new Map(ticketTypes.map(t => [t.name, t]));
  const rows = [];
  areas.forEach(area => {
    const areaCode = String(area.code || area.name || 'A');
    const areaName = String(area.name || areaCode);
    const type = area.ticketTypeName ? byName.get(area.ticketTypeName) : null;
    (Array.isArray(area.rows) ? area.rows : []).forEach(row => {
      const rowLabel = String(row.label || row.row || '1');
      const seats = Array.isArray(row.seats)
        ? row.seats
        : Array.from({ length: Math.max(0, Number(row.count) || 0) }, (_, i) => String(i + 1));
      seats.forEach(raw => {
        const seatNo = String(raw);
        rows.push({
          id: newId('tseat', 12),
          sessionId: '',
          areaCode,
          areaName,
          rowLabel,
          seatNo,
          seatLabel: seatLabelOf(areaName, rowLabel, seatNo),
          ticketTypeId: (type && type.id) || area.ticketTypeId || null,
          status: 'available',
          ts: BigInt(nowMs())
        });
      });
    });
  });
  return rows;
}

const eventSummary = (event, sessions, typesBySession, venues) => {
  const list = sessions.filter(s => s.status === 'onsale').sort((a, b) => a.startAt - b.startAt);
  const next = list[0] || null;
  const allTypes = list.flatMap(s => typesBySession.get(s.id) || []);
  const prices = allTypes.filter(t => t.saleStatus === 'onsale').map(t => Number(t.price));
  return {
    id: event.id,
    eventNo: event.eventNo,
    type: event.type,
    typeLabel: TYPE_LABEL[event.type] || event.type,
    title: event.title,
    subtitle: event.subtitle || '',
    posterUrl: event.posterUrl || '',
    freeFlag: event.freeFlag,
    identityRequired: event.identityRequired,
    organizer: event.organizer || '',
    sessionCount: list.length,
    nextStartAt: next ? next.startAt : null,
    venueName: next ? (venues.get(next.venueId) || {}).name || '' : '',
    minPrice: prices.length ? Math.min(...prices) : event.freeFlag ? 0 : null,
    maxPrice: prices.length ? Math.max(...prices) : null
  };
};

/** 公开：演出列表 */
async function listPublicEvents({ type, keyword } = {}) {
  await expirePendingOrders().catch(() => {});
  const where = { status: 'published' };
  if (type) {
    where.type = type;
  }
  if (keyword) {
    where.OR = [{ title: { contains: keyword } }, { subtitle: { contains: keyword } }];
  }
  const events = await prisma.ticketEventV1.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 100
  });
  if (!events.length) {
    return [];
  }
  const sessions = await prisma.ticketSessionV1.findMany({
    where: { eventId: { in: events.map(e => e.id) } },
    orderBy: { startAt: 'asc' }
  });
  const types = await prisma.ticketTypeV1.findMany({
    where: { sessionId: { in: sessions.map(s => s.id) } }
  });
  const venues = await prisma.ticketVenueV1.findMany({
    where: { id: { in: sessions.map(s => s.venueId).filter(Boolean) } }
  });
  const typeMap = new Map();
  types.forEach(t => {
    const list = typeMap.get(t.sessionId) || [];
    list.push(t);
    typeMap.set(t.sessionId, list);
  });
  const venueMap = new Map(venues.map(v => [v.id, v]));
  const sessionsByEvent = new Map();
  sessions.forEach(s => {
    const list = sessionsByEvent.get(s.eventId) || [];
    list.push(s);
    sessionsByEvent.set(s.eventId, list);
  });
  return events
    .map(e => eventSummary(e, sessionsByEvent.get(e.id) || [], typeMap, venueMap))
    .filter(item => item.sessionCount > 0);
}

const sessionPublic = async (session, event, types, venue) => {
  const stats = await seatStats(session.id);
  return {
    id: session.id,
    sessionNo: session.sessionNo,
    startAt: session.startAt,
    endAt: session.endAt,
    doorsOpenAt: session.doorsOpenAt,
    status: session.status,
    totalSeats: stats.total || session.totalSeats,
    soldSeats: stats.sold,
    availableSeats: stats.available,
    ticketTypes: types.map(t => ({
      id: t.id,
      name: t.name,
      price: Number(t.price),
      inventory: t.inventory,
      sold: t.sold,
      remaining: Math.max(0, t.inventory - t.sold),
      minPerOrder: t.minPerOrder,
      maxPerOrder: t.maxPerOrder,
      saleStatus: t.saleStatus,
      description: t.description || ''
    })),
    venue: venue
      ? {
          id: venue.id,
          name: venue.name,
          address: [venue.province, venue.city, venue.district, venue.address].filter(Boolean).join(''),
          latitude: venue.latitude,
          longitude: venue.longitude
        }
      : null
  };
};

/** 公开：演出详情（场次 / 票种 / 场馆） */
async function getPublicEvent(eventId) {
  await expirePendingOrders().catch(() => {});
  const event = await prisma.ticketEventV1.findUnique({ where: { id: eventId } });
  if (!event || event.status !== 'published') {
    throw new BusinessError('TICKET_EVENT_NOT_FOUND', '演出不存在或未上架');
  }
  const sessions = await prisma.ticketSessionV1.findMany({
    where: { eventId: event.id },
    orderBy: { startAt: 'asc' }
  });
  const types = await prisma.ticketTypeV1.findMany({
    where: { sessionId: { in: sessions.map(s => s.id) } },
    orderBy: { sortOrder: 'asc' }
  });
  const venueIds = Array.from(new Set(sessions.map(s => s.venueId).filter(Boolean)));
  const venues = await prisma.ticketVenueV1.findMany({ where: { id: { in: venueIds } } });
  const venueMap = new Map(venues.map(v => [v.id, v]));
  const result = {
    id: event.id,
    eventNo: event.eventNo,
    type: event.type,
    typeLabel: TYPE_LABEL[event.type] || event.type,
    title: event.title,
    subtitle: event.subtitle || '',
    posterUrl: event.posterUrl || '',
    description: event.description || '',
    organizer: event.organizer || '',
    contactPhone: event.contactPhone || '',
    freeFlag: event.freeFlag,
    identityRequired: event.identityRequired,
    sessions: []
  };
  for (const session of sessions) {
    const venue = session.venueId ? venueMap.get(session.venueId) : null;
    const list = types.filter(t => t.sessionId === session.id);
    result.sessions.push(await sessionPublic(session, event, list, venue));
  }
  return result;
}

/** 公开：场次 + 票池概况 */
async function getPublicSession(sessionId) {
  await expirePendingOrders().catch(() => {});
  const session = await prisma.ticketSessionV1.findUnique({ where: { id: sessionId } });
  if (!session) {
    throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
  }
  const event = await prisma.ticketEventV1.findUnique({ where: { id: session.eventId } });
  const types = await prisma.ticketTypeV1.findMany({
    where: { sessionId },
    orderBy: { sortOrder: 'asc' }
  });
  const venue = session.venueId ? await prisma.ticketVenueV1.findUnique({ where: { id: session.venueId } }) : null;
  const data = await sessionPublic(session, event, types, venue);
  return { ...data, freeFlag: !!(event && event.freeFlag), identityRequired: !!(event && event.identityRequired) };
}

/** 公开：座位图（按 rowVersion 增量） */
async function getSeatMap(sessionId, clientVersion) {
  await releaseExpiredHolds().catch(() => {});
  // 订单超时占座必须在本场次拉图时即时释放，否则深链直达选座页会看到「永久锁定」的死座
  await expirePendingOrders(sessionId).catch(() => {});
  const session = await prisma.ticketSessionV1.findUnique({ where: { id: sessionId } });
  if (!session) {
    throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
  }
  const version = session.rowVersion;
  if (clientVersion != null && Number(clientVersion) === version) {
    return { changed: false, version, updatedAt: session.updatedAt };
  }
  const seats = await prisma.ticketSeatV1.findMany({
    where: { sessionId },
    orderBy: [{ areaCode: 'asc' }, { rowLabel: 'asc' }, { seatNo: 'asc' }]
  });
  const layout = parseJson(session.layoutJson, null);
  return {
    changed: true,
    version,
    updatedAt: session.updatedAt,
    layout,
    stats: await seatStats(sessionId),
    seats: seats.map(s => ({
      id: s.id,
      key: seatKey(s),
      areaCode: s.areaCode,
      areaName: s.areaName || '',
      row: s.rowLabel,
      no: s.seatNo,
      label: s.seatLabel,
      ticketTypeId: s.ticketTypeId,
      status: s.status
    }))
  };
}

/** 锁定座位（事务 + 条件更新，防超卖） */
async function holdSeats({ sessionId, seatIds }) {
  if (!Array.isArray(seatIds) || !seatIds.length) {
    throw new BusinessError('TICKET_SEAT_EMPTY', '请选择座位');
  }
  if (seatIds.length > 10) {
    throw new BusinessError('TICKET_SEAT_LIMIT', '单次最多选择 10 个座位');
  }
  const holdToken = newId('thold', 16);
  const expiresAt = new Date(Date.now() + HOLD_MINUTES * 60 * 1000);
  const result = await txRun(async tx => {
    const now = new Date();
    await tx.ticketSeatV1.updateMany({
      where: { sessionId, status: 'held', holdExpireAt: { lt: now }, orderId: null },
      data: { status: 'available', holdToken: null, holdExpireAt: null, ts: BigInt(nowMs()) }
    });
    const session = await tx.ticketSessionV1.findUnique({ where: { id: sessionId } });
    if (!session) {
      throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
    }
    if (session.status !== 'onsale') {
      throw new BusinessError('TICKET_SESSION_CLOSED', '该场次已停止售票');
    }
    if (session.salesEndAt && session.salesEndAt < now) {
      throw new BusinessError('TICKET_SALES_ENDED', '该场次已停止售票');
    }
    const seats = await tx.ticketSeatV1.findMany({ where: { id: { in: seatIds }, sessionId } });
    if (seats.length !== seatIds.length) {
      throw new BusinessError('TICKET_SEAT_NOT_FOUND', '部分座位不存在');
    }
    const occupied = seats.filter(s => s.status !== 'available');
    if (occupied.length) {
      throw new BusinessError('TICKET_SEAT_TAKEN', '部分座位已被占座，请重新选择', {
        seats: occupied.map(s => s.seatLabel)
      });
    }
    // 票种停售后，其区域座位不得再锁座（不能等到下单环节才拒绝）
    const typeIds = Array.from(new Set(seats.map(s => s.ticketTypeId).filter(Boolean)));
    if (typeIds.length) {
      const typeRows = await tx.ticketTypeV1.findMany({ where: { id: { in: typeIds } } });
      const stopped = typeRows.filter(t => t.saleStatus !== 'onsale');
      if (stopped.length) {
        throw new BusinessError('TICKET_TYPE_STOPPED', `票种「${stopped[0].name}」已停售，请选择其他区域座位`);
      }
    }
    const updated = await tx.ticketSeatV1.updateMany({
      where: { id: { in: seatIds }, status: 'available' },
      data: {
        status: 'held',
        holdToken,
        holdExpireAt: expiresAt,
        ts: BigInt(nowMs())
      }
    });
    if (updated.count !== seatIds.length) {
      throw new BusinessError('TICKET_SEAT_TAKEN', '部分座位刚被他人锁定，请重新选择');
    }
    const next = await tx.ticketSessionV1.update({
      where: { id: sessionId },
      data: { heldSeats: { increment: seatIds.length }, rowVersion: { increment: 1 }, ts: BigInt(nowMs()) }
    });
    return {
      holdToken,
      expiresAt,
      version: next.rowVersion,
      seatIds,
      seats: seats.map(s => ({ id: s.id, label: s.seatLabel, ticketTypeId: s.ticketTypeId }))
    };
  });
  realtime.bump('seat', { sessionId });
  return result;
}

async function issueTickets(tx, order, seats, holderName, holderIdHash) {
  const tickets = [];
  for (const seat of seats) {
    const ticketNo =
      'E' +
      stamp() +
      nanoid(8)
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '0');
    const expireMs = new Date(order.expireAt).getTime() + 3 * 60 * 60 * 1000;
    const qrPayload = buildQrPayload(ticketNo, order.sessionId, expireMs);
    const ticket = await tx.ticketETicketV1.create({
      data: {
        id: newId('tet', 12),
        ticketNo,
        orderId: order.id,
        sessionId: order.sessionId,
        eventId: order.eventId,
        seatLabel: seat.seatLabel || null,
        holderName,
        holderIdHash: holderIdHash || null,
        qrPayload,
        sign: signTicket(ticketNo, order.sessionId, expireMs),
        status: 'valid',
        issuedAt: new Date(),
        ts: BigInt(nowMs())
      }
    });
    tickets.push(ticket);
  }
  return tickets;
}

/**
 * 计算三方分账金额：生效方案按实付金额占比（合计 100%，尾差归剧院）；
 * 无生效方案时回退演出级 feeRate/splitRate（保留历史行为）。
 */
function computeSplitQuote(paid, scheme, event) {
  const amount = round2(Math.max(0, Number(paid)));
  if (scheme) {
    const feeAmount = round2(amount * Number(scheme.feeRatio));
    const netAmount = round2(amount * Number(scheme.platformRatio));
    const splitAmount = round2(amount - feeAmount - netAmount);
    return {
      feeRate: Number(scheme.feeRatio),
      splitRate: Number(scheme.theatreRatio),
      feeAmount,
      splitAmount,
      netAmount,
      splitSchemeId: scheme.id
    };
  }
  const feeRate = Number(event && event.feeRate) || 0;
  const splitRate = event && event.splitRate != null ? Number(event.splitRate) : 1;
  const feeAmount = round2(amount * feeRate);
  const afterFee = round2(amount - feeAmount);
  const splitAmount = round2(afterFee * splitRate);
  const netAmount = round2(afterFee - splitAmount);
  return { feeRate, splitRate, feeAmount, splitAmount, netAmount, splitSchemeId: null };
}

/** 支付成功后：订单转已出票、座位转已售、票种销量、财务分录 + 台账凭证（同一事务） */
async function settleOrder(tx, order, { transactionId, paymentMethod }) {
  const fresh = await tx.ticketOrderV1.findUnique({ where: { id: order.id } });
  if (!fresh) {
    throw new BusinessError('TICKET_ORDER_NOT_FOUND', '订单不存在');
  }
  if (['paid', 'issued', 'checked_in'].includes(fresh.status)) {
    return { order: fresh, tickets: [], duplicated: true };
  }
  if (fresh.status !== 'pending_payment') {
    throw new BusinessError('TICKET_ORDER_STATUS', '订单当前状态不可支付');
  }

  const now = new Date();
  const event = await tx.ticketEventV1.findUnique({ where: { id: fresh.eventId } });
  const seats = await tx.ticketSeatV1.findMany({ where: { orderId: fresh.id } });
  if (!seats.length) {
    throw new BusinessError('TICKET_SEAT_NOT_FOUND', '订单座位已失效');
  }

  const items = await tx.ticketOrderItemV1.findMany({ where: { orderId: fresh.id } });
  const paid = round2(Math.max(0, Number(fresh.payableAmount)));
  const activeScheme = await tx.ticketSplitSchemeV1.findFirst({
    where: { status: 'active', scope: 'ticket' },
    orderBy: { effectiveAt: 'desc' }
  });
  const { splitRate, feeAmount, splitAmount, netAmount, splitSchemeId } = computeSplitQuote(paid, activeScheme, event);

  const updated = await tx.ticketOrderV1.update({
    where: { id: fresh.id },
    data: {
      status: 'issued',
      paidAmount: paid,
      feeAmount,
      splitRate,
      splitAmount,
      netAmount,
      splitSchemeId,
      paymentMethod: paymentMethod || 'wxpay',
      transactionId: transactionId || null,
      paidAt: now,
      ts: BigInt(nowMs())
    }
  });

  const sold = await tx.ticketSeatV1.updateMany({
    where: { id: { in: seats.map(s => s.id) }, status: 'held' },
    data: { status: 'sold', orderId: fresh.id, holdToken: null, holdExpireAt: null, ts: BigInt(nowMs()) }
  });
  if (sold.count !== seats.length) {
    throw new BusinessError('TICKET_SEAT_TAKEN', '座位锁定已失效，请联系客服处理');
  }
  for (const item of items) {
    await tx.ticketTypeV1.update({
      where: { id: item.ticketTypeId },
      data: { sold: { increment: item.quantity }, ts: BigInt(nowMs()) }
    });
  }
  await tx.ticketSessionV1.update({
    where: { id: fresh.sessionId },
    data: {
      soldSeats: { increment: seats.length },
      heldSeats: { decrement: seats.length },
      rowVersion: { increment: 1 },
      ts: BigInt(nowMs())
    }
  });
  const tickets = await issueTickets(tx, updated, seats, fresh.customerName, fresh.idCardHash);

  // 财务：分录 + 台账收入凭证（草稿态），与出票同事务
  // I-11：票务域独立凭证号段 TSR（与订单域 LSR 分离）
  const voucherNo = await voucherNoSvc.generate(tx, 'TICKET_RECEIPT');
  const ledger = await tx.finLedgerV1.create({
    data: {
      id: idByCtx('ledger', 12, nanoid),
      voucherNo,
      voucherDate: now,
      voucherType: 'receipt',
      voucherCategory: '演出票务收入',
      categoryCode: 'ticket_income',
      bizDomain: 'ticket',
      summary: `演出票务（${TYPE_LABEL[fresh.orderType] || fresh.orderType}）${fresh.orderNo}`,
      orderId: null,
      relatedBatchId: null,
      debitAmount: 0,
      creditAmount: paid,
      balanceAmount: 0,
      offsetAccount: null,
      cashFlowType: paid > 0 ? 'in' : null,
      cashFlowAmount: paid,
      status: 'draft',
      makerAccountId: null,
      madeAt: now,
      doubleCheckRequired: paid >= 10000,
      isReconciled: false,
      remark: `票务订单 ${fresh.orderNo} 自动生成；手续费 ${feeAmount}，分成 ${splitAmount}`,
      createdBy: 'ticket_service',
      ts: BigInt(nowMs())
    }
  });
  await tx.ticketFinanceEntryV1.create({
    data: {
      id: newId('tfe', 12),
      orderNo: fresh.orderNo,
      orderId: fresh.id,
      eventId: fresh.eventId,
      entryType: 'sale',
      amount: paid,
      feeAmount,
      splitRate,
      splitAmount,
      netAmount,
      voucherNo,
      ledgerId: ledger.id,
      status: 'synced',
      syncedAt: now,
      ts: BigInt(nowMs())
    }
  });

  // P0-2：票务收入凭证旁路生成复式分录（借 银行 / 贷 主营业务收入-票务收入），失败隔离
  try {
    await postJournalLines(ledger, { bizType: 'ticket_income' }, tx);
  } catch (e) {
    console.error('[ticket-service] journal post failed (sale):', e && e.message);
  }

  return { order: updated, tickets, duplicated: false, feeAmount, splitAmount, netAmount };
}

const REFUNDABLE_STATUSES = ['issued', 'paid'];

/**
 * 退款冲正：订单 / 电子票 / 座位 / 场次与票种计数 / 退款单 / 财务分录 / 红字凭证同事务。
 * 规则：已核销一律不可退；未开演释放座位并回减计数，已开演只做财务冲正。
 */
async function refundTicketOrder(orderNo, options) {
  const { reason, channel = 'offline', operator } = options || {};
  const text = String(reason || '').trim();
  if (!text) {
    throw new BusinessError('TICKET_REFUND_REASON_REQUIRED', '请填写退款原因');
  }
  const order = await prisma.ticketOrderV1.findUnique({ where: { orderNo } });
  if (!order) {
    throw new BusinessError('TICKET_ORDER_NOT_FOUND', '订单不存在');
  }
  const existing = await prisma.ticketRefundV1.findFirst({
    where: { orderId: order.id, status: 'succeeded' },
    orderBy: { createdAt: 'desc' }
  });
  if (order.status === 'refunded' && existing) {
    return { refund: plainRefund(existing), order, duplicated: true, seatsReleased: existing.seatsReleased };
  }
  if (order.status === 'checked_in') {
    throw new BusinessError('TICKET_REFUND_NOT_ALLOWED', '已核销订单不可退款');
  }
  if (!REFUNDABLE_STATUSES.includes(order.status)) {
    throw new BusinessError('TICKET_REFUND_NOT_ALLOWED', '当前订单状态不可退款');
  }
  const session = await prisma.ticketSessionV1.findUnique({ where: { id: order.sessionId } });
  if (!session) {
    throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
  }

  const now = new Date();
  const paid = round2(order.paidAmount);
  const feeAmount = round2(order.feeAmount);
  const splitRate = Number(order.splitRate);
  const splitAmount = round2(order.splitAmount);
  const netAmount = round2(order.netAmount);
  const releaseSeats = now.getTime() < new Date(session.startAt).getTime();
  const refundNo =
    'RFT' +
    stamp() +
    nanoid(4)
      .toUpperCase()
      .replace(/[^0-9A-Z]/g, '0');

  // I-09：原路退款 —— 微信支付订单必须走微信退款 API 真实出款（out_refund_no 为幂等键）
  //   微信出款在 DB 事务之外先行完成，避免在长事务中挂起外部网络调用；
  //   若出款成功而后续事务失败，将产生告警供财务人工兜底（见下方 catch）。
  const wantOriginal = channel === 'original';
  const canWxRefund = wantOriginal && order.paymentMethod === 'wxpay' && !!order.transactionId;
  if (wantOriginal && !canWxRefund) {
    throw new BusinessError(
      'TICKET_REFUND_ORIGINAL_UNAVAILABLE',
      '该订单不支持原路退款：缺少微信支付流水号或并非微信支付订单'
    );
  }
  let wxRefund = null;
  if (canWxRefund) {
    const wxPay = require('./wechat-pay');
    if (!wxPay.isPayEnabled()) {
      throw new BusinessError('TICKET_REFUND_ORIGINAL_UNAVAILABLE', '微信支付未启用，无法执行原路退款');
    }
    try {
      wxRefund = await wxPay.refundPayment({
        transactionId: order.transactionId,
        outRefundNo: refundNo,
        totalFen: Math.round(Number(order.payableAmount || order.totalAmount || 0) * 100),
        refundFen: Math.round(paid * 100),
        reason: text
      });
    } catch (e) {
      throw new BusinessError(
        'TICKET_REFUND_WX_FAILED',
        '微信原路退款失败：' + (e && e.message ? e.message : '未知错误')
      );
    }
  }

  try {
    return await txRun(async tx => {
      const tickets = await tx.ticketETicketV1.findMany({ where: { orderId: order.id } });
      if (tickets.some(t => t.status === 'used')) {
        throw new BusinessError('TICKET_REFUND_NOT_ALLOWED', '存在已使用的电子票，不可退款');
      }
      await tx.ticketETicketV1.updateMany({
        where: { orderId: order.id, status: 'valid' },
        data: { status: 'refunded', ts: BigInt(nowMs()) }
      });

      let released = 0;
      if (releaseSeats) {
        const seatRows = await tx.ticketSeatV1.findMany({
          where: { orderId: order.id, status: 'sold' },
          select: { id: true, ticketTypeId: true }
        });
        if (seatRows.length) {
          const upd = await tx.ticketSeatV1.updateMany({
            where: { id: { in: seatRows.map(s => s.id) }, status: 'sold' },
            data: { status: 'available', orderId: null, holdToken: null, holdExpireAt: null, ts: BigInt(nowMs()) }
          });
          released = upd.count;
          const byType = new Map();
          for (const s of seatRows) {
            if (!s.ticketTypeId) {
              continue;
            }
            byType.set(s.ticketTypeId, (byType.get(s.ticketTypeId) || 0) + 1);
          }
          for (const [typeId, qty] of byType) {
            await tx.ticketTypeV1.update({
              where: { id: typeId },
              data: { sold: { decrement: qty }, ts: BigInt(nowMs()) }
            });
          }
          await tx.ticketSessionV1.update({
            where: { id: order.sessionId },
            data: { soldSeats: { decrement: released }, rowVersion: { increment: 1 }, ts: BigInt(nowMs()) }
          });
        }
      }

      const cas = await tx.ticketOrderV1.updateMany({
        where: { id: order.id, status: order.status },
        data: { status: 'refunded', refundNo, refundAmount: paid, refundedAt: now, ts: BigInt(nowMs()) }
      });
      if (cas.count !== 1) {
        throw new BusinessError('TICKET_REFUND_CONFLICT', '退款处理冲突，请刷新后重试');
      }

      const voucherNo = await voucherNoSvc.generate(tx, 'TICKET_REFUND');
      const ledger = await tx.finLedgerV1.create({
        data: {
          id: idByCtx('ledger', 12, nanoid),
          voucherNo,
          voucherDate: now,
          voucherType: 'refund',
          voucherCategory: '演出票务收入',
          categoryCode: 'ticket_income',
          bizDomain: 'ticket',
          summary: `演出票务退款 ${order.orderNo}`,
          orderId: null,
          relatedBatchId: null,
          debitAmount: paid,
          creditAmount: 0,
          balanceAmount: 0,
          offsetAccount: null,
          cashFlowType: paid > 0 ? 'out' : null,
          cashFlowAmount: paid,
          status: 'draft',
          makerAccountId: null,
          madeAt: now,
          doubleCheckRequired: paid >= 10000,
          isReconciled: false,
          remark: `红冲票务订单 ${order.orderNo}；退款单 ${refundNo}；手续费冲回 ${feeAmount}，分成冲回 ${splitAmount}`,
          createdBy: 'ticket_service',
          ts: BigInt(nowMs())
        }
      });
      await tx.ticketFinanceEntryV1.create({
        data: {
          id: newId('tfe', 12),
          orderNo: order.orderNo,
          orderId: order.id,
          eventId: order.eventId,
          entryType: 'refund',
          amount: paid,
          feeAmount,
          splitRate,
          splitAmount,
          netAmount,
          voucherNo,
          ledgerId: ledger.id,
          status: 'synced',
          syncedAt: now,
          ts: BigInt(nowMs())
        }
      });
      // P0-2：票务退款红字凭证旁路生成复式分录（借 收入 / 贷 银行），失败隔离
      try {
        await postJournalLines(ledger, { bizType: 'ticket_refund' }, tx);
      } catch (e) {
        console.error('[ticket-service] journal post failed (refund):', e && e.message);
      }
      const refund = await tx.ticketRefundV1.create({
        data: {
          id: newId('tref', 12),
          refundNo,
          orderId: order.id,
          orderNo: order.orderNo,
          eventId: order.eventId,
          sessionId: order.sessionId,
          refundType: 'full',
          amount: paid,
          feeAmount,
          splitRate,
          splitAmount,
          netAmount,
          channel: channel === 'original' ? 'original' : 'offline',
          status: 'succeeded',
          reason: text,
          requestedBy: operator || 'admin',
          approvedBy: operator || 'admin',
          externalRef: wxRefund ? wxRefund.refundId : null,
          voucherNo,
          ledgerId: ledger.id,
          seatsReleased: released,
          refundedAt: now,
          ts: BigInt(nowMs())
        }
      });
      realtime.bumpMany(['ticket'], { action: 'ticket_refund', orderNo: order.orderNo });
      return { refund: plainRefund(refund), order, duplicated: false, seatsReleased: released };
    });
  } catch (e) {
    // I-09：微信已出款但账务事务失败 → 产生 critical 告警，交财务人工兜底（钱已退，账未平）
    if (wxRefund) {
      try {
        const alerts = require('./finance-alerts');
        await alerts.raise({
          type: 'refund_ledger_failed',
          severity: 'critical',
          title: `票务原路退款已出款但账务未落账：${order.orderNo}`,
          detail:
            `微信退款单号 ${wxRefund.refundId || '-'}，退款额 ¥${paid}，错误：` +
            (e && e.message ? e.message : String(e)),
          bizType: 'ticket_order',
          bizId: order.id,
          amount: paid,
          fingerprint: `refund_ledger_failed|${order.orderNo}|${refundNo}`
        });
      } catch (_) {
        /* 告警失败不掩盖原始异常 */
      }
    }
    throw e;
  }
}

/** 退款单列表（后台） */
async function listRefunds(query) {
  const { page = 1, pageSize = 20, status, orderNo } = query || {};
  const where = {};
  if (status) {
    where.status = status;
  }
  if (orderNo) {
    where.orderNo = orderNo;
  }
  const take = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const skip = (Math.max(1, Number(page) || 1) - 1) * take;
  const [total, rows] = await Promise.all([
    prisma.ticketRefundV1.count({ where }),
    prisma.ticketRefundV1.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take })
  ]);
  return { total, rows: rows.map(plainRefund) };
}

/** 退款单详情（后台） */
async function getRefund(refundNo) {
  const row = await prisma.ticketRefundV1.findUnique({ where: { refundNo } });
  if (!row) {
    throw new BusinessError('TICKET_REFUND_NOT_FOUND', '退款单不存在');
  }
  return plainRefund(row);
}

// ---------------------------------------------------------------- 分账方案
const SPLIT_ROLE_KEYS = ['fee', 'platform', 'theatre'];
const SPLIT_ROLE_LABEL = { fee: '手续费', platform: '平台', theatre: '剧院' };
const DEFAULT_SPLIT_ROLES = [
  { key: 'fee', name: 'XX手续费', ratio: 0.006 },
  { key: 'platform', name: 'XX平台', ratio: 0.0994 },
  { key: 'theatre', name: '剧院', ratio: 0.8946 }
];
const toBp = ratio => Math.round(Number(ratio) * 10000);
const plainScheme = row => ({
  ...row,
  feeRatio: Number(row.feeRatio),
  platformRatio: Number(row.platformRatio),
  theatreRatio: Number(row.theatreRatio),
  roles: parseJson(row.rolesJson, [])
});

/** 校验三方角色：名称 1~40 字，比例 0~1 且最多 4 位小数，合计必须 100% */
function normalizeSplitRoles(input) {
  const list = Array.isArray(input) && input.length ? input : DEFAULT_SPLIT_ROLES;
  const map = {};
  for (const role of list) {
    const key = String((role && role.key) || '');
    if (!SPLIT_ROLE_KEYS.includes(key)) {
      throw new BusinessError('SPLIT_RATIO_INVALID', '分账角色仅支持手续费、平台、剧院');
    }
    if (map[key]) {
      throw new BusinessError('SPLIT_RATIO_INVALID', `分账角色「${SPLIT_ROLE_LABEL[key]}」重复`);
    }
    const name = String((role && role.name) || '').trim();
    if (!name || name.length > 40) {
      throw new BusinessError('SPLIT_RATIO_INVALID', '分账角色名称不能为空且不超过 40 字');
    }
    const ratio = Number(role.ratio);
    if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
      throw new BusinessError('SPLIT_RATIO_INVALID', `「${name}」比例需在 0% ~ 100% 之间`);
    }
    if (Math.abs(ratio * 10000 - Math.round(ratio * 10000)) > 1e-6) {
      throw new BusinessError('SPLIT_RATIO_INVALID', `「${name}」比例最多支持 4 位小数`);
    }
    map[key] = { key, name, ratio: Math.round(ratio * 10000) / 10000 };
  }
  if (!SPLIT_ROLE_KEYS.every(key => map[key])) {
    throw new BusinessError('SPLIT_RATIO_INVALID', '请完整配置手续费、平台、剧院三个分账角色');
  }
  const sumBp = SPLIT_ROLE_KEYS.reduce((s, key) => s + toBp(map[key].ratio), 0);
  if (sumBp !== 10000) {
    throw new BusinessError(
      'SPLIT_RATIO_INVALID',
      `手续费、平台、剧院三方比例合计必须为 100%（当前 ${(sumBp / 100).toFixed(2)}%）`
    );
  }
  return SPLIT_ROLE_KEYS.map(key => map[key]);
}

function splitSchemeRowData(roles) {
  const byKey = new Map(roles.map(r => [r.key, r]));
  return {
    rolesJson: JSON.stringify(roles),
    feeRatio: byKey.get('fee').ratio,
    platformRatio: byKey.get('platform').ratio,
    theatreRatio: byKey.get('theatre').ratio
  };
}

async function createSplitScheme(input, operator) {
  const name = String((input && input.name) || '').trim();
  if (!name || name.length > 40) {
    throw new BusinessError('SPLIT_SCHEME_NAME_INVALID', '方案名称不能为空且不超过 40 字');
  }
  const roles = normalizeSplitRoles(input.roles);
  const row = await prisma.ticketSplitSchemeV1.create({
    data: {
      id: newId('tss', 12),
      schemeNo:
        'TSS' +
        stamp() +
        nanoid(4)
          .toUpperCase()
          .replace(/[^0-9A-Z]/g, '0'),
      name,
      scope: 'ticket',
      ...splitSchemeRowData(roles),
      status: 'draft',
      version: 1,
      remark: input.remark ? String(input.remark).slice(0, 200) : null,
      createdBy: operator || 'admin',
      updatedBy: operator || 'admin',
      ts: BigInt(nowMs())
    }
  });
  return plainScheme(row);
}

async function updateSplitScheme(id, input, operator) {
  const row = await prisma.ticketSplitSchemeV1.findUnique({ where: { id } });
  if (!row) {
    throw new BusinessError('SPLIT_SCHEME_NOT_FOUND', '分账方案不存在');
  }
  if (row.status !== 'draft') {
    throw new BusinessError('SPLIT_SCHEME_STATUS', '仅草稿方案可修改');
  }
  const data = { updatedBy: operator || 'admin', ts: BigInt(nowMs()) };
  if (input.name != null) {
    const name = String(input.name).trim();
    if (!name || name.length > 40) {
      throw new BusinessError('SPLIT_SCHEME_NAME_INVALID', '方案名称不能为空且不超过 40 字');
    }
    data.name = name;
  }
  if (input.roles != null) {
    Object.assign(data, splitSchemeRowData(normalizeSplitRoles(input.roles)));
  }
  if (input.remark != null) {
    data.remark = String(input.remark).slice(0, 200);
  }
  const next = await prisma.ticketSplitSchemeV1.update({ where: { id }, data });
  return plainScheme(next);
}

async function listSplitSchemes(query) {
  const { page = 1, pageSize = 20, status } = query || {};
  const where = status ? { status } : {};
  const take = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const skip = (Math.max(1, Number(page) || 1) - 1) * take;
  const [total, rows, active] = await Promise.all([
    prisma.ticketSplitSchemeV1.count({ where }),
    prisma.ticketSplitSchemeV1.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.ticketSplitSchemeV1.findFirst({
      where: { status: 'active', scope: 'ticket' },
      orderBy: { effectiveAt: 'desc' }
    })
  ]);
  return { total, rows: rows.map(plainScheme), active: active ? plainScheme(active) : null };
}

async function getSplitScheme(id) {
  const row = await prisma.ticketSplitSchemeV1.findUnique({ where: { id } });
  if (!row) {
    throw new BusinessError('SPLIT_SCHEME_NOT_FOUND', '分账方案不存在');
  }
  return plainScheme(row);
}

async function getActiveSplitScheme() {
  const row = await prisma.ticketSplitSchemeV1.findFirst({
    where: { status: 'active', scope: 'ticket' },
    orderBy: { effectiveAt: 'desc' }
  });
  return row ? plainScheme(row) : null;
}

/** 发布方案：当前生效方案归档，本方案生效；版本号递增 */
async function publishSplitScheme(id, operator) {
  return txRun(async tx => {
    const row = await tx.ticketSplitSchemeV1.findUnique({ where: { id } });
    if (!row) {
      throw new BusinessError('SPLIT_SCHEME_NOT_FOUND', '分账方案不存在');
    }
    if (row.status === 'active') {
      return { scheme: plainScheme(row), duplicated: true };
    }
    if (row.status !== 'draft') {
      throw new BusinessError('SPLIT_SCHEME_STATUS', '仅草稿方案可发布');
    }
    const max = await tx.ticketSplitSchemeV1.aggregate({
      where: { status: { in: ['active', 'archived'] } },
      _max: { version: true }
    });
    await tx.ticketSplitSchemeV1.updateMany({
      where: { status: 'active', scope: 'ticket' },
      data: { status: 'archived', updatedBy: operator || 'admin', ts: BigInt(nowMs()) }
    });
    const next = await tx.ticketSplitSchemeV1.update({
      where: { id },
      data: {
        status: 'active',
        version: Number((max._max && max._max.version) || 0) + 1,
        effectiveAt: new Date(),
        publishedBy: operator || 'admin',
        updatedBy: operator || 'admin',
        ts: BigInt(nowMs())
      }
    });
    return { scheme: plainScheme(next), duplicated: false };
  });
}

/** 归档草稿方案（生效方案需先发布新方案替换，不允许直接归档） */
async function archiveSplitScheme(id, operator) {
  const row = await prisma.ticketSplitSchemeV1.findUnique({ where: { id } });
  if (!row) {
    throw new BusinessError('SPLIT_SCHEME_NOT_FOUND', '分账方案不存在');
  }
  if (row.status !== 'draft') {
    throw new BusinessError('SPLIT_SCHEME_STATUS', '仅草稿方案可归档');
  }
  const next = await prisma.ticketSplitSchemeV1.update({
    where: { id },
    data: { status: 'archived', updatedBy: operator || 'admin', ts: BigInt(nowMs()) }
  });
  return plainScheme(next);
}

/** 创建订单（使用已锁定座位） */
async function createOrder(input) {
  const { sessionId, holdToken, seatIds, customerName, phone, idCard, openid, remark } = input || {};
  const name = String(customerName || '').trim();
  const tel = String(phone || '').trim();
  if (!name || name.length > 30) {
    throw new BusinessError('TICKET_NAME_INVALID', '请填写取票人姓名');
  }
  if (!/^1[3-9]\d{9}$/.test(tel)) {
    throw new BusinessError('TICKET_PHONE_INVALID', '请填写正确的手机号');
  }
  if (!Array.isArray(seatIds) || !seatIds.length) {
    throw new BusinessError('TICKET_SEAT_EMPTY', '请先选择座位');
  }

  await expirePendingOrders().catch(() => {});
  const result = await txRun(async tx => {
    const session = await tx.ticketSessionV1.findUnique({ where: { id: sessionId } });
    if (!session) {
      throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
    }
    if (session.status !== 'onsale') {
      throw new BusinessError('TICKET_SESSION_CLOSED', '该场次已停止售票');
    }
    const event = await tx.ticketEventV1.findUnique({ where: { id: session.eventId } });
    if (!event || event.status !== 'published') {
      throw new BusinessError('TICKET_EVENT_NOT_FOUND', '演出未上架');
    }

    const now = new Date();
    const seats = await tx.ticketSeatV1.findMany({
      where: { id: { in: seatIds }, sessionId, holdToken, status: 'held', holdExpireAt: { gt: now } }
    });
    if (seats.length !== seatIds.length) {
      throw new BusinessError('TICKET_HOLD_EXPIRED', '座位锁定已过期，请重新选座');
    }
    if (event.identityRequired && !isValidIdCard(idCard)) {
      throw new BusinessError('TICKET_ID_REQUIRED', '公益性演出需实名预约，请填写有效的身份证号');
    }
    const idHash = event.identityRequired ? hashIdCard(idCard) : null;
    if (idHash) {
      const duplicated = await tx.ticketOrderV1.findFirst({
        where: {
          eventId: event.id,
          idCardHash: idHash,
          status: { in: ['paid', 'issued', 'checked_in'] }
        },
        select: { orderNo: true }
      });
      if (duplicated) {
        throw new BusinessError('TICKET_ID_DUPLICATED', '该身份证已预约本场公益演出，每人限约一次');
      }
    }

    const typeIds = Array.from(new Set(seats.map(s => s.ticketTypeId).filter(Boolean)));
    const types = await tx.ticketTypeV1.findMany({ where: { id: { in: typeIds } } });
    const typeMap = new Map(types.map(t => [t.id, t]));
    const groups = new Map();
    seats.forEach(seat => {
      const type = typeMap.get(seat.ticketTypeId);
      if (!type) {
        throw new BusinessError('TICKET_TYPE_INVALID', '座位未绑定有效票种');
      }
      const list = groups.get(type.id) || [];
      list.push(seat);
      groups.set(type.id, list);
    });
    let total = 0;
    for (const [typeId, list] of groups) {
      const type = typeMap.get(typeId);
      if (type.saleStatus !== 'onsale') {
        throw new BusinessError('TICKET_TYPE_STOPPED', `票种「${type.name}」已停售`);
      }
      if (list.length < type.minPerOrder || list.length > type.maxPerOrder) {
        throw new BusinessError(
          'TICKET_TYPE_LIMIT',
          `票种「${type.name}」限购 ${type.minPerOrder}-${type.maxPerOrder} 张`
        );
      }
      if (Number(type.sold) + list.length > Number(type.inventory)) {
        throw new BusinessError('TICKET_STOCK_NOT_ENOUGH', `票种「${type.name}」余票不足`);
      }
      total += round2(Number(type.price) * list.length);
    }
    total = round2(total);
    const payable = event.freeFlag || event.type === 'public_welfare' ? 0 : total;
    // 免费/公益订单同样先落为 pending_payment，随后统一走 settleOrder 完成出票、座位转已售、
    // 票种销量与财务分录；若初始即写 issued，会被 settleOrder 的幂等分支当成“已出票”跳过全流程。
    const status = 'pending_payment';
    const expireAt = new Date(Date.now() + ORDER_TTL_MINUTES * 60 * 1000);
    const orderNo =
      'T' +
      stamp() +
      nanoid(6)
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '0');
    const order = await tx.ticketOrderV1.create({
      data: {
        id: newId('tord', 12),
        orderNo,
        eventId: event.id,
        sessionId: session.id,
        orderType: event.type,
        channel: 'miniapp',
        customerName: name,
        phone: tel,
        openid: openid ? String(openid).slice(0, 64) : null,
        idCardMasked: idHash ? maskIdCard(idCard) : null,
        idCardHash: idHash,
        status,
        totalAmount: total,
        discountAmount: 0,
        payableAmount: payable,
        paidAmount: 0,
        feeAmount: 0,
        splitRate: Number(event.splitRate) || 1,
        splitAmount: 0,
        netAmount: 0,
        paymentMethod: null,
        expireAt,
        remark: remark ? String(remark).slice(0, 200) : null,
        ts: BigInt(nowMs())
      }
    });
    const itemRows = [];
    for (const [typeId, list] of groups) {
      const type = typeMap.get(typeId);
      itemRows.push(
        await tx.ticketOrderItemV1.create({
          data: {
            id: newId('toi', 12),
            orderId: order.id,
            ticketTypeId: typeId,
            ticketName: type.name,
            unitPrice: Number(type.price),
            quantity: list.length,
            seatLabels: list.map(s => s.seatLabel).join('、'),
            subtotal: round2(Number(type.price) * list.length),
            ts: BigInt(nowMs())
          }
        })
      );
    }
    await tx.ticketSeatV1.updateMany({
      where: { id: { in: seatIds }, status: 'held', holdToken },
      data: { orderId: order.id, holdExpireAt: expireAt, ts: BigInt(nowMs()) }
    });

    if (payable <= 0) {
      const settled = await settleOrder(tx, order, { transactionId: 'FREE', paymentMethod: 'free' });
      return { order: plainOrder(settled.order), tickets: settled.tickets, free: true, openid: openid || null };
    }
    return { order: plainOrder(order), tickets: [], free: false, openid: openid || null, orderItems: itemRows };
  });

  // 订阅消息：预约提交成功（旁路通知，失败不影响下单结果）
  wxSubscribe.notifyOrderSuccess(result.order.orderNo).catch(() => {});
  return result;
}

/** 线下收款二维码（优先票务专用配置，其次复用软件购买收款码，最后回落到站点默认图） */
function manualPayInfo() {
  return {
    payMode: 'qr_manual',
    qrUrl: String(
      runtimeConfig.getStr('TICKET_PAY_QR_URL') ||
        runtimeConfig.getStr('SOFTWARE_SELF_ORDER_QR_URL') ||
        '/uploads/payment-qr.png'
    ).trim(),
    payee: String(runtimeConfig.getStr('TICKET_PAY_PAYEE') || '秦安县秦剧团文化演出有限公司').trim()
  };
}

/** 线下收款：延长订单与座位锁有效期，并标记支付方式为 offline（供两端识别待确认收款） */
async function extendManualPaymentWindow(order) {
  const target = new Date(Date.now() + MANUAL_PAY_TTL_MINUTES * 60 * 1000);
  if (new Date(order.expireAt).getTime() >= Date.now() + (MANUAL_PAY_TTL_MINUTES - 60) * 60 * 1000) {
    return order.expireAt;
  }
  return txRun(async tx => {
    const seats = await tx.ticketSeatV1.findMany({
      where: { orderId: order.id, status: 'held' },
      select: { id: true }
    });
    if (seats.length) {
      await tx.ticketSeatV1.updateMany({
        where: { id: { in: seats.map(s => s.id) }, status: 'held' },
        data: { holdExpireAt: target, ts: BigInt(nowMs()) }
      });
    }
    const updated = await tx.ticketOrderV1.update({
      where: { id: order.id },
      data: { expireAt: target, paymentMethod: 'offline', ts: BigInt(nowMs()) }
    });
    return updated.expireAt;
  });
}

/** 支付：微信 JSAPI 参数；未配置支付时按环境回退模拟支付/线下收款 */
async function preparePayment(orderNo, openid) {
  const order = await prisma.ticketOrderV1.findUnique({ where: { orderNo } });
  if (!order) {
    throw new BusinessError('TICKET_ORDER_NOT_FOUND', '订单不存在');
  }
  if (['issued', 'paid', 'checked_in'].includes(order.status)) {
    throw new BusinessError('TICKET_ORDER_PAID', '订单已支付，请勿重复支付');
  }
  if (order.status !== 'pending_payment') {
    throw new BusinessError('TICKET_ORDER_STATUS', '订单当前状态不可支付');
  }
  const amountFen = fen(order.payableAmount);
  if (amountFen <= 0) {
    throw new BusinessError('TICKET_ORDER_FREE', '免费订单无需支付');
  }

  const wxpay = require('./wechat-pay');
  const mockAllowed = env.NODE_ENV !== 'production' && (env.TICKET_PAY_MOCK || !wxpay.isPayEnabled());
  if (mockAllowed) {
    return { mock: true, orderNo: order.orderNo, amount: Number(order.payableAmount) };
  }
  if (!wxpay.isPayEnabled()) {
    // 生产环境未开通微信支付时回退线下收款（收款码/售票窗口），订单保留 24 小时，
    // 由工作人员在后台「票务订单」确认收款后统一出票；核心资金与出票仍走 settleOrder。
    const expireAt = await extendManualPaymentWindow(order);
    return {
      manual: true,
      orderNo: order.orderNo,
      amount: Number(order.payableAmount),
      expireAt,
      ...manualPayInfo()
    };
  }
  const event = await prisma.ticketEventV1.findUnique({ where: { id: order.eventId } });
  const { prepayId } = await wxpay.createJsapiOrder({
    outTradeNo: order.orderNo,
    description: `${(event && event.title) || '演出票务'}-${order.orderNo}`,
    amountFen,
    openid
  });
  return {
    mock: false,
    orderNo: order.orderNo,
    amount: Number(order.payableAmount),
    payParams: wxpay.buildMiniProgramPayParams(prepayId)
  };
}

/** 支付成功落库（回调与模拟支付共用，天然幂等） */
async function confirmPayment(orderNo, { transactionId, paymentMethod } = {}) {
  const order = await prisma.ticketOrderV1.findUnique({ where: { orderNo } });
  if (!order) {
    throw new BusinessError('TICKET_ORDER_NOT_FOUND', '订单不存在');
  }
  if (['issued', 'paid', 'checked_in'].includes(order.status)) {
    const tickets = await prisma.ticketETicketV1.findMany({ where: { orderId: order.id } });
    return { order, tickets, duplicated: true };
  }
  const settled = await txRun(async tx => {
    const result = await settleOrder(tx, order, {
      transactionId: transactionId || 'MOCK' + Date.now(),
      paymentMethod: paymentMethod || 'wxpay'
    });
    return result;
  });
  if (!settled.duplicated) {
    realtime.bump('seat', { sessionId: order.sessionId, reason: 'order_paid' });
    realtime.bump('ticket', { orderNo, reason: 'order_paid' });
    // 订阅消息：支付成功（免费/零元订单在服务内部跳过）
    wxSubscribe.notifyOrderPaid(orderNo).catch(() => {});
  }
  return settled;
}

/**
 * 我的票：订单 + 电子票
 * 归属以微信身份（openid）为准，phone 仅作为可选的附加筛选条件；
 * 禁止仅凭手机号枚举他人订单。
 */
async function listMyOrders(openid, phone) {
  const wxOpenid = String(openid || '').trim();
  if (!wxOpenid) {
    throw new BusinessError('TICKET_ORDER_FORBIDDEN', '请先微信登录后查看票券');
  }
  const where = { openid: wxOpenid };
  const tel = String(phone || '').trim();
  if (tel) {
    if (!/^1[3-9]\d{9}$/.test(tel)) {
      throw new BusinessError('TICKET_PHONE_INVALID', '请填写正确的手机号');
    }
    where.phone = tel;
  }
  await expirePendingOrders().catch(() => {});
  const orders = await prisma.ticketOrderV1.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 100
  });
  const tickets = await prisma.ticketETicketV1.findMany({
    where: { orderId: { in: orders.map(o => o.id) } },
    orderBy: { issuedAt: 'asc' }
  });
  const events = await prisma.ticketEventV1.findMany({
    where: { id: { in: Array.from(new Set(orders.map(o => o.eventId))) } }
  });
  const sessions = await prisma.ticketSessionV1.findMany({
    where: { id: { in: Array.from(new Set(orders.map(o => o.sessionId))) } }
  });
  const venues = await prisma.ticketVenueV1.findMany({
    where: { id: { in: sessions.map(s => s.venueId).filter(Boolean) } }
  });
  const eventMap = new Map(events.map(e => [e.id, e]));
  const sessionMap = new Map(sessions.map(s => [s.id, s]));
  const venueMap = new Map(venues.map(v => [v.id, v]));
  return orders.map(o => {
    const list = tickets.filter(t => t.orderId === o.id);
    const session = sessionMap.get(o.sessionId);
    const venue = session && session.venueId ? venueMap.get(session.venueId) : null;
    const event = eventMap.get(o.eventId);
    return {
      orderNo: o.orderNo,
      status: o.status,
      orderType: o.orderType,
      typeLabel: TYPE_LABEL[o.orderType] || o.orderType,
      title: event ? event.title : '',
      posterUrl: event ? event.posterUrl : '',
      startAt: session ? session.startAt : null,
      endAt: session ? session.endAt : null,
      venueName: venue ? venue.name : '',
      venueAddress: venue ? [venue.district, venue.address].filter(Boolean).join('') : '',
      seatLabels: list
        .map(t => t.seatLabel)
        .filter(Boolean)
        .join('、'),
      quantity: list.length,
      payableAmount: Number(o.payableAmount),
      paidAmount: Number(o.paidAmount),
      freeFlag: !!event && event.freeFlag,
      expireAt: o.expireAt,
      createdAt: o.createdAt,
      tickets: list.map(t => ({
        ticketNo: t.ticketNo,
        seatLabel: t.seatLabel,
        status: t.status,
        qrPayload: t.qrPayload,
        issuedAt: t.issuedAt
      }))
    };
  });
}

/** 订单归属校验：优先微信身份（openid），兼容旧订单/网页端按手机号校验 */
function assertOrderOwner(order, phone, openid) {
  const wxOpenid = String(openid || '').trim();
  if (wxOpenid && order.openid && order.openid === wxOpenid) {
    return;
  }
  const tel = String(phone || '').trim();
  if (!wxOpenid && !tel) {
    throw new BusinessError('TICKET_ORDER_FORBIDDEN', '请先微信登录或填写下单手机号后查看');
  }
  if (tel && tel === order.phone) {
    return;
  }
  throw new BusinessError('TICKET_ORDER_FORBIDDEN', '无权查看该订单');
}

async function getOrderDetail(orderNo, { phone, openid } = {}) {
  const order = await prisma.ticketOrderV1.findUnique({ where: { orderNo } });
  if (!order) {
    throw new BusinessError('TICKET_ORDER_NOT_FOUND', '订单不存在');
  }
  // 订单详情含姓名/手机号/座位，必须校验归属，避免仅凭订单号泄露个人信息
  assertOrderOwner(order, phone, openid);
  const items = await prisma.ticketOrderItemV1.findMany({ where: { orderId: order.id } });
  const tickets = await prisma.ticketETicketV1.findMany({ where: { orderId: order.id } });
  const event = await prisma.ticketEventV1.findUnique({ where: { id: order.eventId } });
  const session = await prisma.ticketSessionV1.findUnique({ where: { id: order.sessionId } });
  const venue =
    session && session.venueId ? await prisma.ticketVenueV1.findUnique({ where: { id: session.venueId } }) : null;
  return {
    orderNo: order.orderNo,
    status: order.status,
    orderType: order.orderType,
    typeLabel: TYPE_LABEL[order.orderType] || order.orderType,
    customerName: order.customerName,
    phone: order.phone,
    idCardMasked: order.idCardMasked,
    totalAmount: Number(order.totalAmount),
    payableAmount: Number(order.payableAmount),
    paidAmount: Number(order.paidAmount),
    feeAmount: Number(order.feeAmount),
    splitAmount: Number(order.splitAmount),
    freeFlag: !!event && event.freeFlag,
    expireAt: order.expireAt,
    paidAt: order.paidAt,
    paymentMethod: order.paymentMethod || null,
    createdAt: order.createdAt,
    event: event
      ? { id: event.id, title: event.title, posterUrl: event.posterUrl, typeLabel: TYPE_LABEL[event.type] }
      : null,
    session: session ? { id: session.id, startAt: session.startAt, endAt: session.endAt } : null,
    venue: venue
      ? {
          name: venue.name,
          address: [venue.province, venue.city, venue.district, venue.address].filter(Boolean).join('')
        }
      : null,
    items: items.map(i => ({
      ticketName: i.ticketName,
      unitPrice: Number(i.unitPrice),
      quantity: i.quantity,
      seatLabels: i.seatLabels,
      subtotal: Number(i.subtotal)
    })),
    tickets: tickets.map(t => ({
      ticketNo: t.ticketNo,
      seatLabel: t.seatLabel,
      status: t.status,
      qrPayload: t.qrPayload,
      issuedAt: t.issuedAt
    }))
  };
}

/** 释放待支付订单占用的座位并关闭订单（客户端取消与管理端取消共用） */
async function cancelPendingOrder(order) {
  if (order.status !== 'pending_payment') {
    throw new BusinessError('TICKET_ORDER_STATUS', '仅待支付订单可取消');
  }
  return txRun(async tx => {
    const seats = await tx.ticketSeatV1.findMany({ where: { orderId: order.id, status: 'held' } });
    if (seats.length) {
      await tx.ticketSeatV1.updateMany({
        where: { id: { in: seats.map(s => s.id) }, status: 'held' },
        data: { status: 'available', orderId: null, holdToken: null, holdExpireAt: null, ts: BigInt(nowMs()) }
      });
      await tx.ticketSessionV1.update({
        where: { id: order.sessionId },
        data: { heldSeats: { decrement: seats.length }, rowVersion: { increment: 1 }, ts: BigInt(nowMs()) }
      });
    }
    realtime.bump('seat', { sessionId: order.sessionId, reason: 'order_cancelled' });
    return tx.ticketOrderV1.update({
      where: { id: order.id },
      data: { status: 'cancelled', cancelledAt: new Date(), ts: BigInt(nowMs()) }
    });
  });
}

async function cancelOrder(orderNo, { phone, openid } = {}) {
  const order = await prisma.ticketOrderV1.findUnique({ where: { orderNo } });
  if (!order) {
    throw new BusinessError('TICKET_ORDER_NOT_FOUND', '订单不存在');
  }
  assertOrderOwner(order, phone, openid);
  return cancelPendingOrder(order);
}

/** 管理端取消订单（无需归属校验；仅待支付可取消） */
async function cancelOrderByAdmin(orderNo) {
  const order = await prisma.ticketOrderV1.findUnique({ where: { orderNo } });
  if (!order) {
    throw new BusinessError('TICKET_ORDER_NOT_FOUND', '订单不存在');
  }
  return cancelPendingOrder(order);
}

/** 管理端确认线下收款：与微信回调共用 settleOrder，保证出票、座位、财务完全一致且幂等 */
async function adminConfirmPayment(orderNo, { transactionId, operator } = {}) {
  const order = await prisma.ticketOrderV1.findUnique({ where: { orderNo } });
  if (!order) {
    throw new BusinessError('TICKET_ORDER_NOT_FOUND', '订单不存在');
  }
  if (['issued', 'paid', 'checked_in'].includes(order.status)) {
    const tickets = await prisma.ticketETicketV1.findMany({ where: { orderId: order.id } });
    return { order, tickets, duplicated: true };
  }
  if (order.status !== 'pending_payment') {
    throw new BusinessError('TICKET_ORDER_STATUS', '订单当前状态不可确认收款');
  }
  return confirmPayment(orderNo, {
    transactionId: transactionId || `OFFLINE${stamp()}${operator ? '-' + String(operator).slice(0, 12) : ''}`,
    paymentMethod: 'offline'
  });
}

/** 验票核销 */
async function checkIn(qrPayload, { operator, gate } = {}) {
  const parsed = parseQrPayload(qrPayload);
  /**
   * 拒绝类结果（重复核销 / 票状态异常）需要保留审计记录：
   * 事务内 throw 会回滚已写入的核销记录，故改为提交后统一抛出业务异常。
   */
  const result = await txRun(async tx => {
    const ticket = await tx.ticketETicketV1.findUnique({ where: { ticketNo: parsed.ticketNo } });
    if (!ticket) {
      throw new BusinessError('TICKET_NOT_FOUND', '电子票不存在');
    }
    const session = await tx.ticketSessionV1.findUnique({ where: { id: ticket.sessionId } });
    if (!session) {
      throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
    }
    const now = new Date();
    const checkInBase = {
      id: newId('tci', 12),
      ticketNo: ticket.ticketNo,
      orderId: ticket.orderId,
      sessionId: ticket.sessionId,
      checkedAt: now,
      operator: operator || 'system',
      gate: gate || null,
      method: 'qr',
      ts: BigInt(nowMs())
    };
    if (ticket.status === 'used') {
      await tx.ticketCheckInV1.create({
        data: {
          ...checkInBase,
          result: 'duplicate',
          remark: `重复核销，首次核销时间 ${ticket.usedAt ? ticket.usedAt.toISOString() : '-'}`
        }
      });
      return { rejected: 'TICKET_ALREADY_USED', message: '该票已核销', detail: { usedAt: ticket.usedAt } };
    }
    if (ticket.status !== 'valid') {
      await tx.ticketCheckInV1.create({
        data: { ...checkInBase, result: 'invalid', remark: `票状态 ${ticket.status}` }
      });
      return { rejected: 'TICKET_INVALID_STATUS', message: '该票当前状态不可核销' };
    }
    if (session.endAt && now > new Date(session.endAt.getTime() + 2 * 60 * 60 * 1000)) {
      throw new BusinessError('TICKET_SESSION_ENDED', '场次已结束，无法核销');
    }
    const updated = await tx.ticketETicketV1.update({
      where: { id: ticket.id },
      data: { status: 'used', usedAt: now, checkedBy: operator || 'system', gate: gate || null, ts: BigInt(nowMs()) }
    });
    await tx.ticketCheckInV1.create({ data: { ...checkInBase, result: 'success' } });
    return { ticket: updated, session, seatLabel: ticket.seatLabel };
  });
  if (result.rejected) {
    throw new BusinessError(result.rejected, result.message, result.detail);
  }
  return result;
}

/**
 * 管理端：撤销核销（异常处理）
 * 仅允许对 result=success 的记录撤销；票状态回到 valid，并追加一条 result=revoked 的核销日志。
 */
async function revokeCheckIn(checkInId, { operator, reason } = {}) {
  const log = await prisma.ticketCheckInV1.findUnique({ where: { id: String(checkInId || '') } });
  if (!log) {
    throw new BusinessError('TICKET_CHECKIN_NOT_FOUND', '核销记录不存在');
  }
  if (log.result !== 'success') {
    throw new BusinessError('TICKET_CHECKIN_NOT_REVOCABLE', '仅成功核销记录可撤销');
  }
  const ticket = await prisma.ticketETicketV1.findUnique({ where: { ticketNo: log.ticketNo } });
  if (!ticket) {
    throw new BusinessError('TICKET_NOT_FOUND', '电子票不存在');
  }
  if (ticket.status !== 'used') {
    throw new BusinessError('TICKET_CHECKIN_NOT_REVOCABLE', '该票当前不是已核销状态');
  }
  const now = new Date();
  return txRun(async tx => {
    const updated = await tx.ticketETicketV1.update({
      where: { id: ticket.id },
      data: { status: 'valid', usedAt: null, checkedBy: null, gate: null, ts: BigInt(nowMs()) }
    });
    await tx.ticketCheckInV1.create({
      data: {
        id: newId('tci', 12),
        ticketNo: log.ticketNo,
        orderId: log.orderId,
        sessionId: log.sessionId,
        checkedAt: now,
        operator: operator || 'admin',
        gate: null,
        method: 'manual',
        result: 'revoked',
        remark: String(reason || '后台撤销核销').slice(0, 200),
        ts: BigInt(nowMs())
      }
    });
    return updated;
  });
}

/** 管理端：场馆创建/更新 */
async function upsertVenue(input) {
  const data = {
    venueNo: input.venueNo || 'V' + stamp() + nanoid(4).toUpperCase(),
    name: String(input.name || '').trim(),
    province: input.province || null,
    city: input.city || null,
    district: input.district || null,
    address: String(input.address || '').trim(),
    latitude: input.latitude == null ? null : Number(input.latitude),
    longitude: input.longitude == null ? null : Number(input.longitude),
    contactName: input.contactName || null,
    contactPhone: input.contactPhone || null,
    facilitiesJson: input.facilities ? JSON.stringify(input.facilities) : null,
    transportJson: input.transport ? JSON.stringify(input.transport) : null,
    arrivalGuide: input.arrivalGuide || null,
    capacity: Number(input.capacity) || 0,
    status: input.status || 'active',
    remark: input.remark || null,
    ts: BigInt(nowMs())
  };
  // 场馆座位布局模板：未传则保留原值，避免编辑基础信息时误清空
  if (input.layout !== undefined) {
    data.layoutJson = input.layout ? JSON.stringify(input.layout) : null;
  } else if (input.layoutJson !== undefined) {
    data.layoutJson = input.layoutJson ? String(input.layoutJson) : null;
  }
  if (!data.name || !data.address) {
    throw new BusinessError('TICKET_VENUE_INVALID', '场馆名称与地址不能为空');
  }
  if (input.id) {
    return prisma.ticketVenueV1.update({ where: { id: input.id }, data });
  }
  return prisma.ticketVenueV1.create({ data: { id: newId('tven', 12), ...data } });
}

async function getVenueDetail(venueId) {
  const venue = await prisma.ticketVenueV1.findUnique({ where: { id: venueId } });
  if (!venue) {
    throw new BusinessError('TICKET_VENUE_NOT_FOUND', '场馆不存在');
  }
  return {
    id: venue.id,
    name: venue.name,
    province: venue.province,
    city: venue.city,
    district: venue.district,
    address: [venue.province, venue.city, venue.district, venue.address].filter(Boolean).join(''),
    latitude: venue.latitude,
    longitude: venue.longitude,
    contactName: venue.contactName,
    contactPhone: venue.contactPhone,
    facilities: parseJson(venue.facilitiesJson, []),
    transport: parseJson(venue.transportJson, []),
    arrivalGuide: venue.arrivalGuide || '',
    layout: parseJson(venue.layoutJson, null),
    capacity: venue.capacity
  };
}

/**
 * 管理端：按场馆/场次布局生成或补齐座位池（幂等）
 * 规则：
 *   - 已存在的座位（任意状态）不修改、不删除；
 *   - 仅补插缺失座位；
 *   - totalSeats 以实际座位总数为准。
 */
async function generateSeats(sessionId, { layout } = {}) {
  const session = await prisma.ticketSessionV1.findUnique({ where: { id: sessionId } });
  if (!session) {
    throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
  }
  let finalLayout = layout || parseJson(session.layoutJson, null);
  if (!finalLayout && session.venueId) {
    const venue = await prisma.ticketVenueV1.findUnique({ where: { id: session.venueId } });
    finalLayout = venue ? parseJson(venue.layoutJson, null) : null;
  }
  if (!finalLayout || !Array.isArray(finalLayout.areas) || !finalLayout.areas.length) {
    throw new BusinessError('TICKET_LAYOUT_EMPTY', '该场次与场馆均未配置座位布局');
  }
  const types = await prisma.ticketTypeV1.findMany({ where: { sessionId } });
  const rows = buildSeatRows(finalLayout, types).map(seat => ({ ...seat, sessionId }));
  const existing = await prisma.ticketSeatV1.findMany({
    where: { sessionId },
    select: { areaCode: true, rowLabel: true, seatNo: true }
  });
  const existedKeys = new Set(existing.map(s => seatKey(s)));
  const missing = rows.filter(seat => !existedKeys.has(seatKey(seat)));
  if (missing.length) {
    await prisma.ticketSeatV1.createMany({ data: missing });
  }
  const total = existing.length + missing.length;
  await prisma.ticketSessionV1.update({
    where: { id: sessionId },
    data: {
      layoutJson: JSON.stringify(finalLayout),
      totalSeats: total,
      rowVersion: { increment: 1 },
      ts: BigInt(nowMs())
    }
  });
  realtime.bump('seat', { sessionId, created: missing.length });
  return { sessionId, created: missing.length, existed: existing.length, total };
}

/** 管理端：座位图（含购票客户信息，手机号脱敏） */
async function adminSeatMap(sessionId) {
  const session = await prisma.ticketSessionV1.findUnique({ where: { id: sessionId } });
  if (!session) {
    throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
  }
  const seats = await prisma.ticketSeatV1.findMany({
    where: { sessionId },
    orderBy: [{ areaCode: 'asc' }, { rowLabel: 'asc' }, { seatNo: 'asc' }]
  });
  const orderIds = Array.from(new Set(seats.map(s => s.orderId).filter(Boolean)));
  const orders = orderIds.length
    ? await prisma.ticketOrderV1.findMany({
        where: { id: { in: orderIds } },
        select: {
          id: true,
          orderNo: true,
          customerName: true,
          phone: true,
          status: true,
          paidAmount: true,
          paidAt: true
        }
      })
    : [];
  const orderMap = new Map(orders.map(o => [o.id, o]));
  const types = await prisma.ticketTypeV1.findMany({ where: { sessionId } });
  const typeMap = new Map(types.map(t => [t.id, t]));
  const maskPhone = phone => {
    const text = String(phone || '');
    return /^\d{11}$/.test(text) ? text.slice(0, 3) + '****' + text.slice(-4) : text ? '******' : '';
  };
  return {
    session: {
      id: session.id,
      sessionNo: session.sessionNo,
      startAt: session.startAt,
      status: session.status,
      layout: parseJson(session.layoutJson, null),
      rowVersion: session.rowVersion
    },
    stats: await seatStats(sessionId),
    seats: seats.map(s => {
      const order = s.orderId ? orderMap.get(s.orderId) : null;
      const type = s.ticketTypeId ? typeMap.get(s.ticketTypeId) : null;
      return {
        id: s.id,
        key: seatKey(s),
        areaCode: s.areaCode,
        areaName: s.areaName || s.areaCode,
        row: s.rowLabel,
        no: s.seatNo,
        label: s.seatLabel,
        status: s.status,
        ticketTypeName: type ? type.name : '',
        price: type ? Number(type.price) : 0,
        order: order
          ? {
              orderNo: order.orderNo,
              customerName: order.customerName,
              phoneMasked: maskPhone(order.phone),
              status: order.status,
              paidAmount: Number(order.paidAmount || 0),
              paidAt: order.paidAt
            }
          : null
      };
    })
  };
}

/** 管理端：创建演出 */
async function createEvent(input) {
  const type = input.type;
  if (!TYPE_LABEL[type]) {
    throw new BusinessError('TICKET_EVENT_TYPE', '演出类型仅支持庙会/商业/公益');
  }
  const eventNo = input.eventNo || 'EV' + stamp() + nanoid(4).toUpperCase();
  return prisma.ticketEventV1.create({
    data: {
      id: newId('tev', 12),
      eventNo,
      type,
      title: String(input.title || '').trim(),
      subtitle: input.subtitle || null,
      posterUrl: input.posterUrl || null,
      description: input.description || null,
      organizer: input.organizer || '秦安县秦剧团文化演出有限公司',
      contactPhone: input.contactPhone || null,
      freeFlag: type === 'public_welfare' ? true : !!input.freeFlag,
      identityRequired: type === 'public_welfare' ? true : !!input.identityRequired,
      feeRate: input.feeRate == null ? 0.006 : Number(input.feeRate),
      splitRate: input.splitRate == null ? 1 : Number(input.splitRate),
      status: input.status || 'published',
      ts: BigInt(nowMs())
    }
  });
}

async function updateEventStatus(id, status) {
  if (!['draft', 'published', 'closed'].includes(status)) {
    throw new BusinessError('TICKET_EVENT_STATUS', '演出状态不合法');
  }
  return prisma.ticketEventV1.update({ where: { id }, data: { status, ts: BigInt(nowMs()) } });
}

/** 管理端：编辑演出基础信息（剧目名称、简介、主办方、费率、发布状态等） */
async function updateEvent(id, input) {
  const current = await prisma.ticketEventV1.findUnique({ where: { id } });
  if (!current) {
    throw new BusinessError('TICKET_EVENT_NOT_FOUND', '演出不存在');
  }
  const data = { ts: BigInt(nowMs()) };
  if (input.type != null) {
    if (!TYPE_LABEL[input.type]) {
      throw new BusinessError('TICKET_EVENT_TYPE', '演出类型仅支持庙会/商业/公益');
    }
    data.type = input.type;
  }
  if (input.title != null) {
    const title = String(input.title).trim();
    if (!title) {
      throw new BusinessError('TICKET_EVENT_TITLE', '演出名称不能为空');
    }
    data.title = title;
  }
  ['subtitle', 'posterUrl', 'description', 'organizer', 'contactPhone'].forEach(k => {
    if (input[k] != null) {
      data[k] = String(input[k]).trim() || null;
    }
  });
  const nextType = data.type || current.type;
  if (input.freeFlag != null) {
    data.freeFlag = nextType === 'public_welfare' ? true : !!input.freeFlag;
  }
  if (input.identityRequired != null) {
    data.identityRequired = nextType === 'public_welfare' ? true : !!input.identityRequired;
  }
  if (nextType === 'public_welfare') {
    data.freeFlag = true;
    data.identityRequired = true;
  }
  if (input.feeRate != null) {
    data.feeRate = Math.min(0.2, Math.max(0, Number(input.feeRate) || 0));
  }
  if (input.splitRate != null) {
    data.splitRate = Math.min(1, Math.max(0, Number(input.splitRate) || 0));
  }
  if (input.status != null) {
    if (!['draft', 'published', 'closed'].includes(input.status)) {
      throw new BusinessError('TICKET_EVENT_STATUS', '演出状态不合法');
    }
    data.status = input.status;
  }
  return prisma.ticketEventV1.update({ where: { id }, data });
}

/** 管理端：编辑场次（时间、场馆、开售时间、状态、备注） */
async function updateSession(id, input) {
  const current = await prisma.ticketSessionV1.findUnique({ where: { id } });
  if (!current) {
    throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
  }
  const data = { rowVersion: { increment: 1 }, ts: BigInt(nowMs()) };
  const parseTime = (value, label) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) {
      throw new BusinessError('TICKET_SESSION_TIME', `${label}格式不正确`);
    }
    return d;
  };
  if (input.startAt != null) {
    data.startAt = parseTime(input.startAt, '开始时间');
  }
  if (input.endAt != null) {
    data.endAt = parseTime(input.endAt, '结束时间');
  }
  const startAt = data.startAt || current.startAt;
  const endAt = data.endAt || current.endAt;
  if (endAt <= startAt) {
    throw new BusinessError('TICKET_SESSION_TIME', '结束时间必须晚于开始时间');
  }
  if (input.doorsOpenAt != null) {
    data.doorsOpenAt = input.doorsOpenAt ? parseTime(input.doorsOpenAt, '开场时间') : null;
  }
  if (input.salesStartAt != null) {
    data.salesStartAt = input.salesStartAt ? parseTime(input.salesStartAt, '开售时间') : null;
  }
  if (input.salesEndAt != null) {
    data.salesEndAt = input.salesEndAt ? parseTime(input.salesEndAt, '停售时间') : null;
  }
  if (data.salesStartAt && data.salesEndAt && data.salesEndAt <= data.salesStartAt) {
    throw new BusinessError('TICKET_SESSION_TIME', '停售时间必须晚于开售时间');
  }
  if (input.venueId !== undefined) {
    if (input.venueId) {
      const venue = await prisma.ticketVenueV1.findUnique({ where: { id: input.venueId } });
      if (!venue) {
        throw new BusinessError('TICKET_VENUE_NOT_FOUND', '场馆不存在');
      }
    }
    data.venueId = input.venueId || null;
  }
  if (input.status != null) {
    if (!['onsale', 'closed', 'cancelled', 'finished'].includes(input.status)) {
      throw new BusinessError('TICKET_SESSION_STATUS', '场次状态不合法');
    }
    data.status = input.status;
  }
  if (input.remark !== undefined) {
    data.remark = String(input.remark || '').trim() || null;
  }
  return prisma.ticketSessionV1.update({ where: { id }, data });
}

/**
 * 管理端：场次票价与座位区域绑定（实时生效）
 * payload: { ticketTypes: [{ id?, name, price, inventory, minPerOrder, maxPerOrder, saleStatus, description }],
 *            areas: [{ areaCode, ticketTypeName }] }
 * 规则：按 id 或名称匹配更新票种；未匹配则新建；区域绑定变更后同步刷新该区域全部座位的 ticketTypeId。
 */
async function updateSessionPricing(sessionId, payload = {}) {
  const inputTypes = Array.isArray(payload.ticketTypes) ? payload.ticketTypes : [];
  const inputAreas = Array.isArray(payload.areas) ? payload.areas : [];
  if (!inputTypes.length && !inputAreas.length) {
    throw new BusinessError('TICKET_PRICING_EMPTY', '请提交票种或区域票价配置');
  }
  return txRun(async tx => {
    const session = await tx.ticketSessionV1.findUnique({ where: { id: sessionId } });
    if (!session) {
      throw new BusinessError('TICKET_SESSION_NOT_FOUND', '场次不存在');
    }
    const existing = await tx.ticketTypeV1.findMany({ where: { sessionId }, orderBy: { sortOrder: 'asc' } });
    const byId = new Map(existing.map(t => [t.id, t]));
    const byName = new Map(existing.map(t => [t.name, t]));
    let sortSeq = existing.length;

    for (let i = 0; i < inputTypes.length; i += 1) {
      const t = inputTypes[i] || {};
      const name = String(t.name || '').trim();
      if (!name) {
        throw new BusinessError('TICKET_TYPE_NAME', '票种名称不能为空');
      }
      const target = (t.id && byId.get(t.id)) || byName.get(name);
      const price = t.price == null ? undefined : Number(t.price);
      if (price != null && (Number.isNaN(price) || price < 0)) {
        throw new BusinessError('TICKET_TYPE_PRICE', `「${name}」价格不合法`);
      }
      if (target) {
        const sold = Number(target.sold) || 0;
        const inventory = t.inventory == null ? undefined : Number(t.inventory);
        if (inventory != null && (Number.isNaN(inventory) || inventory < sold)) {
          throw new BusinessError('TICKET_TYPE_INVENTORY', `「${name}」库存不能小于已售 ${sold} 张`);
        }
        const updated = await tx.ticketTypeV1.update({
          where: { id: target.id },
          data: {
            name,
            price: price == null ? target.price : price,
            inventory: inventory == null ? target.inventory : inventory,
            minPerOrder: t.minPerOrder == null ? target.minPerOrder : Math.max(1, Number(t.minPerOrder) || 1),
            maxPerOrder:
              t.maxPerOrder == null ? target.maxPerOrder : Math.min(20, Math.max(1, Number(t.maxPerOrder) || 1)),
            saleStatus: t.saleStatus || target.saleStatus,
            description: t.description === undefined ? target.description : String(t.description).trim() || null,
            ts: BigInt(nowMs())
          }
        });
        byName.delete(target.name);
        byName.set(updated.name, updated);
        byId.set(updated.id, updated);
      } else {
        const created = await tx.ticketTypeV1.create({
          data: {
            id: newId('ttd', 12),
            sessionId,
            name,
            price: price == null ? 0 : price,
            inventory: t.inventory == null ? 0 : Number(t.inventory),
            sold: 0,
            minPerOrder: Math.max(1, Number(t.minPerOrder) || 1),
            maxPerOrder: Math.min(20, Math.max(1, Number(t.maxPerOrder) || 6)),
            description: t.description ? String(t.description).trim() : null,
            saleStatus: t.saleStatus || 'onsale',
            sortOrder: sortSeq,
            ts: BigInt(nowMs())
          }
        });
        sortSeq += 1;
        byName.set(created.name, created);
        byId.set(created.id, created);
      }
    }

    for (let i = 0; i < inputAreas.length; i += 1) {
      const area = inputAreas[i] || {};
      const areaCode = String(area.areaCode || '').trim();
      if (!areaCode) {
        throw new BusinessError('TICKET_AREA_CODE', '区域编码不能为空');
      }
      const type = area.ticketTypeId
        ? byId.get(area.ticketTypeId)
        : byName.get(String(area.ticketTypeName || '').trim());
      if (!type) {
        throw new BusinessError('TICKET_TYPE_NOT_FOUND', `区域 ${areaCode} 绑定的票种不存在`);
      }
      const hit = await tx.ticketSeatV1.updateMany({
        where: { sessionId, areaCode, status: { in: ['available', 'blocked'] } },
        data: { ticketTypeId: type.id, ts: BigInt(nowMs()) }
      });
      if (!hit.count) {
        const any = await tx.ticketSeatV1.count({ where: { sessionId, areaCode } });
        if (!any) {
          throw new BusinessError('TICKET_AREA_NOT_FOUND', `区域 ${areaCode} 在该场次不存在`);
        }
      }
    }

    await tx.ticketSessionV1.update({
      where: { id: sessionId },
      data: { rowVersion: { increment: 1 }, ts: BigInt(nowMs()) }
    });
    // 同步布局快照中的区域票种名，避免后台二次编辑时显示旧绑定
    if (inputAreas.length && session.layoutJson) {
      const layout = parseJson(session.layoutJson, null);
      if (layout && Array.isArray(layout.areas)) {
        inputAreas.forEach(a => {
          const hit = layout.areas.find(x => String(x.code) === String(a.areaCode));
          const type = a.ticketTypeId ? byId.get(a.ticketTypeId) : byName.get(String(a.ticketTypeName || '').trim());
          if (hit && type) {
            hit.ticketTypeName = type.name;
          }
        });
        await tx.ticketSessionV1.update({
          where: { id: sessionId },
          data: { layoutJson: JSON.stringify(layout) }
        });
      }
    }
    const types = await tx.ticketTypeV1.findMany({ where: { sessionId }, orderBy: { sortOrder: 'asc' } });
    return { sessionId, ticketTypes: types };
  });
}

let ticketExpiryTimer = null;
/** 票务超时回收定时器：座位锁 10 分钟、订单 15 分钟，每分钟兜底回收一次 */
function startTicketExpiryWorker(intervalMs = 60000) {
  if (ticketExpiryTimer) {
    return ticketExpiryTimer;
  }
  ticketExpiryTimer = setInterval(
    () => {
      releaseExpiredHolds().catch(() => {});
      expirePendingOrders().catch(() => {});
    },
    Math.max(15000, Number(intervalMs) || 60000)
  );
  if (ticketExpiryTimer.unref) {
    ticketExpiryTimer.unref();
  }
  return ticketExpiryTimer;
}
function stopTicketExpiryWorker() {
  if (ticketExpiryTimer) {
    clearInterval(ticketExpiryTimer);
  }
  ticketExpiryTimer = null;
}

/** 管理端：创建场次（含票种与座位批量生成） */
async function createSession(input) {
  const event = await prisma.ticketEventV1.findUnique({ where: { id: input.eventId } });
  if (!event) {
    throw new BusinessError('TICKET_EVENT_NOT_FOUND', '演出不存在');
  }
  const startAt = new Date(input.startAt);
  const endAt = new Date(input.endAt || input.startAt);
  if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) {
    throw new BusinessError('TICKET_SESSION_TIME', '场次时间格式不正确');
  }
  let layout = input.layout || null;
  // 未显式传布局时，优先使用所选场馆的布局模板
  if ((!layout || !Array.isArray(layout.areas) || !layout.areas.length) && input.venueId) {
    const venue = await prisma.ticketVenueV1.findUnique({ where: { id: input.venueId } });
    layout = venue ? parseJson(venue.layoutJson, null) : null;
  }
  layout = layout || { areas: [] };
  const types = Array.isArray(input.ticketTypes) ? input.ticketTypes : [];
  if (!types.length) {
    throw new BusinessError('TICKET_TYPE_EMPTY', '请至少配置一个票种');
  }
  return txRun(async tx => {
    const sessionId = newId('tses', 12);
    const sessionNo = input.sessionNo || 'S' + stamp() + nanoid(4).toUpperCase();
    const typeRows = [];
    for (let i = 0; i < types.length; i += 1) {
      const t = types[i];
      typeRows.push(
        await tx.ticketTypeV1.create({
          data: {
            id: newId('ttd', 12),
            sessionId,
            name: String(t.name || `票种${i + 1}`),
            price: t.price == null ? 0 : Number(t.price),
            inventory: Number(t.inventory) || 0,
            sold: 0,
            minPerOrder: Number(t.minPerOrder) || 1,
            maxPerOrder: Number(t.maxPerOrder) || 6,
            description: t.description || null,
            saleStatus: t.saleStatus || 'onsale',
            sortOrder: i,
            ts: BigInt(nowMs())
          }
        })
      );
    }
    const typeNames = new Set(typeRows.map(t => t.name));
    const areas = Array.isArray(layout && layout.areas) ? layout.areas : [];
    areas.forEach(area => {
      const key = String(area.ticketTypeName || '').trim();
      if (key && !typeNames.has(key)) {
        throw new BusinessError('TICKET_TYPE_NOT_FOUND', `区域「${area.name || area.code}」绑定的票种「${key}」不存在`);
      }
      // 未显式绑定票种的区域默认挂到第一个票种，避免生成 ticketTypeId 为空的死座
      if (!key && !area.ticketTypeId) {
        area.ticketTypeName = typeRows[0].name;
      }
    });
    const seats = buildSeatRows(layout, typeRows);
    if (!seats.length) {
      throw new BusinessError('TICKET_LAYOUT_EMPTY', '座位布局为空');
    }
    seats.forEach(s => {
      s.sessionId = sessionId;
    });
    await tx.ticketSeatV1.createMany({ data: seats });
    return tx.ticketSessionV1.create({
      data: {
        id: sessionId,
        sessionNo,
        eventId: event.id,
        venueId: input.venueId || null,
        startAt,
        endAt,
        doorsOpenAt: input.doorsOpenAt ? new Date(input.doorsOpenAt) : null,
        salesStartAt: input.salesStartAt ? new Date(input.salesStartAt) : null,
        salesEndAt: input.salesEndAt ? new Date(input.salesEndAt) : null,
        status: input.status || 'onsale',
        layoutJson: JSON.stringify(layout),
        totalSeats: seats.length,
        soldSeats: 0,
        heldSeats: 0,
        rowVersion: 1,
        remark: input.remark || null,
        ts: BigInt(nowMs())
      }
    });
  });
}

async function updateSessionStatus(id, status) {
  if (!['onsale', 'closed', 'cancelled', 'finished'].includes(status)) {
    throw new BusinessError('TICKET_SESSION_STATUS', '场次状态不合法');
  }
  return prisma.ticketSessionV1.update({
    where: { id },
    data: { status, rowVersion: { increment: 1 }, ts: BigInt(nowMs()) }
  });
}

/** 管理端订单列表 */
async function listOrders({ status, phone, eventId, sessionId, page = 1, pageSize = 20 } = {}) {
  const where = {};
  if (status) {
    where.status = status;
  }
  if (phone) {
    where.phone = phone;
  }
  if (eventId) {
    where.eventId = eventId;
  }
  if (sessionId) {
    where.sessionId = sessionId;
  }
  const skip = (Math.max(1, Number(page)) - 1) * Math.min(100, Number(pageSize) || 20);
  const take = Math.min(100, Number(pageSize) || 20);
  const [rows, total] = await Promise.all([
    prisma.ticketOrderV1.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.ticketOrderV1.count({ where })
  ]);
  return { rows, total };
}

/** 财务：票务收入汇总（直接读财务分录，保证与台账同源） */
async function financeSummary(period, { dimension = 'month', date } = {}) {
  const where = {};
  const TZ_OFFSET = 8 * 3600 * 1000;
  let rangeFrom = null;
  let rangeTo = null;
  const parseYmd = text => {
    const [y, m, d] = String(text || '')
      .split('-')
      .map(Number);
    if (!y || !m || !d) {
      throw new BusinessError('TICKET_PERIOD_INVALID', '日期格式应为 YYYY-MM-DD');
    }
    return { y, m, d };
  };

  const hasRange = Boolean(period || date) || dimension !== 'month';
  if (hasRange) {
    if (dimension === 'day') {
      const { y, m, d } = parseYmd(date || new Date(Date.now() + TZ_OFFSET).toISOString().slice(0, 10));
      rangeFrom = new Date(Date.UTC(y, m - 1, d) - TZ_OFFSET);
      rangeTo = new Date(Date.UTC(y, m - 1, d + 1) - TZ_OFFSET);
    } else if (dimension === 'week') {
      const { y, m, d } = parseYmd(date || new Date(Date.now() + TZ_OFFSET).toISOString().slice(0, 10));
      const base = new Date(Date.UTC(y, m - 1, d));
      const offset = (base.getUTCDay() + 6) % 7; // 周一为一周起点
      rangeFrom = new Date(Date.UTC(y, m - 1, d - offset) - TZ_OFFSET);
      rangeTo = new Date(rangeFrom.getTime() + 7 * 24 * 3600 * 1000);
    } else {
      const monthText = period || String(date || '').slice(0, 7);
      const [y, m] = String(monthText).split('-').map(Number);
      if (!y || !m) {
        throw new BusinessError('TICKET_PERIOD_INVALID', '对账周期格式应为 YYYY-MM');
      }
      rangeFrom = new Date(Date.UTC(y, m - 1, 1) - TZ_OFFSET);
      rangeTo = new Date(Date.UTC(y, m, 1) - TZ_OFFSET);
    }
    where.createdAt = { gte: rangeFrom, lt: rangeTo };
  }
  // I-08：取数改为「SQL 侧聚合 + 分页明细」，消除 take:5000 硬截断
  //   原实现：findMany({ take: 5000 }) 后在 JS 内求和 → 数据量上升后汇总金额失真且无任何提示。
  //   现实现：groupBy/aggregate 在库内完成汇总，明细单独分页取前 200 条并显式回报 truncated 标记。
  const [grouped, ledgerGrouped, totalCount, detailRows] = await Promise.all([
    prisma.ticketFinanceEntryV1.groupBy({
      by: ['entryType'],
      where,
      _sum: { amount: true, feeAmount: true, splitAmount: true, netAmount: true },
      _count: { _all: true }
    }),
    prisma.ticketFinanceEntryV1.groupBy({
      by: ['entryType'],
      where: { ...where, ledgerId: { not: null } },
      _sum: { amount: true }
    }),
    prisma.ticketFinanceEntryV1.count({ where }),
    prisma.ticketFinanceEntryV1.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 })
  ]);
  const _sumOf = (list, type, key) => {
    const row = list.find(r => r.entryType === type);
    return row && row._sum && row._sum[key] ? Number(row._sum[key]) : 0;
  };
  const _countOf = (list, type) => {
    const row = list.find(r => r.entryType === type);
    return row && row._count && row._count._all ? Number(row._count._all) : 0;
  };
  const gross = round2(_sumOf(grouped, 'sale', 'amount'));
  const refundAmount = round2(_sumOf(grouped, 'refund', 'amount'));
  const fee = round2(_sumOf(grouped, 'sale', 'feeAmount') - _sumOf(grouped, 'refund', 'feeAmount'));
  const split = round2(_sumOf(grouped, 'sale', 'splitAmount') - _sumOf(grouped, 'refund', 'splitAmount'));
  const net = round2(_sumOf(grouped, 'sale', 'netAmount') - _sumOf(grouped, 'refund', 'netAmount'));
  const ledger = round2(
    ledgerGrouped.reduce(
      (s, r) =>
        s +
        (r.entryType === 'refund' ? -Number((r._sum && r._sum.amount) || 0) : Number((r._sum && r._sum.amount) || 0)),
      0
    )
  );
  const byType = grouped.map(r => ({
    entryType: r.entryType,
    count: Number((r._count && r._count._all) || 0),
    amount: round2(Number((r._sum && r._sum.amount) || 0)),
    feeAmount: round2(Number((r._sum && r._sum.feeAmount) || 0)),
    splitAmount: round2(Number((r._sum && r._sum.splitAmount) || 0))
  }));
  return {
    period: period || 'all',
    dimension: hasRange ? dimension : 'all',
    rangeFrom: rangeFrom || null,
    rangeTo: rangeTo || null,
    orderCount: _countOf(grouped, 'sale'),
    refundCount: _countOf(grouped, 'refund'),
    totalEntryCount: totalCount,
    grossAmount: gross,
    refundAmount,
    feeAmount: fee,
    splitAmount: split,
    netAmount: net,
    ledgerAmount: ledger,
    diffAmount: round2(gross - refundAmount - ledger),
    byType,
    truncated: totalCount > detailRows.length, // 明细是否被截断（汇总不受影响）
    detailTotal: totalCount,
    entries: detailRows.map(r => ({
      orderNo: r.orderNo,
      entryType: r.entryType,
      amount: Number(r.amount),
      feeAmount: Number(r.feeAmount),
      splitRate: Number(r.splitRate),
      splitAmount: Number(r.splitAmount),
      netAmount: Number(r.netAmount),
      voucherNo: r.voucherNo,
      status: r.status,
      syncedAt: r.syncedAt,
      createdAt: r.createdAt
    }))
  };
}

/** 财务：月度对账生成（订单实收 vs 台账凭证） */
async function reconcile(period) {
  const [y, m] = String(period || '')
    .split('-')
    .map(Number);
  if (!y || !m) {
    throw new BusinessError('TICKET_PERIOD_INVALID', '请指定对账周期 YYYY-MM');
  }
  const from = new Date(Date.UTC(y, m - 1, 1) - 8 * 3600 * 1000);
  const to = new Date(Date.UTC(y, m, 1) - 8 * 3600 * 1000);
  const entries = await prisma.ticketFinanceEntryV1.findMany({
    where: { createdAt: { gte: from, lt: to } }
  });
  const saleRows = entries.filter(r => r.entryType === 'sale');
  const refundRows = entries.filter(r => r.entryType === 'refund');
  const sum = (list, key) => round2(list.reduce((s, r) => s + Number(r[key]), 0));
  const gross = sum(saleRows, 'amount');
  const refundAmount = sum(refundRows, 'amount');
  const fee = round2(sum(saleRows, 'feeAmount') - sum(refundRows, 'feeAmount'));
  const net = round2(sum(saleRows, 'netAmount') - sum(refundRows, 'netAmount'));
  const split = round2(sum(saleRows, 'splitAmount') - sum(refundRows, 'splitAmount'));
  const vouchers = await prisma.finLedgerV1.aggregate({
    where: { bizDomain: 'ticket', voucherDate: { gte: from, lt: to }, status: { not: 'void' } },
    _sum: { creditAmount: true, debitAmount: true }
  });
  const ledgerAmount = round2(Number(vouchers._sum.creditAmount || 0) - Number(vouchers._sum.debitAmount || 0));
  const diff = round2(gross - refundAmount - ledgerAmount);
  const data = {
    period,
    orderCount: saleRows.length,
    grossAmount: gross,
    refundAmount,
    feeAmount: fee,
    netAmount: net,
    splitAmount: split,
    ledgerAmount,
    diffAmount: diff,
    status: Math.abs(diff) <= EPS ? 'matched' : 'mismatch',
    checkedAt: new Date(),
    ts: BigInt(nowMs())
  };
  const existing = await prisma.ticketReconcileV1.findUnique({ where: { period } });
  if (existing) {
    return prisma.ticketReconcileV1.update({ where: { id: existing.id }, data });
  }
  return prisma.ticketReconcileV1.create({ data: { id: newId('trec', 12), ...data } });
}

module.exports = {
  TYPE_LABEL,
  isValidIdCard,
  buildSeatRows,
  releaseExpiredHolds,
  expirePendingOrders,
  seatStats,
  listPublicEvents,
  getPublicEvent,
  getPublicSession,
  getSeatMap,
  holdSeats,
  createOrder,
  preparePayment,
  confirmPayment,
  listMyOrders,
  getOrderDetail,
  cancelOrder,
  cancelOrderByAdmin,
  adminConfirmPayment,
  refundTicketOrder,
  listRefunds,
  getRefund,
  computeSplitQuote,
  createSplitScheme,
  updateSplitScheme,
  listSplitSchemes,
  getSplitScheme,
  getActiveSplitScheme,
  publishSplitScheme,
  archiveSplitScheme,
  checkIn,
  upsertVenue,
  getVenueDetail,
  generateSeats,
  adminSeatMap,
  revokeCheckIn,
  createEvent,
  updateEvent,
  updateEventStatus,
  createSession,
  updateSession,
  updateSessionPricing,
  updateSessionStatus,
  startTicketExpiryWorker,
  stopTicketExpiryWorker,
  listOrders,
  financeSummary,
  reconcile,
  parseQrPayload,
  buildQrPayload
};
