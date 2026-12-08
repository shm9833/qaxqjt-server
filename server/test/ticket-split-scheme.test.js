'use strict';

/**
 * 单元测试：分账方案（三方比例校验 / 状态流转 / 结算口径）
 * 用内存桩替换 Prisma，不连数据库。
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'file:./stub.db';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const { test } = require('node:test');
const assert = require('node:assert/strict');

let schemes = [];

const apply = (row, data) => {
  for (const key of Object.keys(data)) {
    if (key === 'ts') {
      row.ts = data.ts;
    } else {
      row[key] = data[key];
    }
  }
  return row;
};

const prismaStub = {
  ticketSplitSchemeV1: {
    create: async ({ data }) => {
      schemes.push({ ...data });
      return data;
    },
    findUnique: async ({ where }) => schemes.find(s => s.id === where.id) || null,
    findFirst: async ({ where }) =>
      schemes.find(s => (!where.status || s.status === where.status) && (!where.scope || s.scope === where.scope)) ||
      null,
    findMany: async ({ where = {}, skip = 0, take = 20 }) => {
      const rows = schemes.filter(s => !where.status || s.status === where.status);
      return rows.slice(skip, skip + take);
    },
    count: async ({ where = {} }) => schemes.filter(s => !where.status || s.status === where.status).length,
    update: async ({ where, data }) => {
      const row = schemes.find(s => s.id === where.id);
      return apply(row, data);
    },
    updateMany: async ({ where, data }) => {
      const rows = schemes.filter(
        s => (!where.status || s.status === where.status) && (!where.scope || s.scope === where.scope)
      );
      rows.forEach(s => apply(s, data));
      return { count: rows.length };
    },
    aggregate: async ({ where = {} } = {}) => {
      const statusFilter = where.status && where.status.in;
      const rows = statusFilter ? schemes.filter(s => statusFilter.includes(s.status)) : schemes;
      return { _max: { version: rows.length ? Math.max(...rows.map(s => s.version || 1)) : null } };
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

function reset() {
  schemes = [];
}

const roles = (fee, platform, theatre, names) => [
  { key: 'fee', name: (names && names.fee) || 'XX手续费', ratio: fee },
  { key: 'platform', name: (names && names.platform) || 'XX平台', ratio: platform },
  { key: 'theatre', name: (names && names.theatre) || '剧院', ratio: theatre }
];

const run = async fn => {
  try {
    return { value: await fn() };
  } catch (e) {
    return { error: e.key || e.code };
  }
};

test('创建草稿方案：三方合计 100% 通过', async () => {
  reset();
  const row = await service.createSplitScheme({ name: '默认分账方案', roles: roles(0.006, 0.0994, 0.8946) }, 'tester');
  assert.equal(row.status, 'draft');
  assert.equal(row.feeRatio, 0.006);
  assert.equal(row.platformRatio, 0.0994);
  assert.equal(row.theatreRatio, 0.8946);
  assert.equal(row.roles.length, 3);
  assert.equal(row.createdBy, 'tester');
});

test('比例合计不是 100% 时拒绝', async () => {
  reset();
  const r = await run(() =>
    service.createSplitScheme({ name: '错误方案', roles: roles(0.006, 0.094, 0.89) }, 'tester')
  );
  assert.equal(r.error, 'SPLIT_RATIO_INVALID');
});

test('角色缺失或重复时拒绝', async () => {
  reset();
  const missing = await run(() =>
    service.createSplitScheme({ name: '缺角色', roles: [{ key: 'fee', name: '手续费', ratio: 0.6 }] }, 'tester')
  );
  assert.equal(missing.error, 'SPLIT_RATIO_INVALID');
  const dup = await run(() =>
    service.createSplitScheme(
      {
        name: '重复角色',
        roles: [
          { key: 'fee', name: '手续费', ratio: 0.5 },
          { key: 'fee', name: '手续费2', ratio: 0.2 },
          { key: 'theatre', name: '剧院', ratio: 0.3 }
        ]
      },
      'tester'
    )
  );
  assert.equal(dup.error, 'SPLIT_RATIO_INVALID');
});

test('方案名必填且不超过 40 字', async () => {
  reset();
  const empty = await run(() => service.createSplitScheme({ name: ' ', roles: roles(0.006, 0.0994, 0.8946) }));
  assert.equal(empty.error, 'SPLIT_SCHEME_NAME_INVALID');
  const tooLong = await run(() =>
    service.createSplitScheme({ name: 'x'.repeat(41), roles: roles(0.006, 0.0994, 0.8946) })
  );
  assert.equal(tooLong.error, 'SPLIT_SCHEME_NAME_INVALID');
});

test('修改草稿成功，修改生效方案被拒绝', async () => {
  reset();
  const draft = await service.createSplitScheme({ name: '方案A', roles: roles(0.006, 0.0994, 0.8946) });
  const updated = await service.updateSplitScheme(
    draft.id,
    { name: '方案A-改', roles: roles(0.01, 0.09, 0.9, { fee: '平台手续费', platform: 'XX平台', theatre: '剧院' }) },
    'tester'
  );
  assert.equal(updated.name, '方案A-改');
  assert.equal(updated.feeRatio, 0.01);
  await service.publishSplitScheme(draft.id, 'tester');
  const rejected = await run(() => service.updateSplitScheme(draft.id, { name: '不应成功' }, 'tester'));
  assert.equal(rejected.error, 'SPLIT_SCHEME_STATUS');
});

test('发布方案：旧方案归档、版本号递增、重复发布幂等', async () => {
  reset();
  const first = await service.createSplitScheme({ name: '方案1', roles: roles(0.006, 0.0994, 0.8946) });
  const second = await service.createSplitScheme({ name: '方案2', roles: roles(0.01, 0.09, 0.9) });
  const p1 = await service.publishSplitScheme(first.id, 'tester');
  assert.equal(p1.scheme.status, 'active');
  assert.equal(p1.scheme.version, 1);
  const p2 = await service.publishSplitScheme(second.id, 'tester');
  assert.equal(p2.scheme.version, 2);
  assert.equal(schemes.find(s => s.id === first.id).status, 'archived');
  const again = await service.publishSplitScheme(second.id, 'tester');
  assert.equal(again.duplicated, true);
  const active = await service.getActiveSplitScheme();
  assert.equal(active.id, second.id);
});

test('草稿可归档，生效方案不可直接归档', async () => {
  reset();
  const draft = await service.createSplitScheme({ name: '待归档', roles: roles(0.006, 0.0994, 0.8946) });
  const archived = await service.archiveSplitScheme(draft.id, 'tester');
  assert.equal(archived.status, 'archived');
  const active = await service.createSplitScheme({ name: '生效方案', roles: roles(0.006, 0.0994, 0.8946) });
  await service.publishSplitScheme(active.id, 'tester');
  const r = await run(() => service.archiveSplitScheme(active.id, 'tester'));
  assert.equal(r.error, 'SPLIT_SCHEME_STATUS');
});

test('三方结算：实付 100 元按 0.6%/9.94%/89.46% 拆分', async () => {
  const quote = service.computeSplitQuote(
    100,
    { id: 'tss1', feeRatio: 0.006, platformRatio: 0.0994, theatreRatio: 0.8946 },
    null
  );
  assert.equal(quote.feeAmount, 0.6);
  assert.equal(quote.netAmount, 9.94);
  assert.equal(quote.splitAmount, 89.46);
  assert.equal(quote.splitSchemeId, 'tss1');
  assert.equal(quote.feeAmount + quote.netAmount + quote.splitAmount, 100);
});

test('三方结算：小数金额尾差归剧院且合计等于实付', async () => {
  const scheme = { id: 'tss2', feeRatio: 0.006, platformRatio: 0.0994, theatreRatio: 0.8946 };
  for (const paid of [99.99, 0.01, 12345.67, 0]) {
    const q = service.computeSplitQuote(paid, scheme, null);
    assert.ok(Math.abs(q.feeAmount + q.netAmount + q.splitAmount - paid) < 0.001, 'paid=' + paid);
  }
  const q = service.computeSplitQuote(99.99, scheme, null);
  assert.equal(q.feeAmount, 0.6);
  assert.equal(q.netAmount, 9.94);
  assert.equal(q.splitAmount, 89.45);
});

test('无生效方案时回退演出级费率，splitRate=0 不再被当成 100%', async () => {
  const quote = service.computeSplitQuote(100, null, { feeRate: 0.006, splitRate: 0 });
  assert.equal(quote.feeAmount, 0.6);
  assert.equal(quote.splitAmount, 0);
  assert.equal(quote.netAmount, 99.4);
  assert.equal(quote.splitSchemeId, null);
  const legacy = service.computeSplitQuote(100, null, { feeRate: 0.006, splitRate: 0.9 });
  assert.equal(legacy.splitAmount, 89.46);
});
