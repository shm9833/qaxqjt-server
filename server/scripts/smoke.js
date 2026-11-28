#!/usr/bin/env node
/**
 * scripts/smoke.js —— 只读冒烟（发布后 / 联调前自检）
 *
 * 特点：
 *  - 默认只发 GET 与两类必失败请求（非法 code、无 token），不写任何业务数据
 *  - --full 追加主要模块 CRUD 回归（会写业务数据，跑完自动清理）；需 super_admin 账号
 *  - 可用 --base 指向本地或生产；凭据缺省时鉴权类用例自动 SKIP
 *  - 任一 FAIL → 退出码 1，可直接挂到发布流水线
 *
 * 用法：
 *   node scripts/smoke.js
 *   node scripts/smoke.js --base https://api.qaxqjt.cn --user qa_ops --pass Test@123456 --staff-user qa_staff
 *   node scripts/smoke.js --full --user admin --pass admin123456
 *
 * --full 对生产域名（*.qaxqjt.cn / 1.14.106.173）默认拒绝执行，确需执行请追加 --force。
 */
'use strict';

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};

const BASE = arg('base', process.env.SMOKE_BASE || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const USER = arg('user', process.env.SMOKE_USER || '');
const PASS = arg('pass', process.env.SMOKE_PASS || '');
const STAFF_USER = arg('staff-user', process.env.SMOKE_STAFF_USER || '');
const STAFF_PASS = arg('staff-pass', process.env.SMOKE_STAFF_PASS || PASS);
const TIMEOUT = Number(arg('timeout', '10000'));
const FULL = argv.includes('--full');
const FORCE = argv.includes('--force');

// --full 会写入业务数据：生产目标默认拒绝，避免误跑
if (FULL && !FORCE) {
  let host = '';
  try { host = new URL(BASE).hostname; } catch (_e) { host = ''; }
  if (/qaxqjt\.cn$/i.test(host) || host === '1.14.106.173') {
    console.error('[ABORT] --full 会写入业务数据，已拒绝生产目标 ' + host + '；确需执行请追加 --force');
    process.exit(2);
  }
}

const rows = [];
function record(name, state, detail) {
  rows.push({ name, state, detail: detail == null ? '' : String(detail) });
}

async function req(method, path, { token, body, headers } = {}) {
  const h = { ...(headers || {}) };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = 'Bearer ' + token;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal
    });
    let json = null;
    try { json = await res.json(); } catch { /* 非 JSON */ }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

async function check(name, fn) {
  try {
    const r = await fn();
    record(name, r.state, r.detail);
  } catch (e) {
    record(name, 'FAIL', 'EXC ' + (e && e.message ? e.message : e));
  }
}

// ============ --full：主要模块 CRUD 回归（创建→详情→更新→删除，失败自动回收） ============
const errOf = r =>
  'HTTP ' + r.status + (r.json && r.json.error ? ' ' + r.json.error.code + ':' + r.json.error.message : '');
const idOf = r => (r.json && r.json.data ? r.json.data.id : null);

async function runCrudSuite(token) {
  const stamp = Date.now();
  const tag = '回归' + String(stamp).slice(-10);
  const phoneA = '139' + String(stamp).slice(-8);
  const phoneB = '138' + String(stamp).slice(-8);
  const leftovers = [];   // 已创建但未确认删除的记录
  const phonesToSweep = []; // 订单自动建档的客户手机号
  let softDeleted = 0;      // 演职人员 DELETE 为软删，保留 status=deleted 记录

  const assertStatus = (r, expect, label) => {
    if (!expect.includes(r.status)) throw new Error(label + ' ' + errOf(r));
  };
  const step = async (name, fn) => {
    try {
      const detail = await fn();
      record(name, 'PASS', detail);
    } catch (e) {
      record(name, 'FAIL', e && e.message ? e.message : String(e));
    }
  };
  const create = async (path, body, label) => {
    const r = await req('POST', path, { token, body });
    assertStatus(r, [200, 201], label + '创建');
    const id = idOf(r);
    if (!id) throw new Error(label + '创建未返回 id');
    leftovers.push({ path, id, label });
    return id;
  };
  const forget = id => {
    const i = leftovers.findIndex(x => x.id === id);
    if (i >= 0) leftovers.splice(i, 1);
  };
  const patchOk = async (path, body, label) => {
    const r = await req('PATCH', path, { token, body });
    assertStatus(r, [200], label + '更新');
  };
  const deleteOk = async (path, id, label) => {
    const r = await req('DELETE', path + '/' + id, { token });
    assertStatus(r, [200, 204], label + '删除');
    forget(id);
  };
  const getOk = async (path, id, label) => {
    const r = await req('GET', path + '/' + id, { token });
    assertStatus(r, [200], label + '详情');
  };

  // 1) 剧目分类（无 GET 详情）
  await step('CRUD /v1/play-categories', async () => {
    const p = '/v1/play-categories';
    const id = await create(p, { name: tag + '分类' }, '分类');
    await patchOk(p + '/' + id, { note: '回归更新' }, '分类');
    await deleteOk(p, id, '分类');
    return 'name=' + tag + '分类';
  });

  // 2) 剧目
  await step('CRUD /v1/plays', async () => {
    const p = '/v1/plays';
    const id = await create(p, { title: tag + '剧目' }, '剧目');
    await getOk(p, id, '剧目');
    await patchOk(p + '/' + id, { subtitle: '回归副标题' }, '剧目');
    await deleteOk(p, id, '剧目');
    return 'title=' + tag + '剧目';
  });

  // 3) 演职人员（身份证/手机/行当/工资/路费为必填；删除前必须禁用）
  await step('CRUD /v1/performers', async () => {
    const p = '/v1/performers';
    const id = await create(p, {
      name: tag + '演员',
      gender: '男',
      idCardNo: '6205' + String(stamp).slice(-13) + 'X',
      phone: phoneA,
      primaryRole: '演员',
      dailyRate: 300,
      transportType: '单趟'
    }, '演员');
    await getOk(p, id, '演员');
    await patchOk(p + '/' + id, { remark: '回归更新' }, '演员');
    const d = await req('POST', p + '/' + id + '/disable', { token });
    assertStatus(d, [200], '演员禁用');
    await deleteOk(p, id, '演员');
    softDeleted++;
    return 'name=' + tag + '演员（软删）';
  });

  // 4) 客户
  await step('CRUD /v1/customers', async () => {
    const p = '/v1/customers';
    const id = await create(p, { customerName: tag + '客户', phone: phoneA }, '客户');
    await getOk(p, id, '客户');
    await patchOk(p + '/' + id, { remark: '回归更新' }, '客户');
    await deleteOk(p, id, '客户');
    return 'phone=' + phoneA;
  });

  // 5) 内容
  await step('CRUD /v1/contents', async () => {
    const p = '/v1/contents';
    const id = await create(p, { type: 'news', title: tag + '资讯' }, '内容');
    await getOk(p, id, '内容');
    await patchOk(p + '/' + id, { summary: '回归摘要' }, '内容');
    await deleteOk(p, id, '内容');
    return 'title=' + tag + '资讯';
  });

  // 6) 排期（orderId 为普通字符串，可用占位值）
  await step('CRUD /v1/schedules', async () => {
    const p = '/v1/schedules';
    const id = await create(
      p,
      { date: '2099-12-31', time: '19:30', orderId: 'REG_SMOKE_PLACEHOLDER', title: tag + '排期' },
      '排期'
    );
    await getOk(p, id, '排期');
    await patchOk(p + '/' + id, { remark: '回归更新' }, '排期');
    await deleteOk(p, id, '排期');
    return 'date=2099-12-31';
  });

  // 7) 订单（会按 phone 自动建档客户 → 删单后回收）
  await step('CRUD /v1/orders', async () => {
    const p = '/v1/orders';
    phonesToSweep.push(phoneB);
    const id = await create(p, { customerName: tag + '订单客户', phone: phoneB }, '订单');
    await getOk(p, id, '订单');
    await patchOk(p + '/' + id, { internalRemark: '回归更新' }, '订单');
    await deleteOk(p, id, '订单');
    return 'phone=' + phoneB;
  });

  // 残留回收：逆序删除未成功清理的记录（演员需先禁用）
  let residueFail = 0;
  for (const it of [...leftovers].reverse()) {
    try {
      let r = await req('DELETE', it.path + '/' + it.id, { token });
      if (r.status === 403 && it.path === '/v1/performers') {
        await req('POST', it.path + '/' + it.id + '/disable', { token });
        r = await req('DELETE', it.path + '/' + it.id, { token });
      }
      if (![200, 204, 404].includes(r.status)) {
        residueFail++;
        record('CRUD 残留清理', 'FAIL', it.label + ' ' + errOf(r));
      }
    } catch (e) {
      residueFail++;
      record('CRUD 残留清理', 'FAIL', it.label + ' EXC ' + (e && e.message ? e.message : e));
    }
  }
  // 回收订单自动建档的客户（仅删除手机号精确匹配的记录）
  for (const ph of phonesToSweep) {
    try {
      const lr = await req('GET', '/v1/customers?keyword=' + encodeURIComponent(ph), { token });
      const list = lr.json && Array.isArray(lr.json.data) ? lr.json.data : [];
      for (const c of list) {
        if (c.phone !== ph) continue;
        const dr = await req('DELETE', '/v1/customers/' + c.id, { token });
        if (![200, 204, 404].includes(dr.status)) {
          residueFail++;
          record('CRUD 残留清理', 'FAIL', '订单客户 ' + ph + ' ' + errOf(dr));
        }
      }
    } catch (e) {
      residueFail++;
      record('CRUD 残留清理', 'FAIL', '订单客户 ' + ph + ' EXC ' + (e && e.message ? e.message : e));
    }
  }
  if (!residueFail) {
    record('CRUD 残留清理', 'PASS',
      softDeleted ? '回归数据已回收（演职人员接口为软删，' + softDeleted + ' 条 status=deleted 记录保留）' : '回归数据已全部回收');
  }
}

(async () => {
  // 1) 健康检查
  await check('healthz', async () => {
    const r = await req('GET', '/v1/healthz');
    if (r.status !== 200) return { state: 'FAIL', detail: 'HTTP ' + r.status };
    if (!r.json || r.json.ok !== true) return { state: 'FAIL', detail: 'body 非统一响应包' };
    return { state: 'PASS', detail: (r.json.service || '') + ' env=' + (r.json.env || '?') };
  });

  // 2) 公开排期（H5/小程序首页依赖）
  await check('GET /v1/schedules/public', async () => {
    const r = await req('GET', '/v1/schedules/public');
    if (r.status !== 200) return { state: 'FAIL', detail: 'HTTP ' + r.status };
    if (!r.json || r.json.ok !== true) return { state: 'FAIL', detail: 'ok!=true' };
    const d = r.json.data;
    const n = Array.isArray(d) ? d.length : (d && Array.isArray(d.list) ? d.list.length : -1);
    return { state: n >= 0 ? 'PASS' : 'FAIL', detail: 'items=' + n };
  });

  // 3) 小程序登录：非法 code 必须被业务错误拦截（不允许 200 / 500）
  await check('POST wx-login(非法 code)', async () => {
    const r = await req('POST', '/v1/ticket/public/wx-login', { body: { code: 'smoke-invalid-code' } });
    const code = r.json && r.json.error ? r.json.error.code : '';
    if (r.status === 200) return { state: 'FAIL', detail: '非法 code 竟返回 200' };
    if (r.status >= 500 && r.status !== 503) return { state: 'FAIL', detail: 'HTTP ' + r.status + ' 服务端异常' };
    return { state: code ? 'PASS' : 'FAIL', detail: 'HTTP ' + r.status + ' code=' + (code || '<empty>') };
  });

  // 4) 客户态接口无 token 必须 401
  await check('GET wx-me(无 token)', async () => {
    const r = await req('GET', '/v1/ticket/public/wx-me');
    return { state: r.status === 401 ? 'PASS' : 'FAIL', detail: 'HTTP ' + r.status };
  });

  // 5) 未定义路由必须 404 且为标准错误包（防止 SPA 兜底/反代吞错）
  await check('GET 未定义路由', async () => {
    const r = await req('GET', '/v1/__smoke_not_found__');
    if (r.status !== 404) return { state: 'FAIL', detail: 'HTTP ' + r.status };
    return { state: r.json && r.json.ok === false ? 'PASS' : 'FAIL', detail: r.json ? 'ok=false' : 'body 非 JSON' };
  });

  // 6) 后台登录
  let token = '';
  let loginRole = '';
  if (!USER || !PASS) {
    record('POST /v1/auth/login', 'SKIP', '未提供 --user/--pass');
  } else {
    await check('POST /v1/auth/login', async () => {
      const r = await req('POST', '/v1/auth/login', { body: { username: USER, password: PASS } });
      token = r.json && r.json.data ? r.json.data.accessToken || '' : '';
      const u = r.json && r.json.data && r.json.data.user ? r.json.data.user : {};
      loginRole = u.role || (Array.isArray(u.roles) && u.roles[0]) || (r.json && r.json.data ? r.json.data.role : '') || '';
      if (r.status !== 200 || !token) return { state: 'FAIL', detail: 'HTTP ' + r.status + ' ' + (r.json && r.json.error ? r.json.error.code : '') };
      return { state: 'PASS', detail: 'user=' + USER + ' role=' + (loginRole || '?') };
    });
  }

  // 7) 受保护接口：有效 token 不应 401
  if (!token) {
    record('GET /v1/accounts', 'SKIP', '无可用 token');
  } else {
    await check('GET /v1/accounts(有 token)', async () => {
      const r = await req('GET', '/v1/accounts', { token });
      if (r.status === 401) return { state: 'FAIL', detail: '有效 token 被判未登录' };
      if (r.status >= 500) return { state: 'FAIL', detail: 'HTTP ' + r.status };
      return { state: 'PASS', detail: 'HTTP ' + r.status + (r.status === 403 ? '(角色不足，符合预期)' : '') };
    });
  }

  // 8) RBAC 负向：低权账号必须 403
  if (!STAFF_USER || !STAFF_PASS) {
    record('RBAC staff→/v1/accounts', 'SKIP', '未提供 --staff-user');
  } else {
    await check('RBAC staff→/v1/accounts', async () => {
      const l = await req('POST', '/v1/auth/login', { body: { username: STAFF_USER, password: STAFF_PASS } });
      const st = l.json && l.json.data ? l.json.data.accessToken : '';
      if (!st) return { state: 'FAIL', detail: 'staff 登录失败 HTTP ' + l.status };
      const r = await req('GET', '/v1/accounts', { token: st });
      return { state: r.status === 403 ? 'PASS' : 'FAIL', detail: 'HTTP ' + r.status + '（期望 403）' };
    });
  }

  // 9) --full：主要模块 CRUD 回归（写数据，仅 super_admin 执行）
  if (FULL) {
    if (!token) record('CRUD 回归套件', 'SKIP', '无可用 token');
    else if (loginRole !== 'super_admin') record('CRUD 回归套件', 'SKIP', '需要 super_admin（当前 ' + (loginRole || '未知') + '）');
    else await runCrudSuite(token);
  }

  // 汇总输出
  const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0)));
  const width = Math.max(...rows.map(r => [...r.name].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), r.name.length)));
  console.log('\n=== qaxqjt smoke @ ' + BASE + ' ===');
  for (const r of rows) console.log(pad(r.name, width + 2) + pad(r.state, 8) + r.detail);
  const fail = rows.filter(r => r.state === 'FAIL').length;
  const pass = rows.filter(r => r.state === 'PASS').length;
  const skip = rows.filter(r => r.state === 'SKIP').length;
  console.log('--- PASS ' + pass + ' / FAIL ' + fail + ' / SKIP ' + skip + ' ---\n');
  // Node ≥22 在 Windows 上调用 process.exit() 时，若 undici 仍有未关闭句柄，
  // 会在退出期触发 async.c 断言（Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)）。
  // 改用 exitCode 让事件循环自然收敛，退出码语义不变。
  process.exitCode = fail ? 1 : 0;
})().catch(e => {
  console.error('FATAL:', e && e.message ? e.message : e);
  process.exitCode = 1;
});
