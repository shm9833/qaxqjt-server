'use strict';

/**
 * 通用入站消息处理器
 *
 * 已注册：
 *   system.ping              内置冒烟
 *   external.event           通用外部事件（幂等写业务表 + 更新状态 + 可选通知）
 *   ORDER_STATUS_CHANGED     第三方平台：订单状态变更
 *   APPOINTMENT_STATUS_CHANGED 第三方平台：预约状态变更
 *
 * 第三方平台报文（适配 event_type + data 结构）：
 * {
 *   "event_type": "ORDER_STATUS_CHANGED",
 *   "event_id": "evt_20261208_001",
 *   "data": { "order_no": "Q202612080001", "status": "PAID" }
 * }
 *
 * 接入新事件：registry.register('YOUR_TYPE', fn)；处理器必须幂等。
 */
const { nanoid } = require('nanoid');
const prisma = require('../../utils/prisma');
const { idByCtx, nowMs } = require('../../config');
const notify = require('../notify');
const registry = require('./registry');

const ORDER_STATUS_MAP = {
  DRAFT: 'draft',
  CONFIRMED: 'confirmed',
  PARTIAL_PAID: 'partial_paid',
  PAID: 'paid',
  PERFORMING: 'performance',
  PERFORMANCE: 'performance',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  CANCELED: 'cancelled',
  REFUNDED: 'refunded'
};

const APPOINTMENT_STATUS_MAP = {
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  CONVERTED: 'converted',
  CANCELLED: 'cancelled',
  CANCELED: 'cancelled',
  REJECTED: 'rejected'
};

const ORDER_STATUS = new Set(Object.values(ORDER_STATUS_MAP));
const APPOINTMENT_STATUS = new Set(Object.values(APPOINTMENT_STATUS_MAP));

function _invalid(message) {
  const err = new Error(message);
  err.retryable = false;
  err.code = 'INBOUND_PAYLOAD_INVALID';
  return err;
}

function _notFound(message) {
  const err = new Error(message);
  err.retryable = false;
  err.code = 'INBOUND_TARGET_NOT_FOUND';
  return err;
}

function _str(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/** 状态映射：支持对方大写码与我方内部值 */
function mapOrderStatus(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) {
    return null;
  }
  if (ORDER_STATUS.has(s)) {
    return s;
  }
  return ORDER_STATUS_MAP[s.toUpperCase()] || null;
}

function mapAppointmentStatus(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) {
    return null;
  }
  if (APPOINTMENT_STATUS.has(s)) {
    return s;
  }
  return APPOINTMENT_STATUS_MAP[s.toUpperCase()] || null;
}

/** 兼容 payload.data 与平铺两种写法 */
function _data(payload) {
  return payload && typeof payload.data === 'object' && payload.data && !Array.isArray(payload.data)
    ? payload.data
    : payload || {};
}

async function _mirror({ payload, ctx, entity, entityId, status }) {
  const source = String(ctx.record.source || 'external').slice(0, 40);
  const eventId = _str(payload.eventId, 128) || `${entity}:${entityId}:${status}`.slice(0, 128);
  const payloadJson = JSON.stringify(payload).slice(0, 60000);
  const ts = BigInt(nowMs());
  const existing = await prisma.inboundBusinessEvent.findUnique({
    where: { source_eventId: { source, eventId } }
  });
  if (existing) {
    await prisma.inboundBusinessEvent.update({
      where: { id: existing.id },
      data: { status, entity, entityId, payloadJson, eventType: String(ctx.record.type), ts }
    });
  } else {
    await prisma.inboundBusinessEvent.create({
      data: {
        id: idByCtx('imb', 12, nanoid),
        source,
        eventId,
        eventType: String(ctx.record.type),
        entity,
        entityId,
        status,
        payloadJson,
        ts
      }
    });
  }
  return eventId;
}

async function _notify(payload, ctx, vars) {
  const n = payload && payload.notify;
  let notified = 0;
  let skipped = 0;
  if (n && typeof n.code === 'string' && n.code && Array.isArray(n.userIds) && n.userIds.length) {
    for (const uid of n.userIds.slice(0, 20)) {
      const r = await notify.emit({
        code: n.code,
        userType: n.userType || 'admin',
        userId: String(uid),
        vars: n.vars || vars,
        biz: { type: 'inbound', id: ctx.record.id },
        dedupeKey: `inbound:${ctx.record.source || 'external'}:${ctx.record.id}:${uid}`,
        category: n.category
      });
      if (r && r.ok && !r.skipped) {
        notified += 1;
      } else {
        skipped += 1;
      }
    }
  }
  return { notified, skipped };
}

/** external.event：通用外部事件示例 */
async function externalEvent(payload, ctx) {
  const p = payload || {};
  const eventId = _str(p.eventId, 128);
  if (!eventId) {
    throw _invalid('payload.eventId 必填且长度 ≤128');
  }
  if (p.data !== undefined && (typeof p.data !== 'object' || p.data === null || Array.isArray(p.data))) {
    throw _invalid('payload.data 必须是对象');
  }
  const status = _str(p.status, 40) || 'received';
  const entity = _str(p.entity, 64) || null;
  const entityId = _str(p.entityId, 128) || null;
  const mirrored = await _mirror({ payload: p, ctx, entity, entityId, status });
  const n = await _notify(p, ctx, { eventId, entity, entityId, status });
  return { eventId: mirrored, entity, entityId, status, ...n };
}

/** 第三方平台：订单状态变更 */
async function orderStatusChanged(payload, ctx) {
  const p = payload || {};
  const d = _data(p);
  const orderNo = _str(d.order_no || d.orderNo, 64);
  if (!orderNo) {
    throw _invalid('缺少 order_no/orderNo');
  }
  const to = mapOrderStatus(d.status || p.status);
  if (!to) {
    throw _invalid('无法识别的订单状态：' + String(d.status || p.status || ''));
  }

  const order = await prisma.order.findUnique({
    where: { orderNo },
    select: { id: true, status: true, customerName: true }
  });
  if (!order) {
    throw _notFound('订单不存在：' + orderNo);
  }

  let changed = false;
  if (order.status !== to) {
    await prisma.order.update({ where: { id: order.id }, data: { status: to, ts: BigInt(nowMs()) } });
    changed = true;
  }
  const eventId = await _mirror({ payload: p, ctx, entity: 'order', entityId: orderNo, status: to });
  const n = await _notify(p, ctx, { eventId, orderNo, from: order.status, to, customerName: order.customerName });
  return { orderNo, from: order.status, to, changed, ...n };
}

/** 第三方平台：预约状态变更 */
async function appointmentStatusChanged(payload, ctx) {
  const p = payload || {};
  const d = _data(p);
  const appointmentNo = _str(d.appointment_no || d.appointmentNo, 64);
  if (!appointmentNo) {
    throw _invalid('缺少 appointment_no/appointmentNo');
  }
  const to = mapAppointmentStatus(d.status || p.status);
  if (!to) {
    throw _invalid('无法识别的预约状态：' + String(d.status || p.status || ''));
  }

  const appt = await prisma.appointment.findUnique({
    where: { appointmentNo },
    select: { id: true, status: true, customerName: true }
  });
  if (!appt) {
    throw _notFound('预约不存在：' + appointmentNo);
  }

  let changed = false;
  if (appt.status !== to) {
    await prisma.appointment.update({ where: { id: appt.id }, data: { status: to, ts: BigInt(nowMs()) } });
    changed = true;
  }
  const eventId = await _mirror({ payload: p, ctx, entity: 'appointment', entityId: appointmentNo, status: to });
  const n = await _notify(p, ctx, { eventId, appointmentNo, from: appt.status, to, customerName: appt.customerName });
  return { appointmentNo, from: appt.status, to, changed, ...n };
}

function _num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : def;
}

function _date(v) {
  if (!v) {
    return null;
  }
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** 第三方平台：创建订单（已存在则跳过并返回已有记录） */
async function orderCreated(payload, ctx) {
  const p = payload || {};
  const d = _data(p);
  const orderNo = _str(d.order_no || d.orderNo, 64);
  if (!orderNo) {
    throw _invalid('缺少 order_no/orderNo');
  }

  const existing = await prisma.order.findUnique({
    where: { orderNo },
    select: { id: true, status: true, customerName: true }
  });
  if (existing) {
    return { orderNo, created: false, skipped: true, status: existing.status };
  }

  const customerName = _str(d.customer_name || d.customerName, 50);
  const phone = _str(d.phone, 20);
  const total = _num(d.total_amount !== undefined ? d.total_amount : d.totalAmount, 0);
  const final = _num(
    d.final_amount !== undefined ? d.final_amount : d.finalAmount !== undefined ? d.finalAmount : total,
    total
  );
  const status = mapOrderStatus(d.status || p.status) || 'draft';
  const orderDate = _date(d.order_date || d.orderDate) || new Date();
  const ts = BigInt(nowMs());

  let customerId = _str(d.customer_id || d.customerId, 64);
  if (customerId) {
    const c = await prisma.customersV1.findUnique({ where: { id: customerId }, select: { id: true } });
    if (!c) {
      customerId = '';
    }
  }
  if (!customerId && phone) {
    const c = await prisma.customersV1.findFirst({ where: { phone }, select: { id: true } });
    if (c) {
      customerId = c.id;
    }
  }

  let newCustomer = false;
  await prisma.$transaction(async tx => {
    if (!customerId) {
      if (!customerName || !phone) {
        throw _invalid('缺少客户标识：需 customer_id，或 customer_name + phone');
      }
      const c = await tx.customersV1.create({
        data: { id: idByCtx('cus', 12, nanoid), customerName, phone, ts }
      });
      customerId = c.id;
      newCustomer = true;
    }
    await tx.order.create({
      data: {
        id: idByCtx('ord', 12, nanoid),
        orderNo,
        customerId,
        customerName: customerName || '外部客户',
        orderDate,
        status,
        totalAmount: total,
        finalAmount: final,
        ts
      }
    });
  });

  const eventId = await _mirror({ payload: p, ctx, entity: 'order', entityId: orderNo, status });
  const n = await _notify(p, ctx, { eventId, orderNo, status, customerName: customerName || null });
  return { orderNo, created: true, status, customerId, newCustomer, ...n };
}

/** 未显式注册的其他事件：落镜像表 + 可选通知，保证不丢事件 */
async function genericEvent(payload, ctx) {
  const p = payload || {};
  const status = _str(p.status, 40) || 'received';
  const entity = _str(p.entity, 64) || null;
  const entityId = _str(p.entityId || p.entity_id, 128) || null;
  const eventId = await _mirror({ payload: p, ctx, entity, entityId, status });
  const n = await _notify(p, ctx, { eventId, entity, entityId, status, type: String(ctx.record.type) });
  return { eventId, type: String(ctx.record.type), generic: true, entity, entityId, status, ...n };
}

function registerBuiltinHandlers() {
  const add = (type, fn) => {
    if (!registry.list().includes(type)) {
      registry.register(type, fn);
    }
  };
  add('external.event', externalEvent);
  add('ORDER_CREATED', orderCreated);
  add('ORDER_STATUS_CHANGED', orderStatusChanged);
  add('APPOINTMENT_STATUS_CHANGED', appointmentStatusChanged);
  // 兜底：其他未显式注册的自定义事件只做镜像 + 通知，不误写业务表
  add('*', genericEvent);
}

module.exports = {
  registerBuiltinHandlers,
  externalEvent,
  orderCreated,
  orderStatusChanged,
  appointmentStatusChanged,
  genericEvent,
  mapOrderStatus,
  mapAppointmentStatus
};
