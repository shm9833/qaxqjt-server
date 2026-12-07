'use strict';
/**
 * 构建前置守卫：检测当前工作目录是否位于 junction / 符号链接之下。
 *
 * 背景：C:\qaxqjt 是指向 D:\...\qaxqjt 的目录联结。Taro/webpack 用 cwd 的
 * C: 形式路径生成 loader include，而模块解析走 realpath 落到 D: 路径，
 * 两者不一致会让所有 .tsx loader 规则失效，构建以
 * ModuleParseError / "no loaders are configured" 收场。
 *
 * 所以这里在构建前先做一次判定：路径不一致就直接失败并给出正确命令，
 * 而不是让开发者对着 loader 报错猜半天，也避免产出缺组件的坏包。
 */
const fs = require('fs');
const path = require('path');

const cwd = process.cwd();
let real = cwd;
try {
  real = fs.realpathSync(cwd);
} catch (e) {
  /* 取不到 realpath 就放行，让 Taro 自己报错 */
  process.exit(0);
}

const norm = (s) => path.resolve(s).replace(/[\\/]+$/, '').toLowerCase();

if (norm(real) !== norm(cwd)) {
  console.error('');
  console.error('[build] 当前目录处在 junction / 符号链接之下，构建会失败：');
  console.error('        cwd      = ' + cwd);
  console.error('        realpath = ' + real);
  console.error('');
  console.error('  原因：Taro/webpack 以 cwd(C:) 生成 loader include，模块解析却走 realpath(D:)，');
  console.error('        两者不相等 → 所有 .tsx 规则不生效 → ModuleParseError。');
  console.error('');
  console.error('  请改用真实路径构建：');
  console.error('        npm run build:weapp:real');
  console.error('  等价于：');
  console.error('        powershell -NoProfile -ExecutionPolicy Bypass -File scripts\\build-realpath.ps1');
  console.error('');
  process.exit(1);
}
