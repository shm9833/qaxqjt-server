'use strict';

/**
 * 抽奖流程(attempt)终态一致性回归测试
 *
 * 【本文件存在的理由】
 * 历史缺陷：2026-12-10 真机盯测发现抽奖业务全量完成、奖金已落账，
 * 但 lottery_draw_attempts 行始终停在 spinning。根因是 service.draw() 的事务回调内
 * 存在一句提前 `return { raced: false };`，把其后的 attempt 终态回写变成了不可达死代码。
 *
 * 旧测试为什么没抓到：test/lottery-draw-flow.test.js 把 services/lottery/service.js
 * 整个 stub 掉了，stub 自己完成了 attempt 回写 —— 真代码里的死代码永远测不到。
 * 本文件因此坚持两条原则：
 *   1) 核心回归用例跑**真实** service.js（只替换 prisma 与风控），让事务回调真实执行；
 *   2) 用 ESLint no-unreachable 做静态守卫，把"return 之后还有语句"这类死代码挡在 CI 之外。
 *
 * 覆盖：
 *   A. 真实 service.draw 事务路径 → attempt 必须落到 completed（本次 P0 的直接回归）
 *   B. 负向验证：注入历史缺陷复现卡 spinning，并证明兜底自愈可修复
 *   C. draw-flow.complete() 兜底：上游未回写时流程终态仍必须落地
 *   D. 存量对账 sweep：钱已发→completed；未开奖→failed
 *   E. 边界与幂等：终态不覆写、未知状态不改写、重复补偿幂等
 *   F. 静态守卫：no-unreachable 扫抽奖源码 + 负向验证守卫本身有效
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_min_64_xxxxx';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
process.env.LOTTERY_FLOW_SECRET = process.env.LOTTERY_FLOW_SECRET || 'test-flow-secret-0123456789';
process.env.LOTTERY_RATE_LIMIT_DISABLED = 'true';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('crypto');
const Module = require('module');

const srcDir = path.resolve(__dirname, '../src');
const rel = p => path.join(srcDir, p);
const requireFrom = p => require.resolve(rel(p));

/* ------------------------------------------------------------------ */
/* 内存态 + 伪 prisma                                                   */
/* ------------------------------------------------------------------ */

const ORDER_NO = 'ORD20261210999';
const PHONE = '13909381234';
const PERIOD_KEY = '2026-12';
const USER_ID = 'wxu_test_user';

const CFG = {
  id: 'cfg_test',
  drawMode: 'fixed',
  defaultRate: 0.025,
  minRate: 0.01,
  maxRate: 0.05,
  instantShare: 0.2,
  maxAmountCap: null,
  minDays: 4,
  minShows: 8,
  packageMatch: 'temple_fair',
  tiers: [{ rate: 0.025, weight: 1, label: '三等奖' }],
  payoutChannel: 'balance'
};

function makeState() {
  return {
    order: {
      id: 'ord_test',
      orderNo: ORDER_NO,
      phone: PHONE,
      status: 'confirmed',
      orderType: 'performance',
      totalAmount: 50000
    },
    account: {
      id: 'acc_test',
      orderId: 'ord_test',
      orderNo: ORDER_NO,
      customerId: 'cus_test',
      customerName: '张测试',
      phone: PHONE,
      status: 'eligible',
      packageType: 'temple_fair',
      baseAmount: 50000,
      estimatedPool: 1250,
      poolRate: null,
      poolAmount: null,
      instantAmount: null,
      finalAmount: null,
      drawnAt: null,
      settleDueAt: null,
      settledAt: null,
      configId: 'cfg_test',
      attemptCount: 0,
      lastError: null
    },
    attempts: new Map(),
    draws: [],
    payouts: [],
    logs: [],
    txCalls: 0,
    attemptUpdates: []
  };
}

function makePrisma(state) {
  const matchAttempt = where => {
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
      return (
        Array.from(state.attempts.values()).find(a => a.financeUserPeriodKey === where.financeUserPeriodKey) || null
      );
    }
    return null;
  };

  const prismaStub = {
    order: {
      findUnique: async ({ where }) => {
        if (!where) return null;
        if (where.orderNo) return state.order.orderNo === where.orderNo ? state.order : null;
        if (where.id) return state.order.id === where.id ? state.order : null;
        return null;
      },
      findMany: async () => [],
      count: async () => 0
    },
    lotteryAccount: {
      findUnique: async ({ where }) => {
        if (!where) return null;
        if (where.id) return state.account && state.account.id === where.id ? state.account : null;
        if (where.orderId) return state.account && state.account.orderId === where.orderId ? state.account : null;
        return null;
      },
      findFirst: async ({ where }) => {
        if (where && where.orderNo && state.account.orderNo === where.orderNo) return state.account;
        return null;
      },
      findMany: async () => [],
      groupBy: async () => [],
      aggregate: async () => ({ _count: { _all: 0 }, _sum: {} }),
      updateMany: async ({ where, data }) => {
        state.txCalls++;
        if (where.id && state.account.id !== where.id) return { count: 0 };
        if (where.status && state.account.status !== where.status) return { count: 0 };
        Object.assign(state.account, data);
        return { count: 1 };
      },
      update: async ({ where, data }) => {
        Object.assign(state.account, data);
        return state.account;
      }
    },
    lotteryDraw: {
      create: async ({ data }) => {
        state.draws.push(data);
        return data;
      },
      findUnique: async ({ where }) => state.draws.find(d => d.accountId === where.accountId) || null,
      findMany: async () => state.draws
    },
    lotteryPayout: {
      create: async ({ data }) => {
        state.payouts.push(data);
        return data;
      },
      findMany: async ({ where }) =>
        state.payouts.filter(p => !where || !where.accountId || p.accountId === where.accountId),
      count: async ({ where }) =>
        state.payouts.filter(p => !where || !where.accountId || p.accountId === where.accountId).length,
      update: async ({ where, data }) => {
        const row = state.payouts.find(p => p.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      }
    },
    lotteryEventLog: {
      create: async ({ data }) => {
        state.logs.push(data);
        return data;
      }
    },
    lotteryDrawAttempt: {
      findUnique: async ({ where }) => matchAttempt(where),
      findFirst: async ({ where }) => {
        const hit = Array.from(state.attempts.values()).find(a => {
          if (where.periodKey && a.periodKey !== where.periodKey) return false;
          if (where.orderNo && a.orderNo !== where.orderNo) return false;
          if (where.status && a.status !== where.status) return false;
          if (where.id && where.id.not && a.id === where.id.not) return false;
          return true;
        });
        return hit || null;
      },
      findMany: async ({ where = {}, take = 50, orderBy } = {}) => {
        let rows = Array.from(state.attempts.values());
        if (where.status) {
          const allowed = where.status.in || [where.status];
          rows = rows.filter(a => allowed.includes(a.status));
        }
        if (where.startedAt && where.startedAt.lt) {
          rows = rows.filter(a => new Date(a.startedAt) < new Date(where.startedAt.lt));
        }
        if (where.orderNo && where.orderNo.contains) {
          rows = rows.filter(a => a.orderNo.includes(where.orderNo.contains));
        }
        if (where.userId) rows = rows.filter(a => a.userId === where.userId);
        if (orderBy && orderBy.startedAt) rows = rows.sort((x, y) => new Date(x.startedAt) - new Date(y.startedAt));
        return rows.slice(0, take);
      },
      create: async ({ data }) => {
        const row = { ...data };
        state.attempts.set(row.id, row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = matchAttempt(where);
        if (!row) {
          const e = new Error('attempt not found');
          e.code = 'P2025';
          throw e;
        }
        Object.assign(row, data);
        state.attemptUpdates.push({ id: row.id, status: row.status });
        return row;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const row of state.attempts.values()) {
          if (where.status && where.status.in && !where.status.in.includes(row.status)) continue;
          if (where.status && !where.status.in && row.status !== where.status) continue;
          if (where.startedAt && where.startedAt.lt && !(new Date(row.startedAt) < new Date(where.startedAt.lt)))
            continue;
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
      }
    },
    $transaction: async fn => {
      state.txCalls++;
      return fn(prismaStub);
    }
  };
  return prismaStub;
}

/* ------------------------------------------------------------------ */
/* 模块装载工具（stub / 重新载入 / 补丁编译）                             */
/* ------------------------------------------------------------------ */

function stubModule(relPath, exports) {
  const id = require.resolve(rel(relPath));
  require.cache[id] = { id, filename: id, loaded: true, exports };
  return id;
}

function freshRequire(relPath) {
  const id = require.resolve(rel(relPath));
  delete require.cache[id];
  return require(id);
}

/** 以补丁方式编译模块副本（用于负向验证历史缺陷），不落盘 */
function compilePatched(relPath, transform) {
  const filename = require.resolve(rel(relPath));
  const source = fs.readFileSync(filename, 'utf8');
  const patched = transform(source);
  const m = new Module(filename, null);
  m.filename = filename;
  m.paths = Module._nodeModulePaths(path.dirname(filename));
  m._compile(patched, filename);
  return m.exports;
}

function makeAttempt(state, overrides = {}) {
  const attemptId = overrides.id || 'att_test_1';
  const requestId = overrides.requestId || 'req_test_1';
  const row = {
    id: attemptId,
    requestId,
    periodKey: PERIOD_KEY,
    orderNo: ORDER_NO,
    orderId: state.order.id,
    accountId: state.account.id,
    userId: USER_ID,
    userType: 'customer',
    status: 'spinning',
    financeEligible: true,
    financeTriggered: false,
    activeOrderKey: `${PERIOD_KEY}:${ORDER_NO}`,
    activeUserKey: `${PERIOD_KEY}:${USER_ID}`,
    financeUserPeriodKey: null,
    spinTokenHash: null,
    reservedTierJson: JSON.stringify({ rate: 0.025, label: '三等奖' }),
    resultJson: null,
    errorCode: null,
    errorMessage: null,
    startedAt: new Date(Date.now() - 60 * 1000),
    completedAt: null,
    expiredAt: null,
    clientIp: '127.0.0.1',
    userAgent: 'jest',
    fingerprint: 'fp_test',
    createdAt: new Date(Date.now() - 60 * 1000),
    updatedAt: new Date(Date.now() - 60 * 1000),
    ts: 0n,
    ...overrides
  };
  state.attempts.set(row.id, row);
  return row;
}

function spinTokenFor(attemptId, requestId) {
  return crypto
    .createHmac('sha256', process.env.LOTTERY_FLOW_SECRET)
    .update(`${attemptId}:${requestId}`)
    .digest('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/* ------------------------------------------------------------------ */
/* 全局桩：prisma / 配置 / 风控 / 资格                                   */
/* ------------------------------------------------------------------ */

let state = makeState();
let prismaStub = makePrisma(state);

stubModule('utils/prisma.js', prismaStub);
stubModule('services/lottery/config.js', {
  getActiveConfig: async () => CFG,
  normalize: c => ({ ...CFG, ...(c || {}) })
});
stubModule('services/lottery/eligibility.js', {
  loadOrder: async () => ({
    id: 'ord_test',
    orderNo: ORDER_NO,
    status: 'confirmed',
    performanceCount: 8,
    performanceStartDate: new Date('2027-03-20'),
    performanceEndDate: new Date('2027-03-26'),
    schedules: []
  }),
  evaluate: () => ({ pass: true, checks: [], reason: null, message: null }),
  rejectText: () => '',
  ALLOWED_STATUS: ['confirmed']
});
// 风控关闭：本用例只验证状态机，不引入设备指纹维度
stubModule('security/risk-config.js', {
  getActive: async () => {
    throw new Error('test: risk disabled');
  }
});
stubModule('services/risk/fingerprint.js', {
  normalizeFingerprint: () => 'fp_test',
  quotaCheck: async () => ({ allowed: true, limit: 1, used: 0 }),
  behaviorScore: () => ({ score: 0, reasons: [] }),
  consume: async () => {}
});
stubModule('services/risk/conflict.js', { detect: async () => {} });

const reconciler = freshRequire('services/lottery/attempt-reconciler.js');

function resetState() {
  state = makeState();
  prismaStub = makePrisma(state);
  stubModule('utils/prisma.js', prismaStub);
}

/* ================================================================== */
/* A. 真实 service.draw 事务路径（本次 P0 的直接回归）                    */
/* ================================================================== */

test('A1 真实 service.draw 落奖后 attempt 必须为 completed（回归：提前 return 死代码）', async () => {
  resetState();
  const attempt = makeAttempt(state);
  const service = freshRequire('services/lottery/service.js');

  const result = await service.draw({
    orderNo: ORDER_NO,
    phone: PHONE,
    ip: '127.0.0.1',
    ua: 'jest',
    fingerprint: 'fp_test',
    reservedTier: { rate: 0.025, label: '三等奖' },
    attemptId: attempt.id,
    flowMeta: { periodKey: PERIOD_KEY, userId: USER_ID }
  });

  const after = state.attempts.get(attempt.id);
  assert.strictEqual(after.status, 'completed', 'attempt 终态必须是 completed，不能停在 spinning');
  assert.strictEqual(after.financeTriggered, true, '落奖后 financeTriggered 必须为 true');
  assert.strictEqual(after.activeOrderKey, null, '完成后必须释放单号流程锁');
  assert.strictEqual(after.activeUserKey, null, '完成后必须释放用户流程锁');
  assert.strictEqual(after.financeUserPeriodKey, `${PERIOD_KEY}:${USER_ID}`, '必须写入周期唯一键，防止同周期重复抽奖');
  assert.ok(after.resultJson, '必须写入结果快照');
  assert.ok(after.completedAt, '必须写入完成时间');

  // 业务侧同步核对
  assert.strictEqual(state.account.status, 'drawn', '账户应落为 drawn');
  assert.strictEqual(state.account.poolAmount, 1250, '奖金池 = 50000 × 2.5% = 1250');
  assert.strictEqual(state.account.instantAmount, 250, '即时入账 = 1250 × 20% = 250');
  assert.strictEqual(state.account.finalAmount, 1000, '尾款 = 1250 × 80% = 1000');
  assert.strictEqual(state.payouts.length, 1, '应生成 1 条即时派息');
  assert.strictEqual(state.payouts[0].status, 'paid', 'balance 渠道即时派息应为 paid');
  assert.strictEqual(result.financeTriggered, true, '返回结果应带 financeTriggered=true');
});

/* ================================================================== */
/* B. 负向验证：注入历史缺陷 → 复现卡 spinning → 证明兜底可修复            */
/* ================================================================== */

test('B1 注入历史缺陷（提前 return）可复现 spinning，兜底自愈能把它修正为 completed', async () => {
  resetState();
  const attempt = makeAttempt(state);

  // 复刻生产事故现场：service.draw 事务回调里提前 return，后续回写变成死代码
  const brokenService = compilePatched('services/lottery/service.js', src =>
    src.replace(
      '    let flowResult = null;\n    if (attemptId) {',
      '    return { raced: false };\n    let flowResult = null;\n    if (attemptId) {'
    )
  );

  await brokenService.draw({
    orderNo: ORDER_NO,
    phone: PHONE,
    ip: '127.0.0.1',
    ua: 'jest',
    fingerprint: 'fp_test',
    reservedTier: { rate: 0.025, label: '三等奖' },
    attemptId: attempt.id,
    flowMeta: { periodKey: PERIOD_KEY, userId: USER_ID }
  });

  const stuck = state.attempts.get(attempt.id);
  assert.strictEqual(stuck.status, 'spinning', '负向验证：注入缺陷后 attempt 确实卡在 spinning（复现成功）');
  assert.strictEqual(state.account.status, 'drawn', '但账户已落为 drawn —— 正是"钱已发、流程未终结"的中间态');

  // 兜底自愈
  const fixed = await reconciler.ensureTerminalAttempt({
    prisma: prismaStub,
    attemptId: attempt.id,
    expected: {
      status: 'completed',
      financeEligible: true,
      financeTriggered: true,
      resultJson: { tierLabel: '三等奖' },
      financeUserPeriodKey: `${PERIOD_KEY}:${USER_ID}`
    },
    operator: 'test'
  });
  assert.strictEqual(fixed.repaired, true, '兜底自愈必须修复状态');
  assert.strictEqual(state.attempts.get(attempt.id).status, 'completed', '修复后必须为 completed');
  assert.ok(
    state.logs.some(l => l.event === 'draw_flow_reconciled'),
    '必须留下 draw_flow_reconciled 事件日志以便追溯'
  );
});

/* ================================================================== */
/* C. draw-flow.complete() 兜底：上游不回写时终态仍须落地               */
/* ================================================================== */

test('C1 complete() 在上游未回写 attempt 时，兜底机制仍把流程推到 completed', async () => {
  resetState();
  const attempt = makeAttempt(state);
  const requestId = attempt.requestId;
  const token = spinTokenFor(attempt.id, requestId);
  attempt.spinTokenHash = hashToken(token);

  // 用"有缺陷的 service"替换：只完成业务，不回写 attempt —— 精确模拟生产事故
  stubModule('services/lottery/service.js', {
    activate: async () => ({ created: false }),
    sampleTier: tiers => (tiers && tiers[0]) || CFG.tiers[0],
    draw: async () => ({
      alreadyDrawn: false,
      orderNo: ORDER_NO,
      customerName: '张*',
      tierLabel: '三等奖',
      draw: { poolAmount: 1250, instantAmount: 250, finalAmount: 1000 },
      rule: {},
      financeTriggered: true
    })
  });
  const flow = freshRequire('services/lottery/draw-flow.js');

  const out = await flow.complete({
    attemptId: attempt.id,
    requestId,
    spinToken: token,
    user: { sub: USER_ID, role: 'customer' },
    ip: '127.0.0.1',
    ua: 'jest',
    fingerprint: 'fp_test'
  });

  const after = state.attempts.get(attempt.id);
  assert.strictEqual(after.status, 'completed', '兜底后 attempt 必须为 completed');
  assert.strictEqual(after.financeTriggered, true);
  assert.strictEqual(after.activeOrderKey, null, '必须释放单号流程锁');
  assert.ok(after.resultJson, '必须写入结果快照');
  assert.strictEqual(out.financeTriggered, true, '返回给前端的结果应标记已触发财务');

  // 恢复真实 service，避免影响后续用例
  delete require.cache[require.resolve(rel('services/lottery/service.js'))];
});

/* ================================================================== */
/* D. 存量对账 sweep                                                   */
/* ================================================================== */

test('D1 sweep：账户已开奖（钱已发）→ attempt 修正为 completed', async () => {
  resetState();
  state.account.status = 'drawn';
  state.account.poolAmount = 1250;
  state.account.instantAmount = 250;
  state.account.finalAmount = 1000;
  state.payouts.push({ id: 'pay_1', accountId: state.account.id, stage: 'instant', amount: 250, status: 'paid' });
  const attempt = makeAttempt(state, { id: 'att_stale_1' });

  const stat = await reconciler.sweepStaleAttempts({ prisma: prismaStub, olderThanMs: 1000, operator: 'test' });

  assert.strictEqual(stat.scanned, 1);
  assert.strictEqual(stat.repairedCompleted, 1, '钱已发必须修正为 completed');
  assert.strictEqual(state.attempts.get(attempt.id).status, 'completed');
  assert.strictEqual(state.attempts.get(attempt.id).financeTriggered, true);
});

test('D2 sweep：账户未开奖且无派息 → attempt 置 failed 并释放流程锁', async () => {
  resetState();
  const attempt = makeAttempt(state, { id: 'att_stale_2' });

  const stat = await reconciler.sweepStaleAttempts({ prisma: prismaStub, olderThanMs: 1000, operator: 'test' });

  assert.strictEqual(stat.repairedFailed, 1, '未开奖必须置 failed');
  const after = state.attempts.get(attempt.id);
  assert.strictEqual(after.status, 'failed');
  assert.strictEqual(after.activeOrderKey, null, '必须释放单号流程锁，否则后续无法再次抽奖');
  assert.strictEqual(after.activeUserKey, null, '必须释放用户流程锁');
  assert.strictEqual(after.errorCode, 'DRAW_STALE_ABANDONED');
});

test('D3 sweep dryRun 只体检不落库', async () => {
  resetState();
  state.account.status = 'drawn';
  state.payouts.push({ id: 'pay_2', accountId: state.account.id, stage: 'instant', amount: 250, status: 'paid' });
  const attempt = makeAttempt(state, { id: 'att_stale_3' });

  const stat = await reconciler.sweepStaleAttempts({
    prisma: prismaStub,
    olderThanMs: 1000,
    dryRun: true
  });

  assert.strictEqual(stat.repairedCompleted, 1);
  assert.strictEqual(state.attempts.get(attempt.id).status, 'spinning', 'dryRun 不得改库');
});

/* ================================================================== */
/* E. 边界与幂等                                                       */
/* ================================================================== */

test('E1 已是终态的 attempt 不被覆写（complete 幂等）', async () => {
  resetState();
  const attempt = makeAttempt(state, { id: 'att_terminal', status: 'completed', financeTriggered: true });

  const r = await reconciler.ensureTerminalAttempt({
    prisma: prismaStub,
    attemptId: attempt.id,
    expected: { status: 'failed' }
  });

  assert.strictEqual(r.code, 'ALREADY_TERMINAL');
  assert.strictEqual(r.repaired, false);
  assert.strictEqual(state.attempts.get(attempt.id).status, 'completed', '终态不得被改写');
});

test('E2 未知状态不自动改写（交由巡检报警，避免掩盖更深层问题）', async () => {
  resetState();
  const attempt = makeAttempt(state, { id: 'att_weird', status: 'weird_status' });

  const r = await reconciler.ensureTerminalAttempt({
    prisma: prismaStub,
    attemptId: attempt.id,
    expected: { status: 'completed' }
  });

  assert.strictEqual(r.code, 'UNEXPECTED_STATUS');
  assert.strictEqual(state.attempts.get(attempt.id).status, 'weird_status');
});

test('E3 重复补偿幂等：第二次调用识别为已完成', async () => {
  resetState();
  const attempt = makeAttempt(state, { id: 'att_idem' });

  const first = await reconciler.ensureTerminalAttempt({
    prisma: prismaStub,
    attemptId: attempt.id,
    expected: { status: 'completed', financeTriggered: true }
  });
  const second = await reconciler.ensureTerminalAttempt({
    prisma: prismaStub,
    attemptId: attempt.id,
    expected: { status: 'completed', financeTriggered: true }
  });

  assert.strictEqual(first.repaired, true);
  assert.strictEqual(second.repaired, false);
  assert.strictEqual(second.code, 'ALREADY_TERMINAL');
});

test('E4 attempt 不存在时返回明确错误而不是抛异常', async () => {
  resetState();
  const r = await reconciler.ensureTerminalAttempt({ prisma: prismaStub, attemptId: 'att_not_exist' });
  assert.strictEqual(r.code, 'ATTEMPT_NOT_FOUND');
  assert.strictEqual(r.ok, false);
});

test('E5 一致性体检能识别"账户已开奖但流程仍在转"的清单', async () => {
  resetState();
  state.account.status = 'drawn';
  makeAttempt(state, { id: 'att_bad' });

  const auditResult = await reconciler.auditAttemptConsistency({ prisma: prismaStub });

  assert.strictEqual(auditResult.inconsistent, 1);
  assert.strictEqual(auditResult.issues[0].reason, 'ACCOUNT_DRAWN_BUT_ATTEMPT_RUNNING');
  assert.strictEqual(auditResult.issues[0].orderNo, ORDER_NO);
});

/* ================================================================== */
/* F. 静态守卫：ESLint no-unreachable                                  */
/* ================================================================== */

test('F1 抽奖源码不得存在"return 之后还有语句"的死代码（no-unreachable 静态守卫）', async () => {
  const { ESLint } = require('eslint');
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: {
      languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs' },
      rules: { 'no-unreachable': 'error' }
    }
  });

  const files = fs
    .readdirSync(rel('services/lottery'))
    .filter(f => f.endsWith('.js'))
    .map(f => rel(path.join('services/lottery', f)));

  const results = await eslint.lintFiles(files);
  const problems = results
    .flatMap(r => r.messages.map(m => `${path.basename(r.filePath)}:${m.line}:${m.column} ${m.message}`))
    .filter(t => /no-unreachable/.test(t) || /Unreachable/.test(t));

  assert.deepStrictEqual(problems, [], `抽奖源码存在不可达语句：\n${problems.join('\n')}`);
});

test('F2 静态守卫对历史缺陷必须能报错（负向验证守卫本身有效）', async () => {
  const { ESLint } = require('eslint');
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: {
      languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs' },
      rules: { 'no-unreachable': 'error' }
    }
  });

  const filename = require.resolve(rel('services/lottery/service.js'));
  const source = fs.readFileSync(filename, 'utf8');
  const broken = source.replace(
    '    let flowResult = null;\n    if (attemptId) {',
    '    return { raced: false };\n    let flowResult = null;\n    if (attemptId) {'
  );
  assert.notStrictEqual(broken, source, '补丁必须真的改动了源码，否则本用例无效');

  const [result] = await eslint.lintText(broken, { filePath: filename });
  const unreachable = result.messages.filter(m => m.ruleId === 'no-unreachable');
  assert.ok(unreachable.length > 0, '守卫必须能抓出注入的提前 return');
});
