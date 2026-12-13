#!/usr/bin/env node
/**
 * scripts/smoke-full.js —— 后端 API 全量只读冒烟（生产安全）
 *
 * 与 smoke.js 的分工：
 *   smoke.js       发布后最小自检（8 条只读 + 可选 --full 写回归，--full 会写业务数据）
 *   smoke-full.js  覆盖扩张版：公开只读全量 + 鉴权负向矩阵 + 响应契约 + 安全头 + CORS
 *                  + 限流头 + 静态/下载链路。**全程零写入**，可直接打生产域名。
 *
 * 用法：
 *   node scripts/smoke-full.js --base https://api.qaxqjt.cn
 *   node scripts/smoke-full.js --base http://127.0.0.1:3001 --json /tmp/smoke-full.json
 *   node scripts/smoke-full.js --base https://api.qaxqjt.cn --user qa_ops --pass '***'
 *
 * 退出码：0 全部通过；1 存在 FAIL；2 参数/环境错误。
 *
 * 设计约束：
 *   - 只发 GET，以及「必然被校验拦截」的 POST（空 body → 400）与 OPTIONS。
 *     不构造任何能落库的合法负载，避免在生产写入业务数据。
 *   - 断言以「契约」而非「数据内容」为准：状态码 + 统一响应包形状 + 错误码，
 *     不依赖具体业务数据，避免因数据变动产生假失败。
 */
'use strict';

const fs = require('fs');

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const has = name => argv.includes('--' + name);

const BASE = arg('base', process.env.SMOKE_BASE || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const TIMEOUT = Number(arg('timeout', '15000'));
const JSON_OUT = arg('json', '');
const USER = arg('user', process.env.SMOKE_USER || '');
const PASS = arg('pass', process.env.SMOKE_PASS || '');
const STAFF_USER = arg('staff-user', process.env.SMOKE_STAFF_USER || '');
const STAFF_PASS = arg('staff-pass', process.env.SMOKE_STAFF_PASS || PASS);
const VERBOSE = has('verbose');

if (argv.includes('--help') || argv.includes('-h')) {
  console.log('用法: node scripts/smoke-full.js [--base URL] [--timeout ms] [--json FILE]');
  console.log('                                 [--user U --pass P] [--staff-user U --staff-pass P] [--verbose]');
  process.exit(0);
}

let host = '';
try {
  host = new URL(BASE).hostname;
} catch (_e) {
  host = '';
}
if (!host) {
  console.error('[ABORT] --base 不是合法 URL: ' + BASE);
  process.exit(2);
}
const IS_PROD = /qaxqjt\.cn$/i.test(host) || host === '1.14.106.173';

/* ============================ 探测层 ============================ */

const RETRIES = Number(arg('retries', '2'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 仅对网络层异常（fetch failed / ECONNRESET / 超时）重试；
// 断言不通过不会重试，避免把真实故障被重试掩盖。
async function probe(method, path, { body, headers } = {}) {
  const h = { ...(headers || {}) };
  let payload;
  if (body !== undefined) {
    h['Content-Type'] = h['Content-Type'] || 'application/json';
    payload = JSON.stringify(body);
  }
  let lastErr;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    const t0 = Date.now();
    try {
      const res = await fetch(BASE + path, { method, headers: h, body: payload, signal: ctrl.signal });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* 非 JSON */
      }
      const hdr = {};
      res.headers.forEach((v, k) => {
        hdr[k.toLowerCase()] = v;
      });
      return { status: res.status, json, text, headers: hdr, ms: Date.now() - t0, attempts: attempt + 1 };
    } catch (e) {
      lastErr = e;
      clearTimeout(timer);
      if (attempt < RETRIES) await sleep(400 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/* ============================ 断言层 ============================ */

/** 统一响应包：成功 {ok:true,data} / 失败 {ok:false,error:{code,message}} */
function envelopeIssues(r, { needEnvelope = true } = {}) {
  const issues = [];
  if (!r.json) {
    issues.push('body 非 JSON');
    return issues;
  }
  if (typeof r.json.ok !== 'boolean') issues.push('缺 ok 布尔字段');
  if (r.json.ok === false) {
    const e = r.json.error;
    if (!e || typeof e !== 'object') issues.push('缺 error 对象');
    else {
      if (!e.code) issues.push('缺 error.code');
      if (!e.message) issues.push('缺 error.message');
    }
  }
  if (needEnvelope) {
    if (!r.json._ts) issues.push('缺 _ts');
    if (!r.json._trace) issues.push('缺 _trace');
    if (!r.json._ver) issues.push('缺 _ver');
  }
  return issues;
}

function judge(r, exp) {
  const issues = [];
  const want = exp.status;
  const okStatus = Array.isArray(want) ? want.includes(r.status) : r.status === want;
  if (!okStatus) issues.push('HTTP ' + r.status + '（期望 ' + (Array.isArray(want) ? want.join('/') : want) + '）');

  if (exp.ok !== undefined) {
    if (!r.json) issues.push('body 非 JSON，无法校验 ok');
    else if (r.json.ok !== exp.ok) issues.push('ok=' + JSON.stringify(r.json.ok) + '（期望 ' + exp.ok + '）');
  }
  if (exp.code) {
    const got = r.json && r.json.error ? r.json.error.code : '';
    if (got !== exp.code) issues.push('error.code=' + (got || '<empty>') + '（期望 ' + exp.code + '）');
  }
  if (exp.envelope !== false) {
    for (const i of envelopeIssues(r, { needEnvelope: exp.trace !== false })) issues.push(i);
  }
  if (exp.shape) {
    const data = r.json ? r.json.data : undefined;
    for (const [k, type] of Object.entries(exp.shape)) {
      const v = data == null ? undefined : data[k];
      const actual = Array.isArray(v) ? 'array' : typeof v;
      if (actual !== type) issues.push('data.' + k + ' 类型 ' + actual + '（期望 ' + type + '）');
    }
  }
  if (exp.topShape) {
    // 顶层字段校验：用于不套 data 包的手写响应（如 /v1/healthz）
    for (const [k, type] of Object.entries(exp.topShape)) {
      const v = r.json ? r.json[k] : undefined;
      const actual = Array.isArray(v) ? 'array' : typeof v;
      if (actual !== type) issues.push(k + ' 类型 ' + actual + '（期望 ' + type + '）');
    }
  }
  if (exp.absentHeaders) {
    for (const k of exp.absentHeaders) {
      if (r.headers[k.toLowerCase()] !== undefined) {
        issues.push('响应头 ' + k + '=' + r.headers[k.toLowerCase()] + ' 不应出现');
      }
    }
  }
  if (exp.headers) {
    for (const [k, re] of Object.entries(exp.headers)) {
      const v = r.headers[k.toLowerCase()];
      if (v === undefined) issues.push('缺响应头 ' + k);
      else if (re && !re.test(v)) issues.push('响应头 ' + k + '=' + v + ' 不匹配 ' + re);
    }
  }
  return issues;
}

/* ============================ 用例表 ============================ */
// expect.status 必填；ok/code/shape/headers/envelope/trace 选填。
// trace:false 表示该端点为手写响应，不要求 _ts/_trace/_ver。

const CASES = [];
const add = (section, cases) => {
  for (const c of cases) CASES.push({ section, ...c });
};

/* ---- 1. 契约基线 ---- */
add('契约基线', [
  {
    id: 'base.healthz',
    method: 'GET',
    path: '/v1/healthz',
    // healthz 为 routes/v1/index.js 内联手写响应：不套 data 包，也没有 _ts/_trace/_ver
    expect: {
      status: 200,
      ok: true,
      trace: false,
      topShape: { service: 'string', version: 'string', env: 'string', ts: 'number' }
    },
    note: '健康检查；容器 HEALTHCHECK 依赖。手写响应，不走统一响应中间件'
  },
  {
    id: 'base.notfound',
    method: 'GET',
    path: '/v1/__smoke_not_found__',
    expect: { status: 404, ok: false, code: 'NOT_FOUND' },
    note: '未定义路由必须 404 标准错误包，防止 SPA 兜底/反代吞错'
  },
  {
    id: 'base.unauth',
    method: 'GET',
    path: '/v1/accounts',
    expect: { status: 401, ok: false, code: 'UNAUTHORIZED' },
    note: '受保护接口无 token 必须 401'
  },
  {
    id: 'base.validation',
    method: 'GET',
    path: '/v1/appointments/public/slot-check',
    expect: { status: 400, ok: false, code: 'VALIDATION_ERROR' },
    note: '必填参数缺失必须 400 且走统一校验错误码'
  }
]);

/* ---- 2. 公开只读接口（无鉴权，前台/小程序/桌面端启动依赖）---- */
add('公开只读', [
  { id: 'pub.plays', method: 'GET', path: '/v1/plays/public', expect: { status: 200, ok: true } },
  { id: 'pub.play-categories', method: 'GET', path: '/v1/play-categories/public', expect: { status: 200, ok: true } },
  { id: 'pub.performers', method: 'GET', path: '/v1/performers/public', expect: { status: 200, ok: true } },
  { id: 'pub.schedules', method: 'GET', path: '/v1/schedules/public', expect: { status: 200, ok: true } },
  { id: 'pub.stats', method: 'GET', path: '/v1/stats/public', expect: { status: 200, ok: true } },
  { id: 'pub.cast-sheets', method: 'GET', path: '/v1/cast-sheets/public', expect: { status: 200, ok: true } },
  { id: 'pub.contents', method: 'GET', path: '/v1/contents/public', expect: { status: 200, ok: true } },
  { id: 'pub.site-assets', method: 'GET', path: '/v1/site-assets/public', expect: { status: 200, ok: true } },
  { id: 'pub.app-version', method: 'GET', path: '/v1/app/version', expect: { status: 200, ok: true } },
  { id: 'pub.captcha', method: 'GET', path: '/v1/auth/captcha', expect: { status: 200, ok: true } },
  {
    id: 'pub.self-order-config',
    method: 'GET',
    path: '/v1/public/self-order/config',
    expect: { status: 200, ok: true }
  },
  { id: 'pub.miniprogram-link', method: 'GET', path: '/v1/public/miniprogram-link', expect: { status: 200, ok: true } },
  { id: 'pub.ticket-events', method: 'GET', path: '/v1/ticket/public/events', expect: { status: 200, ok: true } },
  { id: 'pub.wx-oauth-url', method: 'GET', path: '/v1/ticket/public/wx-oauth/url', expect: { status: 200, ok: true } },
  { id: 'pub.lottery-rule', method: 'GET', path: '/v1/lottery/rule', expect: { status: 200, ok: true } },
  { id: 'pub.realtime-version', method: 'GET', path: '/v1/realtime/version', expect: { status: 200, ok: true } }
]);

/* ---- 3. 鉴权负向矩阵（无 token / 伪造 token 必须 401）---- */
const PROTECTED = [
  '/v1/accounts',
  '/v1/roles',
  '/v1/orders',
  '/v1/customers',
  '/v1/performers',
  '/v1/plays',
  '/v1/contents',
  '/v1/schedules',
  '/v1/ticket/public/orders/mine'
];
for (const p of PROTECTED) {
  add('鉴权负向', [
    {
      id: 'auth.notoken' + p,
      label: 'GET ' + p + ' [无 token]',
      method: 'GET',
      path: p,
      expect: { status: 401, ok: false, code: 'UNAUTHORIZED' }
    }
  ]);
}
add('鉴权负向', [
  {
    id: 'auth.badtoken',
    label: 'GET /v1/accounts [伪造 token]',
    method: 'GET',
    path: '/v1/accounts',
    headers: { Authorization: 'Bearer smoke.invalid.token' },
    expect: { status: 401, ok: false, code: 'UNAUTHORIZED' },
    note: '伪造 token 必须 401，不能 500 或放行'
  },
  {
    id: 'auth.malformed-header',
    label: 'GET /v1/accounts [Authorization 格式非法]',
    method: 'GET',
    path: '/v1/accounts',
    headers: { Authorization: 'smoke-not-a-bearer' },
    expect: { status: 401, ok: false, code: 'UNAUTHORIZED' },
    note: 'Authorization 格式非法必须 401'
  }
]);

/* ---- 4. 参数校验契约（必填缺失 → 400 VALIDATION_ERROR，不落库）---- */
add('参数校验', [
  {
    id: 'val.slot-check',
    method: 'GET',
    path: '/v1/appointments/public/slot-check',
    expect: { status: 400, ok: false, code: 'VALIDATION_ERROR' }
  },
  {
    id: 'val.lunar-convert',
    method: 'GET',
    path: '/v1/appointments/public/lunar-convert',
    expect: { status: 400, ok: false, code: 'VALIDATION_ERROR' }
  },
  {
    id: 'val.appt-mine',
    method: 'GET',
    path: '/v1/appointments/public/mine',
    expect: { status: 400, ok: false, code: 'VALIDATION_ERROR' }
  },
  {
    id: 'val.mbz-status',
    method: 'GET',
    path: '/v1/public/mbz/status',
    expect: { status: 400, ok: false, code: 'VALIDATION_ERROR' }
  },
  {
    id: 'val.login',
    method: 'POST',
    path: '/v1/auth/login',
    body: {},
    expect: { status: 400, ok: false, code: 'VALIDATION_ERROR' },
    note: '空 body 必被 Joi 拦截，不触发登录逻辑'
  },
  {
    id: 'val.self-order',
    method: 'POST',
    path: '/v1/public/self-order',
    body: {},
    expect: { status: 400, ok: false, code: 'VALIDATION_ERROR' },
    note: '空 body 不建单'
  },
  {
    id: 'val.mbz-activate',
    method: 'POST',
    path: '/v1/public/mbz/activate',
    body: {},
    expect: { status: 400, ok: false, code: 'VALIDATION_ERROR' }
  },
  {
    id: 'val.mbz-order',
    method: 'POST',
    path: '/v1/public/mbz/order',
    body: {},
    expect: { status: 400, ok: false, code: 'VALIDATION_ERROR' }
  },
  {
    id: 'val.analytics',
    method: 'POST',
    path: '/v1/analytics/events',
    body: {},
    expect: { status: 400, ok: false, code: 'BAD_REQUEST', trace: false },
    note: '手写响应（无 _ts/_trace/_ver）；空 events 不写日志'
  }
]);

/* ---- 5. 方法约束（只接受 POST 的端点，GET 必须 405）---- */
add('方法约束', [
  {
    id: 'mth.upload',
    method: 'GET',
    path: '/v1/upload',
    expect: { status: 405, envelope: false },
    note: '上传端点仅 POST'
  },
  { id: 'mth.mbz-device', method: 'GET', path: '/v1/public/mbz/device', expect: { status: 405, envelope: false } },
  { id: 'mth.analytics', method: 'GET', path: '/v1/analytics/events', expect: { status: 405, envelope: false } }
]);

/* ---- 6. 资源不存在（存在性语义，不得 500）---- */
add('资源不存在', [
  {
    id: 'nf.ticket-event',
    method: 'GET',
    path: '/v1/ticket/public/events/99999999',
    expect: { status: 404, ok: false, code: 'TICKET_EVENT_NOT_FOUND' }
  },
  {
    id: 'nf.ticket-venue',
    method: 'GET',
    path: '/v1/ticket/public/venues/99999999',
    expect: { status: 404, ok: false, code: 'TICKET_VENUE_NOT_FOUND' }
  },
  {
    id: 'nf.cast-sheet',
    method: 'GET',
    path: '/v1/cast-sheets/public/99999999',
    expect: { status: 404, ok: false, code: 'NOT_FOUND' }
  }
]);

/* ---- 7. 安全响应头 ---- */
add('安全响应头', [
  {
    id: 'sec.headers',
    method: 'GET',
    path: '/v1/healthz',
    expect: {
      status: 200,
      ok: true,
      trace: false,
      headers: {
        'strict-transport-security': /max-age=\d+/,
        'x-content-type-options': /^nosniff$/i,
        'x-frame-options': /SAMEORIGIN|DENY/i,
        'x-dns-prefetch-control': /^off$/i,
        'x-download-options': /^noopen$/i,
        'x-permitted-cross-domain-policies': /^none$/i,
        'content-security-policy': /default-src/,
        'referrer-policy': /no-referrer/,
        'cross-origin-opener-policy': /same-origin/,
        'cross-origin-resource-policy': /same-origin/
      }
    },
    note: 'koa-helmet 组合头；生产 HTTPS 下必须齐全'
  }
]);

/* ---- 8. CORS（白名单语义，不放行即不回 ACAO）----
   生产 CORS 白名单当前不放行任何 Origin（含 https://www.qaxqjt.cn）：
   官网因此必须走同源 /api Edge Function 代理，直连 api.qaxqjt.cn 的跨域请求会被拒。
   这正是代理丢失会导致 API 整体不可用的原因。 */
add('CORS', [
  {
    id: 'cors.no-origin',
    label: 'GET /v1/healthz [无 Origin]',
    method: 'GET',
    path: '/v1/healthz',
    expect: {
      status: 200,
      ok: true,
      trace: false,
      headers: {
        'access-control-allow-credentials': /^true$/i,
        'access-control-expose-headers': /X-Trace-Id/i
      }
    },
    note: '无 Origin（同源/非浏览器）时仍回 credentials 与 expose 头'
  },
  {
    id: 'cors.site-origin-rejected',
    label: 'GET /v1/healthz [Origin=官网域]',
    method: 'GET',
    path: '/v1/healthz',
    headers: { Origin: 'https://www.qaxqjt.cn' },
    expect: {
      status: 200,
      ok: true,
      trace: false,
      absentHeaders: ['access-control-allow-origin']
    },
    note: '官网域不在后端白名单：不得回 ACAO，官网必须走同源 /api 代理'
  },
  {
    id: 'cors.foreign-origin-rejected',
    label: 'GET /v1/healthz [Origin=外域]',
    method: 'GET',
    path: '/v1/healthz',
    headers: { Origin: 'https://smoke-evil.example.com' },
    expect: {
      status: 200,
      ok: true,
      trace: false,
      absentHeaders: ['access-control-allow-origin']
    },
    note: '任意外域一律拒绝，证明白名单未被设成 *'
  },
  {
    id: 'cors.mbz-null-origin',
    label: 'GET /v1/public/mbz/status [Origin=null]',
    method: 'GET',
    path: '/v1/public/mbz/status',
    headers: { Origin: 'null' },
    expect: {
      status: 400,
      ok: false,
      code: 'VALIDATION_ERROR',
      headers: { 'access-control-allow-origin': /^null$/ }
    },
    note: '明白账离线版 file:// 打开时 Origin=null，仅对 /v1/public/mbz/* 放行'
  },
  {
    id: 'cors.preflight',
    label: 'OPTIONS /v1/healthz [预检]',
    method: 'OPTIONS',
    path: '/v1/healthz',
    headers: {
      Origin: 'https://www.qaxqjt.cn',
      'Access-Control-Request-Method': 'GET'
    },
    expect: { status: [200, 204], envelope: false },
    note: '预检不得 5xx'
  }
]);

/* ---- 9. 限流头 ---- */
add('限流', [
  {
    id: 'rl.headers',
    method: 'GET',
    path: '/v1/healthz',
    expect: {
      status: 200,
      ok: true,
      trace: false,
      headers: {
        'x-ratelimit-limit': /\d+/,
        'x-ratelimit-remaining': /\d+/,
        'x-ratelimit-scope': /\w+/
      }
    },
    note: '限流中间件必须暴露配额头，前端据此退避'
  }
]);

/* ---- 10. 静态与下载链路 ---- */
add('静态与下载', [
  {
    id: 'dl.manifest',
    method: 'GET',
    path: '/downloads/qaxqjt-desktop-manifest-1.1.11.json',
    expect: { status: 200, envelope: false },
    note: '桌面端运行时清单；非 JSON 响应包'
  },
  {
    id: 'dl.traversal',
    method: 'GET',
    path: '/downloads/..%2fpackage.json',
    expect: { status: 404, envelope: false },
    note: '目录穿越必须 404'
  },
  {
    id: 'dl.badname',
    method: 'GET',
    path: '/downloads/not-qaxqjt-prefix.txt',
    expect: { status: 404, envelope: false },
    note: 'serve-downloads 白名单 ^qaxqjt-，其余一律 404'
  },
  {
    id: 'dl.missing',
    method: 'GET',
    path: '/downloads/qaxqjt-smoke-not-exist-99999.zip',
    expect: { status: 404, envelope: false }
  }
]);

/* ============================ 执行 ============================ */

const rows = [];

async function runCase(c) {
  const name = c.label || c.method + ' ' + c.path;
  let r;
  try {
    r = await probe(c.method, c.path, { body: c.body, headers: c.headers });
  } catch (e) {
    rows.push({
      section: c.section,
      id: c.id,
      name,
      state: 'FAIL',
      detail: 'EXC ' + (e && e.message ? e.message : e),
      ms: 0,
      note: c.note || ''
    });
    return;
  }
  const issues = judge(r, c.expect);
  const bits = ['HTTP ' + r.status];
  if (r.json) {
    if (typeof r.json.ok === 'boolean') bits.push('ok=' + r.json.ok);
    if (r.json.error && r.json.error.code) bits.push('code=' + r.json.error.code);
    if (r.json.ok === true) {
      const d = r.json.data;
      if (Array.isArray(d)) bits.push('items=' + d.length);
      else if (d && typeof d === 'object') bits.push('keys=' + Object.keys(d).length);
    }
  }
  bits.push(r.ms + 'ms');
  if (issues.length) bits.push('| ' + issues.join('; '));
  if (c.note && VERBOSE) bits.push('| ' + c.note);
  rows.push({
    section: c.section,
    id: c.id,
    name,
    state: issues.length ? 'FAIL' : 'PASS',
    detail: bits.join(' '),
    ms: r.ms,
    note: c.note || ''
  });
}

/* ---- 可选：凭据深检（登录 / me / RBAC）---- */
async function runAuthDepth() {
  if (!USER || !PASS) {
    rows.push({
      section: '鉴权深检',
      id: 'auth.login',
      name: 'POST /v1/auth/login',
      state: 'SKIP',
      detail: '未提供 --user/--pass',
      ms: 0
    });
    return;
  }
  let token = '';
  let role = '';
  try {
    const r = await probe('POST', '/v1/auth/login', { body: { username: USER, password: PASS } });
    token = r.json && r.json.data ? r.json.data.accessToken || '' : '';
    const u = r.json && r.json.data && r.json.data.user ? r.json.data.user : {};
    role = u.role || (Array.isArray(u.roles) && u.roles[0]) || '';
    const issues = [];
    if (r.status !== 200 || !token)
      issues.push('登录失败 HTTP ' + r.status + ' ' + (r.json && r.json.error ? r.json.error.code : ''));
    for (const i of envelopeIssues(r)) issues.push(i);
    rows.push({
      section: '鉴权深检',
      id: 'auth.login',
      name: 'POST /v1/auth/login',
      state: issues.length ? 'FAIL' : 'PASS',
      detail:
        'HTTP ' +
        r.status +
        ' user=' +
        USER +
        ' role=' +
        (role || '?') +
        (issues.length ? ' | ' + issues.join('; ') : ''),
      ms: r.ms
    });
  } catch (e) {
    rows.push({
      section: '鉴权深检',
      id: 'auth.login',
      name: 'POST /v1/auth/login',
      state: 'FAIL',
      detail: 'EXC ' + e.message,
      ms: 0
    });
    return;
  }
  if (!token) return;

  // 有效 token 不应被误判 401
  try {
    const r = await probe('GET', '/v1/accounts', { headers: { Authorization: 'Bearer ' + token } });
    const issues = [];
    if (r.status === 401) issues.push('有效 token 被判未登录');
    if (r.status >= 500) issues.push('HTTP ' + r.status);
    rows.push({
      section: '鉴权深检',
      id: 'auth.accounts',
      name: 'GET /v1/accounts(有 token)',
      state: issues.length ? 'FAIL' : 'PASS',
      detail:
        'HTTP ' +
        r.status +
        (r.status === 403 ? '(角色不足，符合预期)' : '') +
        (issues.length ? ' | ' + issues.join('; ') : ''),
      ms: r.ms
    });
  } catch (e) {
    rows.push({
      section: '鉴权深检',
      id: 'auth.accounts',
      name: 'GET /v1/accounts(有 token)',
      state: 'FAIL',
      detail: 'EXC ' + e.message,
      ms: 0
    });
  }

  try {
    const r = await probe('GET', '/v1/auth/me', { headers: { Authorization: 'Bearer ' + token } });
    const issues = [];
    if (r.status !== 200) issues.push('HTTP ' + r.status);
    for (const i of envelopeIssues(r)) issues.push(i);
    rows.push({
      section: '鉴权深检',
      id: 'auth.me',
      name: 'GET /v1/auth/me',
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (issues.length ? ' | ' + issues.join('; ') : ''),
      ms: r.ms
    });
  } catch (e) {
    rows.push({
      section: '鉴权深检',
      id: 'auth.me',
      name: 'GET /v1/auth/me',
      state: 'FAIL',
      detail: 'EXC ' + e.message,
      ms: 0
    });
  }

  // RBAC 负向：低权账号必须 403
  if (!STAFF_USER || !STAFF_PASS) {
    rows.push({
      section: '鉴权深检',
      id: 'auth.rbac',
      name: 'RBAC staff→/v1/accounts',
      state: 'SKIP',
      detail: '未提供 --staff-user',
      ms: 0
    });
  } else {
    try {
      const l = await probe('POST', '/v1/auth/login', { body: { username: STAFF_USER, password: STAFF_PASS } });
      const st = l.json && l.json.data ? l.json.data.accessToken : '';
      if (!st) {
        rows.push({
          section: '鉴权深检',
          id: 'auth.rbac',
          name: 'RBAC staff→/v1/accounts',
          state: 'FAIL',
          detail: 'staff 登录失败 HTTP ' + l.status,
          ms: l.ms
        });
      } else {
        const r = await probe('GET', '/v1/accounts', { headers: { Authorization: 'Bearer ' + st } });
        rows.push({
          section: '鉴权深检',
          id: 'auth.rbac',
          name: 'RBAC staff→/v1/accounts',
          state: r.status === 403 ? 'PASS' : 'FAIL',
          detail: 'HTTP ' + r.status + '（期望 403）',
          ms: r.ms
        });
      }
    } catch (e) {
      rows.push({
        section: '鉴权深检',
        id: 'auth.rbac',
        name: 'RBAC staff→/v1/accounts',
        state: 'FAIL',
        detail: 'EXC ' + e.message,
        ms: 0
      });
    }
  }
}

const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0)));

(async () => {
  const started = Date.now();
  console.log('\n=== qaxqjt 后端全量只读冒烟 @ ' + BASE + (IS_PROD ? '  [生产]' : '') + ' ===');

  for (const c of CASES) await runCase(c);
  await runAuthDepth();

  const sections = [...new Set(rows.map(r => r.section))];
  for (const sec of sections) {
    const list = rows.filter(r => r.section === sec);
    console.log('\n-- ' + sec + ' (' + list.length + ') --');
    const w = Math.max(
      ...list.map(r => [...r.name].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), r.name.length))
    );
    for (const r of list) console.log('  ' + pad(r.name, w + 2) + pad(r.state, 7) + r.detail);
  }

  const pass = rows.filter(r => r.state === 'PASS').length;
  const fail = rows.filter(r => r.state === 'FAIL').length;
  const skip = rows.filter(r => r.state === 'SKIP').length;
  const totalMs = Date.now() - started;
  console.log(
    '\n--- PASS ' + pass + ' / FAIL ' + fail + ' / SKIP ' + skip + ' / 总计 ' + rows.length + ' / ' + totalMs + 'ms ---'
  );
  if (fail) {
    console.log('\n失败明细：');
    for (const r of rows.filter(x => x.state === 'FAIL'))
      console.log('  [' + r.section + '] ' + r.name + '  ' + r.detail);
  }
  console.log('');

  if (JSON_OUT) {
    const report = {
      suite: 'backend-smoke-full',
      base: BASE,
      isProd: IS_PROD,
      generatedAt: new Date().toISOString(),
      durationMs: totalMs,
      summary: { total: rows.length, pass, fail, skip },
      rows
    };
    fs.writeFileSync(JSON_OUT, JSON.stringify(report, null, 2), 'utf8');
    console.log('报告已写入 ' + JSON_OUT + '\n');
  }

  process.exitCode = fail ? 1 : 0;
})().catch(e => {
  console.error('FATAL:', e && e.message ? e.message : e);
  process.exitCode = 1;
});
