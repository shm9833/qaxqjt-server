#!/usr/bin/env node
/**
 * _tests/smoke-desktop/run.js —— 桌面端运行时下载链路冒烟（生产/本地可跑，只读）
 *
 * 覆盖 desktop/driver/runtime.js 依赖的三条链路：
 *   1. 清单拉取   fetchManifest() → ${MANIFEST_URL_BASE}/qaxqjt-desktop-manifest-<ver>.json
 *   2. 哈希校验   verifyHashes() → manifest.files{} 必须覆盖 checkRuntimeSync() 的 critical 列表
 *   3. 自愈下载   download() → ${RUNTIME_URL_BASE}/qaxqjt-desktop-runtime-<ver>.zip
 *
 * 另测 zipUrl 跳转链：清单里的 zipUrl 指向官网域 /downloads/*（Edge Function 302 → api 域），
 * runtime.js 的 download() 最多跟随 2 次重定向，因此这里断言「恰好 1 次跳转即可落到底」。
 *
 * 用法：
 *   node _tests/smoke-desktop/run.js
 *   node _tests/smoke-desktop/run.js --versions 1.0.0,1.1.11
 *   node _tests/smoke-desktop/run.js --verify-hash          # 额外下载运行时包校验 sha256（慢，约 50MB/版本）
 *   node _tests/smoke-desktop/run.js --json report.json
 *
 * 退出码：0 全通过；1 存在 FAIL；2 参数错误。
 */
'use strict';

const fs = require('fs');
const crypto = require('crypto');

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const has = name => argv.includes('--' + name);

// 与 desktop/driver/runtime.js 的 MANIFEST_URL_BASE / RUNTIME_URL_BASE 保持一致
const DOWNLOADS_BASE = arg('downloads', process.env.SMOKE_DESKTOP_DOWNLOADS || 'https://api.qaxqjt.cn/downloads').replace(/\/+$/, '');
const SITE_BASE = arg('site', process.env.SMOKE_DESKTOP_SITE || 'https://www.qaxqjt.cn').replace(/\/+$/, '');
const VERSIONS = arg('versions', '1.0.0,1.1.0,1.1.2,1.1.11').split(',').map(s => s.trim()).filter(Boolean);
const VERIFY_HASH = has('verify-hash');
const JSON_OUT = arg('json', '');
const TIMEOUT = Number(arg('timeout', VERIFY_HASH ? '600000' : '30000'));

if (has('help') || has('h')) {
  console.log('用法: node _tests/smoke-desktop/run.js [--downloads URL] [--site URL] [--versions a,b,c] [--verify-hash] [--json FILE]');
  process.exit(0);
}

// desktop/driver/runtime.js → checkRuntimeSync() 的 critical 列表（verifyHashes 依赖 manifest 覆盖它们）
const CRITICAL_FILES = [
  'node.exe',
  'server/src/server.js',
  'server/node_modules/.prisma/client/query_engine-windows.dll.node',
  'license/public-key.js'
];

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
async function probeAbs(url, { method = 'GET' } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    const t0 = Date.now();
    try {
      const res = await fetch(url, { method, redirect: 'manual', signal: ctrl.signal });
      const text = method === 'HEAD' ? '' : await res.text();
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

const manifestUrl = v => DOWNLOADS_BASE + '/qaxqjt-desktop-manifest-' + v + '.json';
const runtimeUrl = v => DOWNLOADS_BASE + '/qaxqjt-desktop-runtime-' + v + '.zip';

/* ============================ 1. 清单可达 ============================ */

async function sectionManifestReach() {
  const S = '清单可达';
  for (const v of VERSIONS) {
    await caseOf(S, 'GET ' + manifestUrl(v), async () => {
      const r = await probeAbs(manifestUrl(v));
      const issues = [];
      if (r.status !== 200) issues.push('HTTP ' + r.status);
      if (!r.json) issues.push('body 非 JSON');
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + ' ' + r.text.length + 'B' + (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms, version: v, manifest: r.json }
      };
    });
  }
  await caseOf(S, 'GET 未发布版本清单 [9.9.9]', async () => {
    const r = await probeAbs(manifestUrl('9.9.9'));
    const issues = [];
    if (r.status !== 404) issues.push('HTTP ' + r.status + '（期望 404）');
    if (r.status >= 500) issues.push('不得 5xx');
    return {
      state: issues.length ? 'FAIL' : 'PASS',
      detail: 'HTTP ' + r.status + (issues.length ? ' | ' + issues.join('; ') : '') + '（fetchManifest 会 resolve(null) 并降级，不应崩溃）',
      extra: { ms: r.ms }
    };
  });
}

/* ============================ 2. 清单字段 ============================ */

async function sectionManifestFields() {
  const S = '清单字段';
  for (const v of VERSIONS) {
    const row = rows.find(x => x.section === '清单可达' && x.version === v && x.manifest);
    if (!row) { record(S, '清单 ' + v + ' 字段', 'SKIP', '清单未取到'); continue; }
    const m = row.manifest;

    await caseOf(S, '清单 ' + v + ' 必填字段', async () => {
      const issues = [];
      if (!m.version) issues.push('缺 version');
      else if (m.version !== v) issues.push('version=' + m.version + ' 与文件名 ' + v + ' 不一致');
      if (!m.zipUrl) issues.push('缺 zipUrl');
      else if (!/^https:\/\//.test(m.zipUrl)) issues.push('zipUrl 非 https: ' + m.zipUrl);
      if (!m.zipSha256) issues.push('缺 zipSha256');
      else if (!/^[0-9a-f]{64}$/i.test(m.zipSha256)) issues.push('zipSha256 格式非法');
      if (!m.files || typeof m.files !== 'object') issues.push('缺 files 对象');
      else if (Object.keys(m.files).length === 0) issues.push('files 为空');
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'version=' + (m.version || '<none>') + ' files=' + (m.files ? Object.keys(m.files).length : 0) +
                (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: 0 }
      };
    });

    await caseOf(S, '清单 ' + v + ' 覆盖 critical 文件', async () => {
      const issues = [];
      const files = m.files || {};
      for (const rel of CRITICAL_FILES) {
        if (!(rel in files)) issues.push('files 缺 ' + rel);
        else if (!/^[0-9a-f]{64}$/i.test(files[rel])) issues.push('files[' + rel + '] 哈希格式非法');
      }
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'critical ' + CRITICAL_FILES.length + ' 项' + (issues.length ? ' | ' + issues.join('; ') : '，全部覆盖'),
        extra: { ms: 0 }
      };
    });
  }
}

/* ============================ 3. 自愈下载路径 ============================ */

async function sectionRuntimeDownload() {
  const S = '自愈下载';
  for (const v of VERSIONS) {
    await caseOf(S, 'HEAD ' + runtimeUrl(v), async () => {
      const r = await probeAbs(runtimeUrl(v), { method: 'HEAD' });
      const issues = [];
      if (r.status !== 200) issues.push('HTTP ' + r.status);
      const len = Number(r.headers['content-length'] || 0);
      if (!(len > 0)) issues.push('content-length=' + (r.headers['content-length'] || '<empty>'));
      const cd = r.headers['content-disposition'] || '';
      if (!cd.includes('qaxqjt-desktop-runtime-' + v + '.zip')) issues.push('content-disposition=' + (cd || '<empty>'));
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + ' len=' + len + ' (' + (len / 1048576).toFixed(1) + 'MB)' +
                (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms, version: v, size: len }
      };
    });
  }
}

/* ============================ 4. zipUrl 跳转链 ============================ */

async function sectionZipUrlChain() {
  const S = 'zipUrl 跳转链';
  for (const v of VERSIONS) {
    const row = rows.find(x => x.section === '清单可达' && x.version === v && x.manifest);
    if (!row || !row.manifest || !row.manifest.zipUrl) { record(S, 'zipUrl ' + v, 'SKIP', '清单未取到 zipUrl'); continue; }
    const zipUrl = row.manifest.zipUrl;

    await caseOf(S, 'zipUrl ' + v + ' [第 1 跳]', async () => {
      const r = await probeAbs(zipUrl, { method: 'HEAD' });
      const issues = [];
      if (r.status !== 302) issues.push('HTTP ' + r.status + '（期望 302）');
      const loc = r.headers['location'] || '';
      if (!loc) issues.push('缺 Location');
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + ' → ' + (loc || '<empty>') + (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms, location: loc, hops: r.status === 302 ? 1 : 0 }
      };
    });

    const hop = rows[rows.length - 1];
    if (!hop || !hop.location) continue;

    await caseOf(S, 'zipUrl ' + v + ' [第 2 跳·落底]', async () => {
      const r = await probeAbs(hop.location, { method: 'HEAD' });
      const issues = [];
      if (r.status !== 200) issues.push('HTTP ' + r.status + '（期望 200，download() 最多跟随 2 次跳转）');
      const len = Number(r.headers['content-length'] || 0);
      if (!(len > 0)) issues.push('content-length=' + (r.headers['content-length'] || '<empty>'));
      const cd = r.headers['content-disposition'] || '';
      if (!cd.includes('qaxqjt-desktop-runtime-' + v + '.zip')) issues.push('content-disposition=' + (cd || '<empty>'));
      return {
        state: issues.length ? 'FAIL' : 'PASS',
        detail: 'HTTP ' + r.status + ' len=' + len + ' (' + (len / 1048576).toFixed(1) + 'MB)' +
                (issues.length ? ' | ' + issues.join('; ') : ''),
        extra: { ms: r.ms, hops: 2 }
      };
    });
  }
}

/* ============================ 5. sha256 校验（可选）=========================== */

async function sectionHash() {
  const S = 'sha256 校验';
  if (!VERIFY_HASH) {
    record(S, '运行时包 sha256', 'SKIP', '未加 --verify-hash（每个版本约 50MB，默认跳过）');
    return;
  }
  for (const v of VERSIONS) {
    const row = rows.find(x => x.section === '清单可达' && x.version === v && x.manifest);
    if (!row || !row.manifest) { record(S, 'sha256 ' + v, 'SKIP', '清单未取到'); continue; }
    const expect = row.manifest.zipSha256;
    await caseOf(S, 'sha256 ' + v, async () => {
      const res = await fetch(runtimeUrl(v));
      if (!res.ok) return { state: 'FAIL', detail: 'HTTP ' + res.status };
      const hash = crypto.createHash('sha256');
      let bytes = 0;
      for await (const chunk of res.body) { hash.update(chunk); bytes += chunk.length; }
      const got = hash.digest('hex');
      const ok = got.toLowerCase() === String(expect).toLowerCase();
      return {
        state: ok ? 'PASS' : 'FAIL',
        detail: (bytes / 1048576).toFixed(1) + 'MB sha256=' + got.slice(0, 16) + '…' +
                (ok ? ' 与清单一致' : ' 与清单不一致（期望 ' + String(expect).slice(0, 16) + '…）'),
        extra: { bytes, sha256: got }
      };
    });
  }
}

/* ============================ 执行 ============================ */

(async () => {
  const started = Date.now();
  console.log('\n=== qaxqjt 桌面端运行时下载链路冒烟 ===');
  console.log('下载基址: ' + DOWNLOADS_BASE);
  console.log('官网基址: ' + SITE_BASE);
  console.log('版本    : ' + VERSIONS.join(', ') + (VERIFY_HASH ? '  [--verify-hash 开启]' : ''));

  await sectionManifestReach();
  await sectionManifestFields();
  await sectionRuntimeDownload();
  await sectionZipUrlChain();
  await sectionHash();

  const sections = [...new Set(rows.map(r => r.section))];
  for (const sec of sections) {
    const list = rows.filter(r => r.section === sec);
    const f = list.filter(r => r.state === 'FAIL').length;
    console.log('\n-- ' + sec + ' (' + list.length + (f ? '，失败 ' + f : '') + ') --');
    const w = Math.min(62, Math.max(...list.map(r => [...r.name].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), r.name.length))));
    for (const r of list) console.log('  ' + pad(r.name, w + 2) + pad(r.state, 7) + r.detail);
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
      suite: 'desktop-smoke',
      downloadsBase: DOWNLOADS_BASE,
      siteBase: SITE_BASE,
      versions: VERSIONS,
      verifyHash: VERIFY_HASH,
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
