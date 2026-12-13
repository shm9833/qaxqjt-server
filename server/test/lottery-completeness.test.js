'use strict';

/**
 * 抽奖功能完善回归测试（2026-12-10）
 *
 * 覆盖本轮补齐的三处缺陷：
 *   FIX-01 maxAmountCap 封顶：computePool 在配置正数上限且结果超限时收紧奖金池，
 *          且 20/80 拆分基于封顶后池额（inst + final === pool），capped 标记正确。
 *   FIX-02 复算一致：verifyAccount 传入带 maxAmountCap 的配置时，对封顶后的账户复算通过，
 *          不再误报 POOL_MISMATCH；未封顶配置行为与历史一致。
 *   FIX-03 配置校验：updateConfig 拒绝非正数封顶额。
 *
 * 纯函数测试（money/config），不依赖数据库；mock 仅覆盖 prisma 最小面。
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const srcDir = path.resolve(__dirname, '../src');
const { computePool, verifyAccount, round2 } = require(path.join(srcDir, 'services/lottery/money.js'));

/* ---------------- FIX-01 封顶计算 ---------------- */

test('FIX-01a 未配置封顶时行为与历史一致（无 capped 影响）', () => {
  const r = computePool(10000, 0.05, 0.2, null);
  assert.strictEqual(r.poolAmount, 500);
  assert.strictEqual(r.instantAmount, 100);
  assert.strictEqual(r.finalAmount, 400);
  assert.strictEqual(r.capped, false);
});

test('FIX-01b 配置封顶且未超限时按原比例，不封顶', () => {
  const r = computePool(10000, 0.03, 0.2, 1000);
  assert.strictEqual(r.poolAmount, 300);
  assert.strictEqual(r.capped, false);
});

test('FIX-01c 配置封顶且超限时收紧到封顶额，拆分仍闭合', () => {
  const r = computePool(10000, 0.05, 0.2, 400);
  assert.strictEqual(r.poolAmount, 400);
  assert.strictEqual(r.instantAmount, 80);
  assert.strictEqual(r.finalAmount, 320);
  assert.strictEqual(r.capped, true);
  assert.strictEqual(round2(r.instantAmount + r.finalAmount), r.poolAmount, '拆分之和必须等于封顶后池额');
});

test('FIX-01d 封顶额为 0 / 负数时不生效（视为未配置）', () => {
  for (const cap of [0, -1]) {
    const r = computePool(10000, 0.05, 0.2, cap);
    assert.strictEqual(r.poolAmount, 500);
    assert.strictEqual(r.capped, false);
  }
});

/* ---------------- FIX-02 封顶下复算一致 ---------------- */

test('FIX-02a 封顶账户按封顶配置复算通过，不误报', () => {
  const cfg = { minRate: 0.02, maxRate: 0.05, instantShare: 0.2, maxAmountCap: 400 };
  const calc = computePool(10000, 0.05, 0.2, 400);
  const account = {
    baseAmount: calc.baseAmount,
    poolRate: calc.rate,
    poolAmount: calc.poolAmount,
    instantAmount: calc.instantAmount,
    finalAmount: calc.finalAmount,
    status: 'drawn'
  };
  const v = verifyAccount(account, cfg, []);
  assert.strictEqual(v.ok, true, JSON.stringify(v.issues));
});

test('FIX-02b 封顶账户若漏传 cap 配置则复算报错（证明 cap 参与复算）', () => {
  const calc = computePool(10000, 0.05, 0.2, 400);
  const account = {
    baseAmount: calc.baseAmount,
    poolRate: calc.rate,
    poolAmount: calc.poolAmount,
    instantAmount: calc.instantAmount,
    finalAmount: calc.finalAmount,
    status: 'drawn'
  };
  const cfgNoCap = { minRate: 0.02, maxRate: 0.05, instantShare: 0.2, maxAmountCap: null };
  const v = verifyAccount(account, cfgNoCap, []);
  assert.strictEqual(v.ok, false);
  assert.ok(
    v.issues.some(i => i.code === 'POOL_MISMATCH'),
    '应报奖金池复算不符'
  );
});

/* ---------------- FIX-03 配置校验（通过 updateConfig 走 validate） ---------------- */

const requireFrom = rel => require.resolve(path.join(srcDir, rel));

test('FIX-03 updateConfig 拒绝非正数封顶额', async () => {
  // 注入 prisma 桩，使 getActiveConfig 能返回一份基线配置
  const cfgRow = {
    id: 'cfg1',
    version: 1,
    isActive: true,
    minRate: 0.02,
    maxRate: 0.05,
    defaultRate: 0.03,
    instantShare: 0.2,
    drawMode: 'fixed',
    tiersJson: null,
    minDays: 4,
    minShows: 8,
    packageMatch: '庙会',
    settleGraceHours: 0,
    payoutChannel: 'balance',
    maxAmountCap: null
  };
  const prismaStub = {
    lotteryConfig: {
      findFirst: async () => cfgRow,
      findMany: async () => [cfgRow],
      findUnique: async () => cfgRow
    },
    $transaction: async cb =>
      cb({
        lotteryConfig: {
          updateMany: async () => ({ count: 1 }),
          create: async () => cfgRow
        }
      })
  };
  const prismaId = requireFrom('utils/prisma.js');
  require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: prismaStub };

  const config = require(requireFrom('services/lottery/config.js'));
  await assert.rejects(
    () => config.updateConfig({ maxAmountCap: -5 }, 'tester'),
    err => /封顶/.test(err.message || '')
  );
  await assert.rejects(
    () => config.updateConfig({ maxAmountCap: 0 }, 'tester'),
    err => /封顶/.test(err.message || '')
  );
});
