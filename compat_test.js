/* 本地兼容性测试：Chrome + Edge，headless。
 * 覆盖公开页（移动端视口）与后台页（桌面视口），代理到隔离后端 3901。
 * 产出 _tmp/compat-result.json 与截图 _tmp/compat-shots/。 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const BASE = 'http://127.0.0.1:18090';
const SHOT_DIR = path.join(process.cwd(), '_tmp', 'compat-shots');
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });

const BROWSERS = [
  { name: 'Chrome', exe: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  { name: 'Edge', exe: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' }
];

const PUBLIC_PAGES = [
  { file: 'index.html', marker: '秦', minLen: 200 },
  { file: 'booking.html', marker: '预约', minLen: 200 },
  { file: 'operas.html', marker: '剧目', minLen: 150 },
  { file: 'news.html', marker: '资讯', minLen: 150 },
  { file: 'about.html', marker: '剧团', minLen: 150 },
  { file: 'services.html', marker: '服务', minLen: 150 },
  { file: 'contact.html', marker: '联系', minLen: 150 },
  { file: 'order-query.html', marker: '订单', minLen: 100 },
  { file: 'qr-booking.html', marker: '预约', minLen: 100 },
  { file: '404.html', marker: '404', minLen: 50 }
];

const ADMIN_PAGES = [
  'admin/index.html',
  'admin/orders.html',
  'admin/schedule.html',
  'admin/cast-sheet.html',
  'admin/staff.html',
  'admin/attendance.html',
  'admin/finance.html',
  'admin/inventory.html',
  'admin/operas.html',
  'admin/content.html',
  'admin/reports.html',
  'admin/accounts.html',
  'admin/system-config.html',
  'admin/system.html',
  'admin/tickets.html'
];

function isNoise(msg) {
  const s = String(msg || '');
  return /Failed to load resource|net::ERR|favicon|ERR_ABORTED|ERR_CONNECTION|ResizeObserver|deprecated|Third-party cookie/i.test(s);
}

async function auditPage(page, url, opts) {
  const consoleErrors = [];
  const pageErrors = [];
  const failed = [];
  const onConsole = m => {
    if (m.type() === 'error' && !isNoise(m.text())) consoleErrors.push(m.text().slice(0, 300));
  };
  const onPageError = e => pageErrors.push(String(e && e.message || e).slice(0, 300));
  const onFailed = r => {
    const u = r.url();
    if (!/favicon|\.png|\.jpg|\.jpeg|\.webp|\.svg|\.woff|googletag|google|beacon|analytics/i.test(u)) {
      failed.push(`${r.method()} ${u} ${r.failure() ? r.failure().errorText : ''}`.slice(0, 300));
    }
  };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('requestfailed', onFailed);

  let status = 0;
  let title = '';
  let textLen = 0;
  let markerHit = false;
  let bodyText = '';
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    status = resp ? resp.status() : 0;
    await page.waitForTimeout(opts.wait || 900);
    title = await page.title();
    bodyText = await page.evaluate(() => (document.body && document.body.innerText || '').trim());
    textLen = bodyText.length;
    markerHit = opts.marker ? bodyText.includes(opts.marker) : textLen > 0;
  } catch (e) {
    pageErrors.push('NAV: ' + String(e.message || e).slice(0, 300));
  }

  page.off('console', onConsole);
  page.off('pageerror', onPageError);
  page.off('requestfailed', onFailed);

  return {
    url,
    status,
    title,
    textLen,
    markerHit,
    consoleErrors,
    pageErrors,
    failedRequests: failed,
    snippet: bodyText.replace(/\s+/g, ' ').slice(0, 120)
  };
}

async function loginAdmin(page) {
  await page.goto(`${BASE}/admin/login.html`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForTimeout(1200);
  const capEnabled = await page.evaluate(() => {
    const el = document.querySelector('#admin-captcha');
    return !!(el && el.offsetParent !== null);
  });
  await page.fill('#admin-username', 'e2e_admin');
  await page.fill('#admin-password', 'E2e@Test1234');
  if (capEnabled) {
    try { await page.fill('#admin-captcha', '0000'); } catch (_) {}
  }
  await page.click('#loginBtn');
  await page.waitForTimeout(3500);
  const info = await page.evaluate(() => {
    const keys = Object.keys(localStorage);
    return {
      url: location.href,
      keys,
      session: localStorage.getItem('qaxqjt_admin_session') ? 'present' : 'absent'
    };
  });
  return { capEnabled, ...info };
}

(async () => {
  const results = { generatedAt: new Date().toISOString(), base: BASE, browsers: [] };
  for (const b of BROWSERS) {
    if (!fs.existsSync(b.exe)) {
      results.browsers.push({ name: b.name, skipped: 'executable not found: ' + b.exe });
      continue;
    }
    const browser = await chromium.launch({ executablePath: b.exe, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const out = { name: b.name, exe: b.exe, public: [], admin: [], login: null };
    try {
      // 公开页：移动端视口
      const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
      for (const p of PUBLIC_PAGES) {
        const page = await mobile.newPage();
        const r = await auditPage(page, `${BASE}/${p.file}`, { marker: p.marker, wait: 1000 });
        r.pass = r.status === 200 && r.textLen >= p.minLen && r.markerHit && r.pageErrors.length === 0;
        out.public.push(r);
        if (['index.html', 'booking.html', '404.html'].includes(p.file)) {
          await page.screenshot({ path: path.join(SHOT_DIR, `${b.name}-${p.file.replace(/\W/g, '_')}.png`), fullPage: false }).catch(() => {});
        }
        await page.close();
      }
      await mobile.close();

      // 后台页：桌面视口 + 登录
      const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await desktop.newPage();
      out.login = await loginAdmin(page);
      const loginOk = out.login.session === 'present' && !/login\.html/i.test(out.login.url);
      for (const f of ADMIN_PAGES) {
        const r = await auditPage(page, `${BASE}/${f}`, { wait: 1300 });
        r.pass = loginOk && r.status === 200 && r.textLen >= 150 && r.pageErrors.length === 0 && !/login\.html/i.test(r.url);
        out.admin.push(r);
        if (['admin/index.html', 'admin/orders.html', 'admin/finance.html', 'admin/tickets.html'].includes(f)) {
          await page.screenshot({ path: path.join(SHOT_DIR, `${b.name}-${f.replace(/\W/g, '_')}.png`), fullPage: false }).catch(() => {});
        }
      }
      out.loginOk = loginOk;
      await page.close();
      await desktop.close();
    } catch (e) {
      out.fatal = String(e && e.message || e).slice(0, 500);
    } finally {
      await browser.close();
    }
    results.browsers.push(out);
    console.log(`[${b.name}] public ${out.public.filter(x => x.pass).length}/${out.public.length}, admin ${out.admin.filter(x => x.pass).length}/${out.admin.length}, loginOk=${out.loginOk}`);
  }
  const file = path.join(process.cwd(), '_tmp', 'compat-result.json');
  fs.writeFileSync(file, JSON.stringify(results, null, 2), 'utf8');
  console.log('WROTE', file);
  // 失败摘要
  for (const b of results.browsers) {
    if (!b.public) continue;
    const bad = [...b.public, ...b.admin].filter(x => !x.pass);
    if (bad.length) {
      console.log(`--- ${b.name} failures ---`);
      bad.forEach(x => console.log(`${x.status} ${x.url} len=${x.textLen} marker=${x.markerHit} pageErr=${x.pageErrors.join('|').slice(0, 150)} consoleErr=${x.consoleErrors.join('|').slice(0, 150)}`));
    }
  }
})().catch(e => { console.error('FATAL', e); process.exit(1); });
