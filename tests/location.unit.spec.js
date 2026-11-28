/* tests/location.unit.spec.js — 小程序场馆定位坐标工具单元测试
 *
 * 用法：node tests/location.unit.spec.js
 * 依赖：预约小程序/node_modules/typescript（仅用于把 TS 工具转成 CommonJS 执行）
 *
 * 覆盖（对应“定位功能多场景测试”）：
 *   - WGS-84 → GCJ-02 转换精度（天安门基准点 / 甘肃秦安偏移量）
 *   - GCJ-02 → WGS-84 往返收敛
 *   - BD-09 → GCJ-02 转换
 *   - 国外坐标不偏移
 *   - 合法性校验：null / 空串 / NaN / 超范围 / (0,0)
 *   - 脏数据兼容：Decimal 字符串、经纬度填反
 *   - 坐标系声明：wgs84 / bd09 / 缺省 gcj02
 *   - 球面距离与距离文案
 */

'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const MP = path.join(ROOT, '预约小程序');
const TS_PATH = path.join(MP, 'node_modules', 'typescript');
const SRC_PATH = path.join(MP, 'src', 'utils', 'location.ts');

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

function loadLocationModule() {
  const ts = require(TS_PATH);
  const source = fs.readFileSync(SRC_PATH, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
  }).outputText;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qax-loc-'));
  const tmpFile = path.join(tmpDir, 'location.js');
  fs.writeFileSync(tmpFile, js, 'utf8');
  const mod = require(tmpFile);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return mod;
}

(async () => {
  console.log('\n[定位坐标工具]');
  const loc = loadLocationModule();

  await t('模块导出完整', () => {
    [
      'wgs84ToGcj02',
      'gcj02ToWgs84',
      'bd09ToGcj02',
      'toGcj02',
      'isValidLatLng',
      'parseVenueCoordinate',
      'distanceMeters',
      'formatDistance'
    ].forEach(fn => assert.strictEqual(typeof loc[fn], 'function', '缺少导出 ' + fn));
  });

  await t('WGS-84 → GCJ-02：天安门基准点误差 < 30m', () => {
    // 常用基准：WGS-84 (39.908692,116.397477) ≈ GCJ-02 (39.910092,116.403639)
    const gcj = loc.wgs84ToGcj02(39.908692, 116.397477);
    const expected = { latitude: 39.910092, longitude: 116.403639 };
    const err = loc.distanceMeters(gcj, expected);
    assert.ok(err < 30, '转换误差过大: ' + err.toFixed(1) + 'm');
  });

  await t('WGS-84 → GCJ-02：甘肃秦安偏移量落在 300~900m（修复前会整体偏移）', () => {
    const wgs = { latitude: 34.8612, longitude: 105.67 };
    const gcj = loc.wgs84ToGcj02(wgs.latitude, wgs.longitude);
    const delta = loc.distanceMeters(wgs, gcj);
    assert.ok(delta > 300 && delta < 900, '偏移量异常: ' + delta.toFixed(1) + 'm');
    assert.ok(Math.abs(gcj.latitude - wgs.latitude) > 1e-4, '纬度未做纠偏');
    assert.ok(gcj.longitude > wgs.longitude, '经度未做纠偏');
  });

  await t('GCJ-02 → WGS-84 往返误差 < 1m', () => {
    const src = { latitude: 34.8612, longitude: 105.67 };
    const gcj = loc.wgs84ToGcj02(src.latitude, src.longitude);
    const back = loc.gcj02ToWgs84(gcj.latitude, gcj.longitude);
    const err = loc.distanceMeters(src, back);
    assert.ok(err < 1, '往返误差过大: ' + err.toFixed(3) + 'm');
  });

  await t('BD-09 → GCJ-02：常用基准点误差 < 150m', () => {
    // 基准：GCJ-02 (39.90874,116.39740) 对应 BD-09 (39.915,116.404)
    const gcj = loc.bd09ToGcj02(39.915, 116.404);
    const expected = { latitude: 39.90874, longitude: 116.3974 };
    const err = loc.distanceMeters(gcj, expected);
    assert.ok(err < 150, '百度坐标转换误差过大: ' + err.toFixed(1) + 'm');
  });

  await t('境外坐标不做中国偏移', () => {
    const gcj = loc.wgs84ToGcj02(51.5074, -0.1278);
    assert.strictEqual(gcj.latitude, 51.5074);
    assert.strictEqual(gcj.longitude, -0.1278);
  });

  await t('合法性校验：空值 / NaN / 超范围 / (0,0) 全部拒绝', () => {
    assert.strictEqual(loc.isValidLatLng(34.86, 105.67), true);
    assert.strictEqual(loc.isValidLatLng(NaN, 105.67), false);
    assert.strictEqual(loc.isValidLatLng(91, 105.67), false);
    assert.strictEqual(loc.isValidLatLng(34.86, 181), false);
    assert.strictEqual(loc.isValidLatLng(0, 0), false);
    assert.strictEqual(loc.parseVenueCoordinate(null), null);
    assert.strictEqual(loc.parseVenueCoordinate({ latitude: null, longitude: null }), null);
    assert.strictEqual(loc.parseVenueCoordinate({ latitude: '', longitude: '' }), null);
    assert.strictEqual(loc.parseVenueCoordinate({ latitude: 'abc', longitude: 105.67 }), null);
    assert.strictEqual(loc.parseVenueCoordinate({ latitude: 0, longitude: 0 }), null);
  });

  await t('兼容 Decimal 字符串坐标', () => {
    const p = loc.parseVenueCoordinate({ latitude: '34.8612', longitude: '105.6700' });
    assert.ok(p, '字符串坐标应可解析');
    assert.ok(Math.abs(p.latitude - 34.8612) < 1e-9);
    assert.ok(Math.abs(p.longitude - 105.67) < 1e-9);
  });

  await t('经纬度填反时自动纠正（纬度 105.67 非法）', () => {
    const p = loc.parseVenueCoordinate({ latitude: 105.67, longitude: 34.8612 });
    assert.ok(p, '填反坐标应被纠正');
    assert.ok(Math.abs(p.latitude - 34.8612) < 1e-9, '纬度纠正失败');
    assert.ok(Math.abs(p.longitude - 105.67) < 1e-9, '经度纠正失败');
  });

  await t('合法 34/105 坐标不会被误判交换', () => {
    const p = loc.parseVenueCoordinate({ latitude: 34.8612, longitude: 105.67 });
    assert.ok(p);
    assert.ok(Math.abs(p.latitude - 34.8612) < 1e-9, '正确坐标被改错');
    assert.ok(Math.abs(p.longitude - 105.67) < 1e-9, '正确坐标被改错');
  });

  await t('声明 wgs84 时执行坐标纠偏，声明 bd09 时执行百度转换', () => {
    const raw = { latitude: 34.8612, longitude: 105.67 };
    const gcj0 = loc.parseVenueCoordinate(raw);
    const gcjWgs = loc.parseVenueCoordinate({ ...raw, coordSystem: 'wgs84' });
    const gcjBd = loc.parseVenueCoordinate({ ...raw, coordSystem: 'bd09' });
    assert.ok(loc.distanceMeters(gcj0, gcjWgs) > 300, 'wgs84 未执行纠偏');
    assert.ok(loc.distanceMeters(gcj0, gcjBd) > 300, 'bd09 未执行转换');
  });

  await t('球面距离：1 度纬度 ≈ 111.3km，且对称', () => {
    const a = { latitude: 34, longitude: 105 };
    const b = { latitude: 35, longitude: 105 };
    const d = loc.distanceMeters(a, b);
    assert.ok(Math.abs(d - 111195) < 1500, '距离计算误差过大: ' + d);
    assert.ok(Math.abs(loc.distanceMeters(b, a) - d) < 1e-6, '距离应对称');
  });

  await t('距离文案格式化', () => {
    assert.strictEqual(loc.formatDistance(450), '450 m');
    assert.strictEqual(loc.formatDistance(999.4), '999 m');
    assert.strictEqual(loc.formatDistance(1500), '1.50 km');
    assert.strictEqual(loc.formatDistance(15300), '15.3 km');
    assert.strictEqual(loc.formatDistance(NaN), '');
  });

  /* ---------- 页面接线静态核查（多场景：无坐标/字符串/填反/wgs84） ---------- */

  function page(rel) {
    return fs.readFileSync(path.join(MP, rel), 'utf8');
  }

  await t('场馆页：统一走 parseVenueCoordinate，无坐标降级复制，导航缩放 18', () => {
    const src = page('src/pages/venue/index.tsx');
    assert.ok(/parseVenueCoordinate/.test(src), '未使用统一坐标解析');
    assert.ok(/scale:\s*18/.test(src), '导航缩放级别不是 18');
    assert.ok(!/Number\(venue\.latitude\)/.test(src), '仍直接使用原始坐标');
    assert.ok(/located \? '导航前往' : '复制地址'/.test(src), '按钮文案未跟随坐标有效性');
    assert.ok(/showModal/.test(src), '缺少打开地图失败兜底');
  });

  await t('演出详情页：场馆坐标同样走统一解析并保留兜底', () => {
    const src = page('src/pages/event/index.tsx');
    assert.ok(/parseVenueCoordinate/.test(src), '未使用统一坐标解析');
    assert.ok(/scale:\s*18/.test(src), '导航缩放级别不是 18');
    assert.ok(!/Number\(lat\)/.test(src), '仍直接转换原始坐标');
    assert.ok(/locationPoint \? '导航前往' : '复制地址'/.test(src), '按钮文案未跟随坐标有效性');
  });

  await t('小程序配置声明 scope.userLocation 权限说明，并已进入构建产物', () => {
    const conf = page('src/app.config.ts');
    assert.ok(/scope\.userLocation/.test(conf), '缺少定位权限说明');
    const distConf = fs.readFileSync(path.join(MP, 'dist', 'app.json'), 'utf8');
    assert.ok(/"permission"/.test(distConf) && /userLocation/.test(distConf), '构建产物缺少权限声明');
  });

  const failed = results.filter(r => !r.ok);
  console.log('\n结果：' + (results.length - failed.length) + '/' + results.length + ' 通过');
  if (failed.length) {
    failed.forEach(f => console.error('FAILED: ' + f.name + '\n  ' + (f.err && f.err.stack)));
    process.exit(1);
  }
})();
