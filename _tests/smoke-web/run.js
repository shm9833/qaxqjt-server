#!/usr/bin/env node
/**
 * _tests/smoke-web/run.js —— 官网前端全量冒烟（生产安全，只读）
 *
 * 覆盖：
 *   1. 平台标识      EdgeOne Makers 托管特征头
 *   2. 关键页面      业务入口页 HTTP 200 + <title> 关键词
 *   3. 全量页面      --dir 给出站点根时，枚举全部 *.html 校验 200 + HTML 完整
 *   4. 关键静态资源  css / js / favicon / robots.txt / sitemap.xml
 *   5. 目录索引      /admin 落到 admin/index.html
 *   6. 同源 API 代理 /api/* 必须穿透到后端（这是最容易静默失效的一环）
 *   7. 下载跳转      /downloads/* 必须 302 到 api.qaxqjt.cn 并可跟随下载
 *   8. 404 行为      静态未知路径返回 404.html，不得退化成 SPA 兜底
 *
 * 用法：
 *   node _tests/smoke-web/run.js --base https://www.qaxqjt.cn
 *   node _tests/smoke-web/run.js --base https://www.qaxqjt.cn --dir D:/eo_site
 *   node _tests/smoke-web/run.js --base http://127.0.0.1:8080 --dir D:/eo_site --json report.json
 *
 * 退出码：0 全通过；1 存在 FAIL；2 参数错误。
 *
 * 为什么单独测第 6 项：
 *   2026-12-14 线上故障——部署走「带目录参数的纯静态直传」时 Edge Function 不会随包上传，
 *   /api/* 与 /downloads/* 全部 404，而首页完全正常。任何只查首页的冒烟都会漏掉。
 *   因此这里用「/api 未定义路由必须返回后端 JSON 404 而不是静态 404.html」来判定代理确实在链路上。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const has = name => argv.includes('--' + name);

const BASE = arg('base', process.env.SMOKE_WEB_BASE || 'https://www.qaxqjt.cn').replace(/\/+$/, '');
const DIR = arg('dir', '');
const JSON_OUT = arg('json', '');
const TIMEOUT = Number(arg('timeout', '20000'));
const API_ORIGIN = arg('api-origin', 'https://api.qaxqjt.cn').replace(/\/+$/, '');
const VERBOSE = has('verbose');
// 本地静态服务（_serve_local.py）不提供 EdgeOne 的 /api 代理与 /downloads 跳转，
// 这两段在非 EdgeOne 目标上必然失败，local 环境用该开关显式跳过。
const SKIP_EDGEONE = has('skip-edgeone');

if (has('help') || has('h')) {
  console.log('用法: node _tests/smoke-web/run.js [--base URL] [--dir 站点根] [--json FILE] [--api-origin URL] [--timeout ms] [--verbose]');
  process.exit(0);
}

let host = '';
try { host = new URL(BASE).hostname; } catch (_e) { host = ''; }
if (!host) { console.error('[ABORT] --base 不是合法 URL: ' + BASE); process.exit(2); }
const IS_EDGEONE = /edgeone\.(cool|run)$/i.test(host) || /qaxqjt\.cn$/i.test(host);

/* ============================ 探测层 ============================ */

const RETRIES = Number(arg('retries', '2'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 仅对网络层异常（fetch failed / ECONNRESET / 超时）重试；断言不通过不重试。
async function withRetry(fn) {
  let lastErr;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      lastErr = e;
      if (attempt < RETRIES) await sleep(400 * (attempt + 1));
    }
  }
  throw lastErr;
}

async function probe(p, { method = 'GET', headers, body, follow = false } = {}) {
  const h = { ...(headers || {}) };
  let payload;
  if (body !== undefined) {
    h['Content-Type'] = h['Content-Type'] || 'application/json';
    payload = JSON.stringify(body);
  }
  return withRetry(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    const t0 = Date.now();
    try {
      const res = await fetch(BASE + p, {
        method, headers: h, body: payload, signal: ctrl.signal,
        redirect: follow ? 'follow' : 'manual'
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* 非 JSON */ }
      const hdr = {};
      res.headers.forEach((v, k) => { hdr[k.toLowerCase()] = v; });
      return { status: res.status, json, text, headers: hdr, ms: Date.now() - t0, url: res.url };
    } finally {
      clearTimeout(timer);
    }
  });
}

async function probeAbs(url, { method = 'GET', headers } = {}) {
  return withRetry(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    const t0 = Date.now();
    try {
      const res = await fetch(url, { method, headers: headers || {}, redirect: 'manual', signal: ctrl.signal });
      const text = method === 'HEAD' ? '' : await res.text();
      const hdr = {};
      res.headers.forEach((v, k) => { hdr[k.toLowerCase()] = v; });
      return { status: res.status, text, headers: hdr, ms: Date.now() - t0, url: res.url };
    } finally {
      clearTimeout(timer);
    }
  });
}

function titleOf(html) {
  const m = /<title>([\s\S]*?)<\/title>/i.exec(html || '');
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

/* ============================ 记录 ============================ */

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

/* ============================ 1. 平台标识 ============================ */

async function sectionPlatform() {
  const S = '平台标识';
  await caseOf(S, 'GET / [Server 头]', async () => {
    const r = await probe('/');
    if (!IS_EDGEONE) {
      return { state: 'SKIP', detail: '非 EdgeOne 目标（' + host + '），跳过托管特征校验' };
    }
    const srv = r.headers['server'] || '';
    const ok = /edgeone/i.test(srv);
    return {
      state: ok ? 'PASS' : 'FAIL',
      detail: 'HTTP ' + r.status + ' server=' + (srv || '<empty>') + (ok ? '' : '（期望含 edgeone）')
    };
  });
}

/* ============================ 2. 关键页面 ============================ */

// 关键词取自各页 <title> 实际内容；{year} 为前端 JS 运行时替换的占位符，服务端 HTML 里保持原样。
const KEY_PAGES = [
  ['/index.html', '秦安县秦剧团文化演出有限公司'],
  ['/booking.html', '在线预约'],
  ['/operas.html', '剧目中心'],
  ['/cast-public.html', '阵容公开'],
  ['/news.html', '新闻动态'],
  ['/contact.html', '联系我们'],
  ['/qualifications.html', '企业资质展示'],
  ['/services.html', '演出业务'],
  ['/about.html', '剧团简介'],
  ['/download.html', '软件下载'],
  ['/order-query.html', '订单查询'],
  ['/self-order.html', '软件自助下单'],
  ['/self-portal.html', '员工自助'],
  ['/self-register.html', '演职人员入职登记'],
  ['/lottery.html', '庙会签约抽奖'],
  ['/mingbaizhang.html', '明白账'],
  ['/help.html', '帮助中心'],
  ['/privacy.html', '隐私政策'],
  ['/terms.html', '用户服务协议'],
  ['/copyright.html', '版权声明'],
  ['/minor-policy.html', '未成年预约声明'],
  ['/breach-liability.html', '违约民事责任'],
  ['/qr-booking.html', '二维码预约'],
  ['/qr-login.html', '扫码登录确认'],
  ['/404.html', '页面不存在'],
  ['/admin/login.html', '后台登录'],
  ['/admin/index.html', '数据看板'],
  ['/admin/orders.html', '订单预约与客户管理'],
  ['/admin/finance.html', '财务收支台账'],
  ['/admin/attendance.html', '考勤与薪酬管理'],
  ['/admin/cast-sheet.html', '演出演员表配置'],
  ['/admin/staff.html', '演职人员人事管理'],
  ['/admin/schedule.html', '演出档期排班管理'],
  ['/admin/accounts.html', '账号权限管理'],
  ['/admin/system.html', '系统日志与数据备份'],
  ['/admin/tickets.html', '演出票务管理'],
  ['/admin/security.html', '风控与安全'],
  ['/admin/license-codes.html', '注册码管理'],
  ['/admin/software-customers.html', '软件购买客户管理']
];

async function sectionKeyPages() {
  const S = '关键页面';
  for (const [p, kw] of KEY_PAGES) {
    await caseOf(S, 'GET ' + p, async () => {
      const r = await probe(p);
      const issues = [];
      if (r.status !== 200) issues.push('HTTP ' + r.status);
      const t = titleOf(r.text);
      if (!/<html/i.test(r.text)) issues.push('非 HTML 响应');
      if (!t) issues.push('缺 <title>');
      else if (!t.includes(kw)) issues.push('title 未含「' + kw + '」');
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + ' ' + r.text.length + 'B title=' + JSON.stringify(t.slice(0, 30)) +
                (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms }
      };
    });
  }
}

/* ============================ 3. 全量页面 ============================ */

function listHtml(dir) {
  const out = [];
  const walk = (d, rel) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name === '.edgeone' || e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const full = path.join(d, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(full, r);
      else if (e.isFile() && /\.html$/i.test(e.name)) out.push(r.replace(/\\/g, '/'));
    }
  };
  walk(dir, '');
  return out.sort();
}

async function sectionAllPages() {
  const S = '全量页面';
  if (!DIR) {
    record(S, '枚举站点根 *.html', 'SKIP', '未提供 --dir，跳过全量页面枚举');
    return;
  }
  if (!fs.existsSync(DIR)) {
    record(S, '枚举站点根 *.html', 'FAIL', '--dir 不存在: ' + DIR);
    return;
  }
  const files = listHtml(DIR);
  record(S, '枚举站点根 *.html', 'PASS', DIR + ' → ' + files.length + ' 个 HTML');
  for (const f of files) {
    await caseOf(S, 'GET /' + f, async () => {
      const r = await probe('/' + f);
      const issues = [];
      if (r.status !== 200) issues.push('HTTP ' + r.status);
      const ct = r.headers['content-type'] || '';
      // 契约：.html 路径必须 200 + text/html + 非空。
      // 不强制 <html> 标签：站点内存在 tslib.html 这类「带 .html 扩展名的加载桩」
      // （内容为 <script src="tslib.js"></script>），它们不是页面，真实页面由「关键页面」段强校验。
      if (!/html/i.test(ct)) issues.push('content-type=' + (ct || '<empty>') + '（期望含 html）');
      if (r.text.length === 0) issues.push('空响应');
      const isDoc = /<html/i.test(r.text);
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + ' ' + r.text.length + 'B ct=' + ct + (isDoc ? '' : ' [非完整文档]') +
                (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms, isDocument: isDoc }
      };
    });
  }
}

/* ============================ 4. 关键静态资源 ============================ */

const KEY_ASSETS = [
  ['/css/style.css', 'text/css'],
  ['/js/api-config.js', 'javascript'],
  ['/js/api-request.js', 'javascript'],
  ['/favicon.ico', ''],
  ['/robots.txt', 'text/plain'],
  ['/sitemap.xml', 'xml']
];

async function sectionAssets() {
  const S = '关键静态资源';
  for (const [p, ctHint] of KEY_ASSETS) {
    await caseOf(S, 'GET ' + p, async () => {
      const r = await probe(p);
      const issues = [];
      if (r.status !== 200) issues.push('HTTP ' + r.status);
      const ct = r.headers['content-type'] || '';
      if (ctHint && !ct.toLowerCase().includes(ctHint)) issues.push('content-type=' + ct + '（期望含 ' + ctHint + '）');
      if (r.text.length === 0) issues.push('空响应');
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + ' ' + r.text.length + 'B ct=' + ct + (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms }
      };
    });
  }
}

/* ============================ 5. 目录索引 ============================ */

async function sectionDirIndex() {
  const S = '目录索引';
  await caseOf(S, 'GET /admin', async () => {
    // 跟随跳转：EdgeOne 直接 200；Python SimpleHTTPRequestHandler 会 301 → /admin/
    const r = await probe('/admin', { follow: true });
    const t = titleOf(r.text);
    const issues = [];
    if (r.status !== 200) issues.push('HTTP ' + r.status);
    if (!t.includes('数据看板')) issues.push('未落到 admin/index.html（title=' + JSON.stringify(t.slice(0, 24)) + '）');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' title=' + JSON.stringify(t.slice(0, 24)) + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });
}

/* ============================ 6. 同源 API 代理 ============================ */

async function sectionApiProxy() {
  const S = '同源 API 代理';

  await caseOf(S, 'GET /api/v1/healthz', async () => {
    const r = await probe('/api/v1/healthz');
    const issues = [];
    if (r.status !== 200) issues.push('HTTP ' + r.status);
    if (!r.json) issues.push('body 非 JSON（代理未生效时会落到静态 404.html）');
    else if (r.json.ok !== true) issues.push('ok=' + JSON.stringify(r.json.ok));
    if (IS_EDGEONE && !r.headers['x-edge-proxy']) issues.push('缺 x-edge-proxy 响应头');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' x-edge-proxy=' + (r.headers['x-edge-proxy'] || '<none>') +
              (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });

  await caseOf(S, 'GET /api/v1/__smoke_not_found__', async () => {
    const r = await probe('/api/v1/__smoke_not_found__');
    const issues = [];
    if (r.status !== 404) issues.push('HTTP ' + r.status);
    if (!r.json) issues.push('body 非 JSON —— 说明 /api 被静态兜底吞掉，代理不在链路上');
    else if (!r.json.error || r.json.error.code !== 'NOT_FOUND') issues.push('error.code=' + (r.json.error ? r.json.error.code : '<none>'));
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' ' + (r.json ? 'JSON NOT_FOUND' : 'HTML（代理失效）') +
              (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });

  await caseOf(S, 'GET /api/v1/accounts [无 token]', async () => {
    const r = await probe('/api/v1/accounts');
    const issues = [];
    if (r.status !== 401) issues.push('HTTP ' + r.status);
    if (!r.json || !r.json.error || r.json.error.code !== 'UNAUTHORIZED') issues.push('未返回后端 UNAUTHORIZED JSON');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });

  await caseOf(S, 'POST /api/v1/auth/login [空 body]', async () => {
    const r = await probe('/api/v1/auth/login', { method: 'POST', body: {} });
    const issues = [];
    if (r.status !== 400) issues.push('HTTP ' + r.status);
    if (!r.json || !r.json.error || r.json.error.code !== 'VALIDATION_ERROR') issues.push('未返回后端 VALIDATION_ERROR');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (issues.length ? ' | ' + issues.join('; ') : '') + '（POST body 透传链路正常）',
      extra: { ms: r.ms }
    };
  });

  await caseOf(S, 'OPTIONS /api/v1/healthz [预检]', async () => {
    const r = await probe('/api/v1/healthz', {
      method: 'OPTIONS',
      headers: { Origin: BASE, 'Access-Control-Request-Method': 'GET' }
    });
    const issues = [];
    if (![200, 204].includes(r.status)) issues.push('HTTP ' + r.status);
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' acao=' + (r.headers['access-control-allow-origin'] || '<none>') +
              (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });
}

/* ============================ 7. 下载跳转 ============================ */
// 后端 serve-downloads 不支持 Range（忽略 Range 头整文件返回），
// 安装包 37MB / 运行时包 50MB，故整链验证一律用 HEAD，不下载包体。

async function headChain(S, label, frontendPath, expectFilename) {
  await caseOf(S, label + ' [前端 HEAD]', async () => {
    const r = await probeAbs(BASE + frontendPath, { method: 'HEAD' });
    const issues = [];
    if (r.status !== 302) issues.push('HTTP ' + r.status + '（期望 302）');
    const loc = r.headers['location'] || '';
    if (!loc.startsWith(API_ORIGIN + '/downloads/')) {
      issues.push('location=' + (loc || '<empty>') + '（期望以 ' + API_ORIGIN + '/downloads/ 开头）');
    }
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' location=' + (loc || '<empty>') + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms, location: loc }
    };
  }).then(async () => {
    const row = rows[rows.length - 1];
    const loc = row && row.location;
    if (!loc) return;
    await caseOf(S, label + ' [后端 HEAD]', async () => {
      const r = await probeAbs(loc, { method: 'HEAD' });
      const issues = [];
      if (r.status !== 200) issues.push('HTTP ' + r.status);
      const len = Number(r.headers['content-length'] || 0);
      if (!(len > 0)) issues.push('content-length=' + (r.headers['content-length'] || '<empty>'));
      const cd = r.headers['content-disposition'] || '';
      if (expectFilename && !cd.includes(expectFilename)) issues.push('content-disposition=' + (cd || '<empty>'));
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + ' len=' + len + ' (' + (len / 1048576).toFixed(1) + 'MB)' +
                (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms }
      };
    });
  });
}

async function sectionDownloads() {
  const S = '下载跳转';
  const EXE = 'qaxqjt-setup-1.1.11.exe';
  const MANIFEST = 'qaxqjt-desktop-manifest-1.1.11.json';

  await headChain(S, '/downloads/' + EXE, '/downloads/' + EXE, EXE);

  await caseOf(S, 'GET /downloads/' + MANIFEST, async () => {
    const r = await probe('/downloads/' + MANIFEST, { follow: true });
    const issues = [];
    if (r.status !== 200) issues.push('HTTP ' + r.status);
    if (!r.json) issues.push('body 非 JSON');
    else {
      if (!r.json.version) issues.push('缺 version');
      if (!r.json.zipUrl) issues.push('缺 zipUrl');
      else if (!/^https:\/\/www\.qaxqjt\.cn\/downloads\//.test(r.json.zipUrl)) {
        issues.push('zipUrl 域名异常: ' + r.json.zipUrl);
      }
      if (!r.json.zipSha256) issues.push('缺 zipSha256');
    }
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (r.json ? ' v=' + r.json.version : '') + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms, zipUrl: r.json ? r.json.zipUrl : '' }
    };
  });

  // 清单 zipUrl 指向的运行时包必须真的可达（桌面端自愈下载依赖）
  const mrow = rows.filter(x => x.section === S && x.zipUrl).pop();
  if (mrow && mrow.zipUrl) {
    const p = mrow.zipUrl.replace(/^https:\/\/www\.qaxqjt\.cn/, '');
    await headChain(S, '清单 zipUrl', p, 'qaxqjt-desktop-runtime');
  } else {
    record(S, '清单 zipUrl 链路', 'SKIP', '清单未返回 zipUrl，跳过');
  }

  await caseOf(S, 'GET /downloads/not-qaxqjt-prefix.txt', async () => {
    const r = await probe('/downloads/not-qaxqjt-prefix.txt', { follow: true });
    const issues = [];
    if (r.status !== 404) issues.push('HTTP ' + r.status + '（期望 404）');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (issues.length ? ' | ' + issues.join('; ') : '') + '（白名单外文件名不得放行）',
      extra: { ms: r.ms }
    };
  });
}

/* ============================ 8. 404 行为 ============================ */

async function section404() {
  const S = '404 行为';

  await caseOf(S, 'GET /__smoke_not_found__.html', async () => {
    const r = await probe('/__smoke_not_found__.html');
    const issues = [];
    if (r.status !== 404) issues.push('HTTP ' + r.status + '（期望 404，不得退化成 SPA 兜底 200）');
    const t = titleOf(r.text);
    // 站点自带的 404.html 只有 EdgeOne 这类托管平台会回填；
    // 本地 Python SimpleHTTPRequestHandler 回的是自身默认错误页，故仅在 EdgeOne 目标上断言。
    if (IS_EDGEONE && !t.includes('页面不存在')) {
      issues.push('未返回 404.html（title=' + JSON.stringify(t.slice(0, 24)) + '）');
    }
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + ' title=' + JSON.stringify(t.slice(0, 24)) +
              (IS_EDGEONE ? '' : ' [非 EdgeOne，不校验 404.html 内容]') +
              (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });

  await caseOf(S, 'GET /__smoke_not_found__/', async () => {
    const r = await probe('/__smoke_not_found__/');
    const issues = [];
    if (r.status !== 404) issues.push('HTTP ' + r.status + '（期望 404）');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (issues.length ? ' | ' + issues.join('; ') : ''),
      extra: { ms: r.ms }
    };
  });
}

/* ============================ 执行 ============================ */

const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0)));

(async () => {
  const started = Date.now();
  console.log('\n=== qaxqjt 官网前端全量冒烟 @ ' + BASE + ' ===');
  if (DIR) console.log('站点根: ' + DIR);
  else console.log('站点根: <未提供，跳过全量页面枚举>');

  await sectionPlatform();
  await sectionKeyPages();
  await sectionAllPages();
  await sectionAssets();
  await sectionDirIndex();
  if (SKIP_EDGEONE) {
    record('同源 API 代理', '整段跳过', 'SKIP', '--skip-edgeone：本地静态服务不提供 EdgeOne /api 代理');
    record('下载跳转', '整段跳过', 'SKIP', '--skip-edgeone：本地静态服务不提供 EdgeOne /downloads 跳转');
  } else {
    await sectionApiProxy();
    await sectionDownloads();
  }
  await section404();

  const sections = [...new Set(rows.map(r => r.section))];
  for (const sec of sections) {
    const list = rows.filter(r => r.section === sec);
    const f = list.filter(r => r.state === 'FAIL').length;
    console.log('\n-- ' + sec + ' (' + list.length + (f ? '，失败 ' + f : '') + ') --');
    const w = Math.min(52, Math.max(...list.map(r => [...r.name].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), r.name.length))));
    for (const r of list) {
      if (!VERBOSE && r.state === 'PASS' && list.length > 12) continue; // 大段落只列失败/跳过
      console.log('  ' + pad(r.name.slice(0, 60), w + 2) + pad(r.state, 7) + r.detail);
    }
    if (!VERBOSE && list.length > 12) {
      const p = list.filter(r => r.state === 'PASS').length;
      console.log('  ... ' + p + ' 条 PASS 已折叠（加 --verbose 展开）');
    }
  }

  const pass = rows.filter(r => r.state === 'PASS').length;
  const fail = rows.filter(r => r.state === 'FAIL').length;
  const skip = rows.filter(r => r.state === 'SKIP').length;
  const totalMs = Date.now() - started;
  console.log('\n--- PASS ' + pass + ' / FAIL ' + fail + ' / SKIP ' + skip + ' / 总计 ' + rows.length + ' / ' + totalMs + 'ms ---');
  if (fail) {
    console.log('\n失败明细：');
    for (const r of rows.filter(x => x.state === 'FAIL')) console.log('  [' + r.section + '] ' + r.name + '  ' + r.detail);
  }
  console.log('');

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify({
      suite: 'web-smoke',
      base: BASE,
      dir: DIR || null,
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
