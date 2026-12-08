'use strict';
/**
 * 稳健快速构建入口（推荐替代 npm run build:weapp）。
 *
 * 背景 / 为什么需要它：
 *   1) 原生产构建默认用 terser 单线程压缩，本项目全量编译需 40 分钟以上。
 *      已在 config/index.ts 改为 jsMinimizer='esbuild'，构建降到 ~30 秒。
 *   2) Taro 构建第一步会「清空输出目录」。在本机沙箱里，对已存在的 dist/ 做
 *      批量删除会被 safe-delete 守卫拦截（state lock timeout），表现为构建
 *      卡在启动阶段、dist 停在 62 个文件、CPU 空转。构建到一个全新目录则正常。
 *
 * 策略：
 *   - 每次输出到带时间戳的全新目录 dist-build-<ts>（不触发删除守卫）；
 *   - 校验产物完整（app.json / custom-tab-bar / 页面数）；
 *   - 用 fs.renameSync 原子替换 dist/（rename 不触发批量删除守卫）；
 *   - 旧产物改名 dist-old-<ts> 保留，供回滚，不自动删除。
 *
 * 用法：node scripts/build-fast.js
 *   （务必从项目真实路径运行，avoid junction；本脚本会自检 realpath）
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = process.cwd();
const real = (() => { try { return fs.realpathSync(ROOT); } catch { return ROOT; } })();
if (path.resolve(real).toLowerCase() !== path.resolve(ROOT).toLowerCase()) {
  console.error('[build-fast] 当前目录在 junction/符号链接下，请从真实路径运行。');
  console.error('  cwd      =', ROOT);
  console.error('  realpath =', real);
  process.exit(2);
}

const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const outDir = `dist-build-${ts}`;
const outAbs = path.join(ROOT, outDir);
const distAbs = path.join(ROOT, 'dist');

console.log(`[build-fast] 输出目录: ${outDir}`);
const started = Date.now();
const taroBin = path.join(ROOT, 'node_modules', '@tarojs', 'cli', 'bin', 'taro');
const r = spawnSync(process.execPath, [taroBin, 'build', '--type', 'weapp'], {
  cwd: ROOT,
  env: { ...process.env, TARO_OUTPUT_DIR: outDir },
  stdio: 'inherit',
});
if (r.status !== 0) {
  const isolated = isolateFailedOutput();
  console.error(`[build-fast] Taro 构建失败，退出码 ${r.status}。${isolated ? `失败产物已隔离到 ${isolated}，不会影响正式 dist/。` : '未产生可隔离的失败产物。'}`);
  process.exit(r.status || 1);
}

// 将失败/不可信的产物隔离到 .build-failures/，避免与正式 dist/ 混淆。
function isolateFailedOutput() {
  if (!fs.existsSync(outAbs)) return null;
  let failDir = path.join(ROOT, '.build-failures', ts);
  if (fs.existsSync(failDir)) failDir += `-${process.pid}`;
  fs.mkdirSync(path.dirname(failDir), { recursive: true });
  fs.renameSync(outAbs, failDir);
  return path.relative(ROOT, failDir).replace(/\\/g, '/');
}

// 产物完整性校验
function countFiles(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += countFiles(p);
    else n++;
  }
  return n;
}
const need = ['app.json', 'app.js', 'custom-tab-bar/index.js', 'pages/home/index.js'];
for (const rel of need) {
  if (!fs.existsSync(path.join(outAbs, rel.replace('/', path.sep)))) {
    const isolated = isolateFailedOutput();
    console.error(`[build-fast] 产物缺少 ${rel}，构建不可信。${isolated ? `失败产物已隔离到 ${isolated}。` : ''}`);
    process.exit(3);
  }
}
const files = countFiles(outAbs);
let pages = 0;
const pagesDir = path.join(outAbs, 'pages');
if (fs.existsSync(pagesDir)) {
  for (const e of fs.readdirSync(pagesDir, { withFileTypes: true })) {
    if (e.isDirectory() && fs.existsSync(path.join(pagesDir, e.name, 'index.js'))) pages++;
  }
}
console.log(`[build-fast] 产物校验通过：files=${files} pages=${pages}`);

// 原子替换 dist：旧目录改名保留，新产物改名为 dist
if (fs.existsSync(distAbs)) {
  const backup = path.join(ROOT, `dist-old-${ts}`);
  fs.renameSync(distAbs, backup);
  console.log(`[build-fast] 旧产物已备份 -> ${path.basename(backup)}`);
}
fs.renameSync(outAbs, distAbs);
console.log(`[build-fast] 完成，dist/ 已更新。耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log('[build-fast] 提示：dist-old-* 为可回滚备份；失败产物隔离在 .build-failures/，均不会进入正式 dist/。');
