'use strict';

/**
 * 抽奖转盘两阶段流程回归测试。
 * 覆盖：完整动画时长门槛、访客不触发财务、周期资格、同单号/同用户流程锁、
 *       请求幂等、完成幂等、身份绑定、操作日志字段。
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const srcDir = path.resolve(__dirname, '../src');
const requireFrom = rel => require.resolve(path.join(srcDir, rel));

const state = {
  order: { id: 'ord1', orderNo: 'ORD20261210001', phone: '13800000000', status: 'confirmed' },
  account: {
    id: 'acc1',
    orderId: 'ord1',
    orderNo: 'ORD20261210001',
    phone: '13800000000',
    status: 'eligible',
    poolAmount: null
  },
  attempts: new Map(),
  logs: [],
  drawCalls: [],
  createCount: 0,
  drawError: null
};

const cfg = {
  id: 'cfg1',
  drawMode: 'fixed',
  defaultRate: 0.03,
  tiers: [{ rate: 0.03, weight: 1, label: '固定比例' }]
};

function matchAttempt(where) {
  if (!where) return null;
  if (where.id) return state.attempts.get(where.id) || null;
  if (where.requestId) {
    return Array.from(state.attempts.values()).find(a => a.requestId === where.requestId) || null;
  }
  if (where.activeOrderKey) {
    return Array.from(state.attempts.values()).find(a => a.activeOrderKey === where.activeOrderKey) || null;
  }
  if (where.activeUserKey) {
    return Array.from(state.attempts.values()).find(a => a.activeUserKey === where.activeUserKey) || null;
  }
  if (where.financeUserPeriodKey) {
    return Array.from(state.attempts.values()).find(a => a.financeUserPeriodKey === where.financeUserPeriodKey) || null;
  }
  return null;
}

const prismaStub = {
  order: { findUnique: async () => state.order },
  lotteryAccount: { findUnique: async () => state.account },
  lotteryDrawAttempt: {
    findUnique: async ({ where }) => matchAttempt(where),
    findFirst: async ({ where }) => {
      return (
        Array.from(state.attempts.values()).find(a => {
          if (where.periodKey && a.periodKey !== where.periodKey) return false;
          if (where.orderNo && a.orderNo !== where.orderNo) return false;
          if (where.status && a.status !== where.status) return false;
          if (where.id && where.id.not && a.id === where.id.not) return false;
          return true;
        }) || null
      );
    },
    create: async ({ data }) => {
      state.createCount++;
      const row = { ...data };
      state.attempts.set(row.id, row);
      return row;
    },
    update: async ({ where, data }) => {
      const row = matchAttempt(where);
      if (!row) throw new Error('attempt not found');
      Object.assign(row, data);
      return row;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const row of state.attempts.values()) {
        if (row.status !== where.status) continue;
        if (where.startedAt && where.startedAt.lt && !(new Date(row.startedAt) < where.startedAt.lt)) continue;
        if (where.OR) {
          const hit = where.OR.some(cond => {
            if (cond.orderNo && row.orderNo !== cond.orderNo) return false;
            if (cond.userId && row.userId !== cond.userId) return false;
            return true;
          });
          if (!hit) continue;
        }
        Object.assign(row, data);
        count++;
      }
      return { count };
    },
    upsert: async ({ where, create, update }) => {
      const row = matchAttempt(where);
      if (row) {
        Object.assign(row, update);
        return row;
      }
      const created = { ...create };
      state.attempts.set(created.id, created);
      return created;
    },
    findMany: async ({ where, skip = 0, take = 20 }) => {
      return Array.from(state.attempts.values())
        .filter(a => {
          if (where.orderNo && where.orderNo.contains && !a.orderNo.includes(where.orderNo.contains)) return false;
          if (where.userId && a.userId !== where.userId) return false;
          if (where.status && a.status !== where.status) return false;
          return true;
        })
        .sort((a, b) => new Date(b.createdAt || b.startedAt) - new Date(a.createdAt || a.startedAt))
        .slice(skip, skip + take);
    },
    count: async ({ where }) => {
      return Array.from(state.attempts.values()).filter(a => {
        if (where.orderNo && where.orderNo.contains && !a.orderNo.includes(where.orderNo.contains)) return false;
        if (where.userId && a.userId !== where.userId) return false;
        if (where.status && a.status !== where.status) return false;
        return true;
      }).length;
    }
  },
  lotteryEventLog: {
    create: async ({ data }) => {
      state.logs.push(data);
      return data;
    }
  }
};

const serviceStub = {
  activate: async () => ({ created: false }),
  sampleTier: tiers => tiers[0],
  draw: async args => {
    state.drawCalls.push(args);
    if (state.drawError) throw state.drawError;
    const attempt = state.attempts.get(args.attemptId);
    const result = {
      alreadyDrawn: false,
      orderNo: state.account.orderNo,
      customerName: '张*',
      tierLabel: args.reservedTier.label,
      draw: { poolAmount: 300, instantAmount: 60, finalAmount: 240 },
      financeTriggered: true
    };
    Object.assign(attempt, {
      status: 'completed',
      financeTriggered: true,
      financeUserPeriodKey: `${args.flowMeta.periodKey}:${args.flowMeta.userId}`,
      activeOrderKey: null,
      activeUserKey: null,
      resultJson: JSON.stringify(result),
      completedAt: new Date()
    });
    return result;
  }
};

const stubs = [
  [requireFrom('utils/prisma.js'), prismaStub],
  [requireFrom('services/lottery/service.js'), serviceStub],
  [requireFrom('services/lottery/config.js'), { getActiveConfig: async () => cfg }],
  [
    requireFrom('services/lottery/eligibility.js'),
    {
      loadOrder: async () => state.order,
      evaluate: () => ({ pass: true, checks: [] }),
      rejectText: () => ''
    }
  ]
];
for (const [id, stub] of stubs) {
  require.cache[id] = { id, filename: id, loaded: true, exports: stub };
}

const flow = require(requireFrom('services/lottery/draw-flow.js'));
const { BusinessError } = require(requireFrom('middleware/error-handler.js'));

function reset() {
  state.order = { id: 'ord1', orderNo: 'ORD20261210001', phone: '13800000000', status: 'confirmed' };
  state.account = {
    id: 'acc1',
    orderId: 'ord1',
    orderNo: 'ORD20261210001',
    phone: '13800000000',
    status: 'eligible',
    poolAmount: null
  };
  state.attempts = new Map();
  state.logs = [];
  state.drawCalls = [];
  state.createCount = 0;
  state.drawError = null;
}

const user = { sub: 'user1', role: 'customer' };
const base = { orderNo: 'ORD20261210001', phone: '13800000000', ip: '1.1.1.1', ua: 'test', fingerprint: 'fp1' };

async function ageAttempt(attemptId) {
  const row = state.attempts.get(attemptId);
  row.startedAt = new Date(Date.now() - flow.FLOW_MIN_DURATION_MS - 100);
}

test('周期按东八区自然月计算', () => {
  assert.strictEqual(flow.currentPeriodKey(new Date('2026-12-31T16:30:00Z')), '2027-01');
  assert.strictEqual(flow.currentPeriodKey(new Date('2026-12-31T15:59:59Z')), '2026-12');
});

test('访客可完成流程但 financeTriggered=false，且不调用发奖服务', async () => {
  reset();
  const started = await flow.start({ ...base, requestId: 'req-guest-000000000001', user: null });
  assert.strictEqual(started.financeEligible, false);
  assert.strictEqual(started.errorCode, 'LOGIN_REQUIRED');
  await ageAttempt(started.attemptId);
  const out = await flow.complete({
    attemptId: started.attemptId,
    requestId: started.requestId,
    spinToken: started.spinToken,
    user: null,
    ip: base.ip,
    ua: base.ua,
    fingerprint: base.fingerprint
  });
  assert.strictEqual(out.financeTriggered, false);
  assert.strictEqual(out.reason, 'LOGIN_REQUIRED');
  assert.strictEqual(state.drawCalls.length, 0);
  const log = state.logs.find(l => l.event === 'draw_completed');
  assert.ok(log);
  const payload = JSON.parse(log.payloadJson);
  assert.strictEqual(payload.userId, null);
  assert.strictEqual(payload.orderNo, base.orderNo);
  assert.strictEqual(payload.financeTriggered, false);
});

test('动画未结束禁止提交完成', async () => {
  reset();
  const started = await flow.start({ ...base, requestId: 'req-early-000000000001', user });
  await assert.rejects(
    () =>
      flow.complete({ attemptId: started.attemptId, requestId: started.requestId, spinToken: started.spinToken, user }),
    err => err instanceof BusinessError && err.key === 'DRAW_NOT_FINISHED'
  );
  assert.strictEqual(state.drawCalls.length, 0);
});

test('已登录且具备资格：完整动画后只触发一次财务', async () => {
  reset();
  const started = await flow.start({ ...base, requestId: 'req-valid-000000000001', user });
  assert.strictEqual(started.financeEligible, true);
  await ageAttempt(started.attemptId);
  const args = { attemptId: started.attemptId, requestId: started.requestId, spinToken: started.spinToken, user };
  const out = await flow.complete(args);
  assert.strictEqual(out.financeTriggered, true);
  assert.strictEqual(out.alreadyDrawn, false);
  assert.strictEqual(state.drawCalls.length, 1);
  assert.strictEqual(state.drawCalls[0].reservedTier.label, '固定比例');
  assert.strictEqual(state.drawCalls[0].flowMeta.userId, 'user1');

  const again = await flow.complete(args);
  assert.strictEqual(again.financeTriggered, true);
  assert.strictEqual(state.drawCalls.length, 1, '完成接口重放不得再次发奖');
});

test('同一 requestId 重放返回同一流程；不同请求同单号进行中被锁拒绝', async () => {
  reset();
  const first = await flow.start({ ...base, requestId: 'req-same-0000000000001', user });
  const replay = await flow.start({ ...base, requestId: 'req-same-0000000000001', user });
  assert.strictEqual(replay.attemptId, first.attemptId);
  assert.strictEqual(replay.replayed, true);
  assert.strictEqual(state.createCount, 1);

  await assert.rejects(
    () => flow.start({ ...base, requestId: 'req-other-00000000001', user }),
    err => err instanceof BusinessError && err.key === 'DRAW_IN_PROGRESS'
  );
  assert.strictEqual(state.createCount, 1);
});

test('同一用户进行中换单号也被流程锁拒绝', async () => {
  reset();
  await flow.start({ ...base, requestId: 'req-user-lock-00000001', user });
  state.order = { ...state.order, orderNo: 'ORD20261210002' };
  state.account = { ...state.account, orderNo: 'ORD20261210002' };
  await assert.rejects(
    () => flow.start({ ...base, orderNo: 'ORD20261210002', requestId: 'req-user-lock-00000002', user }),
    err => err instanceof BusinessError && err.key === 'DRAW_IN_PROGRESS'
  );
});

test('当前周期已参与：只记录体验，不触发财务', async () => {
  reset();
  const periodKey = flow.currentPeriodKey();
  state.attempts.set('old-done', {
    id: 'old-done',
    requestId: 'old-request-0000000001',
    periodKey,
    orderNo: base.orderNo,
    status: 'completed',
    financeTriggered: false,
    activeOrderKey: null,
    activeUserKey: null,
    financeUserPeriodKey: null,
    startedAt: new Date(),
    createdAt: new Date()
  });
  const started = await flow.start({ ...base, requestId: 'req-period-0000000001', user });
  assert.strictEqual(started.financeEligible, false);
  assert.strictEqual(started.errorCode, 'PERIOD_ALREADY_PARTICIPATED');
});

test('同一用户本周期已触发财务：换单号也不再触发', async () => {
  reset();
  const periodKey = flow.currentPeriodKey();
  state.attempts.set('old-fin', {
    id: 'old-fin',
    requestId: 'old-fin-request-0000001',
    periodKey,
    orderNo: 'ORD-OLD',
    userId: 'user1',
    status: 'completed',
    financeTriggered: true,
    activeOrderKey: null,
    activeUserKey: null,
    financeUserPeriodKey: `${periodKey}:user1`,
    startedAt: new Date(),
    createdAt: new Date()
  });
  const started = await flow.start({ ...base, requestId: 'req-user-period-0000001', user });
  assert.strictEqual(started.financeEligible, false);
  assert.strictEqual(started.errorCode, 'USER_PERIOD_ALREADY_DRAWN');
});

test('完成接口身份绑定：发起人与提交人不一致则拒绝', async () => {
  reset();
  const started = await flow.start({ ...base, requestId: 'req-identity-000000001', user });
  await ageAttempt(started.attemptId);
  await assert.rejects(
    () =>
      flow.complete({
        attemptId: started.attemptId,
        requestId: started.requestId,
        spinToken: started.spinToken,
        user: { sub: 'user2', role: 'customer' }
      }),
    err => err instanceof BusinessError && err.key === 'FORBIDDEN'
  );
  assert.strictEqual(state.drawCalls.length, 0);
});

test('流程日志列表包含用户、单号、周期、状态与财务字段', async () => {
  reset();
  await flow.start({ ...base, requestId: 'req-list-000000000001', user });
  const out = await flow.listAttempts({
    page: 1,
    pageSize: 20,
    orderNo: base.orderNo,
    userId: 'user1',
    status: 'spinning'
  });
  assert.strictEqual(out.total, 1);
  assert.strictEqual(out.rows[0].userId, 'user1');
  assert.strictEqual(out.rows[0].orderNo, base.orderNo);
  assert.ok(out.rows[0].periodKey);
  assert.strictEqual(out.rows[0].status, 'spinning');
  assert.strictEqual(typeof out.rows[0].financeEligible, 'boolean');
  assert.strictEqual(typeof out.rows[0].financeTriggered, 'boolean');
});
