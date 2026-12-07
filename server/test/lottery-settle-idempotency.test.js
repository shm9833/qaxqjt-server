'use strict';

/**
 * 抽奖结算幂等与空指针防御测试（2026-12-08 缺陷修复回归）
 *
 * 覆盖缺陷：
 *   BUG-01 并发结算竞态：后台人工结算与 worker 定时同时触发时，
 *          idempotencyKey 唯一约束冲突会让一方收到 500。
 *          修复后期望：撞车方回读既有发放单，返回 { already: true }。
 *   BUG-02 抽奖后账户缺失：事务提交后账户被清理，原实现读取 fresh.orderNo 抛 TypeError → 500。
 *          修复后期望：抛出业务错误 NOT_FOUND。
 *
 * 桩：prisma / lottery.config / risk-config / fingerprint / conflict（不影响真实计算模块 money.js）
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
const requireFrom = rel => require.resolve(path.join(srcDir, rel), { paths: [path.join(srcDir, 'services/lottery')] });

// ---- 状态容器：每个用例前重置 ----
const state = {
  transactionImpl: null
};

const prismaStub = {
  lotteryAccount: {
    findUnique: async () => null,
    update: async () => ({})
  },
  lotteryPayout: {
    findUnique: async () => null,
    findMany: async () => [],
    create: async () => ({})
  },
  lotteryDraw: { findUnique: async () => null, create: async () => ({}) },
  order: { findUnique: async () => null },
  lotteryConfig: { findUnique: async () => null },
  $transaction: async cb => state.transactionImpl(cb)
};

const cfg = {
  id: 'cfg1',
  drawMode: 'fixed',
  defaultRate: 0.03,
  minRate: 0.02,
  maxRate: 0.05,
  instantShare: 0.2,
  payoutChannel: 'balance',
  tiers: [],
  packageMatch: ''
};

const account = {
  id: 'acc1',
  orderId: 'ord1',
  orderNo: 'Q202612080001',
  customerName: '张三',
  phone: '13800000000',
  status: 'drawn',
  baseAmount: 10000,
  poolRate: 0.03,
  poolAmount: 300,
  instantAmount: 60,
  finalAmount: 240,
  settleDueAt: new Date(Date.now() - 86400000),
  configId: 'cfg1',
  createdAt: new Date()
};

const stubs = [
  [requireFrom('utils/prisma.js'), prismaStub],
  [
    requireFrom('services/lottery/config.js'),
    { getActiveConfig: async () => cfg, normalize: row => ({ ...cfg, ...row }) }
  ],
  [requireFrom('security/risk-config.js'), { getActive: async () => null }],
  [
    requireFrom('services/risk/fingerprint.js'),
    {
      normalizeFingerprint: () => 'fp1',
      quotaCheck: async () => ({ allowed: true }),
      behaviorScore: () => ({ score: 0, reasons: [] }),
      consume: async () => {},
      noteRequest: async () => {}
    }
  ],
  [requireFrom('services/risk/conflict.js'), { detect: async () => null }]
];

for (const [id, stub] of stubs) {
  require.cache[id] = { id, filename: id, loaded: true, exports: stub };
}

const service = require(requireFrom('services/lottery/service.js'));
const { BusinessError } = require(requireFrom('middleware/error-handler.js'));

function reset() {
  prismaStub.lotteryPayout.findUnique = async () => null;
  prismaStub.lotteryPayout.findMany = async () => [];
  prismaStub.order.findUnique = async () => ({ id: 'ord1', status: 'completed', phone: '13800000000' });
  prismaStub.lotteryAccount.findUnique = async () => account;
  state.transactionImpl = async cb =>
    cb({
      lotteryPayout: { findUnique: async () => null, create: async () => ({ id: 'p1' }) },
      lotteryAccount: { update: async () => ({}) },
      lotteryEventLog: { create: async () => ({}) },
      lotteryDraw: { create: async () => ({}) }
    });
}

test('BUG-01 并发结算撞唯一约束 → 回读既有发放单并返回幂等结果', async () => {
  reset();
  // 事务内先查不到发放单 → create 抛 P2002；事务外回读能查到另一路已写入的发放单
  state.transactionImpl = async cb =>
    cb({
      lotteryPayout: {
        findUnique: async () => null,
        create: async () => {
          const e = new Error('Unique constraint failed on the fields: (`idempotency_key`)');
          e.code = 'P2002';
          throw e;
        }
      },
      lotteryAccount: { update: async () => ({}) },
      lotteryEventLog: { create: async () => ({}) }
    });
  prismaStub.lotteryPayout.findUnique = async args =>
    args.where.idempotencyKey === 'final:acc1'
      ? { id: 'p-existing', stage: 'final', amount: 240, status: 'paid' }
      : null;

  const out = await service.settle('acc1');
  assert.strictEqual(out.already, true, '应返回幂等结果而非抛错');
  assert.strictEqual(out.payout.id, 'p-existing');
  assert.strictEqual(out.amount, 240);
});

test('BUG-01b 非唯一约束错误照常抛出（不吞异常）', async () => {
  reset();
  state.transactionImpl = async () => {
    const e = new Error('connection reset');
    e.code = 'P1001';
    throw e;
  };
  await assert.rejects(() => service.settle('acc1'), /connection reset|P1001/);
});

test('BUG-01c 正常结算路径仍返回 already=false', async () => {
  reset();
  const out = await service.settle('acc1');
  assert.strictEqual(out.already, false);
  assert.ok(out.payout);
});

test('BUG-02 抽奖事务后账户被删除 → 抛 NOT_FOUND 而非 TypeError', async () => {
  reset();
  prismaStub.order.findUnique = async () => ({ id: 'ord1', status: 'signed', phone: '13800000000' });
  prismaStub.lotteryAccount.findUnique = async () => ({
    ...account,
    status: 'eligible',
    poolAmount: null,
    poolRate: null,
    instantAmount: null,
    finalAmount: null
  });
  // 事务判定「已被并发请求抢先」，随后回读账户发现已被删除
  state.transactionImpl = async () => ({ raced: true });
  prismaStub.lotteryAccount.findUnique = (() => {
    let n = 0;
    return async () => (++n === 1 ? { ...account, status: 'eligible', poolAmount: null } : null);
  })();

  await assert.rejects(
    () =>
      service.draw({ orderNo: 'Q202612080001', phone: '13800000000', ip: '1.1.1.1', ua: 'test', fingerprint: 'fp1' }),
    err => {
      assert.ok(err instanceof BusinessError, '应为业务错误');
      assert.strictEqual(err.key, 'NOT_FOUND');
      return true;
    }
  );
});
