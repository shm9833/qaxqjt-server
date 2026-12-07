'use strict';

/**
 * scripts/upload-weapp.js
 * 用 miniprogram-ci 上传小程序体验版（无需打开微信开发者工具，但仍需 AppID + 上传私钥）
 *
 * 前置条件：
 *   1. project.config.json 的 appid 已替换为真实小程序 AppID（wx 开头 18 位）
 *   2. 已执行 npm run build:weapp，dist/ 为小程序产物（H5 会覆盖同名目录）
 *   3. 已从公众平台「开发管理 → 开发设置 → 小程序代码上传」下载私钥文件
 *
 * 用法（Node 22+ 必须先关闭内置 webstorage，否则 miniprogram-ci 报 r.getItem is not a function）：
 *   set NODE_OPTIONS=--no-experimental-webstorage
 *   set WX_PRIVATE_KEY=D:\keys\private.wx1234567890.key
 *   npm run upload:weapp
 *
 * 可选环境变量：
 *   WX_PRIVATE_KEY  私钥文件路径（必填）
 *   WX_VERSION      版本号，默认取 package.json 的 version
 *   WX_DESC         版本描述，默认「真机验收 yyyy-MM-dd HH:mm」
 *   WX_ROBOT        机器人编号 1-30，默认 1
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function fail(msg) {
  console.error('\n[upload-weapp] ' + msg);
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const projectConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'project.config.json'), 'utf8'));

const appid = projectConfig.appid;
if (!appid || appid === 'touristappid') {
  fail('project.config.json 的 appid 仍是 touristappid，请先替换为真实小程序 AppID（wx 开头 18 位）。');
}
if (!/^wx[0-9a-zA-Z]{16}$/.test(appid)) {
  fail('appid 格式不正确：「' + appid + '」，应为 wx 开头 18 位。');
}

const privateKeyPath = process.env.WX_PRIVATE_KEY;
if (!privateKeyPath) {
  fail('缺少 WX_PRIVATE_KEY 环境变量（公众平台下载的上传私钥文件路径）。');
}
if (!fs.existsSync(privateKeyPath)) {
  fail('私钥文件不存在：' + privateKeyPath);
}

if (!fs.existsSync(path.join(DIST, 'app.json'))) {
  fail('dist/app.json 不存在，请先执行 npm run build:weapp（注意 H5 构建会覆盖 dist/）。');
}
if (!fs.existsSync(path.join(DIST, 'custom-tab-bar'))) {
  fail('dist/custom-tab-bar 缺失，产物不是当前小程序版本，请重新执行 npm run build:weapp。');
}

const pad = n => String(n).padStart(2, '0');
const now = new Date();
const stamp =
  now.getFullYear() +
  '-' +
  pad(now.getMonth() + 1) +
  '-' +
  pad(now.getDate()) +
  ' ' +
  pad(now.getHours()) +
  ':' +
  pad(now.getMinutes());

const version = process.env.WX_VERSION || pkg.version;
const desc = process.env.WX_DESC || '真机验收 ' + stamp;
const robot = Number(process.env.WX_ROBOT) || 1;

(async () => {
  const ci = require('miniprogram-ci');
  const project = new ci.Project({
    appid,
    type: 'miniProgram',
    projectPath: ROOT,
    miniprogramRoot: 'dist/',
    privateKeyPath,
    ignores: ['node_modules/**/*', 'src/**/*', '.pai/**/*', '.swc/**/*']
  });

  console.log('=== 小程序体验版上传 ===');
  console.log('appid   : ' + appid);
  console.log('version : ' + version);
  console.log('desc    : ' + desc);
  console.log('robot   : ' + robot);

  const result = await ci.upload({
    project,
    version,
    desc,
    robot,
    onProgressUpdate: task => {
      if (task && task._msg) console.log('  ' + task._msg);
    }
  });

  console.log('\nUPLOAD_OK');
  console.log('上传成功：');
  console.log(JSON.stringify(result, null, 2));
  console.log('\n下一步：公众平台 → 管理 → 版本管理 → 将开发版设为体验版 → 添加体验成员。');
  if (process.env.WX_RESULT_FILE) {
    try {
      require('fs').writeFileSync(process.env.WX_RESULT_FILE,
        JSON.stringify({ ok: true, version, desc, robot, result }, null, 2));
    } catch (e) { /* 结果文件写入失败不影响上传结果 */ }
  }
  // miniprogram-ci leaves keep-alive handles open: the event loop never
  // drains, so any parent process would wait forever. Exit explicitly.
  process.exit(0);
})().catch(err => {
  console.error('\n上传失败：', err);
  if (process.env.WX_RESULT_FILE) {
    try {
      require('fs').writeFileSync(process.env.WX_RESULT_FILE,
        JSON.stringify({ ok: false, code: err && err.code, message: err && err.message }));
    } catch (e) { /* ignore */ }
  }
  process.exit(1);
});
