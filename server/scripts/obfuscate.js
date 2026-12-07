'use strict';
/**
 * 服务端核心逻辑混淆（可逆、可回滚）
 *
 * 定位：降低源码被逆向后的可读性，属于「提高攻击成本」而非「绝对防护」。
 * 因此只混淆风控/安全/抽奖核心，不混淆路由注册与配置（便于排障）。
 *
 * 分档策略（工程要点）：
 *   heavy   —— 低频逻辑（建档、冲突判定、二次验证、资金计算），开启控制流平坦化与死代码注入，
 *              这几种只在签约/结算时执行，CPU 开销可忽略。
 *   light   —— 中频热路径（限流计数、签名校验），保留字符串数组化，能挡住直接读源码取阈值。
 *   minimal —— 每请求必执行且规则密集的代码（入侵规则匹配与中间件）。这两处单请求会做
 *              数百次字符串/正则访问，实测 stringArray+base64 会让 QPS 掉约 20%。
 *              而它们的防护价值本来就不依赖代码保密——判定阈值存在 risk_configs 表里，
 *              逆向代码也读不到；规则被看见不等于能被绕过。故此处只做标识符重命名，
 *              用最小代价换取吞吐。这是有意识的取舍，不是遗漏。
 *
 * 用法：
 *   node scripts/obfuscate.js                    # 预演：只统计与体积对比，不写文件
 *   node scripts/obfuscate.js --apply             # 混淆到 dist-obf/（不覆盖源码）
 *   node scripts/obfuscate.js --apply --inplace   # 直接替换 src/（自动备份 .bak-obf）
 *   node scripts/obfuscate.js --restore           # 从 .bak-obf 回滚（配合 --inplace 使用）
 *
 * 前置：npm i -D javascript-obfuscator
 */
const fs = require('fs');
const path = require('path');

const ROOT = process.env.QAXQJT_ROOT || path.resolve(__dirname, '..');
const APPLY = process.argv.includes('--apply');
const INPLACE = process.argv.includes('--inplace');
const RESTORE = process.argv.includes('--restore');

/** 每请求执行的代码：只做轻量混淆，保住吞吐 */
const MINIMAL = ['src/security/rules.js', 'src/security/intrusion.js'];

/** 中频热路径：保留字符串数组化 */
const LIGHT = ['src/security/ratelimit.js', 'src/security/signature.js'];

/** 低频但敏感：可承担较重混淆 */
const HEAVY = [
  'src/security/stepup.js',
  'src/security/sink.js',
  'src/services/risk/pure.js',
  'src/services/risk/fingerprint.js',
  'src/services/risk/conflict.js',
  'src/services/risk/village.js',
  'src/services/risk/geo.js',
  'src/services/lottery/money.js',
  'src/services/lottery/eligibility.js'
];

const BASE = {
  compact: true,
  identifierNamesGenerator: 'hexadecimal',
  numbersToExpressions: true,
  renameGlobals: false, // 关键：不能改全局，避免破坏 require 解析
  selfDefending: false, // 服务端自防御会导致格式化即失效，跳过
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 8,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayThreshold: 0.75,
  transformObjectKeys: true,
  unicodeEscapeSequence: false,
  sourceMap: false, // 绝不产出 sourcemap
  target: 'node'
};

const PROFILES = {
  minimal: {
    ...BASE,
    stringArray: false,
    splitStrings: false,
    transformObjectKeys: false,
    numbersToExpressions: false,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    debugProtection: false
  },
  light: { ...BASE, controlFlowFlattening: false, deadCodeInjection: false, debugProtection: false },
  heavy: {
    ...BASE,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.6,
    deadCodeInjection: true,
    deadCodeInjectionThreshold: 0.3,
    debugProtection: false, // 服务端开启会导致调试器断点异常，关闭
    stringArrayCallsTransform: true
  }
};

const TARGETS = [
  ...MINIMAL.map(file => ({ file, profile: 'minimal' })),
  ...LIGHT.map(file => ({ file, profile: 'light' })),
  ...HEAVY.map(file => ({ file, profile: 'heavy' }))
];

/* ---------------- 回滚 ---------------- */
if (RESTORE) {
  let n = 0;
  for (const { file } of TARGETS) {
    const p = path.join(ROOT, file);
    const bak = p + '.bak-obf';
    if (fs.existsSync(bak)) {
      fs.copyFileSync(bak, p);
      console.log('RESTORED '.padEnd(16) + file);
      n++;
    }
  }
  console.log('\n[obfuscate] 已从 .bak-obf 回滚 ' + n + ' 个文件');
  process.exit(0);
}

let Obfuscator;
try {
  Obfuscator = require('javascript-obfuscator');
} catch (e) {
  console.error('[obfuscate] 缺少依赖：请先执行  npm i -D javascript-obfuscator');
  process.exit(2);
}

const results = [];
let srcBytes = 0;
let outBytes = 0;

for (const { file: rel, profile } of TARGETS) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) {
    results.push({ file: rel, profile, status: 'MISSING' });
    continue;
  }
  const code = fs.readFileSync(p, 'utf8');
  srcBytes += Buffer.byteLength(code);

  const t0 = Date.now();
  let out;
  try {
    out = Obfuscator.obfuscate(code, { ...PROFILES[profile] }).getObfuscatedCode();
  } catch (e) {
    results.push({ file: rel, profile, status: 'FAIL', error: e.message });
    continue;
  }
  const ms = Date.now() - t0;
  outBytes += Buffer.byteLength(out);

  // 语法自检：混淆后必须仍能被 Node 解析，否则拒绝写入
  try {
    new Function(out); // eslint-disable-line no-new-func
  } catch (e) {
    results.push({ file: rel, profile, status: 'SYNTAX_BROKEN', error: e.message });
    continue;
  }

  if (APPLY) {
    if (INPLACE) {
      const bak = p + '.bak-obf';
      if (!fs.existsSync(bak)) fs.copyFileSync(p, bak);
      fs.writeFileSync(p, out, 'utf8');
    } else {
      const dest = path.join(ROOT, 'dist-obf', rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, out, 'utf8');
    }
  }
  results.push({ file: rel, profile, status: APPLY ? (INPLACE ? 'APPLIED_INPLACE' : 'WRITTEN') : 'READY', ms });
}

for (const r of results) {
  console.log([r.status.padEnd(16), r.profile.padEnd(6), r.file, r.ms ? r.ms + 'ms' : '', r.error || ''].join(' '));
}
const ratio = srcBytes ? outBytes / srcBytes : 0;
console.log(
  '\nSUMMARY files=' +
    results.length +
    ' srcKB=' +
    (srcBytes / 1024).toFixed(1) +
    ' outKB=' +
    (outBytes / 1024).toFixed(1) +
    ' ratio=' +
    ratio.toFixed(2) +
    ' apply=' +
    APPLY +
    ' inplace=' +
    INPLACE
);

const bad = results.filter(r => ['FAIL', 'SYNTAX_BROKEN', 'MISSING'].includes(r.status));
if (bad.length) process.exit(1);
