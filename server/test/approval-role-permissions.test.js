/* ==========================================================================
 * server/test/approval-role-permissions.test.js
 * 审批角色权限矩阵 · HTTP 端到端测试（真实路由 / 真实 JWT / 临时 SQLite）
 *
 * 目的：锁定「团长只做审批操作、不能改审批配置」这条边界，防止后续回归。
 *   - approvalOperator（待办/同意/驳回/转交/撤回/实例进度）：super_admin/admin/ops/director
 *   - approvalAdmin（流程定义/发布/版本/模板/启停/导入导出/影子统计）：super_admin/admin/ops
 *
 * 做法：与 voucher-void-integration.test.js 同构——临时 SQLite + prisma db push，
 * 注入 DATABASE_URL/JWT 密钥后再 require app，物理上不触碰生产库。
 * ========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert/strict');

const SERVER_ROOT = path.resolve(__dirname, '..');
const RUN_TAG = new Date()
  .toISOString()
  .replace(/[-:.TZ]/g, '')
  .slice(0, 14);
const TMP_DB = path.join(os.tmpdir(), `qaxqjt-apvrole-${RUN_TAG}.db`);
const DB_URL = 'file:' + TMP_DB.replace(/\\/g, '/');

let prisma = null;
let server = null;
let BASE = '';
const TOKENS = {};

async function req(method, p, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
  const init = { method, headers };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const res = await fetch(BASE + p, init);
  let json = null;
  try {
    json = await res.json();
  } catch (_) {
    json = null;
  }
  return { status: res.status, json };
}

function codeOf(r) {
  return (r.json && r.json.error && r.json.error.code) || '';
}

async function setup() {
  execSync('npx prisma db push --accept-data-loss --skip-generate', {
    cwd: SERVER_ROOT,
    env: Object.assign({}, process.env, { DATABASE_URL: DB_URL }),
    stdio: 'pipe',
    timeout: 180000
  });

  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = DB_URL;
  process.env.JWT_ACCESS_SECRET = 'it-apvrole-access-secret-0123456789abcdef';
  process.env.JWT_REFRESH_SECRET = 'it-apvrole-refresh-secret-0123456789abcdef';
  process.env.LOG_LEVEL = 'error';

  // 拦截后台定时器，避免测试进程退出时挂起
  const _origSetInterval = global.setInterval;
  const _timers = [];
  global.setInterval = function () {
    const h = _origSetInterval.apply(null, arguments);
    try {
      if (h && typeof h.unref === 'function') h.unref();
    } catch (_) {}
    _timers.push(h);
    return h;
  };
  global.__IT_TIMERS = _timers;

  const app = require('../src/app');
  prisma = require('../src/utils/prisma');
  const { signAccess } = require('../src/utils/crypto');
  await prisma.approvalTask.count();

  const mk = (sub, username, role) => signAccess({ sub, username, role, realName: 'IT-' + role, roles: [role] });
  TOKENS.director = mk('acc_it_director', 'it_director', 'director');
  TOKENS.ops = mk('acc_it_ops', 'it_ops', 'ops');
  TOKENS.superAdmin = mk('acc_it_super', 'it_super', 'super_admin');
  TOKENS.financeAdmin = mk('acc_it_finadmin', 'it_finadmin', 'finance_admin');
  TOKENS.staff = mk('acc_it_staff', 'it_staff', 'staff');

  server = http.createServer(app.callback());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
}

async function teardown() {
  if (server) await new Promise(r => server.close(r));
  if (prisma) {
    try {
      await prisma.$disconnect();
    } catch (_) {}
  }
  for (const f of [TMP_DB, TMP_DB + '-journal']) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch (_) {}
  }
}

test('审批角色权限矩阵：团长可操作待办，不可改配置', async t => {
  t.after(teardown);
  await setup();

  /* ---------- 未登录 ---------- */
  let r = await req('GET', '/v1/approval/tasks');
  assert.equal(r.status, 401, '无 token 应 401');

  /* ---------- 团长：操作类放行（不要求业务成功，只要求不被 403 拦住） ---------- */
  r = await req('GET', '/v1/approval/tasks', { token: TOKENS.director });
  assert.equal(r.status, 200, '团长查看待办应 200');

  r = await req('GET', '/v1/approval/instances', { token: TOKENS.director });
  assert.equal(r.status, 200, '团长查看审批进度应 200');

  r = await req('GET', '/v1/approval/instances/fake_id', { token: TOKENS.director });
  assert.notEqual(r.status, 403, '团长可访问实例详情（不存在应为 404 而非 403）');
  assert.notEqual(r.status, 401);

  r = await req('POST', '/v1/approval/tasks/fake_id/approve', { token: TOKENS.director, body: {} });
  assert.notEqual(r.status, 403, '团长可通过待办（不存在应为 404 而非 403）');

  r = await req('POST', '/v1/approval/tasks/fake_id/reject', { token: TOKENS.director, body: {} });
  assert.notEqual(r.status, 403, '团长可驳回待办');

  r = await req('POST', '/v1/approval/tasks/fake_id/transfer', {
    token: TOKENS.director,
    body: { toUserId: 'acc_it_ops' }
  });
  assert.notEqual(r.status, 403, '团长可转交待办');

  r = await req('POST', '/v1/approval/instances/fake_id/withdraw', { token: TOKENS.director, body: {} });
  assert.notEqual(r.status, 403, '团长可撤回实例');

  /* ---------- 团长：配置类必须 403 ---------- */
  const forbidden = [
    ['GET', '/v1/approval/flows', undefined],
    ['GET', '/v1/approval/flows/refund_approval', undefined],
    ['GET', '/v1/approval/flows/refund_approval/versions', undefined],
    ['POST', '/v1/approval/flows/refund_approval/status', { status: 'active' }],
    ['POST', '/v1/approval/flows/refund_approval/validate', { definition: {} }],
    ['GET', '/v1/approval/config/export', undefined],
    ['GET', '/v1/approval/shadow-stats', undefined]
  ];
  for (const [method, p, body] of forbidden) {
    r = await req(method, p, { token: TOKENS.director, body });
    assert.equal(r.status, 403, `团长 ${method} ${p} 应 403，实际 ${r.status}`);
    assert.equal(codeOf(r), 'FORBIDDEN');
  }

  /* ---------- 管理员 / 运维：配置类放行 ---------- */
  r = await req('GET', '/v1/approval/flows', { token: TOKENS.ops });
  assert.equal(r.status, 200, 'ops 可查看流程配置');
  r = await req('GET', '/v1/approval/flows', { token: TOKENS.superAdmin });
  assert.equal(r.status, 200, 'super_admin 可查看流程配置');
  r = await req('GET', '/v1/approval/tasks', { token: TOKENS.ops });
  assert.equal(r.status, 200, 'ops 可查看待办');

  /* ---------- 其他角色：操作类 403 ---------- */
  for (const role of ['financeAdmin', 'staff']) {
    r = await req('GET', '/v1/approval/tasks', { token: TOKENS[role] });
    assert.equal(r.status, 403, `${role} 不应访问审批待办`);
  }

  /* ---------- 团长：可读账号列表（转交选人下拉依赖） ---------- */
  r = await req('GET', '/v1/accounts', { token: TOKENS.director });
  assert.equal(r.status, 200, '团长可读取账号列表（转交选人）');
});
