/* tests/qr-recognize.unit.spec.js — 前台二维码长按识别兼容性测试
 *
 * 用法：node tests/qr-recognize.unit.spec.js
 * 依赖：预约小程序/node_modules/pngjs、qrcode-reader（真实解码校验二维码）
 *
 * 覆盖（对应“二维码识别兼容性测试”）：
 *   - 4 张二维码图片可被真实解码，且内容指向在线预约页
 *   - 图片为足够大的正方形，具备静默区
 *   - 首页/预约页二维码 IMG 结构、data-qr-recognize 标记、不再懒加载
 *   - 扫码预约页两张卡片与预览图不再使用 AI 海报
 *   - 二维码容器不再 cover 裁切、无 touch-callout:none / pointer-events:none 阻断
 *   - 长按增强脚本不做 preventDefault 破坏原生识别，且提供放大与降级指引
 *   - 生成器脚本接管按钮，避免被页面兜底脚本拦截
 *   - 官方微信二维码不再展示“模拟二维码”假图
 */

'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const MP_NM = path.join(ROOT, '预约小程序', 'node_modules');

const results = [];
async function t(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log('  ✓ ' + name);
  } catch (e) {
    results.push({ name, ok: false, err: e });
    console.log('  ✗ ' + name + ' — ' + (e && e.message));
  }
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function decodePng(rel) {
  const { PNG } = require(path.join(MP_NM, 'pngjs'));
  const QRMod = require(path.join(MP_NM, 'qrcode-reader'));
  const QrCode = QRMod.default || QRMod;
  const png = PNG.sync.read(fs.readFileSync(path.join(ROOT, rel)));
  return new Promise(resolve => {
    const qr = new QrCode();
    qr.callback = (err, value) => resolve({ err, value, width: png.width, height: png.height });
    qr.decode({ width: png.width, height: png.height, data: png.data });
  });
}

(async () => {
  console.log('\n[二维码识别]');

  const expected = {
    'img/miniprogram-qr.png': 'https://www.qaxqjt.cn/booking.html?from=miniprogram',
    'img/qr-booking-wechat.png': 'https://www.qaxqjt.cn/booking.html?from=wechat',
    'img/qr-booking-alipay.png': 'https://www.qaxqjt.cn/booking.html?from=alipay',
    'img/qr-booking-default.png': 'https://www.qaxqjt.cn/booking.html'
  };

  for (const rel of Object.keys(expected)) {
    await t('真实可解码：' + rel, async () => {
      const res = await decodePng(rel);
      assert.ok(!res.err, '解码失败: ' + (res.err && res.err.message));
      assert.strictEqual(res.value && res.value.result, expected[rel]);
      assert.ok(Math.abs(res.width - res.height) <= 1, '二维码应为正方形');
      assert.ok(res.width >= 400, '二维码分辨率偏低: ' + res.width);
    });
  }

  await t('首页小程序入口二维码：本地真实图 + 长按标记 + 不懒加载 + 已引入增强脚本', () => {
    const html = read('index.html');
    assert.ok(
      /<img class="mp-entry-qr"[^>]*data-qr-recognize="1"[^>]*src="img\/miniprogram-qr\.png"/.test(html),
      '首页二维码 IMG 结构不正确'
    );
    const imgTag = html.match(/<img class="mp-entry-qr"[^>]*>/)[0];
    assert.ok(!/loading="lazy"/.test(imgTag), '二维码不应懒加载');
    assert.ok(/js\/qr-recognize\.js\?v=/.test(html), '未引入二维码增强脚本');
  });

  await t('预约页小程序入口二维码：本地真实图 + 长按标记 + 不懒加载 + 已引入增强脚本', () => {
    const html = read('booking.html');
    assert.ok(
      /<img class="mp-entry-qr"[^>]*data-qr-recognize="1"[^>]*src="img\/miniprogram-qr\.png"/.test(html),
      '预约页二维码 IMG 结构不正确'
    );
    const imgTag = html.match(/<img class="mp-entry-qr"[^>]*>/)[0];
    assert.ok(!/loading="lazy"/.test(imgTag), '二维码不应懒加载');
    assert.ok(/js\/qr-recognize\.js\?v=/.test(html), '未引入二维码增强脚本');
  });

  await t('扫码预约页：微信/支付宝卡片改用本地真实二维码', () => {
    const html = read('qr-booking.html');
    assert.ok(/site\.qrbooking\.qr_wechat"[^>]*src="img\/qr-booking-wechat\.png"/.test(html));
    assert.ok(/site\.qrbooking\.qr_alipay"[^>]*src="img\/qr-booking-alipay\.png"/.test(html));
    assert.ok(/site\.qrbooking\.qr_default"[^>]*src="img\/qr-booking-default\.png"/.test(html));
    assert.ok(!/site\.qrbooking\.qr_(wechat|alipay|default)"[^>]*trae-api-cn\.mchost\.guru/.test(html), '仍存在 AI 海报二维码');
  });

  await t('扫码预约页：已引入生成器脚本，且顺序在 qrcode.min.js 之后', () => {
    const html = read('qr-booking.html');
    const iQrLib = html.indexOf('js/qrcode.min.js');
    const iGen = html.indexOf('js/qr-booking-generator.js');
    const iRec = html.indexOf('js/qr-recognize.js');
    assert.ok(iQrLib > -1 && iGen > iQrLib, '生成器必须在二维码库之后加载');
    assert.ok(iRec > -1, '未引入长按增强脚本');
  });

  await t('二维码容器不裁切、不阻断触摸', () => {
    const qrHtml = read('qr-booking.html');
    const cardBlock = qrHtml.match(/\.qr-card img \{[\s\S]*?\}/);
    assert.ok(cardBlock, '缺少 .qr-card img 样式');
    assert.ok(/object-fit:\s*contain/.test(cardBlock[0]), '.qr-card img 仍使用 cover 裁切');
    const previewBlock = qrHtml.match(/\.qr-preview-box img \{[\s\S]*?\}/);
    assert.ok(previewBlock && /object-fit:\s*contain/.test(previewBlock[0]), '.qr-preview-box img 仍使用 cover 裁切');

    const css = read('css/style.css');
    const mpBlock = css.match(/\.mp-entry-qr \{[\s\S]*?\}/);
    assert.ok(mpBlock, '缺少 .mp-entry-qr 样式');
    assert.ok(/-webkit-touch-callout:\s*default/.test(mpBlock[0]), '缺少 touch-callout 允许');
    assert.ok(!/touch-callout:\s*none/.test(css), 'CSS 中存在 touch-callout:none 阻断长按');
    assert.ok(!/\.mp-entry-qr[^{]*\{[^}]*-webkit-touch-callout:\s*none/.test(css), '二维码被禁止长按');
  });

  await t('长按增强脚本：不拦截原生长按事件，提供放大与降级提示', () => {
    const js = read('js/qr-recognize.js');
    assert.ok(!/addEventListener\(\s*['"]contextmenu['"]/.test(js), '不应注册 contextmenu 处理，避免干扰系统识别');
    assert.ok(!/addEventListener\(\s*['"]touch(start|move|end)['"]/.test(js), '不应拦截 touch 事件');
    assert.ok(!/preventDefault\(\)[\s\S]{0,40}(touchstart|touchend|contextmenu)/.test(js), '长按事件中出现 preventDefault');
    assert.ok(/openOverlay/.test(js), '缺少放大预览');
    assert.ok(/data-qr-placeholder/.test(js), '缺少占位图保护');
    assert.ok(/__QAXQrRecognizeRefresh/.test(js), '缺少动态刷新入口');
    assert.ok(/小程序内/.test(js), '缺少小程序内降级提示');
    assert.ok(/isMiniProgram/.test(js) && /mp-entry-tag/.test(js), '小程序内未隐藏二维码并给出替代指引');
  });

  await t('二维码生成器：接管按钮并生成真实二维码', () => {
    const js = read('js/qr-booking-generator.js');
    assert.ok(/QRCode\.toDataURL/.test(js), '未调用二维码生成 API');
    assert.ok(/__bindDone\s*=\s*1/.test(js), '未打标，可能被页面兜底脚本拦截');
    assert.ok(/data-qr-btn/.test(js), '未接管生成/复制/下载按钮');
    assert.ok(/booking\.html/.test(js), '生成内容未指向预约页');
    assert.ok(/serviceType/.test(js) && /remark/.test(js), '未携带预约参数');
  });

  await t('官方微信二维码：移除“模拟二维码”假图，展示待上传说明', () => {
    const svg = read('img/wechat_qr_troupe.svg');
    assert.ok(!/模拟\s*QR/i.test(svg), '仍存在模拟二维码');
    assert.ok(/待上传/.test(svg), '缺少待上传说明');
    const html = read('index.html');
    assert.ok(/data-qr-placeholder="1"[^>]*wechat_qr_troupe\.svg/.test(html), '占位图未被标记，点击会误放大');
  });

  const failed = results.filter(r => !r.ok);
  console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
  if (failed.length) {
    failed.forEach(f => console.error('FAILED: ' + f.name + '\n  ' + (f.err && f.err.stack)));
    process.exit(1);
  }
})();
