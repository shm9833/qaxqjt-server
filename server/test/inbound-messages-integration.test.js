'use strict';

/**
 * HTTP 集成测试：通用入站消息接口
 * 覆盖：401/403、接收 201、幂等 200、Joi 400、列表/统计/详情、手动重投 200/409/404
 * 桩：Prisma（内存）+ 真实 Koa app + supertest + JWT
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.neon.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.JWT_ISSUER = process.env.JWT_ISSUER || 'qaxqjt-cloud';
process.env.JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'qaxqjt-admin-front';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const { test } = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const state = { messages: [], logs: [] };
let seq = 0;

function matchWhere(row, where) {
  if (!where) {
    return true;
  }
  for (const key of Object.keys(where)) {
    const v = where[key];
    if (key === 'nextRunAt') {
      if (v && v.lte && !(row.nextRunAt && row.nextRunAt <= v.lte)) {
        return false;
      }
      continue;
    }
    if (key === 'updatedAt') {
      if (v && v.gte && !(row.updatedAt && row.updatedAt >= v.gte)) {
        return false;
      }
      continue;
    }
    if (key === 'lockedAt') {
      if (v && v.lt && !(row.lockedAt && row.lockedAt < v.lt)) {
        return false;
      }
      continue;
    }
    if (row[key] !== v) {
      return false;
    }
  }
  return true;
}

function applyData(row, data) {
  for (const key of Object.keys(data)) {
    const v = data[key];
    if (v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'increment')) {
      row[key] = (Number(row[key]) || 0) + Number(v.increment);
    } else {
      row[key] = v;
    }
  }
  row.updatedAt = new Date();
  return row;
}

const prismaStub = {
  inboundMessage: {
    findUnique: async ({ where }) =>
      state.messages.find(r => (where.id ? r.id === where.id : r.dedupeKey === where.dedupeKey)) || null,
    create: async ({ data }) => {
      if (data.dedupeKey && state.messages.some(r => r.dedupeKey === data.dedupeKey)) {
        const err = new Error('unique');
        err.code = 'P2002';
        throw err;
      }
      const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
      state.messages.push(row);
      return row;
    },
    findMany: async ({ where, take }) => {
      const rows = state.messages.filter(r => matchWhere(r, where));
      return rows.slice(0, take || rows.length);
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const row of state.messages) {
        if (matchWhere(row, where)) {
          applyData(row, data);
          count += 1;
        }
      }
      return { count };
    },
    update: async ({ where, data }) => {
      const row = state.messages.find(r => r.id === where.id);
      if (!row) {
        const err = new Error('not found');
        err.code = 'P2025';
        throw err;
      }
      return applyData(row, data);
    },
    count: async ({ where }) => state.messages.filter(r => matchWhere(r, where)).length,
    groupBy: async () => {
      const map = {};
      for (const row of state.messages) {
        map[row.status] = (map[row.status] || 0) + 1;
      }
      return Object.keys(map).map(status => ({ status, _count: { _all: map[status] } }));
    }
  },
  inboundMessageLog: {
    create: async ({ data }) => {
      state.logs.push({ ...data, createdAt: new Date() });
      return data;
    }
  }
};

const prismaId = require.resolve('../src/utils/prisma');
require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: prismaStub };

const app = require('../src/app');
const handler = app.callback();

function signToken(role) {
  return jwt.sign(
    { sub: 'acc_admin_001', username: 'admin', role, realName: '超级管理员' },
    process.env.JWT_ACCESS_SECRET,
    { issuer: process.env.JWT_ISSUER, audience: process.env.JWT_AUDIENCE, expiresIn: '1h' }
  );
}
const auth = role => ({ Authorization: 'Bearer ' + signToken(role) });

function seed(partial = {}) {
  seq += 1;
  const now = new Date();
  const row = {
    id: partial.id || `m${seq}`,
    type: 'system.ping',
    source: 'api',
    status: 'pending',
    payloadJson: '{}',
    resultJson: null,
    dedupeKey: null,
    attempts: 0,
    maxAttempts: 3,
    errorCode: null,
    lastError: null,
    lockedBy: null,
    lockedAt: null,
    nextRunAt: now,
    finishedAt: null,
    createdAt: now,
    updatedAt: now,
    ts: 1n,
    ...partial
  };
  state.messages.push(row);
  return row;
}

test('POST 无 token → 401', async () => {
  const res = await request(handler).post('/v1/admin/inbound-messages').send({ type: 'system.ping', payload: {} });
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.body.error.code, 'UNAUTHORIZED');
});

test('POST 角色不足 → 403', async () => {
  const res = await request(handler)
    .post('/v1/admin/inbound-messages')
    .set(auth('staff'))
    .send({ type: 'system.ping', payload: {} });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.error.code, 'FORBIDDEN');
});

test('POST 正常接收 → 201 pending', async () => {
  const res = await request(handler)
    .post('/v1/admin/inbound-messages')
    .set(auth('director'))
    .send({ type: 'system.ping', payload: { echo: 'hi' }, source: 'api', dedupeKey: 'it-1' });
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.ok, true);
  assert.strictEqual(res.body.data.status, 'pending');
  assert.strictEqual(res.body.data.type, 'system.ping');
});

test('POST 相同 dedupeKey → 200 duplicated', async () => {
  const res = await request(handler)
    .post('/v1/admin/inbound-messages')
    .set(auth('ops'))
    .send({ type: 'system.ping', payload: { echo: 'again' }, dedupeKey: 'it-1' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.meta.duplicated, true);
});

test('POST 非法 type / 非对象 payload → 400 VALIDATION_ERROR', async () => {
  const badType = await request(handler)
    .post('/v1/admin/inbound-messages')
    .set(auth('director'))
    .send({ type: 'bad type', payload: {} });
  assert.strictEqual(badType.status, 400);
  assert.strictEqual(badType.body.error.code, 'VALIDATION_ERROR');

  const badPayload = await request(handler)
    .post('/v1/admin/inbound-messages')
    .set(auth('director'))
    .send({ type: 'system.ping', payload: [] });
  assert.strictEqual(badPayload.status, 400);
});

test('GET 列表 / stats / 详情', async () => {
  const list = await request(handler).get('/v1/admin/inbound-messages?page=1&pageSize=10').set(auth('director'));
  assert.strictEqual(list.status, 200);
  assert.ok(Array.isArray(list.body.data));
  assert.ok(list.body.data.length >= 1);
  assert.ok(list.body.meta.total >= 1);

  const stats = await request(handler).get('/v1/admin/inbound-messages/stats').set(auth('director'));
  assert.strictEqual(stats.status, 200);
  assert.ok(stats.body.data.pending >= 1);

  const id = state.messages[0].id;
  const detail = await request(handler).get(`/v1/admin/inbound-messages/${id}`).set(auth('director'));
  assert.strictEqual(detail.status, 200);
  assert.strictEqual(detail.body.data.id, id);
  assert.ok(detail.body.data.payload && typeof detail.body.data.payload === 'object');

  const missing = await request(handler).get('/v1/admin/inbound-messages/not-exist').set(auth('director'));
  assert.strictEqual(missing.status, 404);
  assert.strictEqual(missing.body.error.code, 'INBOUND_NOT_FOUND');
});

test('POST retry：failed → 200 pending；done → 409', async () => {
  const failed = seed({ id: 'retry-failed', status: 'failed', attempts: 3 });
  const ok = await request(handler).post(`/v1/admin/inbound-messages/${failed.id}/retry`).set(auth('director'));
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.body.data.status, 'pending');

  const done = seed({ id: 'retry-done', status: 'done' });
  const conflict = await request(handler).post(`/v1/admin/inbound-messages/${done.id}/retry`).set(auth('director'));
  assert.strictEqual(conflict.status, 409);
  assert.strictEqual(conflict.body.error.code, 'INBOUND_STATUS_CONFLICT');

  const missing = await request(handler).post('/v1/admin/inbound-messages/nope/retry').set(auth('director'));
  assert.strictEqual(missing.status, 404);
});
