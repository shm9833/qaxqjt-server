'use strict';

/**
 * 单元测试：通用入站消息（registry / intake / claim / process / retry / worker）
 * 用内存桩替换 Prisma，不连数据库、不写盘。
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const state = { messages: [], logs: [] };
let createHook = null;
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
      if (createHook) {
        return createHook(data);
      }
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
      rows.sort((a, b) => (a.nextRunAt ? a.nextRunAt.getTime() : 0) - (b.nextRunAt ? b.nextRunAt.getTime() : 0));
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

const registry = require('../src/services/inbound-message/registry');
const service = require('../src/services/inbound-message/service');
const worker = require('../src/services/inbound-message/worker');

function reset() {
  state.messages.length = 0;
  state.logs.length = 0;
  registry.clear();
  createHook = null;
}

function seed(partial = {}) {
  seq += 1;
  const now = new Date();
  const row = {
    id: partial.id || `m${seq}`,
    type: 'system.ping',
    source: null,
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

/* ============================== registry ============================== */

test('registry: 精确优先，其次最长通配前缀', () => {
  reset();
  registry.register('order.created', async () => 'exact');
  registry.register('order.*', async () => 'order');
  registry.register('*', async () => 'all');
  assert.equal(registry.resolve('order.created') instanceof Function, true);
  assert.equal(registry.list().length, 3);
  assert.equal(registry.resolve('order.created').name, '');
  assert.equal(registry.resolve('order.paid'), registry.resolve('order.*'));
  assert.equal(registry.resolve('other.event'), registry.resolve('*'));
});

test('registry: 重复注册与非法类型抛错', () => {
  reset();
  registry.register('a.b', async () => {});
  assert.throws(() => registry.register('a.b', async () => {}), /重复注册/);
  assert.throws(() => registry.register('bad type', async () => {}), /无效的消息类型/);
  assert.throws(() => registry.register('a.c', 'not-fn'), /必须是函数/);
});

/* ============================== intake ============================== */

test('intake: 创建 pending 消息并落库', async () => {
  reset();
  const r = await service.intake({ type: 'system.ping', payload: { echo: 'hi' }, source: 'api' });
  assert.equal(r.duplicated, false);
  assert.equal(r.record.status, 'pending');
  assert.equal(r.record.attempts, 0);
  assert.equal(r.record.maxAttempts, 3);
  assert.equal(state.messages.length, 1);
});

test('intake: 相同 dedupeKey 返回 duplicated，不重复落库', async () => {
  reset();
  const a = await service.intake({ type: 'system.ping', payload: { a: 1 }, dedupeKey: 'k1' });
  const b = await service.intake({ type: 'system.ping', payload: { a: 2 }, dedupeKey: 'k1' });
  assert.equal(a.duplicated, false);
  assert.equal(b.duplicated, true);
  assert.equal(state.messages.length, 1);
});

test('intake: 并发 P2002 竞态回读既有记录', async () => {
  reset();
  createHook = async data => {
    state.messages.push({ ...data, createdAt: new Date(), updatedAt: new Date() });
    const err = new Error('unique');
    err.code = 'P2002';
    throw err;
  };
  const r = await service.intake({ type: 'system.ping', payload: {}, dedupeKey: 'race' });
  assert.equal(r.duplicated, true);
  assert.equal(state.messages.length, 1);
});

test('intake: 非法 type / 非对象 payload / 超大 payload 拒绝', async () => {
  reset();
  await assert.rejects(
    () => service.intake({ type: 'bad type', payload: {} }),
    err => err.key === 'VALIDATION_ERROR'
  );
  await assert.rejects(
    () => service.intake({ type: 'a.b', payload: [] }),
    err => err.key === 'VALIDATION_ERROR'
  );
  await assert.rejects(
    () => service.intake({ type: 'a.b', payload: { big: 'x'.repeat(70 * 1024) } }),
    err => err.key === 'VALIDATION_ERROR'
  );
});

/* ============================== claim ============================== */

test('claimBatch: 只抢占到期 pending，attempts+1 并写日志', async () => {
  reset();
  const now = new Date();
  seed({ id: 'a', status: 'pending', nextRunAt: new Date(now.getTime() - 1000) });
  seed({ id: 'b', status: 'pending', nextRunAt: new Date(now.getTime() - 2000) });
  seed({ id: 'c', status: 'pending', nextRunAt: new Date(now.getTime() + 60000) });
  seed({ id: 'd', status: 'done' });
  const claimed = await service.claimBatch({ limit: 10, workerId: 'w1', now });
  assert.equal(claimed.length, 2);
  assert.deepEqual(claimed.map(r => r.id).sort(), ['a', 'b']);
  assert.ok(claimed.every(r => r.status === 'processing' && r.attempts === 1));
  assert.equal(state.logs.filter(l => l.status === 'processing').length, 2);
  const again = await service.claimBatch({ limit: 10, workerId: 'w2', now });
  assert.equal(again.length, 0);
});

/* ============================== process ============================== */

test('processRecord: 处理器成功 → done 并保存结果', async () => {
  reset();
  registry.register('system.ping', async payload => ({ pong: true, echo: payload.echo }));
  const row = seed({ id: 'ok1', status: 'processing', attempts: 1, payloadJson: '{"echo":"x"}' });
  const r = await service.processRecord(row);
  assert.equal(r.ok, true);
  assert.equal(r.status, 'done');
  assert.equal(row.status, 'done');
  assert.match(row.resultJson, /pong/);
  assert.ok(row.finishedAt instanceof Date);
  assert.equal(state.logs.filter(l => l.status === 'done').length, 1);
});

test('processRecord: 未注册 type → failed / INBOUND_TYPE_UNSUPPORTED，不重试', async () => {
  reset();
  const row = seed({ id: 'u1', type: 'unknown.type', status: 'processing', attempts: 1 });
  const r = await service.processRecord(row);
  assert.equal(r.status, 'failed');
  assert.equal(r.errorCode, 'INBOUND_TYPE_UNSUPPORTED');
  assert.equal(row.status, 'failed');
});

test('processRecord: 异常按 30s → 60s 退避，第 3 次 failed', async () => {
  reset();
  registry.register('fail.always', async () => {
    throw new Error('boom');
  });
  const now = new Date('2026-12-08T00:00:00.000Z');
  const row = seed({ id: 'r1', type: 'fail.always', status: 'processing', attempts: 1, maxAttempts: 3 });

  const first = await service.processRecord(row, { now });
  assert.equal(first.status, 'pending');
  assert.equal(row.nextRunAt.getTime() - now.getTime(), 30000);

  row.status = 'processing';
  row.attempts = 2;
  const second = await service.processRecord(row, { now });
  assert.equal(second.status, 'pending');
  assert.equal(row.nextRunAt.getTime() - now.getTime(), 60000);

  row.status = 'processing';
  row.attempts = 3;
  const third = await service.processRecord(row, { now });
  assert.equal(third.status, 'failed');
  assert.equal(row.status, 'failed');
});

test('processRecord: retryable=false 立即 failed', async () => {
  reset();
  registry.register('fatal', async () => {
    const err = new Error('bad input');
    err.code = 'BAD_INPUT';
    err.retryable = false;
    throw err;
  });
  const row = seed({ id: 'f1', type: 'fatal', status: 'processing', attempts: 1, maxAttempts: 3 });
  const r = await service.processRecord(row);
  assert.equal(r.status, 'failed');
  assert.equal(row.errorCode, 'BAD_INPUT');
});

/* ============================== stale / retry / stats ============================== */

test('recoverStale: 回收超时 processing', async () => {
  reset();
  const now = new Date();
  seed({ id: 's1', status: 'processing', lockedAt: new Date(now.getTime() - 10 * 60 * 1000) });
  seed({ id: 's2', status: 'processing', lockedAt: new Date(now.getTime() - 1000) });
  const count = await service.recoverStale({ staleMs: 5 * 60 * 1000, now });
  assert.equal(count, 1);
  assert.equal(state.messages.find(r => r.id === 's1').status, 'pending');
  assert.equal(state.messages.find(r => r.id === 's2').status, 'processing');
});

test('manualRetry: failed → pending；done → 冲突；未注册 → 不支持', async () => {
  reset();
  registry.register('system.ping', async () => ({ ok: true }));
  seed({ id: 'mr1', status: 'failed', attempts: 3, errorCode: 'X', lastError: 'err' });
  const updated = await service.manualRetry('mr1', 'tester');
  assert.equal(updated.status, 'pending');
  assert.equal(updated.attempts, 3);
  assert.equal(updated.errorCode, null);

  seed({ id: 'mr2', status: 'done', type: 'system.ping' });
  await assert.rejects(
    () => service.manualRetry('mr2'),
    err => err.key === 'INBOUND_STATUS_CONFLICT'
  );

  seed({ id: 'mr3', status: 'failed', type: 'no.handler' });
  await assert.rejects(
    () => service.manualRetry('mr3'),
    err => err.key === 'INBOUND_TYPE_UNSUPPORTED'
  );

  await assert.rejects(
    () => service.manualRetry('missing'),
    err => err.key === 'INBOUND_NOT_FOUND'
  );
});

test('stats: 按状态统计并返回 24h 失败数', async () => {
  reset();
  const now = new Date();
  seed({ id: 'st1', status: 'pending' });
  seed({ id: 'st2', status: 'processing' });
  seed({ id: 'st3', status: 'done' });
  seed({ id: 'st4', status: 'failed', updatedAt: now });
  const s = await service.stats();
  assert.equal(s.pending, 1);
  assert.equal(s.processing, 1);
  assert.equal(s.done, 1);
  assert.equal(s.failed, 1);
  assert.equal(s.total, 4);
  assert.equal(s.failed24h, 1);
});

/* ============================== worker ============================== */

test('worker.tickOnce: 并发不超过 concurrency', async () => {
  reset();
  let active = 0;
  let maxActive = 0;
  registry.register('slow', async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 15));
    active -= 1;
    return { ok: true };
  });
  for (let i = 0; i < 6; i += 1) {
    seed({ id: `w${i}`, type: 'slow', status: 'pending' });
  }
  const claimed = await worker.tickOnce({ concurrency: 2, batchSize: 6, workerId: 'w-test' });
  assert.equal(claimed, 6);
  assert.ok(maxActive <= 2, `maxActive=${maxActive}`);
  assert.equal(state.messages.filter(r => r.status === 'done').length, 6);
});

test('worker: start/stop 生命周期', async () => {
  reset();
  const started = worker.startWorker({ intervalMs: 60000 });
  assert.equal(started.already, false);
  assert.equal(worker.isRunning(), true);
  await worker.stopWorker({ timeoutMs: 500 });
  assert.equal(worker.isRunning(), false);
});

test('worker: 停止后不再抢占新消息（计数探针）', async () => {
  reset();
  registry.register('system.ping', async () => ({ pong: true }));
  const first = seed({ id: 'w-before-stop' });

  const started = worker.startWorker({ intervalMs: 1000, concurrency: 1, batchSize: 5 });
  assert.equal(started.already, false);

  // 先证明 worker 确实在工作：等待首轮 tick 处理完已有消息
  const deadline = Date.now() + 2000;
  while (first.status !== 'done' && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 20));
  }
  assert.equal(first.status, 'done');

  await worker.stopWorker({ timeoutMs: 500 });
  assert.equal(worker.isRunning(), false);

  // 停止后新入队一条到期消息；若定时器未清理，超过一个轮询周期后会被抢占
  const second = seed({ id: 'w-after-stop' });
  const logsBefore = state.logs.length;
  await new Promise(r => setTimeout(r, 1300));

  assert.equal(second.status, 'pending');
  assert.equal(second.attempts, 0);
  assert.equal(second.lockedBy, null);
  assert.equal(state.logs.length, logsBefore);
});
