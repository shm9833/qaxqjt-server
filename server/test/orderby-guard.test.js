// orderby-guard.test.js —— 锁定「Prisma 多字段 orderBy 必须用数组形式」
//
// 背景：finance-reconciliation.js 的 listRecons 曾写成
//   orderBy: { reconMonth: 'desc', createdAt: 'desc' }
// Prisma 的单对象 orderBy 只接受单字段，多字段必须用数组
//   orderBy: [{ reconMonth: 'desc' }, { createdAt: 'desc' }]
// 线上曾因此整个「对账」页签加载失败。本测试把该写法固化下来，避免复发。
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const RECON_PATH = require.resolve('../src/services/finance-reconciliation');

// ── 桩：记录 findMany 收到的 orderBy 形状 ──────────────────────
const makePrismaStub = () => {
  const state = { recons: [], captured: null };
  const stub = {
    finReconsV1: {
      findMany: async args => {
        state.captured = args;
        return state.recons;
      },
      count: async () => state.recons.length
    },
    __state: state
  };
  return stub;
};

const loadRecon = prismaStub => {
  const prismaPath = require.resolve('../src/utils/prisma');
  const saved = require.cache[prismaPath];
  delete require.cache[prismaPath];
  delete require.cache[RECON_PATH];
  const mod = new Module(prismaPath, null);
  mod.filename = prismaPath;
  mod.loaded = true;
  mod.exports = prismaStub;
  require.cache[prismaPath] = mod;
  const recon = require('../src/services/finance-reconciliation');
  return {
    recon,
    restore: () => {
      delete require.cache[prismaPath];
      delete require.cache[RECON_PATH];
      if (saved) require.cache[prismaPath] = saved;
    }
  };
};

test('listRecons：多字段 orderBy 必须是数组形式（单对象会被 Prisma 拒绝）', async () => {
  const prisma = makePrismaStub();
  const { recon, restore } = loadRecon(prisma);
  try {
    await recon.listRecons({});
    const orderBy = prisma.__state.captured && prisma.__state.captured.orderBy;
    assert.ok(orderBy, 'listRecons 必须传 orderBy');
    assert.ok(Array.isArray(orderBy), '多字段 orderBy 必须是数组形式，单对象会被 Prisma 抛错');
    assert.ok(orderBy.length >= 2, '应至少包含 reconMonth 与 createdAt 两个排序字段');
    const fields = orderBy.map(o => Object.keys(o)[0]);
    assert.ok(fields.includes('reconMonth'), '应按 reconMonth 排序');
    assert.ok(fields.includes('createdAt'), '应按 createdAt 排序');
    // 模拟 Prisma 的校验行为：单对象 + 多字段 → 抛错
    if (!Array.isArray(orderBy)) {
      throw new Error('Expected OrderByWithRelationInput[], provided Object');
    }
  } finally {
    restore();
  }
});

test('listRecons：数组形式下排序字段顺序正确（reconMonth 先、createdAt 后）', async () => {
  const prisma = makePrismaStub();
  const { recon, restore } = loadRecon(prisma);
  try {
    await recon.listRecons({});
    const orderBy = prisma.__state.captured.orderBy;
    assert.deepStrictEqual(Object.keys(orderBy[0]), ['reconMonth']);
    assert.strictEqual(orderBy[0].reconMonth, 'desc');
    assert.deepStrictEqual(Object.keys(orderBy[1]), ['createdAt']);
    assert.strictEqual(orderBy[1].createdAt, 'desc');
  } finally {
    restore();
  }
});
