'use strict';

/**
 * 抽奖「开放控制」后台接口回归测试
 *
 * 【覆盖的闭环缺口】
 * 2026-12-10 功能缺口盘点发现：/v1/lottery/open-state 只有前台（H5/小程序）调用，
 * 后台没有任何入口 —— 运营看不到"当前抽奖是否开放"，也没有就地开关。
 * 本文件为新增的 /v1/lottery/open-control（GET/POST）补上回归保护。
 *
 * 【重点防的历史坑】
 *   ① Boolean('false') === true —— 开关值从 HTTP body 传来时是字符串，
 *      若直接 Boolean() 转换，"关闭"会被当成"开启"，抽奖被误开放。
 *   ② 配置写入后仍读旧值 —— 判定走 10 秒内存缓存 + runtime-config 内存缓存，
 *      保存后必须强制重新判定，否则"点了应用但没生效"。
 *   ③ 半开状态 —— 只传 manualControlEnabled 而不传 manualOpen 时，
 *      不应把另一个开关一起改掉（未指定即不改）。
 *
 * 纯内存桩，不依赖数据库。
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
const rel = p => path.join(srcDir, p);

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

/* ------------------------------------------------------------------ */
/* 桩：runtime-config / open-control / audit-service                  */
/* ------------------------------------------------------------------ */

const cfgStore = new Map();
const savedBatches = [];
let savedReloadCount = 0;

const runtimeConfigStub = {
  getBool(key) {
    const v = cfgStore.get(key);
    if (v === undefined) return key === 'LOTTERY_MANUAL_OPEN'; // 注册表 fallback：手动开放默认 true
    return !!v;
  },
  get(key) {
    return this.getBool(key);
  },
  async saveBatch(list, actor) {
    savedBatches.push({ list: JSON.parse(JSON.stringify(list)), actor });
    for (const e of list) cfgStore.set(e.key, e.value === true || e.value === 'true');
    savedReloadCount++;
    return list.map(e => ({ key: e.key, label: e.key, before: null, after: String(e.value) }));
  },
  async reload() {
    savedReloadCount++;
  }
};

let forcedRefreshCount = 0;
let persistSnapshotCalls = 0;
const openControlStub = {
  currentState(opts = {}) {
    if (opts.forceRefresh) forcedRefreshCount++;
    const manualEnabled = runtimeConfigStub.getBool('LOTTERY_MANUAL_CONTROL_ENABLED');
    const manualOpen = runtimeConfigStub.getBool('LOTTERY_MANUAL_OPEN');
    if (manualEnabled) {
      return {
        open: manualOpen,
        mode: 'manual',
        manualState: manualOpen ? 'open' : 'closed',
        reason: manualOpen ? 'manual_open' : 'manual_closed',
        reasonText: manualOpen ? '管理员已手动开放抽奖' : '管理员已手动关闭抽奖',
        judgeDate: '2026-12-10',
        judgedAt: new Date().toISOString()
      };
    }
    return {
      open: true,
      mode: 'auto',
      manualState: manualOpen ? 'open' : 'closed',
      reason: 'auto_free',
      reasonText: '今日为自由开放时段',
      judgeDate: '2026-12-10',
      judgedAt: new Date().toISOString()
    };
  },
  async persistSnapshot() {
    persistSnapshotCalls++;
    return true;
  },
  async lastSnapshot() {
    return null;
  }
};

const auditCalls = [];
const auditStub = {
  async audit(payload) {
    auditCalls.push(payload);
    return true;
  }
};

stubModule('services/runtime-config.js', runtimeConfigStub);
stubModule('services/lottery/open-control.js', openControlStub);
stubModule('services/audit-service.js', auditStub);
stubModule('utils/prisma.js', {});

const ctrl = freshRequire('controllers/lottery.js');

function resetState() {
  cfgStore.clear();
  savedBatches.length = 0;
  auditCalls.length = 0;
  forcedRefreshCount = 0;
  persistSnapshotCalls = 0;
  savedReloadCount = 0;
}

/** 构造最小 Koa ctx */
function makeCtx(body = {}, query = {}) {
  const res = { payload: null, status: 200 };
  return {
    request: { body, query },
    state: { user: { id: 'u_admin', realName: '运营A', role: 'super_admin' } },
    res,
    throw(status, code, message) {
      const err = new Error(message || code);
      err.status = status;
      err.code = code;
      throw err;
    }
  };
}

/* ================================================================== */
/* A. 开关值转换：字符串 "false" 不得被当成 true                        */
/* ================================================================== */

test('A1 openControlSet：body 传字符串 "false" 必须落成 false（不得 Boolean("false")）', async () => {
  resetState();
  cfgStore.set('LOTTERY_MANUAL_CONTROL_ENABLED', true);
  cfgStore.set('LOTTERY_MANUAL_OPEN', true);

  const ctx = makeCtx({ manualControlEnabled: 'false', manualOpen: 'false' });
  await ctrl.openControlSet(ctx);

  assert.strictEqual(cfgStore.get('LOTTERY_MANUAL_CONTROL_ENABLED'), false, '手动控制开关应被关闭');
  assert.strictEqual(cfgStore.get('LOTTERY_MANUAL_OPEN'), false, '手动开放应被关闭');
  assert.strictEqual(ctx.body.data.manualControlEnabled, false);
  assert.strictEqual(ctx.body.data.manualOpen, false);
});

test('A2 openControlSet：字符串 "true"/1/yes 都能正确落成 true', async () => {
  for (const truthy of ['true', true, 1, '1', 'yes', 'on']) {
    resetState();
    cfgStore.set('LOTTERY_MANUAL_CONTROL_ENABLED', false);
    const ctx = makeCtx({ manualControlEnabled: truthy });
    await ctrl.openControlSet(ctx);
    assert.strictEqual(
      cfgStore.get('LOTTERY_MANUAL_CONTROL_ENABLED'),
      true,
      `入参 ${JSON.stringify(truthy)} 应落为 true`
    );
  }
});

test('A3 openControlSet：非法开关值必须抛错，不得静默按 false 处理', async () => {
  resetState();
  const ctx = makeCtx({ manualControlEnabled: 'maybe' });
  await assert.rejects(() => ctrl.openControlSet(ctx), /开关值必须是 true\/false/);
  assert.strictEqual(savedBatches.length, 0, '非法值不应写入任何配置');
});

/* ================================================================== */
/* B. 半开语义：未指定的开关不得被顺带改动                              */
/* ================================================================== */

test('B1 只传 manualControlEnabled 时，manualOpen 必须保持原值', async () => {
  resetState();
  cfgStore.set('LOTTERY_MANUAL_CONTROL_ENABLED', false);
  cfgStore.set('LOTTERY_MANUAL_OPEN', true);

  await ctrl.openControlSet(makeCtx({ manualControlEnabled: true }));

  assert.strictEqual(cfgStore.get('LOTTERY_MANUAL_CONTROL_ENABLED'), true);
  assert.strictEqual(cfgStore.get('LOTTERY_MANUAL_OPEN'), true, '未指定的开关不应被改动');
  assert.strictEqual(savedBatches[0].list.length, 1, '只应写入 1 个配置项');
});

test('B2 两个开关都不传时必须抛错（避免"点了应用但什么都没发生"）', async () => {
  resetState();
  await assert.rejects(() => ctrl.openControlSet(makeCtx({})), /未指定要修改的开关/);
  assert.strictEqual(savedBatches.length, 0);
});

test('B3 null 值视为未指定（不改动）', async () => {
  resetState();
  cfgStore.set('LOTTERY_MANUAL_CONTROL_ENABLED', false);
  await assert.rejects(() => ctrl.openControlSet(makeCtx({ manualControlEnabled: null })), /未指定要修改的开关/);
  assert.strictEqual(cfgStore.get('LOTTERY_MANUAL_CONTROL_ENABLED'), false);
});

/* ================================================================== */
/* C. 生效性：保存后必须强制重新判定并落快照                            */
/* ================================================================== */

test('C1 保存后必须强制重新判定（forceRefresh）并写快照，否则前台 10 秒内仍是旧状态', async () => {
  resetState();
  cfgStore.set('LOTTERY_MANUAL_CONTROL_ENABLED', true);
  cfgStore.set('LOTTERY_MANUAL_OPEN', false);

  const ctx = makeCtx({ manualOpen: true });
  await ctrl.openControlSet(ctx);

  assert.ok(forcedRefreshCount >= 1, '必须强制重新判定一次');
  assert.strictEqual(persistSnapshotCalls, 1, '必须把新状态写回快照');
  assert.strictEqual(ctx.body.data.state.open, true, '重新判定后应为开放');
});

test('C2 关闭抽奖（手动控制 + 手动关闭）后判定结果必须是关闭', async () => {
  resetState();
  cfgStore.set('LOTTERY_MANUAL_CONTROL_ENABLED', true);
  cfgStore.set('LOTTERY_MANUAL_OPEN', true);

  const ctx = makeCtx({ manualOpen: false });
  await ctrl.openControlSet(ctx);

  assert.strictEqual(ctx.body.data.state.open, false);
  assert.strictEqual(ctx.body.data.state.mode, 'manual');
  assert.strictEqual(ctx.body.data.state.reason, 'manual_closed');
});

test('C3 每次保存都必须写审计（操作人 + 前后值）', async () => {
  resetState();
  cfgStore.set('LOTTERY_MANUAL_CONTROL_ENABLED', false);
  cfgStore.set('LOTTERY_MANUAL_OPEN', true);

  await ctrl.openControlSet(makeCtx({ manualControlEnabled: true }));

  assert.strictEqual(auditCalls.length, 1, '必须留下审计记录');
  const a = auditCalls[0];
  assert.strictEqual(a.action, 'LOTTERY_OPEN_CONTROL');
  assert.strictEqual(a.module, 'lottery');
  assert.strictEqual(a.detail.before.manualControlEnabled, false);
  assert.strictEqual(a.detail.after.manualControlEnabled, true);
});

/* ================================================================== */
/* D. 读取端点                                                         */
/* ================================================================== */

test('D1 openControlGet 返回手动开关原值 + 判定结果', async () => {
  resetState();
  cfgStore.set('LOTTERY_MANUAL_CONTROL_ENABLED', true);
  cfgStore.set('LOTTERY_MANUAL_OPEN', false);

  const ctx = makeCtx();
  await ctrl.openControlGet(ctx);

  const d = ctx.body.data;
  assert.strictEqual(d.manualControlEnabled, true);
  assert.strictEqual(d.manualOpen, false);
  assert.strictEqual(d.state.mode, 'manual');
  assert.strictEqual(d.state.open, false);
});

test('D2 自动模式下也能读到 manualOpen 原值（后台开关需可编辑）', async () => {
  resetState();
  cfgStore.set('LOTTERY_MANUAL_CONTROL_ENABLED', false);
  cfgStore.set('LOTTERY_MANUAL_OPEN', true);

  const ctx = makeCtx();
  await ctrl.openControlGet(ctx);

  const d = ctx.body.data;
  assert.strictEqual(d.manualControlEnabled, false);
  assert.strictEqual(d.manualOpen, true);
  assert.strictEqual(d.state.mode, 'auto');
  assert.strictEqual(d.state.open, true);
});

/* ================================================================== */
/* E. 路由与注册表契约                                                 */
/* ================================================================== */

test('E1 路由已注册开放控制读写端点，且写操作受 OPS 角色保护', () => {
  const fs = require('fs');
  const src = fs.readFileSync(rel('routes/v1/lottery.js'), 'utf8');
  assert.ok(src.includes("v1.get('/lottery/open-control'"), '缺少 GET /lottery/open-control');
  assert.ok(
    src.includes("v1.post('/lottery/open-control', requireRole(OPS_ROLES)"),
    '缺少 POST /lottery/open-control 或未加 OPS 角色校验'
  );
});

test('E2 注册表已声明两个开放控制配置项（boolean）', () => {
  const registry = freshRequire('config/registry.js');
  const a = registry.getItem('LOTTERY_MANUAL_CONTROL_ENABLED');
  const b = registry.getItem('LOTTERY_MANUAL_OPEN');
  assert.ok(a, '注册表缺少 LOTTERY_MANUAL_CONTROL_ENABLED');
  assert.ok(b, '注册表缺少 LOTTERY_MANUAL_OPEN');
  assert.strictEqual(a.type, 'boolean');
  assert.strictEqual(b.type, 'boolean');
  assert.strictEqual(a.fallback, false, '手动控制默认关闭（自动判定）');
});

test('E3 控制器导出开放控制读写函数', () => {
  assert.strictEqual(typeof ctrl.openControlGet, 'function');
  assert.strictEqual(typeof ctrl.openControlSet, 'function');
});
