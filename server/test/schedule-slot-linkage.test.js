'use strict';

/**
 * 档期自动甄别与智能推荐 + 抽奖开放控制 + 预定数据联动 · 回归测试
 *
 * 覆盖需求：
 *   1. 档期冲突实时检测（固定提示文案）+ 空闲档期推荐（接近度/时长匹配评分）+ ≤200ms；
 *   2. 抽奖手动开关（优先级最高）+ 固定自动开放日（农历+元旦/除夕）+ 每日零点判定；
 *   3. 农历公历互转（跨年档期按公历冲突检测）；
 *   4. 预定归档（客户档案/任务台账/档期资源库）与状态变更批量联动（幂等、留痕）。
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.JWT_ISSUER = process.env.JWT_ISSUER || 'qaxqjt-cloud';
process.env.JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'qaxqjt-admin-front';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const srcDir = path.resolve(__dirname, '../src');
const servicesDir = path.resolve(__dirname, '../src/services');

/* ══════════ prisma 桩（档期/订单/客户/联动日志/设置 全内存） ══════════ */
const db = {
  schedules: new Map(),
  orders: new Map(),
  customers: new Map(),
  linkageLogs: new Map(), // key = apptId|module|action
  settings: new Map()
};

let scheduleSeq = 0;
function seedSchedule(patch) {
  const row = Object.assign(
    {
      id: 'sch' + ++scheduleSeq,
      scheduleNo: 'SCH' + String(scheduleSeq).padStart(4, '0'),
      orderId: 'ord1',
      status: 'scheduled',
      playTitle: null,
      scheduleDateStart: null,
      scheduleDateEnd: null,
      performanceTime: null,
      venueProvince: null,
      venueCity: null,
      venueDistrict: null,
      venueAddress: null,
      remark: null
    },
    patch
  );
  db.schedules.set(row.id, row);
  return row;
}

let orderSeq = 0;
function seedOrder(patch) {
  const row = Object.assign(
    {
      id: 'ord' + ++orderSeq,
      orderNo: 'ORD' + String(orderSeq).padStart(8, '0'),
      status: 'draft',
      customerId: 'cust1',
      appointmentId: 'appt1',
      totalAmount: 10000,
      finalAmount: 10000,
      paidAmount: 0,
      payments: [],
      refunds: []
    },
    patch
  );
  db.orders.set(row.id, row);
  return row;
}

function seedCustomer(patch) {
  const row = Object.assign(
    {
      id: 'cust1',
      customerName: '张村庙会',
      phone: '13800000000',
      totalOrdersCount: 0,
      totalOrdersAmount: 0,
      firstContactDate: null
    },
    patch
  );
  db.customers.set(row.id, row);
  return row;
}

const stubPrisma = {
  scheduleV2: {
    findMany: async ({ where, orderBy, take }) => {
      void orderBy;
      void take;
      const { status, scheduleDateStart, scheduleDateEnd } = where || {};
      return Array.from(db.schedules.values()).filter(r => {
        if (status && status.notIn && status.notIn.includes(r.status)) return false;
        if (scheduleDateStart && scheduleDateStart.lte && !(new Date(r.scheduleDateStart) <= scheduleDateStart.lte))
          return false;
        if (scheduleDateEnd && scheduleDateEnd.gte && !(new Date(r.scheduleDateEnd) >= scheduleDateEnd.gte))
          return false;
        return true;
      });
    },
    findFirst: async ({ where }) =>
      Array.from(db.schedules.values()).find(
        r => r.remark && where.remark && r.remark.includes(where.remark.contains)
      ) || null,
    findUnique: async ({ where }) => db.schedules.get(where.id) || null,
    create: async ({ data }) => {
      const row = Object.assign({ id: data.id || 'sch' + ++scheduleSeq }, data);
      db.schedules.set(row.id, row);
      return row;
    },
    update: async ({ where, data }) => {
      const row = db.schedules.get(where.id);
      if (!row) throw new Error('schedule not found');
      Object.assign(row, data);
      return row;
    }
  },
  order: {
    findUnique: async ({ where }) => {
      if (where.appointmentId) {
        return Array.from(db.orders.values()).find(o => o.appointmentId === where.appointmentId) || null;
      }
      return db.orders.get(where.id) || null;
    },
    update: async ({ where, data }) => {
      const row = db.orders.get(where.id);
      if (!row) throw new Error('order not found');
      Object.assign(row, data);
      return row;
    },
    aggregate: async () => {
      let count = 0;
      let sum = 0;
      for (const o of db.orders.values()) {
        if (o.customerId !== 'cust1') continue;
        if (o.status === 'cancelled') continue;
        count++;
        sum += Number(o.finalAmount || 0);
      }
      return { _count: { id: count }, _sum: { finalAmount: sum } };
    }
  },
  customersV1: {
    findUnique: async ({ where }) => db.customers.get(where.id) || null,
    update: async ({ where, data }) => {
      const row = db.customers.get(where.id);
      if (!row) throw new Error('customer not found');
      Object.assign(row, data);
      return row;
    }
  },
  bookingLinkageLogV1: {
    upsert: async ({ where, update, create }) => {
      const key = `${where.appointmentId_targetModule_action.appointmentId}|${where.appointmentId_targetModule_action.targetModule}|${where.appointmentId_targetModule_action.action}`;
      const existing = db.linkageLogs.get(key);
      if (existing) {
        existing.status = update.status;
        existing.detailJson = update.detailJson;
        return existing;
      }
      const row = Object.assign({ id: create.id, status: create.status }, create);
      db.linkageLogs.set(key, row);
      return row;
    },
    findUnique: async ({ where }) => {
      const w = where.appointmentId_targetModule_action;
      return db.linkageLogs.get(`${w.appointmentId}|${w.targetModule}|${w.action}`) || null;
    }
  },
  setting: {
    findUnique: async ({ where }) => db.settings.get(where.key) || null,
    update: async ({ where, data }) => {
      const row = db.settings.get(where.key);
      Object.assign(row, { value: data.value, updatedAt: data.updatedAt });
      return row;
    },
    create: async ({ data }) => {
      db.settings.set(data.key, Object.assign({ value: '' }, data));
      return db.settings.get(data.key);
    }
  }
};

const prismaId = require.resolve('../utils/prisma', { paths: [servicesDir] });
require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: stubPrisma };

// notify / realtime / audit 桩（联动为尽力而为，不测真实推送）
const notifyId = require.resolve('../services/notify', { paths: [servicesDir] });
require.cache[notifyId] = {
  id: notifyId,
  filename: notifyId,
  loaded: true,
  exports: { emit: async () => ({}), resolveCustomerUserId: async () => null }
};
const realtimeId = require.resolve('../services/realtime', { paths: [servicesDir] });
require.cache[realtimeId] = {
  id: realtimeId,
  filename: realtimeId,
  loaded: true,
  exports: { bumpMany: () => {}, load: async () => ({}) }
};
const auditId = require.resolve('../services/audit-service', { paths: [path.join(srcDir, 'controllers')] });
require.cache[auditId] = { id: auditId, filename: auditId, loaded: true, exports: { audit: async () => {} } };

/* ══════════ 被测模块 ══════════ */
const lunar = require('../src/services/lunar-calendar');
const openControl = require('../src/services/lottery/open-control');
const availability = require('../src/services/schedule-availability');
const bookingLinkage = require('../src/services/booking-linkage');
const registry = require('../src/config/registry');

const OCCUPIED_MSG = '您所选的时段已被占用，请您更改时间';
function fmt(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ══════════ 1. 农历与固定自动开放日 ══════════ */

test('L1 农历互转：春节/端午/中秋/除夕/元旦等已知日期全部命中', () => {
  const cases = [
    ['2026-02-17', '2026年正月初一'],
    ['2026-06-19', '2026年五月初五'],
    ['2026-09-25', '2026年八月十五'],
    ['2027-02-06', '2027年正月初一'],
    ['2025-01-29', '2025年正月初一']
  ];
  for (const [solar, expect] of cases) {
    const [y, m, d] = solar.split('-').map(Number);
    assert.strictEqual(lunar.solarToLunar(new Date(y, m - 1, d)).text, expect, solar);
  }
  // 农历 → 公历往返
  const back = lunar.lunarToSolar(2026, 1, 9, false);
  assert.strictEqual(fmt(back), '2026-02-25');
  assert.strictEqual(lunar.solarToLunar(back).text, '2026年正月初九');
  // 闰月（2025 闰六月）
  const leapDay = lunar.lunarToSolar(2025, 6, 5, true);
  assert.strictEqual(fmt(leapDay), '2025-07-29');
  // 无三十的腊月应抛错（除夕用春节-1天口径计算）
  assert.throws(() => lunar.lunarToSolar(2026, 12, 30, false), RangeError);
});

test('L2 固定自动开放日：14 个农历日 + 元旦 + 除夕命中，普通日不命中', () => {
  // 元旦
  assert.deepStrictEqual(lunar.isFixedOpenDay(new Date(2026, 0, 1)), { match: true, name: '元旦', type: 'solar' });
  // 除夕（2026-02-16 = 2025腊月廿九）
  const eve = lunar.isFixedOpenDay(new Date(2026, 1, 16));
  assert.strictEqual(eve.match, true);
  assert.strictEqual(eve.name, '除夕');
  // 正月初九
  const c9 = lunar.isFixedOpenDay(new Date(2026, 1, 25));
  assert.strictEqual(c9.match, true);
  assert.strictEqual(c9.name, '正月初九');
  // 五月初五（端午）
  assert.strictEqual(lunar.isFixedOpenDay(new Date(2026, 5, 19)).match, true);
  // 八月十五（中秋）
  assert.strictEqual(lunar.isFixedOpenDay(new Date(2026, 8, 25)).match, true);
  // 九月初九（重阳）
  assert.strictEqual(lunar.isFixedOpenDay(new Date(2026, 9, 18)).match, true);
  // 普通日
  assert.strictEqual(lunar.isFixedOpenDay(new Date(2026, 2, 5)).match, false);
  assert.strictEqual(lunar.isFixedOpenDay(new Date(2026, 11, 30)).match, false);
  // 14 个农历开放日列表完整
  assert.strictEqual(lunar.LUNAR_OPEN_DAYS.length, 14);
});

test('L3 抽奖开放判定：自动模式恒开放并标记开放日；手动开关优先级最高', () => {
  // 自动模式：普通日 → 自由开放
  const normal = openControl.evaluate({ now: new Date(2026, 2, 5), mode: 'auto' });
  assert.strictEqual(normal.open, true);
  assert.strictEqual(normal.isFixedOpenDay, false);
  assert.strictEqual(normal.reason, 'auto_free');
  // 自动模式：固定开放日
  const fixed = openControl.evaluate({ now: new Date(2026, 5, 19), mode: 'auto' });
  assert.strictEqual(fixed.open, true);
  assert.strictEqual(fixed.isFixedOpenDay, true);
  assert.strictEqual(fixed.reason, 'auto_fixed_day');
  // 手动关闭 > 一切（即使在固定开放日）
  const closed = openControl.evaluate({ now: new Date(2026, 5, 19), mode: 'manual', manualState: 'closed' });
  assert.strictEqual(closed.open, false);
  assert.strictEqual(closed.reason, 'manual_closed');
  // 手动开放（普通日也开）
  const manualOpen = openControl.evaluate({ now: new Date(2026, 2, 5), mode: 'manual', manualState: 'open' });
  assert.strictEqual(manualOpen.open, true);
  assert.strictEqual(manualOpen.reason, 'manual_open');
});

test('L4 registry 必须注册抽奖开放控制键（后台可视化配置入口）', () => {
  for (const key of ['LOTTERY_MANUAL_CONTROL_ENABLED', 'LOTTERY_MANUAL_OPEN']) {
    const item = registry.getItem(key);
    assert.ok(item, `${key} 必须在 registry 注册`);
    assert.strictEqual(item.type, 'boolean');
    assert.strictEqual(item.group, 'lottery');
    assert.ok(registry.keys.includes(key));
  }
  assert.ok(
    registry.GROUPS.some(g => g.key === 'lottery'),
    '必须有抽奖活动配置组'
  );
});

test('L5 每日零点判定：快照落库幂等（同状态不重复写）', async () => {
  db.settings.clear();
  const first = await openControl.runOnce({ now: new Date(2026, 5, 19, 0, 0, 5) });
  assert.strictEqual(first.changed, true);
  assert.strictEqual(first.state.isFixedOpenDay, true);
  const snap = JSON.parse(db.settings.get(openControl.STATE_KEY).value);
  assert.strictEqual(snap.isFixedOpenDay, true);
  const second = await openControl.runOnce({ now: new Date(2026, 5, 19, 12, 0, 0) });
  assert.strictEqual(second.changed, false, '同日同状态重复判定不应重复写');
  // 零点距离计算：>0 且 < 24h
  const ms = openControl._msUntilNextMidnight(new Date(2026, 5, 19, 23, 0, 0));
  assert.ok(ms > 0 && ms <= 25 * 3600 * 1000 + 60000);
  const msNoon = openControl._msUntilNextMidnight(new Date(2026, 5, 19, 12, 0, 0));
  assert.ok(msNoon > 11 * 3600 * 1000 && msNoon < 13 * 3600 * 1000);
});

/* ══════════ 2. 档期冲突检测与智能推荐 ══════════ */

function clearSchedules() {
  db.schedules.clear();
}

test('S1 slot-check：所选时段已有演出任务 → occupied + 固定提示文案', async () => {
  clearSchedules();
  seedSchedule({
    scheduleDateStart: new Date(2026, 5, 10),
    scheduleDateEnd: new Date(2026, 5, 14),
    playTitle: '庙会大戏'
  });
  const r = await availability.checkOnly({ start: '2026-06-12', days: 2 });
  assert.strictEqual(r.occupied, true);
  assert.strictEqual(r.message, OCCUPIED_MSG);
  assert.strictEqual(r.conflicts.length, 1);
  assert.strictEqual(r.conflicts[0].playTitle, '庙会大戏');
});

test('S2 slot-check：空闲时段 → occupied=false', async () => {
  clearSchedules();
  seedSchedule({ scheduleDateStart: new Date(2026, 5, 10), scheduleDateEnd: new Date(2026, 5, 14) });
  const r = await availability.checkOnly({ start: '2026-06-20', days: 3 });
  assert.strictEqual(r.occupied, false);
  assert.strictEqual(r.message, '您所选的时段空闲，可以直接预约');
});

test('S3 草稿/已取消档期不占用（draft/cancelled 不算演出任务）', async () => {
  clearSchedules();
  seedSchedule({ scheduleDateStart: new Date(2026, 5, 10), scheduleDateEnd: new Date(2026, 5, 14), status: 'draft' });
  seedSchedule({ scheduleDateStart: new Date(2026, 6, 1), scheduleDateEnd: new Date(2026, 6, 3), status: 'cancelled' });
  const r = await availability.checkOnly({ start: '2026-06-12', days: 1 });
  assert.strictEqual(r.occupied, false);
});

test('S4 跨年档期：公历 2026-12-28 ~ 2027-01-05 直接检测，跨年演出任务命中', async () => {
  clearSchedules();
  seedSchedule({
    scheduleDateStart: new Date(2026, 11, 30),
    scheduleDateEnd: new Date(2027, 0, 2),
    playTitle: '跨年庙会'
  });
  const r = await availability.checkOnly({ start: '2026-12-28', end: '2027-01-05' });
  assert.strictEqual(r.occupied, true);
  assert.strictEqual(r.conflicts[0].playTitle, '跨年庙会');
  // 相邻但无重叠：2027-01-03 起 → 空闲
  const free = await availability.checkOnly({ start: '2027-01-03', days: 2 });
  assert.strictEqual(free.occupied, false);
});

test('S5 slot-suggest：占用时给出推荐列表（避开占用、接近度优先、≤5 条、含一键选用所需字段）', async () => {
  clearSchedules();
  // 6 月 10-14 占用 + 6 月 25-27 占用；客户选 6 月 12 起 3 天
  seedSchedule({
    scheduleDateStart: new Date(2026, 5, 10),
    scheduleDateEnd: new Date(2026, 5, 14),
    playTitle: '庙会大戏'
  });
  seedSchedule({
    scheduleDateStart: new Date(2026, 5, 25),
    scheduleDateEnd: new Date(2026, 5, 27),
    playTitle: '文旅演出'
  });
  const r = await availability.checkAndSuggest({ start: '2026-06-12', days: 3 });
  assert.strictEqual(r.occupied, true);
  assert.ok(r.suggestions.length >= 1 && r.suggestions.length <= 5);
  // 每条推荐都应避开占用日
  for (const s of r.suggestions) {
    const busy =
      (s.startDate >= '2026-06-10' && s.startDate <= '2026-06-14') ||
      (s.startDate >= '2026-06-25' && s.startDate <= '2026-06-27');
    assert.strictEqual(busy, false, s.startDate + ' 仍与占用重叠');
    assert.strictEqual(s.dayCount, 3);
    assert.ok(s.reasons && s.reasons.length > 0);
    assert.ok(Number.isFinite(s.score));
  }
  // 推荐按 score 升序
  for (let i = 1; i < r.suggestions.length; i++) {
    assert.ok(r.suggestions[i].score >= r.suggestions[i - 1].score);
  }
  // 最优推荐应贴近原选日期（6 月 10-14 前的窗口或 15 日起）
  const first = r.suggestions[0];
  assert.ok(
    ['2026-06-15', '2026-06-07', '2026-06-08', '2026-06-09', '2026-06-06', '2026-06-05'].includes(first.startDate),
    first.startDate
  );
});

test('S6 空闲时 slot-suggest 不返回推荐（无需推荐）', async () => {
  clearSchedules();
  const r = await availability.checkAndSuggest({ start: '2026-06-12', days: 3 });
  assert.strictEqual(r.occupied, false);
  assert.deepStrictEqual(r.suggestions, []);
});

test('S7 实时交互性能：checkAndSuggest 本地耗时 < 200ms', async () => {
  clearSchedules();
  for (let i = 0; i < 30; i++) {
    seedSchedule({
      scheduleDateStart: new Date(2026, 5, 1 + i * 2),
      scheduleDateEnd: new Date(2026, 5, 1 + i * 2 + 1),
      playTitle: '演出' + i
    });
  }
  const t0 = Date.now();
  const r = await availability.checkAndSuggest({ start: '2026-06-05', days: 2 });
  const cost = Date.now() - t0;
  assert.strictEqual(r.occupied, true);
  assert.ok(cost < 200, `耗时 ${cost}ms 应 < 200ms`);
  assert.ok(r.elapsedMs < 200);
});

test('S8 农历日期转换 + 转换后公历参与冲突检测（跨年农历表达）', async () => {
  // 文本解析：2027正月初八 → 2027-02-13
  const conv = availability.convertLunar({ text: '2027正月初八' });
  assert.strictEqual(conv.solar, '2027-02-13');
  assert.strictEqual(conv.lunar, '2027年正月初八');
  // 闰月解析
  const leapConv = availability.convertLunar({ text: '2025年闰六月初五' });
  assert.strictEqual(leapConv.solar, '2025-07-29');
  // 转换出的跨年公历日期直接命中冲突检测
  clearSchedules();
  seedSchedule({
    scheduleDateStart: new Date(2027, 1, 13),
    scheduleDateEnd: new Date(2027, 1, 14),
    playTitle: '新春大戏'
  });
  const r = await availability.checkOnly({ start: conv.solar, days: 1 });
  assert.strictEqual(r.occupied, true);
  assert.strictEqual(r.conflicts[0].playTitle, '新春大戏');
  // 无法识别的文本 → 400
  assert.throws(
    () => availability.convertLunar({ text: '2026年十三月十五' }),
    e => e.statusCode === 400
  );
});

/* ══════════ 3. HTTP 层路由（真实 app，prisma 桩） ══════════ */

const app = require('../src/app');
const handler = app.callback();
const request = require('supertest');

test('H1 公开路由注册：slot-check / slot-suggest / lunar-convert / lottery open-state', async () => {
  clearSchedules();
  const r1 = await request(handler).get('/v1/appointments/public/slot-check?start=2026-06-12&days=2');
  assert.strictEqual(r1.status, 200);
  assert.strictEqual(r1.body.data.occupied, false);

  const r2 = await request(handler).get('/v1/appointments/public/lunar-convert?text=2027正月初八');
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.body.data.solar, '2027-02-13');

  const r3 = await request(handler).get('/v1/lottery/open-state');
  assert.strictEqual(r3.status, 200);
  assert.strictEqual(r3.body.data.open, true); // 默认配置（未启用手动控制）→ 自动开放
  assert.strictEqual(r3.body.data.mode, 'auto');

  // 校验失败：缺 start → 400
  const r4 = await request(handler).get('/v1/appointments/public/slot-check');
  assert.strictEqual(r4.status, 400);
});

/* ══════════ 4. 预定数据联动 ══════════ */

function baseAppt(patch) {
  return Object.assign(
    {
      id: 'appt1',
      appointmentNo: 'AP20261210001',
      customerId: 'cust1',
      customerName: '张村庙会',
      phone: '13800000000',
      status: 'pending',
      preferredStartDate: new Date(2026, 11, 28),
      preferredEndDate: new Date(2027, 0, 1),
      performanceCount: 5,
      scheduleId: null,
      venueProvince: '甘肃',
      venueCity: '天水',
      venueDistrict: '秦安县',
      venueAddress: '兴国镇',
      totalPerformanceFee: 20000,
      estimatedBudget: null,
      depositAmount: 0
    },
    patch
  );
}

test('L6 预定成功归档：客户档案/任务台账/档期资源库/排期/调度/财务 全部留痕', async () => {
  db.linkageLogs.clear();
  db.orders.clear();
  db.customers.clear();
  db.schedules.clear();
  seedCustomer({});
  const order = seedOrder({ appointmentId: 'appt1', finalAmount: 10000, totalAmount: 10000 });
  const appt = baseAppt({});

  await bookingLinkage.archiveOnCreated(appt, { isPublic: true });

  // 档期资源库：自动创建草稿占位（跨年档期日期正确）
  const sch = Array.from(db.schedules.values())[0];
  assert.ok(sch, '应创建档期占位');
  assert.strictEqual(sch.status, 'draft');
  assert.strictEqual(sch.orderId, order.id);
  assert.strictEqual(fmt(sch.scheduleDateStart), '2026-12-28');
  assert.strictEqual(fmt(sch.scheduleDateEnd), '2027-01-01'); // preferredEndDate 优先
  assert.ok(sch.remark.includes(bookingLinkage.SCHEDULE_MARKER));
  assert.strictEqual(sch.scheduleNo, 'SCH-AP20261210001');

  // 7 个模块的联动日志全部落痕
  const modules = new Set(Array.from(db.linkageLogs.values()).map(l => l.targetModule));
  for (const m of [
    bookingLinkage.MODULE_CUSTOMER_PROFILE,
    bookingLinkage.MODULE_TASK_LEDGER,
    bookingLinkage.MODULE_SCHEDULE_LIBRARY,
    bookingLinkage.MODULE_SCHEDULING,
    bookingLinkage.MODULE_CUSTOMER_MGMT,
    bookingLinkage.MODULE_RESOURCE_DISPATCH,
    bookingLinkage.MODULE_FINANCE
  ]) {
    assert.ok(modules.has(m), `模块 ${m} 应有联动日志`);
  }

  // 客户档案聚合：订单笔数 +1、金额累计
  const cust = db.customers.get('cust1');
  assert.strictEqual(cust.totalOrdersCount, 1);
  assert.strictEqual(cust.totalOrdersAmount, 10000);
  assert.ok(cust.firstContactDate);

  // 任务台账日志指向订单
  const ledgerLog = db.linkageLogs.get('appt1|task_ledger|archive');
  assert.strictEqual(ledgerLog.status, 'done');
  const ledgerDetail = JSON.parse(ledgerLog.detailJson);
  assert.strictEqual(ledgerDetail.orderNo, order.orderNo);

  // 财务金额对账日志
  const finLog = db.linkageLogs.get('appt1|finance|amount_reconcile');
  assert.strictEqual(finLog.status, 'done');
});

test('L7 档期状态变更联动：确认 → 档期转正式占用；取消 → 档期释放；客户聚合重算', async () => {
  db.linkageLogs.clear();
  db.orders.clear();
  db.customers.clear();
  db.schedules.clear();
  seedCustomer({ totalOrdersCount: 1, totalOrdersAmount: 10000 });
  seedOrder({ appointmentId: 'appt1', status: 'draft', finalAmount: 20000 });
  const appt = baseAppt({});

  // 先归档创建占位档期
  await bookingLinkage.archiveOnCreated(appt, { isPublic: true });
  const sch = Array.from(db.schedules.values())[0];

  // 确认 → 档期 scheduled
  await bookingLinkage.syncOnTransition(Object.assign({}, appt, { status: 'confirmed' }), 'pending', 'confirmed');
  assert.strictEqual(db.schedules.get(sch.id).status, 'scheduled');
  const syncLog = db.linkageLogs.get('appt1|schedule_library|status_sync');
  assert.strictEqual(syncLog.status, 'done');
  assert.deepStrictEqual(JSON.parse(syncLog.detailJson).to, 'scheduled');

  // 取消 → 档期 cancelled + 客户聚合重算（订单取消后不计）
  Array.from(db.orders.values())[0].status = 'cancelled';
  await bookingLinkage.syncOnTransition(Object.assign({}, appt, { status: 'cancelled' }), 'confirmed', 'cancelled');
  assert.strictEqual(db.schedules.get(sch.id).status, 'cancelled');
  const cust = db.customers.get('cust1');
  assert.strictEqual(cust.totalOrdersCount, 0);
  assert.strictEqual(cust.totalOrdersAmount, 0);
});

test('L8 联动幂等：重复归档不重复建档期、不重复写日志', async () => {
  db.linkageLogs.clear();
  db.orders.clear();
  db.customers.clear();
  db.schedules.clear();
  seedCustomer({});
  seedOrder({ appointmentId: 'appt1' });
  const appt = baseAppt({});

  await bookingLinkage.archiveOnCreated(appt, {});
  const logsAfterFirst = db.linkageLogs.size;
  const schedulesAfterFirst = db.schedules.size;

  await bookingLinkage.archiveOnCreated(appt, {});
  assert.strictEqual(db.schedules.size, schedulesAfterFirst, '不应重复创建档期占位');
  assert.strictEqual(db.linkageLogs.size, logsAfterFirst, '日志应为 UPSERT 幂等');
});

test('L9 无关联订单（后台手工预约）→ 台账/档期归档记录 skipped 而不失败', async () => {
  db.linkageLogs.clear();
  db.orders.clear();
  db.customers.clear();
  db.schedules.clear();
  seedCustomer({});
  const appt = baseAppt({});

  await bookingLinkage.archiveOnCreated(appt, {});
  const ledgerLog = db.linkageLogs.get('appt1|task_ledger|archive');
  assert.strictEqual(ledgerLog.status, 'skipped');
  const schLog = db.linkageLogs.get('appt1|schedule_library|create_schedule_archive');
  assert.strictEqual(schLog.status, 'skipped');
  assert.strictEqual(db.schedules.size, 0);
  // 客户档案归档仍完成
  assert.strictEqual(db.linkageLogs.get('appt1|customer_profile|archive').status, 'done');
});

test('L10 已有 scheduleId 的预约 → 档期库记录 linked_existing，不重复建占位', async () => {
  db.linkageLogs.clear();
  db.orders.clear();
  db.customers.clear();
  db.schedules.clear();
  seedCustomer({});
  seedOrder({ appointmentId: 'appt1' });
  const existing = seedSchedule({ scheduleDateStart: new Date(2026, 11, 28), scheduleDateEnd: new Date(2027, 0, 1) });
  const appt = baseAppt({ scheduleId: existing.id });

  await bookingLinkage.archiveOnCreated(appt, {});
  const schLog = db.linkageLogs.get('appt1|schedule_library|link_existing');
  assert.strictEqual(schLog.status, 'done');
  assert.strictEqual(db.schedules.size, 1, '不应新建占位档期');
});
