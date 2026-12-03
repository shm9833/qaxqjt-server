#!/usr/bin/env node
'use strict';
// Format only staged files under server/ with the project Prettier config, then re-stage.
// Scope is intentionally limited to server/** (JS/JSON/MD) to avoid large frontend rewrites.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function git(args, opts) {
  return spawnSync('git', args, Object.assign({ encoding: 'utf8' }, opts || {}));
}

const top = git(['rev-parse', '--show-toplevel']);
if (top.status !== 0) {
  console.error('[prettier-hook] not a git repository, skip');
  process.exit(0);
}
const ROOT = top.stdout.trim();
const PRETTIER = path.join(ROOT, 'server', 'node_modules', 'prettier', 'bin', 'prettier.cjs');
const CONFIG = path.join(ROOT, 'server', '.prettierrc.json');
const IGNORE = path.join(ROOT, 'server', '.prettierignore');

if (!fs.existsSync(PRETTIER)) {
  console.warn('[prettier-hook] prettier not installed under server/node_modules, skip (run npm install in server)');
  process.exit(0);
}

function isTarget(p) {
  if (!p.startsWith('server/')) return false;
  if (!/\.(js|json|md)$/i.test(p)) return false;
  if (/(^|\/)(node_modules|generated|logs|coverage|uploads)(\/|$)/.test(p)) return false;
  if (/\.bak-|\.min\./.test(p)) return false;
  return true;
}

const diff = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']);
if (diff.status !== 0) {
  console.error('[prettier-hook] git diff failed, skip');
  process.exit(0);
}
const files = diff.stdout
  .split('\0')
  .filter(Boolean)
  .filter(isTarget);

if (!files.length) {
  process.exit(0);
}

const args = ['--write'];
if (fs.existsSync(CONFIG)) args.push('--config', CONFIG);
if (fs.existsSync(IGNORE)) args.push('--ignore-path', IGNORE);

const BATCH = 25;
for (let i = 0; i < files.length; i += BATCH) {
  const batch = files.slice(i, i + BATCH);
  const r = spawnSync(process.execPath, [PRETTIER, ...args, ...batch], { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error('[prettier-hook] prettier failed, commit aborted');
    process.exit(1);
  }
  const add = git(['add', '--', ...batch], { cwd: ROOT });
  if (add.status !== 0) {
    console.error('[prettier-hook] git add failed, commit aborted');
    process.exit(1);
  }
}

console.log('[prettier-hook] formatted and staged ' + files.length + ' file(s)');
