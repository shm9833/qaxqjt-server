'use strict';

/**
 * 表单自动填写 · 真实后台页面端到端验证
 * - 本地静态服务器托管项目根目录
 * - Playwright 启动本机 Chrome
 * - 注入后台会话绕过登录守卫，/api 打桩
 * - 打开订单/演员/排期/内容四个弹窗，点击「自动填写（测试）」，断言字段值与「未提交、无校验告警」
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('D:/pwtest/node_modules/playwright-core');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG = require(path.join(ROOT, 'js', 'form-autofill.config.json'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

function startServer() {
  const server = http.createServer((req, res) => {
    let urlPath;
    try {
      urlPath = decodeURIComponent(String(req.url || '/').split('?')[0]);
    } catch (_) {
      res.writeHead(400);
      return res.end('bad url');
    }
    if (urlPath === '/') urlPath = '/index.html';
    const file = path.join(ROOT, urlPath);
    if (!file.startsWith(ROOT)) {
      res.writeHead(403);
      return res.end('forbidden');
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('not found: ' + urlPath);
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(buf);
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function todayStr() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + m + '-' + day;
}

function expectedOf(field) {
  if (field.value === '{today}') return todayStr();
  if (field.value === '{now}') return String(Date.now());
  return String(field.value);
}

const PAGES = [
  {
    name: '订单',
    file: 'admin/orders.html',
    key: 'orders-edit',
    modal: `(function(){
      var o = document.getElementById('orderEditOverlay'); if (o) o.classList.remove('csp-hide');
      var m = document.getElementById('orderEditModal'); if (m) m.classList.remove('csp-hide');
      var el = m || o;
      return !!(el && getComputedStyle(el).display !== 'none');
    })()`
  },
  {
    name: '演员',
    file: 'admin/staff.html',
    key: 'staff-edit',
    modal: `(function(){
      var m = document.getElementById('staffEditModal'); if (m) m.style.display = 'flex';
      return !!(m && getComputedStyle(m).display !== 'none');
    })()`
  },
  {
    name: '排期',
    file: 'admin/schedule.html',
    key: 'schedule-add',
    modal: `(function(){
      var m = document.getElementById('addScheduleModal'); if (m) m.classList.remove('modal-wrap-hide');
      return !!(m && getComputedStyle(m).display !== 'none');
    })()`
  },
  {
    name: '内容',
    file: 'admin/content.html',
    key: 'content-news',
    modal: `(function(){
      // 「新增文章」位于「新闻动态」标签页内，先切到该标签（模拟真实操作路径）
      var tab = document.getElementById('tab-news'); if (tab) tab.classList.add('active');
      var m = document.getElementById('contentNewsModal'); if (m) m.style.display = 'flex';
      return !!(m && getComputedStyle(m).display !== 'none');
    })()`
  }
];

async function runPage(browser, baseUrl, def) {
  const pageConf = CONFIG.pages[def.key];
  if (!pageConf) throw new Error('配置缺失页面：' + def.key);

  const page = await browser.newPage();
  await page.addInitScript(() => {
    try {
      const sess = { id: 'e2e-autofill', name: 'E2E 自动化', role: 'admin', roleLevel: 999, expiresAt: Date.now() + 86400000 };
      localStorage.setItem('qaxqjt_admin_session', JSON.stringify(sess));
      localStorage.setItem('qaxqjt_admin_info', JSON.stringify(sess));
      localStorage.setItem('qaxqjt_admin_token', 'e2e-token');
      localStorage.setItem('qaxqjt_autofill', '1');
      window.__submitted = false;
      document.addEventListener('submit', function () {
        window.__submitted = true;
      }, true);
    } catch (_) {/* ignore */}
  });

  await page.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
      return route.continue();
    }
    if (url.indexOf('/api/') !== -1 || url.indexOf('/v1/') !== -1) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ ok: true, success: true, code: 0, data: { items: [], list: [], total: 0 } })
      });
    }
    return route.abort();
  });

  const checks = [];
  const add = (label, ok, extra) => checks.push({ label, ok: !!ok, extra: extra === undefined ? '' : String(extra) });

  try {
    await page.goto(baseUrl + '/' + def.file + '?autofill=1', { waitUntil: 'domcontentloaded', timeout: 30000 });
    add('未跳转登录页', page.url().indexOf('login.html') === -1, page.url());

    await page.waitForSelector('#qaxqjt-autofill-btn', { timeout: 10000 });
    add('自动填写按钮已挂载', true);

    const modalVisible = await page.evaluate(def.modal);
    add('目标弹窗已显示', modalVisible === true, modalVisible);

    const fields = pageConf.fields;
    const initial = await page.evaluate(list => {
      const out = {};
      for (const f of list) {
        const el = document.querySelector(f.selector);
        out[f.selector] = el ? el.value : null;
      }
      return out;
    }, fields);

    await page.click('#qaxqjt-autofill-btn');
    await page.waitForSelector('#qaxqjt-autofill-toast', { timeout: 10000 });

    const state = await page.evaluate(list => {
      const out = { values: {}, meta: {}, autofilled: 0, submitted: false, ariaInvalid: 0, visibleErrors: 0, toast: '' };
      for (const f of list) {
        const el = document.querySelector(f.selector);
        if (!el) {
          out.values[f.selector] = null;
          out.meta[f.selector] = { visible: false, disabled: false, readOnly: false, tagged: false };
          continue;
        }
        const cs = getComputedStyle(el);
        out.values[f.selector] = el.value;
        out.meta[f.selector] = {
          visible: el.type !== 'hidden' && el.offsetParent !== null && cs.display !== 'none' && cs.visibility !== 'hidden',
          disabled: !!el.disabled,
          readOnly: !!el.readOnly,
          tagged: el.hasAttribute('data-autofilled')
        };
      }
      out.autofilled = document.querySelectorAll('[data-autofilled="1"]').length;
      out.submitted = !!window.__submitted;
      out.ariaInvalid = document.querySelectorAll('[aria-invalid="true"]').length;
      out.visibleErrors = Array.from(
        document.querySelectorAll('.error-message,.form-error,.field-error,.invalid-feedback,.error-text')
      ).filter(e => e.offsetParent !== null).length;
      const tip = document.getElementById('qaxqjt-autofill-toast');
      out.toast = tip ? tip.textContent || '' : '';
      return out;
    }, fields);

    let expectedFilled = 0;
    for (const f of fields) {
      const m = state.meta[f.selector] || {};
      const fillable = m.visible && !m.disabled && !m.readOnly;
      if (fillable) {
        expectedFilled++;
        const actual = state.values[f.selector];
        const expected = expectedOf(f);
        add('字段 ' + f.selector, actual === expected, JSON.stringify({ expected, actual }));
        add('已打标 ' + f.selector, m.tagged === true, m.tagged);
      } else {
        // 禁用/只读/隐藏字段属于「按规则跳过」，应保持原值
        add(
          '按规则跳过 ' + f.selector,
          state.values[f.selector] === initial[f.selector] && m.tagged !== true,
          JSON.stringify({ initial: initial[f.selector], actual: state.values[f.selector], tagged: m.tagged, disabled: m.disabled, visible: m.visible })
        );
      }
    }

    add('已打标字段数', state.autofilled === expectedFilled, state.autofilled + '/' + expectedFilled);
    add('提示含填充数量', state.toast.indexOf('已填充 ' + expectedFilled + ' 项') !== -1, state.toast);
    add('未触发提交', state.submitted === false, state.submitted);
    add('无 aria-invalid', state.ariaInvalid === 0, state.ariaInvalid);
    add('无可见校验错误提示', state.visibleErrors === 0, state.visibleErrors);
  } catch (e) {
    add('执行异常', false, e && e.message ? e.message : e);
  } finally {
    await page.close().catch(() => {});
  }

  return { name: def.name, checks };
}

(async () => {
  const { server, port } = await startServer();
  const baseUrl = 'http://127.0.0.1:' + port;
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  let failed = 0;
  let total = 0;

  try {
    for (const def of PAGES) {
      const { name, checks } = await runPage(browser, baseUrl, def);
      console.log('\n=== ' + name + '（' + def.file + '） ===');
      for (const c of checks) {
        total++;
        if (!c.ok) failed++;
        console.log((c.ok ? 'PASS ' : 'FAIL ') + c.label + (c.ok ? '' : '  ' + c.extra));
      }
    }
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }

  console.log('\n' + (failed === 0 ? 'ALL PASS (' + total + ')' : failed + ' FAILED / ' + total));
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => {
  console.error('RUN ERROR', e && e.stack ? e.stack : e);
  process.exit(1);
});
