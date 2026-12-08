'use strict';

/**
 * 单元测试：票务退款冲正（状态校验 / 座位释放策略 / 幂等 / 财务冲正）
 * 用内存桩替换 Prisma 与 realtime，不连数据库。
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'file:./stub.db';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const state = {
  orders: [],
  sessions: [],
  tickets: [],
  seats: [],
  types: [],
  refunds: [],
  ledgers: [],
  entries: []
};

const apply = (row, data) => {
  for (const key of Object.keys(data)) {
    const v = data[key];
    if (v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'increment')) {
      row[key] = Number(row[key]) + Number(v.increment);
    } else if (v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'decrement')) {
      row[key] = Number(row[key]) - Number(v.decrement);
    } else {
      row[key] = v;
    }
  }
  return row;
};

const prismaStub = {
  ticketOrderV1: {
    findUnique: async ({ where }) => state.orders.find(o => o.orderNo === where.orderNo) || null,
    updateMany: async ({ where, data }) => {
      const rows = state.orders.filter(o => o.id === where.id && o.status === where.status);
      rows.forEach(o => apply(o, data));
      return { count: rows.length };
    }
  },
  ticketSessionV1: {
    findUnique: async ({ where }) => state.sessions.find(s => s.id === where.id) || null,
    update: async ({ where, data }) => {
      const row = state.sessions.find(s => s.id === where.id);
      return apply(row, data);
    }
  },
  ticketETicketV1: {
    findMany: async ({ where }) => state.tickets.filter(t => t.orderId === where.orderId),
    updateMany: async ({ where, data }) => {
      const rows = state.tickets.filter(
        t => t.orderId === where.orderId && (!where.status || t.status === where.status)
      );
      rows.forEach(t => apply(t, data));
      return { count: rows.length };
    }
  },
  ticketSeatV1: {
    findMany: async ({ where }) => state.seats.filter(s => s.orderId === where.orderId && s.status === where.status),
    updateMany: async ({ where, data }) => {
      const ids = (where.id && where.id.in) || [];
      const rows = state.seats.filter(s => ids.includes(s.id) && (!where.status || s.status === where.status));
      rows.forEach(s => apply(s, data));
      return { count: rows.length };
    }
  },
  ticketTypeV1: {
    update: async ({ where, data }) => {
      const row = state.types.find(t => t.id === where.id);
      return apply(row, data);
    }
  },
  ticketRefundV1: {
    findFirst: async ({ where }) =>
      state.refunds.find(r => r.orderId === where.orderId && (!where.status || r.status === where.status)) || null,
    findUnique: async ({ where }) => state.refunds.find(r => r.refundNo === where.refundNo) || null,
    count: async () => state.refunds.length,
    findMany: async ({ skip = 0, take = 20 }) => state.refunds.slice(skip, skip + take),
    create: async ({ data }) => {
      state.refunds.push({ ...data });
      return data;
    }
  },
  finLedgerV1: {
    create: async ({ data }) => {
      state.ledgers.push({ ...data });
      return data;
    }
  },
  ticketFinanceEntryV1: {
    create: async ({ data }) => {
      if (state.entries.some(e => e.orderId === data.orderId && e.entryType === data.entryType)) {
        const err = new Error('unique');
        err.code = 'P2002';
        throw err;
      }
      state.entries.push({ ...data });
      return data;
    }
  },
  $transaction: async fn => fn(prismaStub),
  $disconnect: async () => {}
};

const prismaId = require.resolve('../src/utils/prisma');
require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: prismaStub };
const realtimeId = require.resolve('../src/services/realtime');
require.cache[realtimeId] = {
  id: realtimeId,
  filename: realtimeId,
  loaded: true,
  exports: { bump: () => {}, bumpMany: () => {} }
};

const service = require('../src/services/ticket-service');

let seq = 0;
function reset() {
  for (const key of Object.keys(state)) {
    state[key].length = 0;
  }
  seq = 0;
}

function seedOrder(overrides = {}) {
  seq += 1;
  const order = {
    id: 'od' + seq,
    orderNo: 'T' + seq,
    eventId: 'ev' + seq,
    sessionId: 'ss' + seq,
    status: 'issued',
    paidAmount: 100,
    feeAmount: 0.6,
    splitRate: 0.9,
    splitAmount: 89.46,
    netAmount: 9.94,
    ...overrides
  };
  state.orders.push(order);
  return order;
}

function seedSession(order, started) {
  state.sessions.push({
    id: order.sessionId,
    startAt: new Date(Date.now() + (started ? -3600000 : 86400000)),
    soldSeats: 2,
    rowVersion: 1
  });
}

function seedSeats(order, count = 2) {
  state.types.push({ id: 'tt' + seq, sold: count });
  for (let i = 0; i < count; i += 1) {
    state.seats.push({ id: 'st' + seq + i, orderId: order.id, ticketTypeId: 'tt' + seq, status: 'sold' });
    state.tickets.push({ id: 'tk' + seq + i, orderId: order.id, status: 'valid' });
  }
}

const run = async fn => {
  try {
    await fn();
  } catch (e) {
    return e.key || e.code;
  }
  return null;
};

test('退款原因必填', async () => {
  reset();
  const order = seedOrder();
  const code = await run(() => service.refundTicketOrder(order.orderNo, { reason: ' ' }));
  assert.equal(code, 'TICKET_REFUND_REASON_REQUIRED');
});

test('订单不存在', async () => {
  reset();
  const code = await run(() => service.refundTicketOrder('NOPE', { reason: '测试' }));
  assert.equal(code, 'TICKET_ORDER_NOT_FOUND');
});

test('已核销订单一律不可退', async () => {
  reset();
  const order = seedOrder({ status: 'checked_in' });
  seedSession(order, true);
  const code = await run(() => service.refundTicketOrder(order.orderNo, { reason: '测试' }));
  assert.equal(code, 'TICKET_REFUND_NOT_ALLOWED');
});

test('非可退状态拒绝', async () => {
  reset();
  const order = seedOrder({ status: 'cancelled' });
  seedSession(order, false);
  const code = await run(() => service.refundTicketOrder(order.orderNo, { reason: '测试' }));
  assert.equal(code, 'TICKET_REFUND_NOT_ALLOWED');
});

test('场次不存在', async () => {
  reset();
  const order = seedOrder();
  const code = await run(() => service.refundTicketOrder(order.orderNo, { reason: '测试' }));
  assert.equal(code, 'TICKET_SESSION_NOT_FOUND');
});

test('未开演退款：释放座位、回减计数、财务冲正', async () => {
  reset();
  const order = seedOrder();
  seedSession(order, false);
  seedSeats(order, 2);
  const data = await service.refundTicketOrder(order.orderNo, { reason: '行程变更', operator: 'tester' });
  assert.equal(data.duplicated, false);
  assert.equal(data.seatsReleased, 2);
  assert.equal(state.orders[0].status, 'refunded');
  assert.equal(state.orders[0].refundAmount, 100);
  assert.equal(state.sessions[0].soldSeats, 0);
  assert.equal(state.types[0].sold, 0);
  assert.equal(
    state.seats.every(s => s.status === 'available'),
    true
  );
  assert.equal(
    state.tickets.every(t => t.status === 'refunded'),
    true
  );
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].entryType, 'refund');
  assert.equal(state.entries[0].amount, 100);
  assert.equal(state.entries[0].feeAmount, 0.6);
  assert.equal(state.entries[0].splitAmount, 89.46);
  assert.equal(state.ledgers.length, 1);
  assert.equal(state.ledgers[0].voucherType, 'refund');
  assert.equal(state.ledgers[0].debitAmount, 100);
  assert.equal(state.ledgers[0].creditAmount, 0);
  assert.equal(state.refunds[0].seatsReleased, 2);
  assert.equal(state.refunds[0].status, 'succeeded');
});

test('已开演退款：不释放座位但财务冲正', async () => {
  reset();
  const order = seedOrder();
  seedSession(order, true);
  seedSeats(order, 2);
  const data = await service.refundTicketOrder(order.orderNo, { reason: '演出已开始' });
  assert.equal(data.seatsReleased, 0);
  assert.equal(state.sessions[0].soldSeats, 2);
  assert.equal(state.types[0].sold, 2);
  assert.equal(
    state.seats.every(s => s.status === 'sold'),
    true
  );
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].entryType, 'refund');
});

test('重复退款幂等：不新增退款单与分录', async () => {
  reset();
  const order = seedOrder();
  seedSession(order, false);
  seedSeats(order, 1);
  await service.refundTicketOrder(order.orderNo, { reason: '第一次' });
  const again = await service.refundTicketOrder(order.orderNo, { reason: '第二次' });
  assert.equal(again.duplicated, true);
  assert.equal(state.refunds.length, 1);
  assert.equal(state.entries.length, 1);
});

test('存在已使用电子票拒绝退款', async () => {
  reset();
  const order = seedOrder();
  seedSession(order, true);
  seedSeats(order, 1);
  state.tickets[0].status = 'used';
  const code = await run(() => service.refundTicketOrder(order.orderNo, { reason: '测试' }));
  assert.equal(code, 'TICKET_REFUND_NOT_ALLOWED');
});

test('退款单列表与详情', async () => {
  reset();
  const order = seedOrder();
  seedSession(order, false);
  seedSeats(order, 1);
  const data = await service.refundTicketOrder(order.orderNo, { reason: '测试' });
  const list = await service.listRefunds({ page: 1, pageSize: 10 });
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].amount, 100);
  const detail = await service.getRefund(data.refund.refundNo);
  assert.equal(detail.orderNo, order.orderNo);
});
