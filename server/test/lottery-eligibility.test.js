'use strict';

/**
 * 抽奖资格判定回归测试（2026-12-10 缺陷修复专项）
 *
 * 覆盖 E2E 真机测试发现的两处产品层缺陷修复：
 *   FIX-E1 码值双向兼容：packageMatch 配置中文关键词（庙会）能匹配英文码 temple_fair，
 *          配置英文码也能匹配（反之亦然），历史脏数据（packageType 直接存中文）兼容。
 *   FIX-E2 档期字段透传：合并占位排期行（1 行 N 天）按日期区间展开计天，
 *          不再把 4 天档期误算成 1 天；场次取排期行数与合同声明场次的较大者。
 *
 * 纯函数测试，不依赖数据库。
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const srcDir = path.resolve(__dirname, '../src');
const { evaluate, scheduleUnionDays, PACKAGE_LABELS, dayKey } = require(
  path.join(srcDir, 'services/lottery/eligibility.js')
);

const day = s => new Date(s + 'T00:00:00+08:00');

/* ---------------- FIX-E1 码值双向兼容 ---------------- */

const baseOrder = pkg => ({
  orderNo: 'ORD-TEST',
  status: 'confirmed',
  contractNo: 'HT-2026-001',
  totalAmount: 40000,
  finalAmount: 40000,
  performanceStartDate: day('2027-02-13'),
  performanceEndDate: day('2027-02-16'),
  performanceCount: 8,
  schedules: [],
  appointment: { packageType: pkg }
});

test('E1a 配置中文「庙会」→ 匹配英文码 temple_fair（缺陷 2 主场景）', () => {
  const r = evaluate(baseOrder('temple_fair'), { packageMatch: '庙会' });
  const pkg = r.checks.find(c => c.code === 'package');
  assert.equal(pkg.pass, true, `庙会应匹配 temple_fair（标签=${PACKAGE_LABELS.temple_fair}）`);
});

test('E1b 配置英文码 temple_fair → 匹配英文码（原逻辑回归）', () => {
  const r = evaluate(baseOrder('temple_fair'), { packageMatch: 'temple_fair' });
  assert.equal(r.checks.find(c => c.code === 'package').pass, true);
});

test('E1c 配置完整标签「庙会包场」→ 匹配', () => {
  const r = evaluate(baseOrder('temple_fair'), { packageMatch: '庙会包场' });
  assert.equal(r.checks.find(c => c.code === 'package').pass, true);
});

test('E1d 历史脏数据 packageType 直存中文「庙会包场」→ 中文/英文配置都匹配', () => {
  const cn = baseOrder('庙会包场');
  assert.equal(evaluate(cn, { packageMatch: '庙会' }).checks.find(c => c.code === 'package').pass, true);
  assert.equal(
    evaluate(cn, { packageMatch: 'temple_fair' }).checks.find(c => c.code === 'package').pass,
    false,
    '中文数据不应匹配英文码'
  );
});

test('E1e 非庙会类型不误匹配', () => {
  const r = evaluate(baseOrder('cultural_tourism'), { packageMatch: '庙会' });
  assert.equal(r.checks.find(c => c.code === 'package').pass, false);
  const r2 = evaluate(baseOrder('campus_tour'), { packageMatch: 'temple_fair' });
  assert.equal(r2.checks.find(c => c.code === 'package').pass, false);
});

test('E1f 全链路组合：中文配置 + 合并占位行 4 天 + 声明 8 场 → 资格通过', () => {
  const order = baseOrder('temple_fair');
  order.schedules = [{ scheduleDateStart: day('2027-02-13'), scheduleDateEnd: day('2027-02-16') }]; // 合并占位 1 行 4 天
  const r = evaluate(order, { packageMatch: '庙会', minDays: 4, minShows: 8 });
  assert.equal(r.pass, true, `checks=${JSON.stringify(r.checks.filter(c => !c.pass))}`);
  assert.equal(r.days, 4);
  assert.equal(r.shows, 8);
});

/* ---------------- FIX-E2 档期字段透传（天数/场次计算） ---------------- */

test('E2a 合并占位行 1 行 4 天 → scheduleUnionDays=4（原逻辑误算 1）', () => {
  const n = scheduleUnionDays([{ scheduleDateStart: day('2027-02-13'), scheduleDateEnd: day('2027-02-16') }]);
  assert.equal(n, 4);
});

test('E2b 多行交叉排期 → 并集去重不重复计天', () => {
  const n = scheduleUnionDays([
    { scheduleDateStart: day('2027-02-13'), scheduleDateEnd: day('2027-02-15') },
    { scheduleDateStart: day('2027-02-15'), scheduleDateEnd: day('2027-02-16') }
  ]);
  assert.equal(n, 4);
});

test('E2c 缺 end 的行回落单日', () => {
  const n = scheduleUnionDays([{ scheduleDateStart: day('2027-02-13') }]);
  assert.equal(n, 1);
});

test('E2d 脏数据 start>end 不扫爆，回落单日', () => {
  const n = scheduleUnionDays([{ scheduleDateStart: day('2027-02-16'), scheduleDateEnd: day('2027-02-13') }]);
  assert.equal(n, 1);
});

test('E2e 天数取排期并集与演出区间的较大者', () => {
  const o = baseOrder('temple_fair');
  o.schedules = [{ scheduleDateStart: day('2027-02-13'), scheduleDateEnd: day('2027-02-13') }]; // 1 行 1 天
  const r = evaluate(o, {});
  assert.equal(r.days, 4, '排期只占 1 天但演出区间 4 天 → 应取 4');
});

test('E2f 场次取排期行数与合同声明场次的较大者', () => {
  const o = baseOrder('temple_fair');
  o.schedules = [{ scheduleDateStart: day('2027-02-13') }, { scheduleDateStart: day('2027-02-14') }]; // 2 行
  const r = evaluate(o, {});
  assert.equal(r.shows, 8, '排期 2 行但合同声明 8 场 → 应取 8');
});

test('E2g 无排期无声明 → 0 场不误判', () => {
  const o = baseOrder('temple_fair');
  o.performanceCount = null;
  o.performanceStartDate = null;
  o.performanceEndDate = null;
  const r = evaluate(o, {});
  assert.equal(r.days, 0);
  assert.equal(r.shows, 0);
  assert.equal(r.checks.find(c => c.code === 'days').pass, false);
  assert.equal(r.checks.find(c => c.code === 'shows').pass, false);
});

/* ---------------- 原有判定逻辑回归 ---------------- */

test('R1 dayKey 东八区自然日', () => {
  assert.equal(dayKey(new Date('2027-02-12T17:00:00Z')), '2027-02-13', 'UTC 17:00 = 东八区次日');
  assert.equal(dayKey(new Date('2027-02-12T15:59:00Z')), '2027-02-12');
});

test('R2 全条件通过（英文码配置，行为与历史一致）', () => {
  const r = evaluate(baseOrder('temple_fair'), { packageMatch: 'temple_fair', minDays: 4, minShows: 8 });
  assert.equal(r.pass, true);
  assert.equal(r.baseAmount, 40000);
});

test('R3 未签约 → contract 检查不过', () => {
  const o = baseOrder('temple_fair');
  o.contractNo = null;
  const r = evaluate(o, {});
  assert.equal(r.checks.find(c => c.code === 'contract').pass, false);
});

test('R4 订单取消状态 → status 检查不过', () => {
  const o = baseOrder('temple_fair');
  o.status = 'cancelled';
  const r = evaluate(o, {});
  assert.equal(r.checks.find(c => c.code === 'status').pass, false);
});
