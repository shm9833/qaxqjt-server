'use strict';

/**
 * scripts/preview-weapp.js
 * 生成小程序预览二维码（真机体验用，不占用上传次数，不发布）
 *
 * 前置：已执行 npm run build:weapp，dist/ 为最新产物
 * 用法（Node 22+ 需先关闭内置 webstorage）：
 *   set NODE_OPTIONS=--no-experimental-webstorage
 *   set WX_PRIVATE_KEY=D:\keys\private.wxfab6c9d9b9839f9e.key
 *   node scripts/preview-weapp.js
 *
 * 可选环境变量：
 *   WX_PRIVATE_KEY  私钥路径，默认 D:\keys\private.<appid>.key
 *   WX_VERSION      版本号，默认取 package.json version
 *   WX_DESC         描述，默认「预览 yyyy-MM-dd HH:mm」
 *   WX_QR_OUT       二维码输出路径，默认项目根 预览二维码-<version>-<时间>.jpg
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'project.config.json'), 'utf8'));

function fail(msg) {
  console.error('[preview-weapp] ' + msg);
  process.exit(1);
}

const appid = conf.appid;
if (!appid || !/^wx[0-9a-zA-Z]{16}$/.test(appid)) fail('project.config.json appid 无效：' + appid);

const keyPath = process.env.WX_PRIVATE_KEY || path.join('D:\\keys', 'private.' + appid + '.key');
if (!fs.existsSync(keyPath)) fail('私钥不存在：' + keyPath);
if (!fs.existsSync(path.join(DIST, 'app.json'))) fail('dist/app.json 不存在，请先 npm run build:weapp');

const pad = n => String(n).padStart(2, '0');
const now = new Date();
const stamp =
  now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' +
  pad(now.getHours()) + pad(now.getMinutes());
const version = process.env.WX_VERSION || pkg.version;
const desc = process.env.WX_DESC || ('预览 ' + now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()));
const out = process.env.WX_QR_OUT || path.join(ROOT, '预览二维码-' + version + '-' + stamp + '.jpg');

(async () => {
  const ci = require('miniprogram-ci');
  const project = new ci.Project({
    appid,
    type: 'miniProgram',
    projectPath: ROOT,
    miniprogramRoot: 'dist/',
    privateKeyPath: keyPath,
    ignores: ['node_modules/**/*', 'src/**/*', '.pai/**/*', '.swc/**/*']
  });

  console.log('=== 生成小程序预览二维码 ===');
  console.log('appid   : ' + appid);
  console.log('version : ' + version);
  console.log('output  : ' + out);

  await ci.preview({
    project,
    desc,
    version,
    qrcodeFormat: 'image',
    qrcodeOutputDest: out,
    setting: { es6: false, minify: false },
    onProgressUpdate: t => { if (t && t._msg) console.log('  ' + t._msg); }
  });

  if (!fs.existsSync(out)) fail('二维码未生成：' + out);
  console.log('\n预览二维码已生成：' + out);
})().catch(err => {
  console.error('[preview-weapp] 失败：', err);
  process.exitCode = 1;
});
