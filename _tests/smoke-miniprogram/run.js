#!/usr/bin/env node
/**
 * _tests/smoke-miniprogram/run.js —— 预约小程序接口面冒烟（生产/本地可跑，只读）
 *
 * 为什么需要它：
 *   _tests/smoke-h5 与 _tests/smoke-weapp 只能在本地跑（依赖 Taro dev-server :10086、
 *   本地后端 :3001、微信开发者工具）。小程序真正依赖的是后端 /v1 公开接口与图片基址，
 *   这部分完全可以直接打生产，因此单独成一套，覆盖「配置推导出的地址是否真的可达」。
 *
 * 覆盖：
 *   1. 配置基址   src/config/api.ts 推导的 API_BASE_URL / API_PREFIX / IMAGE_BASE_URL
 *   2. 目录接口   剧目 / 分类 / 排期 / 版本 / 订阅模板
 *   3. 票务公开   演出 / 场次 / 座位 / 场馆 的存在性语义
 *   4. 客户态鉴权 无 token 必须 401（wx-me / orders/mine / messages / appointments）
 *   5. 参数校验   只发必失败请求（空 body / 非法 code），不落库
 *   6. 图片资源   /uploads/* 在图片基址上是否可达（见下方已知问题）
 *
 * 已知问题（2026-12-14 实测）：
 *   src/services/http.ts 的 assetUrl() 刻意把 /uploads/* 改写到 IMAGE_BASE_URL
 *   （= https://www.qaxqjt.cn，注释写「nginx 静态直出」），但该域已迁至 EdgeOne 静态托管，
 *   站点内没有 uploads/ 目录 → 小程序图片 404。本套件第 6 段会把它报成 FAIL。
 *   这是既有问题，不是冒烟缺陷；修法二选一：把 IMAGE_BASE_URL 改回 api 域，
 *   或给 EdgeOne 加一条 /uploads/* 的 Edge Function 转发。
 *
 * 用法：
 *   node _tests/smoke-miniprogram/run.js
 *   node _tests/smoke-miniprogram/run.js --api https://api.qaxqjt.cn --image https://www.qaxqjt.cn
 *   node _tests/smoke-miniprogram/run.js --api http://127.0.0.1:3001 --image http://127.0.0.1:3001 --json r.json
 */
'use strict';

const fs = require('fs');

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const has = name => argv.includes('--' + name);

const API = arg('api', process.env.SMOKE_MP_API || 'https://api.qaxqjt.cn').replace(/\/+$/, '');
const IMAGE = arg('image', process.env.SMOKE_MP_IMAGE || 'https://www.qaxqjt.cn').replace(/\/+$/, '');
const PREFIX = arg('prefix', '/v1');
const JSON_OUT = arg('json', '');
const TIMEOUT = Number(arg('timeout', '20000'));
const VERBOSE = has('verbose');
// 已知的、后端确实存在的上传文件，用于探测图片基址是否具备 /uploads 直出能力
const PROBE_UPLOAD = arg('probe-upload', 'payment-qr.png');

if (has('help') || has('h')) {
  console.log('用法: node _tests/smoke-miniprogram/run.js [--api URL] [--image URL] [--prefix /v1] [--json FILE] [--probe-upload NAME] [--verbose]');
  process.exit(0);
}

const rows = [];
function record(section, name, state, detail, extra) {
  rows.push({ section, name, state, detail, ...(extra || {}) });
}
async function caseOf(section, name, fn) {
  try {
    const r = await fn();
    record(section, name, r.state, r.detail, r.extra);
  } catch (e) {
    record(section, name, 'FAIL', 'EXC ' + (e && e.message ? e.message : e));
  }
}

const RETRIES = Number(arg('retries', '2'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 仅对网络层异常（fetch failed / ECONNRESET / 超时）重试；断言不通过不重试。
async function probe(base, p, { method = 'GET', body, headers } = {}) {
  const h = { ...(headers || {}) };
  let payload;
  if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let lastErr;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    const t0 = Date.now();
    try {
      const res = await fetch(base + p, { method, headers: h, body: payload, redirect: 'manual', signal: ctrl.signal });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* 非 JSON */ }
      const hdr = {};
      res.headers.forEach((v, k) => { hdr[k.toLowerCase()] = v; });
      return { status: res.status, json, text, headers: hdr, ms: Date.now() - t0 };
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

const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0)));

/* ============================ 1. 配置基址 ============================ */

async function sectionConfig() {
  const S = '配置基址';

  await caseOf(S, 'API 基址可达 ' + API, async () => {
    const r = await probe(API, PREFIX + '/healthz');
    const issues = [];
    if (r.status !== 200) issues.push('HTTP ' + r.status);
    if (!r.json || r.json.ok !== true) issues.push('非统一响应包');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (r.json ? ' service=' + r.json.service : '') + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });

  await caseOf(S, '图片基址可达 ' + IMAGE, async () => {
    const r = await probe(IMAGE, '/');
    const issues = [];
    if (r.status !== 200) issues.push('HTTP ' + r.status);
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' ' + r.text.length + 'B' + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });
}

/* ============================ 2. 目录接口 ============================ */

const CATALOG = [
  ['/plays/public', '剧目列表'],
  ['/play-categories/public', '剧目分类'],
  ['/schedules/public', '排期列表'],
  ['/app/version', '版本信息'],
  ['/ticket/public/subscribe/templates', '订阅模板'],
  ['/ticket/public/events', '票务演出列表']
];

async function sectionCatalog() {
  const S = '目录接口';
  for (const [p, label] of CATALOG) {
    await caseOf(S, 'GET ' + PREFIX + p + '  [' + label + ']', async () => {
      const r = await probe(API, PREFIX + p);
      const issues = [];
      if (r.status !== 200) issues.push('HTTP ' + r.status);
      if (!r.json) issues.push('body 非 JSON');
      else if (r.json.ok !== true) issues.push('ok=' + JSON.stringify(r.json.ok));
      let n = '';
      if (r.json && r.json.ok === true) {
        const d = r.json.data;
        n = Array.isArray(d) ? ' items=' + d.length : ' keys=' + Object.keys(d || {}).length;
      }
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + n + (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms }
      };
    });
  }

  await caseOf(S, 'GET ' + PREFIX + '/app/version  [含版本号]', async () => {
    const r = await probe(API, PREFIX + '/app/version');
    const issues = [];
    if (r.status !== 200) issues.push('HTTP ' + r.status);
    const d = r.json && r.json.data ? r.json.data : {};
    const ver = d.version || d.latestVersion || d.currentVersion || '';
    if (!ver) issues.push('data 中未找到版本号字段（version/latestVersion/currentVersion）');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' version=' + (ver || '<none>') + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });
}

/* ============================ 3. 票务公开存在性 ============================ */

const NOT_FOUND_CASES = [
  ['/ticket/public/events/99999999', 'TICKET_EVENT_NOT_FOUND', '演出不存在'],
  ['/ticket/public/sessions/99999999', null, '场次不存在'],
  ['/ticket/public/sessions/99999999/seats', null, '场次座位不存在'],
  ['/ticket/public/venues/99999999', 'TICKET_VENUE_NOT_FOUND', '场馆不存在']
];

async function sectionExistence() {
  const S = '票务存在性';
  for (const [p, code, label] of NOT_FOUND_CASES) {
    await caseOf(S, 'GET ' + PREFIX + p + '  [' + label + ']', async () => {
      const r = await probe(API, PREFIX + p);
      const issues = [];
      if (r.status !== 404) issues.push('HTTP ' + r.status + '（期望 404）');
      if (r.status >= 500) issues.push('不得 5xx');
      if (!r.json) issues.push('body 非 JSON');
      else if (!r.json.error || !r.json.error.code) issues.push('缺 error.code');
      else if (code && r.json.error.code !== code) issues.push('error.code=' + r.json.error.code + '（期望 ' + code + '）');
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + ' code=' + (r.json && r.json.error ? r.json.error.code : '<none>') +
                (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms }
      };
    });
  }
}

/* ============================ 4. 客户态鉴权 ============================ */

const AUTH_REQUIRED = [
  ['/ticket/public/wx-me', 'GET', '当前用户'],
  ['/ticket/public/orders/mine', 'GET', '我的票单'],
  ['/messages/unread', 'GET', '未读消息'],
  ['/appointments', 'GET', '预约列表'],
  ['/ticket/public/wx-bind-phone', 'POST', '绑定手机'],
  ['/ticket/public/subscribe/authorize', 'POST', '订阅授权']
];

async function sectionAuth() {
  const S = '客户态鉴权';
  for (const [p, method, label] of AUTH_REQUIRED) {
    await caseOf(S, method + ' ' + PREFIX + p + '  [' + label + ']', async () => {
      const r = await probe(API, PREFIX + p, { method, body: method === 'POST' ? {} : undefined });
      const issues = [];
      if (r.status !== 401) issues.push('HTTP ' + r.status + '（期望 401）');
      if (!r.json || !r.json.error || r.json.error.code !== 'UNAUTHORIZED') issues.push('未返回 UNAUTHORIZED');
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms }
      };
    });
  }
}

/* ============================ 5. 参数校验（只发必失败请求）=========================== */

async function sectionValidation() {
  const S = '参数校验';

  await caseOf(S, 'POST ' + PREFIX + '/appointments  [空 body]', async () => {
    const r = await probe(API, PREFIX + '/appointments', { method: 'POST', body: {} });
    const issues = [];
    if (r.status !== 400) issues.push('HTTP ' + r.status + '（期望 400）');
    if (!r.json || !r.json.error || r.json.error.code !== 'VALIDATION_ERROR') issues.push('未返回 VALIDATION_ERROR');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (issues.length ? ' | ' + issues.join('; ') : '') + '（空 body 不落库）',
      extra: { ms: r.ms }
    };
  });

  await caseOf(S, 'POST ' + PREFIX + '/ticket/public/wx-login  [非法 code]', async () => {
    const r = await probe(API, PREFIX + '/ticket/public/wx-login', { method: 'POST', body: { code: 'smoke-invalid-code' } });
    const issues = [];
    if (r.status === 200) issues.push('非法 code 竟返回 200');
    if (r.status >= 500 && r.status !== 503) issues.push('HTTP ' + r.status + ' 服务端异常');
    if (!r.json || !r.json.error || !r.json.error.code) issues.push('未返回业务错误码');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' code=' + (r.json && r.json.error ? r.json.error.code : '<none>') +
              (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });

  await caseOf(S, 'GET ' + PREFIX + '/appointments/public/mine  [缺参数]', async () => {
    const r = await probe(API, PREFIX + '/appointments/public/mine');
    const issues = [];
    if (r.status !== 400) issues.push('HTTP ' + r.status + '（期望 400）');
    if (!r.json || !r.json.error || r.json.error.code !== 'VALIDATION_ERROR') issues.push('未返回 VALIDATION_ERROR');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });
}

/* ============================ 6. 图片资源 ============================ */

async function sectionImages() {
  const S = '图片资源';
  const p = '/uploads/' + PROBE_UPLOAD;

  // 对照组：后端自身必须能提供该文件
  await caseOf(S, 'GET ' + API + p + '  [后端对照]', async () => {
    const r = await probe(API, p);
    const issues = [];
    if (r.status !== 200) issues.push('HTTP ' + r.status);
    if (r.text.length === 0) issues.push('空响应');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' ' + r.text.length + 'B ct=' + (r.headers['content-type'] || '') +
              (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });

  // 被测项：assetUrl() 会把 /uploads/* 改写到图片基址
  await caseOf(S, 'GET ' + IMAGE + p + '  [assetUrl 目标]', async () => {
    const r = await probe(IMAGE, p);
    const issues = [];
    if (r.status !== 200) issues.push('HTTP ' + r.status + ' —— 小程序图片会 404');
    const ct = r.headers['content-type'] || '';
    if (r.status === 200 && !/image|octet-stream/i.test(ct)) issues.push('content-type=' + ct + '（期望图片）');
    // api 域的图片响应带 Cross-Origin-Resource-Policy: same-origin，会被小程序渲染层拦截，
    // 这正是改写到图片域的初衷；图片域不应再带该头。
    if (r.headers['cross-origin-resource-policy']) {
      issues.push('带 cross-origin-resource-policy=' + r.headers['cross-origin-resource-policy'] + '（小程序渲染层会拦截）');
    }
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' ' + r.text.length + 'B ct=' + ct + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms, knownIssue: issues.length ? 'assetUrl 目标域无 uploads/ 目录' : '' }
    };
  });
}

/* ============================ 执行 ============================ */

(async () => {
  const started = Date.now();
  console.log('\n=== qaxqjt 预约小程序接口面冒烟 ===');
  console.log('API 基址  : ' + API + PREFIX);
  console.log('图片基址  : ' + IMAGE);

  await sectionConfig();
  await sectionCatalog();
  await sectionExistence();
  await sectionAuth();
  await sectionValidation();
  await sectionImages();

  const sections = [...new Set(rows.map(r => r.section))];
  for (const sec of sections) {
    const list = rows.filter(r => r.section === sec);
    const f = list.filter(r => r.state === 'FAIL').length;
    console.log('\n-- ' + sec + ' (' + list.length + (f ? '，失败 ' + f : '') + ') --');
    const w = Math.min(60, Math.max(...list.map(r => [...r.name].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), r.name.length))));
    for (const r of list) {
      if (!VERBOSE && r.state === 'PASS' && list.length > 10) continue;
      console.log('  ' + pad(r.name, w + 2) + pad(r.state, 7) + r.detail);
    }
    if (!VERBOSE && list.length > 10) {
      console.log('  ... ' + list.filter(r => r.state === 'PASS').length + ' 条 PASS 已折叠（加 --verbose 展开）');
    }
  }

  const pass = rows.filter(r => r.state === 'PASS').length;
  const fail = rows.filter(r => r.state === 'FAIL').length;
  const skip = rows.filter(r => r.state === 'SKIP').length;
  const totalMs = Date.now() - started;
  console.log('\n--- PASS ' + pass + ' / FAIL ' + fail + ' / SKIP ' + skip + ' / 总计 ' + rows.length + ' / ' + totalMs + 'ms ---');
  if (fail) {
    console.log('\n失败明细：');
    for (const r of rows.filter(x => x.state === 'FAIL')) {
      console.log('  [' + r.section + '] ' + r.name);
      console.log('      ' + r.detail);
    }
  }
  console.log('');

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify({
      suite: 'miniprogram-smoke',
      api: API + PREFIX,
      image: IMAGE,
      generatedAt: new Date().toISOString(),
      durationMs: totalMs,
      summary: { total: rows.length, pass, fail, skip },
      rows
    }, null, 2), 'utf8');
    console.log('报告已写入 ' + JSON_OUT + '\n');
  }

  process.exitCode = fail ? 1 : 0;
})().catch(e => {
  console.error('FATAL:', e && e.message ? e.message : e);
  process.exitCode = 1;
});
