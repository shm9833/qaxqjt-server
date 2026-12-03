'use strict';
// Enable the repository's versioned git hooks (no external dependencies).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const r = spawnSync('git', ['-C', ROOT, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
if (r.status !== 0) {
  console.log('[hooks] not a git repository, skip');
  process.exit(0);
}
const TOP = r.stdout.trim();
const cfg = spawnSync('git', ['-C', TOP, 'config', 'core.hooksPath', '.githooks'], { encoding: 'utf8' });
if (cfg.status !== 0) {
  console.error('[hooks] failed to set core.hooksPath');
  process.exit(1);
}
try {
  fs.chmodSync(path.join(TOP, '.githooks', 'pre-commit'), 0o755);
} catch (e) {}
console.log('[hooks] core.hooksPath=.githooks (pre-commit prettier enabled)');
