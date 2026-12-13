#!/usr/bin/env node
/**
 * _tests/smoke-all.js —— 全量冒烟统一入口（生产 / 本地）
 *
 * 依次执行各子套件并汇总成一份报告：
 *
 *   套件              覆盖对象                     prod   local   依赖
 *   ----------------  ---------------------------  -----  ------  ----------------------------------
 *   backend           后端 API 全量只读             ✓      ✓      无
 *   web               官网前端全量                  ✓      ✓      local 需静态服务（默认 :18089）
 *   miniprogram       小程序接口面                  ✓      ✓      无
 *   desktop           桌面端运行时下载链路          ✓      ✓      无
 *   form-autofill     表单自动填写 e2e              SKIP   ✓      Chrome + D:/pwtest playwright-core
 *   smoke-h5          小程序 H5 页面/交互           SKIP   ✓      Taro dev-server :10086 + 后端 :3001
 *   smoke-weapp       微信小程序（开发者工具）      SKIP   ✓      微信开发者工具 + npm run build:weapp
 *
 * 生产环境强制只读：本入口不会给任何子套件传写操作开关（smoke.js 的 --full 不在此列）。
 *
 * 用法：
 *   node _tests/smoke-all.js --env prod
 *   node _tests/smoke-all.js --env prod --json report.json --md report.md
 *   node _tests/smoke-all.js --env prod --only backend,web,desktop
 *   node _tests/smoke-all.js --env local
 *   node _tests/smoke-all.js --env local --local-api http://127.0.0.1:3001 --local-web http://127.0.0.1:18089
 *   node _tests/smoke-all.js --env prod --site-dir D:/eo_site      # 启用「全量页面」枚举
 *
 * 退出码：0 全部通过；1 存在 FAIL；2 参数错误。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const has = name => argv.includes('--' + name);

const ENV = arg('env', 'prod').toLowerCase();
const JSON_OUT = arg('json', '');
const MD_OUT = arg('md', '');
const ONLY = arg('only', '').split(',').map(s => s.trim()).filter(Boolean);
const SITE_DIR = arg('site-dir', '');
const LOCAL_API = arg('local-api', 'http://127.0.0.1:3001').replace(/\/+$/, '');
const LOCAL_WEB = arg('local-web', 'http://127.0.0.1:18089').replace(/\/+$/, '');
const CRED_USER = arg('user', '');
const CRED_PASS = arg('pass', '');
const STAFF_USER = arg('staff-user', '');
const STAFF_PASS = arg('staff-pass', '');
const VERIFY_HASH = has('verify-hash');
const VERBOSE = has('verbose');

if (has('help') || has('h')) {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 26).join('\n').replace(/^ \* ?/gm, ''));
  process.exit(0);
}
if (!['prod', 'local'].includes(ENV)) {
  console.error('[ABORT] --env 只能是 prod 或 local，收到: ' + ENV);
  process.exit(2);
}

const ROOT = path.resolve(__dirname, '..');
const IS_PROD = ENV === 'prod';

const PRESET = IS_PROD
  ? {
      api: 'https://api.qaxqjt.cn',
      web: 'https://www.qaxqjt.cn',
      image: 'https://www.qaxqjt.cn',
      downloads: 'https://api.qaxqjt.cn/downloads',
      site: 'https://www.qaxqjt.cn'
    }
  : {
      api: LOCAL_API,
      web: LOCAL_WEB,
      image: LOCAL_API,
      downloads: LOCAL_API + '/downloads',
      site: LOCAL_WEB
    };

/* ============================ 套件定义 ============================ */

function suites() {
  const list = [];

  list.push({
    id: 'backend',
    title: '后端 API 全量只读',
    script: path.join(ROOT, 'server', 'scripts', 'smoke-full.js'),
    args: ['--base', PRESET.api],
    runnable: true,
    note: '零写入；生产可直接执行'
  });
  if (CRED_USER && CRED_PASS) {
    list[list.length - 1].args.push('--user', CRED_USER, '--pass', CRED_PASS);
    if (STAFF_USER) list[list.length - 1].args.push('--staff-user', STAFF_USER, '--staff-pass', STAFF_PASS || CRED_PASS);
  }

  list.push({
    id: 'web',
    title: '官网前端全量',
    script: path.join(ROOT, '_tests', 'smoke-web', 'run.js'),
    args: ['--base', PRESET.web, '--api-origin', PRESET.api],
    runnable: true,
    note: IS_PROD ? '含 /api 代理与 /downloads 跳转' : '本地静态服务无 EdgeOne 代理，已跳过那两段'
  });
  if (SITE_DIR) list[list.length - 1].args.push('--dir', SITE_DIR);
  if (!IS_PROD) list[list.length - 1].args.push('--skip-edgeone');

  list.push({
    id: 'miniprogram',
    title: '小程序接口面',
    script: path.join(ROOT, '_tests', 'smoke-miniprogram', 'run.js'),
    args: ['--api', PRESET.api, '--image', PRESET.image],
    runnable: true,
    note: '覆盖 assetUrl() 推导出的图片基址可达性'
  });

  list.push({
    id: 'desktop',
    title: '桌面端运行时下载链路',
    script: path.join(ROOT, '_tests', 'smoke-desktop', 'run.js'),
    args: ['--downloads', PRESET.downloads, '--site', PRESET.site],
    runnable: true,
    note: VERIFY_HASH ? '含 sha256 校验（慢）' : 'sha256 校验默认跳过'
  });
  if (VERIFY_HASH) list[list.length - 1].args.push('--verify-hash');

  // ---- 以下为本地专属（浏览器 / 微信开发者工具）----
  list.push({
    id: 'form-autofill',
    title: '表单自动填写 e2e',
    script: path.join(ROOT, '_tests', 'form-autofill', 'run.js'),
    args: [],
    json: false,
    runnable: !IS_PROD,
    skipReason: IS_PROD ? '生产不跑：依赖本机 Chrome + D:/pwtest playwright-core 的 DOM harness' : '',
    note: '纯 DOM harness，自带 stub，无需后端；不支持 --json，按退出码判定'
  });

  list.push({
    id: 'smoke-h5',
    title: '小程序 H5 页面/交互',
    script: path.join(ROOT, '_tests', 'smoke-h5', 'run.js'),
    args: [],
    runnable: !IS_PROD,
    skipReason: IS_PROD ? '生产不跑：依赖 Taro H5 dev-server :10086 与本地后端 :3001' : '',
    note: '需先在 预约小程序 目录起 dev server'
  });

  list.push({
    id: 'smoke-weapp',
    title: '微信小程序（开发者工具）',
    script: path.join(ROOT, '_tests', 'smoke-weapp', 'run.js'),
    args: [],
    runnable: !IS_PROD,
    skipReason: IS_PROD ? '生产不跑：依赖微信开发者工具 + npm run build:weapp' : '',
    note: '需开发者工具开启服务端口'
  });

  return list.filter(s => !ONLY.length || ONLY.includes(s.id));
}

/* ============================ 执行 ============================ */

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qaxqjt-smoke-'));
const results = [];

function runSuite(s) {
  const jsonPath = path.join(tmpDir, s.id + '.json');
  // 旧套件不支持 --json（如 form-autofill），按退出码判定并保留输出尾部
  const useJson = s.json !== false;
  const args = [s.script, ...s.args];
  if (useJson) args.push('--json', jsonPath);
  if (VERBOSE) args.push('--verbose');

  const t0 = Date.now();
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30 * 60 * 1000
  });
  const ms = Date.now() - t0;

  let report = null;
  if (useJson && fs.existsSync(jsonPath)) {
    try { report = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch { report = null; }
  }

  const out = (r.stdout || '') + (r.stderr || '');
  const exitCode = r.status == null ? -1 : r.status;
  const tail = out.split('\n').filter(Boolean).slice(-12).join('\n');

  if (!useJson) {
    const ok = exitCode === 0;
    const passN = (out.match(/^PASS /gm) || []).length;
    const failN = (out.match(/^FAIL /gm) || []).length;
    return {
      id: s.id, title: s.title, note: s.note,
      state: ok ? 'PASS' : 'FAIL',
      reason: ok ? '' : '套件退出码 ' + exitCode,
      tail: ok ? '' : tail,
      durationMs: ms,
      summary: { total: passN + failN, pass: passN, fail: failN, skip: 0 },
      rows: []
    };
  }

  // 套件未产出 JSON 报告时，用退出码 + 输出尾部兜底成一条 FAIL，避免静默通过
  if (!report) {
    return {
      id: s.id, title: s.title, note: s.note,
      state: 'FAIL',
      reason: '套件未产出 JSON 报告（exit=' + exitCode + '）',
      tail,
      durationMs: ms,
      summary: { total: 0, pass: 0, fail: 1, skip: 0 },
      rows: []
    };
  }

  return {
    id: s.id, title: s.title, note: s.note,
    state: report.summary.fail > 0 || exitCode !== 0 ? 'FAIL' : 'PASS',
    reason: '',
    tail: '',
    durationMs: report.durationMs != null ? report.durationMs : ms,
    summary: report.summary,
    rows: report.rows || []
  };
}

/* ============================ 报告 ============================ */

function pad(s, n) {
  const w = [...String(s)].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0);
  return String(s) + ' '.repeat(Math.max(0, n - w));
}

function renderMarkdown(agg) {
  const L = [];
  L.push('# qaxqjt 全量冒烟报告');
  L.push('');
  L.push('| 项 | 值 |');
  L.push('|---|---|');
  L.push('| 环境 | `' + agg.env + '` |');
  L.push('| 生成时间 | ' + agg.generatedAt + ' |');
  L.push('| 总耗时 | ' + agg.durationMs + 'ms |');
  L.push('| 合计 | PASS ' + agg.summary.pass + ' / FAIL ' + agg.summary.fail + ' / SKIP ' + agg.summary.skip + ' / 共 ' + agg.summary.total + ' |');
  L.push('');
  L.push('## 子套件');
  L.push('');
  L.push('| 套件 | 覆盖对象 | 状态 | PASS | FAIL | SKIP | 耗时 |');
  L.push('|---|---|---|---|---|---|---|');
  for (const s of agg.suites) {
    L.push('| `' + s.id + '` | ' + s.title + ' | ' + s.state + ' | ' + s.summary.pass + ' | ' + s.summary.fail + ' | ' + s.summary.skip + ' | ' + s.durationMs + 'ms |');
  }
  L.push('');
  const failed = agg.suites.filter(s => s.state === 'FAIL');
  if (failed.length) {
    L.push('## 失败明细');
    L.push('');
    for (const s of failed) {
      L.push('### ' + s.id + ' — ' + s.title);
      L.push('');
      if (s.reason) {
        L.push('- ' + s.reason);
        if (s.tail) { L.push(''); L.push('```text'); L.push(s.tail); L.push('```'); }
        L.push('');
        continue;
      }
      for (const r of s.rows.filter(x => x.state === 'FAIL')) {
        L.push('- **[' + (r.section || '-') + ']** ' + r.name);
        L.push('  - ' + String(r.detail || '').replace(/\n/g, ' '));
      }
      L.push('');
    }
  }
  const skipped = agg.suites.filter(s => s.state === 'SKIP');
  if (skipped.length) {
    L.push('## 跳过');
    L.push('');
    for (const s of skipped) L.push('- `' + s.id + '` — ' + (s.reason || s.note || ''));
    L.push('');
  }
  return L.join('\n');
}

/* ============================ 主流程 ============================ */

const started = Date.now();
console.log('\n========================================================');
console.log('  qaxqjt 全量冒烟  env=' + ENV + (ONLY.length ? '  only=' + ONLY.join(',') : ''));
console.log('  API  ' + PRESET.api);
console.log('  WEB  ' + PRESET.web);
console.log('  下载 ' + PRESET.downloads);
if (SITE_DIR) console.log('  站点根 ' + SITE_DIR);
console.log('========================================================');

const all = suites();
for (const s of all) {
  if (!s.runnable) {
    results.push({
      id: s.id, title: s.title, note: s.note,
      state: 'SKIP', reason: s.skipReason || '当前环境不可运行', tail: '',
      durationMs: 0,
      summary: { total: 0, pass: 0, fail: 0, skip: 1 },
      rows: []
    });
    console.log('\n>>> [' + s.id + '] ' + s.title + '  —  SKIP：' + (s.skipReason || ''));
    continue;
  }
  console.log('\n>>> [' + s.id + '] ' + s.title + '  执行中…');
  const res = runSuite(s);
  results.push(res);
  console.log('    ' + res.state + '  PASS ' + res.summary.pass + ' / FAIL ' + res.summary.fail +
              ' / SKIP ' + res.summary.skip + ' / ' + res.durationMs + 'ms' + (res.reason ? '  ← ' + res.reason : ''));
}

const agg = {
  env: ENV,
  preset: PRESET,
  generatedAt: new Date().toISOString(),
  durationMs: Date.now() - started,
  summary: {
    total: results.reduce((a, s) => a + s.summary.total, 0),
    pass: results.reduce((a, s) => a + s.summary.pass, 0),
    fail: results.reduce((a, s) => a + s.summary.fail, 0),
    skip: results.reduce((a, s) => a + s.summary.skip, 0)
  },
  suites: results
};

console.log('\n==================== 汇总 ====================');
console.log(pad('套件', 16) + pad('状态', 8) + pad('PASS', 7) + pad('FAIL', 7) + pad('SKIP', 7) + '耗时');
for (const s of results) {
  console.log(pad(s.id, 16) + pad(s.state, 8) + pad(s.summary.pass, 7) + pad(s.summary.fail, 7) +
              pad(s.summary.skip, 7) + s.durationMs + 'ms');
}
console.log('----------------------------------------------');
console.log('合计  PASS ' + agg.summary.pass + ' / FAIL ' + agg.summary.fail + ' / SKIP ' + agg.summary.skip +
            ' / 共 ' + agg.summary.total + ' / ' + agg.durationMs + 'ms');

const failedSuites = results.filter(s => s.state === 'FAIL');
if (failedSuites.length) {
  console.log('\n失败明细：');
  for (const s of failedSuites) {
    console.log('\n  ▼ [' + s.id + '] ' + s.title);
    if (s.reason) {
      console.log('    ' + s.reason);
      if (s.tail) console.log('    ' + s.tail.split('\n').join('\n    '));
      continue;
    }
    for (const r of s.rows.filter(x => x.state === 'FAIL')) {
      console.log('    [' + (r.section || '-') + '] ' + r.name);
      console.log('        ' + String(r.detail || '').replace(/\n/g, ' '));
    }
  }
}

if (JSON_OUT) {
  fs.writeFileSync(JSON_OUT, JSON.stringify(agg, null, 2), 'utf8');
  console.log('\nJSON 报告已写入 ' + JSON_OUT);
}
if (MD_OUT) {
  fs.writeFileSync(MD_OUT, renderMarkdown(agg), 'utf8');
  console.log('Markdown 报告已写入 ' + MD_OUT);
}
console.log('');

try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }

process.exitCode = agg.summary.fail > 0 ? 1 : 0;
