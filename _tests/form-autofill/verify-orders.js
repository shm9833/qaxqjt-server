'use strict';

/**
 * 订单表单自动填写 · 全面验证
 * A 基础：必填完整性 / 预设值准确性 / 格式合规 / 原生校验 / 未提交
 * B 边界：空值 / 超长 / 特殊字符(XSS) / 数字边界 / 非法手机号 / 非法日期
 *
 * 用法：
 *   node verify-orders.js                 # 本地静态服务器
 *   node verify-orders.js --live <URL>    # 直连 EdgeOne 已部署页面（URL 可带签名参数）
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('D:/pwtest/node_modules/playwright-core');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = require(path.join(ROOT, 'js', 'form-autofill.config.json'));
const PAGE_KEY = 'orders-edit';
const FIELDS = CONFIG.pages[PAGE_KEY].fields;
const SELECTORS = FIELDS.map(f => f.selector);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf'
};

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function expectedOf(f) {
  if (f.value === '{today}') return todayStr();
  return String(f.value);
}

function startServer() {
  const server = http.createServer((req, res) => {
    let urlPath;
    try { urlPath = decodeURIComponent(String(req.url || '/').split('?')[0]); }
    catch (_) { res.writeHead(400); return res.end('bad url'); }
    const file = path.join(ROOT, urlPath);
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('nf'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(buf);
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

const results = [];
let orderPostCount = 0;
function check(label, ok, detail) {
  results.push({ label, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
}

async function preparePage(browser, url, live) {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    try {
      const sess = { id: 'e2e-verify', name: 'E2E', role: 'admin', expiresAt: Date.now() + 86400000 };
      localStorage.setItem('qaxqjt_admin_session', JSON.stringify(sess));
      localStorage.setItem('qaxqjt_admin_info', JSON.stringify(sess));
      localStorage.setItem('qaxqjt_admin_token', 'e2e-token');
      localStorage.setItem('qaxqjt_autofill', '1');
      window.__submitted = false;
      window.__xss = undefined;
      document.addEventListener('submit', function () { window.__submitted = true; }, true);
    } catch (_) { /* ignore */ }
  });
  if (live) {
    // 线上模式：只打桩 API，静态资源全部放行，避免拦截开销导致 DOMContentLoaded 超时
    await page.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ ok: true, success: true, code: 0, data: { items: [], list: [], total: 0 } }) }));
    await page.route('**/v1/**', route => route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ ok: true, success: true, code: 0, data: { items: [], list: [], total: 0 } }) }));
  } else {
    await page.route('**/*', route => {
      const u = route.request().url();
      if (u.startsWith('http://127.0.0.1') || u.startsWith('http://localhost')) {
        if (u.indexOf('/api/') !== -1 || u.indexOf('/v1/') !== -1) {
          if (route.request().method() === 'POST' && /\/v1\/orders(\?|$)/.test(u)) orderPostCount++;
          return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ ok: true, success: true, code: 0, data: { items: [], list: [], total: 0 } }) });
        }
        return route.continue();
      }
      return route.abort();
    });
  }
  if (live) {
    // 直接带签名参数打开目标页；EdgeOne 的签名响应有时不结束，忽略超时后按 cookie 是否生效决定是否重试干净 URL
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    } catch (_) { /* 忽略 */ }
    await page.waitForTimeout(1500);
    if (page.url().indexOf('/admin/orders.html') === -1) {
      const u = new URL(url);
      await page.goto(u.origin + '/admin/orders.html?autofill=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
    }
  } else {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  }
  try {
    await page.waitForSelector('#qaxqjt-autofill-btn', { timeout: 20000 });
  } catch (e) {
    console.log('WAIT_BTN_FAIL url=' + page.url() + ' title=' + (await page.title().catch(() => '')));
    throw e;
  }
  await page.evaluate(() => {
    const o = document.getElementById('orderEditOverlay');
    if (o) o.classList.remove('csp-hide');
    const m = document.getElementById('orderEditModal');
    if (m) m.classList.remove('csp-hide');
  });
  return page;
}

async function readState(page) {
  return page.evaluate(list => {
    const out = { values: {}, validity: {}, required: [], tagged: 0, submitted: false, ariaInvalid: 0, visibleErrors: 0, toast: '', formValid: null, scriptCount: document.querySelectorAll('script').length };
    for (const item of list) {
      const sel = typeof item === 'string' ? item : item.selector;
      const el = document.querySelector(sel);
      if (!el) { out.values[sel] = null; out.validity[sel] = { valid: false, message: 'missing' }; continue; }
      const v = el.validity;
      out.values[sel] = el.value;
      out.validity[sel] = { valid: v.valid, valueMissing: v.valueMissing, rangeUnderflow: v.rangeUnderflow, badInput: v.badInput, message: el.validationMessage || '' };
    }
    const form = document.getElementById('orderEditForm');
    if (form) {
      out.formValid = form.checkValidity();
      Array.from(form.querySelectorAll('[required]')).forEach(el => {
        out.required.push({ id: el.id || el.name || el.tagName, value: el.value, valid: el.validity.valid });
      });
    }
    out.tagged = document.querySelectorAll('[data-autofilled="1"]').length;
    out.submitted = !!window.__submitted;
    out.ariaInvalid = document.querySelectorAll('[aria-invalid="true"]').length;
    out.visibleErrors = Array.from(document.querySelectorAll('.error-message,.form-error,.field-error,.invalid-feedback,.error-text,.input-error'))
      .filter(e => e.offsetParent !== null).length;
    const tip = document.getElementById('qaxqjt-autofill-toast');
    out.toast = tip ? tip.textContent || '' : '';
    return out;
  }, SELECTORS);
}

async function fillWith(page, overrides) {
  return page.evaluate(async ({ list, ov }) => {
    const cfg = window.FormAutofill.getConfig();
    const fs = cfg.pages['orders-edit'].fields;
    for (const f of fs) {
      if (Object.prototype.hasOwnProperty.call(ov, f.selector)) f.value = ov[f.selector];
    }
    const summary = await window.FormAutofill.fill('orders-edit');
    const values = {};
    for (const f of fs) {
      const el = document.querySelector(f.selector);
      values[f.selector] = el ? el.value : null;
    }
    return { summary, values };
  }, { list: SELECTORS, ov: overrides });
}

(async () => {
  const liveIdx = process.argv.indexOf('--live');
  const liveUrl = process.env.VERIFY_LIVE_URL || (liveIdx !== -1 ? process.argv[liveIdx + 1] : null);

  let server = null;
  let baseUrl;
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });

  try {
    if (liveUrl) {
      const u = new URL(liveUrl);
      baseUrl = u.origin;
      console.log('MODE=live ORIGIN=' + baseUrl);
    } else {
      const s = await startServer();
      server = s.server;
      baseUrl = 'http://127.0.0.1:' + s.port;
      console.log('MODE=local BASE=' + baseUrl);
    }

    const targetUrl = liveUrl || (baseUrl + '/admin/orders.html?autofill=1');
    const page = await preparePage(browser, targetUrl, !!liveUrl);
    check('页面未跳转登录', page.url().indexOf('login.html') === -1, page.url());
    check('自动填写按钮已挂载', true);

    // ===== A. 基础流程 =====
    const initial = await readState(page);
    await page.click('#qaxqjt-autofill-btn');
    await page.waitForSelector('#qaxqjt-autofill-toast', { timeout: 15000 });
    const st = await readState(page);

    for (const f of FIELDS) {
      const actual = st.values[f.selector];
      const expected = expectedOf(f);
      check('[准确性] ' + f.selector, actual === expected, JSON.stringify({ expected, actual }));
    }
    for (const r of st.required) {
      check('[完整性] 必填 ' + r.id, r.value !== '' && r.valid === true, JSON.stringify(r));
    }
    for (const f of FIELDS) {
      const v = st.validity[f.selector] || {};
      check('[原生校验] ' + f.selector, v.valid === true, v.message || 'invalid');
    }
    check('[原生校验] 表单整体 checkValidity', st.formValid === true, st.formValid);

    const phone = st.values['#editPhone'];
    check('[格式] 手机号 11 位且 1[3-9] 开头', /^1[3-9]\d{9}$/.test(phone || ''), phone);
    const phoneAttrs = await page.evaluate(() => {
      const el = document.getElementById('editPhone');
      return { type: el.type, name: el.getAttribute('name'), pattern: el.getAttribute('pattern'), maxlength: el.getAttribute('maxlength'), inputmode: el.getAttribute('inputmode') };
    });
    check('[格式] 手机号控件已启用 tel/name/pattern 校验', phoneAttrs.type === 'tel' && phoneAttrs.name === 'phone' && phoneAttrs.pattern === '1[3-9]\\d{9}' && phoneAttrs.maxlength === '11' && phoneAttrs.inputmode === 'numeric', JSON.stringify(phoneAttrs));
    const addr = st.values['#editVenueFullAddress'];
    check('[格式] 地址非空且无首尾空格', !!addr && addr === addr.trim(), JSON.stringify(addr));
    const startD = st.values['#editPerformanceStartDate'];
    check('[格式] 开始日期 YYYY-MM-DD 且合法', /^\d{4}-\d{2}-\d{2}$/.test(startD || '') && !isNaN(new Date(startD).getTime()), startD);
    const count = Number(st.values['#editPerformanceCount']);
    check('[格式] 场次为整数且 ≥1', Number.isInteger(count) && count >= 1, st.values['#editPerformanceCount']);
    for (const sel of ['#editTotalAmount', '#editDiscountAmount', '#editPaidAmount']) {
      const n = Number(st.values[sel]);
      check('[格式] 金额非负数值 ' + sel, !isNaN(n) && n >= 0, st.values[sel]);
    }
    check('[行为] 未触发提交', st.submitted === false, st.submitted);
    check('[行为] 无 aria-invalid', st.ariaInvalid === 0, st.ariaInvalid);
    check('[行为] 无可见错误样式', st.visibleErrors === 0, st.visibleErrors);
    check('[行为] 13 个字段全部打标', st.tagged === FIELDS.length, st.tagged + '/' + FIELDS.length);
    check('[行为] 提示含「已填充 13 项」', st.toast.indexOf('已填充 ' + FIELDS.length + ' 项') !== -1, st.toast);

    // ===== B. 边界场景 =====
    // B1 空值（skipEmpty 默认开启：跳过空串并保留原值）
    const emptyOv = {};
    SELECTORS.forEach(s => { emptyOv[s] = ''; });
    const b1 = await fillWith(page, emptyOv);
    const b1Same = SELECTORS.every(s => b1.values[s] === st.values[s]);
    const b1Required = await readState(page);
    check('[B1 空值] 空串被跳过且保留原值', b1.summary && b1.summary.filled === 0 && b1.summary.skipped === FIELDS.length && b1Same, JSON.stringify(b1.summary));
    check('[B1 空值] 必填字段未被清空', b1Required.required.every(r => r.value !== '' && r.valid === true), JSON.stringify(b1Required.required));
    check('[B1 空值] 未触发提交', b1Required.submitted === false, b1Required.submitted);

    // B2 超长内容（按 maxLength 截断）
    const longName = '张'.repeat(300);
    const longReq = '长'.repeat(5000);
    const b2 = await fillWith(page, { '#editCustomerName': longName, '#editSpecialRequirements': longReq });
    check('[B2 超长] 姓名截断到 50 字', b2.values['#editCustomerName'] === '张'.repeat(50), (b2.values['#editCustomerName'] || '').length);
    check('[B2 超长] 特殊要求截断到 500 字', b2.values['#editSpecialRequirements'] === '长'.repeat(500), (b2.values['#editSpecialRequirements'] || '').length);
    check('[B2 超长] 汇总记录 2 项截断', b2.summary && b2.summary.truncated === 2, JSON.stringify(b2.summary));

    // B3 特殊字符 / XSS
    const payloadShort = '<script>window.__xss=1</script>&"\'';
    const payload = '<script>window.__xss=1</script>&"\'<img src=x onerror=window.__xss=2>';
    const beforeScripts = await page.evaluate(() => document.querySelectorAll('script').length);
    const b3 = await fillWith(page, { '#editCustomerName': payloadShort, '#editInternalRemark': payload });
    const b3xss = await page.evaluate(() => window.__xss);
    const afterScripts = await page.evaluate(() => document.querySelectorAll('script').length);
    check('[B3 特殊字符] 原样写入且未执行', b3.values['#editCustomerName'] === payloadShort && b3.values['#editInternalRemark'] === payload && b3xss === undefined, 'xss=' + b3xss);
    check('[B3 特殊字符] 未注入新 script 节点', afterScripts === beforeScripts, beforeScripts + '→' + afterScripts);

    // B4 数字边界
    const b4 = await fillWith(page, { '#editPerformanceCount': 0, '#editTotalAmount': -100 });
    const b4v = await page.evaluate(() => {
      const c = document.getElementById('editPerformanceCount');
      const t = document.getElementById('editTotalAmount');
      return { countUnderflow: c.validity.rangeUnderflow, amountUnderflow: t.validity.rangeUnderflow };
    });
    check('[B4 数字边界] 引擎照写 0 / -100', b4.values['#editPerformanceCount'] === '0' && b4.values['#editTotalAmount'] === '-100', JSON.stringify(b4.values));
    check('[B4 数字边界] 原生校验标记越界（场次 min=1 / 金额 min=0）', b4v.countUnderflow === true && b4v.amountUnderflow === true, JSON.stringify(b4v));

    // B5 非法手机号
    const b5 = await fillWith(page, { '#editPhone': '12345' });
    const b5native = await page.evaluate(() => {
      const el = document.getElementById('editPhone');
      return { valid: el.validity.valid, patternMismatch: el.validity.patternMismatch, hasPattern: el.hasAttribute('pattern'), type: el.type, name: el.getAttribute('name') };
    });
    check('[B5 手机号] 引擎照写非法值', b5.values['#editPhone'] === '12345', b5.values['#editPhone']);
    check('[B5 手机号] 业务正则可识别为非法（用于告警）', !/^1[3-9]\d{9}$/.test(b5.values['#editPhone']), 'regex rejects');
    check('[B5 手机号] 原生校验已拦截（patternMismatch）', b5native.valid === false && b5native.patternMismatch === true && b5native.hasPattern === true && b5native.type === 'tel' && b5native.name === 'phone', JSON.stringify(b5native));

    // B5b 合法/非法号码矩阵
    const phoneMatrix = await page.evaluate(() => {
      const el = document.getElementById('editPhone');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const cases = ['13800138000', '19912345678', '13900000099', '12345', '12800138000', '1390000009', '139000000991', '1390000009a'];
      const out = {};
      for (const c of cases) { setter.call(el, c); out[c] = el.validity.valid; }
      setter.call(el, '12345');
      return out;
    });
    const validPhones = ['13800138000', '19912345678', '13900000099'];
    const invalidPhones = ['12345', '12800138000', '1390000009', '139000000991', '1390000009a'];
    check('[B5b 手机号矩阵] 合法号码全部通过', validPhones.every(p => phoneMatrix[p] === true), JSON.stringify(validPhones.map(p => [p, phoneMatrix[p]])));
    check('[B5b 手机号矩阵] 非法号码全部拦截', invalidPhones.every(p => phoneMatrix[p] === false), JSON.stringify(invalidPhones.map(p => [p, phoneMatrix[p]])));

    // B6 非法日期 / 日期格式转换
    const b6 = await fillWith(page, { '#editPerformanceStartDate': '2026-13-45', '#editPerformanceEndDate': '2026/12/03' });
    check('[B6 日期] 非法日期被跳过并保留原值', b6.values['#editPerformanceStartDate'] === st.values['#editPerformanceStartDate'] && b6.summary && b6.summary.invalid === 1, JSON.stringify({ value: b6.values['#editPerformanceStartDate'], summary: b6.summary }));
    check('[B6 日期] 斜杠日期自动转换为 YYYY-MM-DD', b6.values['#editPerformanceEndDate'] === '2026-12-03', b6.values['#editPerformanceEndDate']);

    // B6b 非法日期用户提示
    await page.click('#qaxqjt-autofill-btn');
    await page.waitForSelector('#qaxqjt-autofill-toast', { timeout: 15000 });
    const b6toast = await page.$eval('#qaxqjt-autofill-toast', el => el.textContent || '');
    check('[B6 日期] 非法日期有用户提示', b6toast.indexOf('日期格式无效') !== -1 && b6toast.indexOf('已保留原值') !== -1, b6toast);

    // B7 保存链路拦截（仅本地执行，避免对线上产生真实写请求）
    if (!liveUrl) {
      await page.evaluate(orig => {
        const cfg = window.FormAutofill.getConfig();
        const fs = cfg.pages['orders-edit'].fields;
        for (let i = 0; i < fs.length; i++) fs[i].value = orig[i];
      }, FIELDS.map(f => f.value));
      await fillWith(page, { '#editPhone': '12345' });
      const beforePosts = orderPostCount;
      await page.click('#orderEditForm button.btn-primary');
      await page.waitForTimeout(1200);
      check('[B7 保存拦截] 非法手机号不发起订单请求', orderPostCount === beforePosts, 'posts=' + orderPostCount);
      const stillOpen = await page.evaluate(() => {
        const m = document.getElementById('orderEditModal');
        return !!m && getComputedStyle(m).display !== 'none';
      });
      check('[B7 保存拦截] 弹窗保持打开（未误保存关闭）', stillOpen === true, stillOpen);
    }

    await page.close();
  } finally {
    await browser.close().catch(() => {});
    if (server) server.close();
  }

  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed++;
    console.log((r.ok ? 'PASS ' : 'FAIL ') + r.label + (r.ok ? '' : '  ' + r.detail));
  }
  console.log('\n' + (failed === 0 ? 'ALL PASS (' + results.length + ')' : failed + ' FAILED / ' + results.length));
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => {
  console.error('RUN ERROR', e && e.stack ? e.stack : e);
  process.exit(1);
});
