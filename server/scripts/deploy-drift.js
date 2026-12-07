'use strict';

/**
 * scripts/deploy-drift.js —— 发布漂移检测
 *
 * 背景：2026-12 审计发现生产服务器 C:\qaxqjt-server 与仓库 server/src 存在
 * 89 个文件内容不一致、24 个生产独有文件（抽奖/风控/安全模块）从未入库，
 * 属于「生产直改、仓库失守」的治理缺陷，本次已回灌入仓。
 * 为避免复发，部署前后各跑一次本脚本：
 *
 *   1) 部署前：生成仓库基线清单
 *        node scripts/deploy-drift.js manifest --out deploy-baseline.json
 *   2) 服务器上：生成运行时清单（同一脚本，需把脚本随包部署）
 *        node scripts/deploy-drift.js manifest --out deploy-runtime.json
 *   3) 比对
 *        node scripts/deploy-drift.js compare deploy-baseline.json deploy-runtime.json
 *
 * 退出码：0=一致；1=存在漂移；2=参数/文件异常
 * 比对口径：内容按 LF 归一化后取 sha256，规避 Windows CRLF 假差异。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const SCAN_DIRS = ['src'];
const EXTRA_FILES = ['prisma/schema.prisma'];
const IGNORE = /\.(bak|bak-[\w-]+|map)$|\.bak-obf$|\.test\.js$/i;

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, acc);
    } else if (entry.name.endsWith('.js') && !IGNORE.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

function hashFile(file) {
  const normalized = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function buildManifest() {
  const files = [];
  for (const dir of SCAN_DIRS) {
    const abs = path.join(ROOT, dir);
    if (fs.existsSync(abs)) files.push(...walk(abs));
  }
  for (const rel of EXTRA_FILES) {
    const abs = path.join(ROOT, rel);
    if (fs.existsSync(abs)) files.push(abs);
  }
  const manifest = {};
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    manifest[rel] = hashFile(f);
  }
  return manifest;
}

function compare(baseFile, runFile) {
  const base = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
  const run = JSON.parse(fs.readFileSync(runFile, 'utf8'));
  const missing = []; // 仓库有、运行时无
  const extra = []; // 运行时多出（未入库）
  const differ = []; // 内容不一致

  for (const [rel, h] of Object.entries(base)) {
    if (!(rel in run)) missing.push(rel);
    else if (run[rel] !== h) differ.push(rel);
  }
  for (const rel of Object.keys(run)) {
    if (!(rel in base)) extra.push(rel);
  }

  console.log(`基线文件 ${Object.keys(base).length} 个 / 运行时 ${Object.keys(run).length} 个`);
  console.log(`\n[缺失] ${missing.length} 个（仓库有、运行时无）`);
  missing.forEach(f => console.log('  - ' + f));
  console.log(`\n[漂移] ${differ.length} 个（内容不一致）`);
  differ.forEach(f => console.log('  ! ' + f));
  console.log(`\n[未入库] ${extra.length} 个（运行时多出，存在生产直改风险）`);
  extra.forEach(f => console.log('  + ' + f));

  const drift = missing.length + differ.length + extra.length;
  if (drift) {
    console.log(`\n结论：检测到 ${drift} 处漂移，请先回灌仓库再发布。`);
    return 1;
  }
  console.log('\n结论：仓库与运行时完全一致。');
  return 0;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'manifest') {
    const outIdx = rest.indexOf('--out');
    const out = outIdx >= 0 ? rest[outIdx + 1] : 'deploy-manifest.json';
    const manifest = buildManifest();
    fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`已生成 ${out}，共 ${Object.keys(manifest).length} 个文件`);
    return 0;
  }
  if (cmd === 'compare') {
    if (rest.length < 2) {
      console.error('用法: node scripts/deploy-drift.js compare <基线清单> <运行时清单>');
      return 2;
    }
    return compare(rest[0], rest[1]);
  }
  console.error('用法: node scripts/deploy-drift.js manifest [--out 文件] | compare <基线> <运行时>');
  return 2;
}

process.exit(main());
