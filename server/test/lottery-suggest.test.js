'use strict';

/**
 * 签约单模糊查询（POST /v1/lottery/suggest）回归测试。
 *
 * 覆盖：
 *   S1 未填手机号 → VALIDATION_ERROR（不能匿名按名称遍历订单）
 *   S2 关键字为空 → 返回空列表，不查库
 *   S3 命中本人订单 → 返回候选，客户名脱敏
 *   S4 手机号不属于该订单 → 查不到（Prisma 子串命中后仍要归一化复核）
 *   S5 关键字超长 → VALIDATION_ERROR
 *   S6 单次最多 8 条
 *   S7 路由已注册 /v1/lottery/suggest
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
  calls: [],
  rows: []
};

const prismaStub = {
  order: {
    findMany: async args => {
      state.calls.push(args);
      return state.rows;
    }
  }
};

const stubs = [
  [requireFrom('utils/prisma.js'), prismaStub],
  [requireFrom('services/lottery/config.js'), { getActiveConfig: async () => ({}) }]
];
for (const [id, stub] of stubs) {
  require.cache[id] = { id, filename: id, loaded: true, exports: stub };
}

const service = require(requireFrom('services/lottery/service.js'));
const { BusinessError } = require(requireFrom('middleware/error-handler.js'));

function reset() {
  state.calls = [];
  state.rows = [];
}

const order = (over = {}) => ({
  orderNo: 'ORD20261210001',
  customerName: '张三丰',
  organization: '秦安县陇城镇张沟村庙会',
  templeName: '张沟庙会',
  villageName: '张沟村',
  phone: '13800000000',
  orderDate: new Date('2026-12-10T02:00:00.000Z'),
  status: 'confirmed',
  ...over
});

test('S1 未填手机号时拒绝查询', async () => {
  reset();
  await assert.rejects(
    () => service.suggestOrders({ phone: '', keyword: '张沟' }),
    err => err instanceof BusinessError && err.key === 'VALIDATION_ERROR'
  );
  assert.equal(state.calls.length, 0, '不应查库');
});

test('S2 关键字为空时直接返回空列表且不查库', async () => {
  reset();
  const r = await service.suggestOrders({ phone: '13800000000', keyword: '   ' });
  assert.deepEqual(r.items, []);
  assert.equal(state.calls.length, 0);
});

test('S3 命中本人订单并脱敏客户名', async () => {
  reset();
  state.rows = [order()];
  const r = await service.suggestOrders({ phone: '13800000000', keyword: '张沟' });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].orderNo, 'ORD20261210001');
  assert.equal(r.items[0].title, '张沟庙会');
  assert.equal(r.items[0].customerName, '张*丰');
  assert.equal(r.items[0].dateText, '2026-12-10');
  assert.ok(!JSON.stringify(r).includes('13800000000'), '响应不得回显完整手机号');
  // 查询条件必须带手机号约束
  const where = JSON.stringify(state.calls[0].where);
  assert.ok(where.includes('13800000000'), '查询条件应包含手机号');
});

test('S4 手机号不匹配的订单即使子串命中也要过滤掉', async () => {
  reset();
  state.rows = [order({ phone: '13900000001' })];
  const r = await service.suggestOrders({ phone: '13800000000', keyword: '张沟' });
  assert.deepEqual(r.items, []);
});

test('S5 关键字超长时报参数错误', async () => {
  reset();
  await assert.rejects(
    () => service.suggestOrders({ phone: '13800000000', keyword: 'x'.repeat(31) }),
    err => err instanceof BusinessError && err.key === 'VALIDATION_ERROR'
  );
});

test('S6 单次最多返回 8 条候选', async () => {
  reset();
  state.rows = Array.from({ length: 12 }, (_, i) =>
    order({ orderNo: 'ORD202612100' + String(i).padStart(2, '0'), phone: '13800000000' })
  );
  const r = await service.suggestOrders({ phone: '13800000000', keyword: '张沟' });
  assert.equal(r.items.length, 8);
});

test('S7 路由已注册 /v1/lottery/suggest', () => {
  const routes = [];
  const v1 = {
    get: p => routes.push('GET ' + p),
    post: p => routes.push('POST ' + p),
    put: p => routes.push('PUT ' + p)
  };
  require(requireFrom('routes/v1/lottery.js'))(v1);
  assert.ok(routes.includes('POST /lottery/suggest'), '缺少 suggest 路由：' + routes.join(','));
});
