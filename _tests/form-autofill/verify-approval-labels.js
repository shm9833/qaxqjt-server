'use strict';

/**
 * 审批中心「申请信息」字段值中文化验证
 * 用打桩 API 构造一条审批实例，打开详情抽屉，断言：
 *  - system:approval / pending / custom / personal / website 均显示为中文
 *  - 布尔 false 仍显示「否」
 *  - 数值类内容不被改写
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('D:/pwtest/node_modules/playwright-core');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ROOT = path.resolve(__dirname, '..', '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

const TASK = {
  id: 'task_e2e_1', instanceId: 'inst_e2e_1', nodeKey: 'n1',
  bizType: 'appointment', bizId: 'APT-2026-001',
  assignee: 'e2e-verify', assigneeName: 'E2E', decision: 'pending',
  ts: '2026-12-03T10:00:00+08:00', dueAt: '2026-12-04T10:00:00+08:00'
};
const INSTANCE = {
  id: 'inst_e2e_1', bizType: 'appointment', bizId: 'APT-2026-001',
  status: 'running', initiator: 'e2e-verify', initiatorName: 'E2E',
  startedAt: '2026-12-03T10:00:00+08:00',
  facts: {
    'appointment.status': 'pending',
    'appointment.customerType': 'personal',
    'appointment.source': 'website',
    'appointment.packageType': 'custom',
    'appointment.creatorId': 'system:approval',
    'appointment.depositAmount': 0,
    'appointment.ticketCount': 12,
    'appointment.requiresDeposit': false
  },
  tasks: [TASK]
};

function startServer() {
  const server = http.createServer((req, res) => {
    let urlPath;
    try { urlPath = decodeURIComponent(String(req.url || '/').split('?')[0]); } catch (_) { res.writeHead(400); return res.end('bad'); }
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
function check(label, ok, detail) { results.push({ label, ok: !!ok, detail: detail === undefined ? '' : String(detail) }); }

(async () => {
  const { server, port } = await startServer();
  const base = 'http://127.0.0.1:' + port;
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const sess = { id: 'e2e-verify', name: 'E2E', username: 'e2e-verify', role: 'super_admin', roleLevel: 999, expiresAt: Date.now() + 86400000 };
    localStorage.setItem('qaxqjt_admin_session', JSON.stringify(sess));
    localStorage.setItem('qaxqjt_admin_info', JSON.stringify(sess));
    localStorage.setItem('qaxqjt_admin_token', 'e2e-token');
  });
  await page.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith('http://127.0.0.1')) {
      if (u.indexOf('/v1/') !== -1 || u.indexOf('/api/v1/') !== -1) {
        let body = { ok: true, data: [], meta: { page: 1, pageSize: 10, total: 0 } };
        if (u.indexOf('/v1/approval/tasks') !== -1) {
          body = { ok: true, data: [TASK], meta: { page: 1, pageSize: 10, total: 1 } };
        } else if (u.indexOf('/v1/approval/instances/inst_e2e_1') !== -1) {
          body = { ok: true, data: INSTANCE };
        } else if (u.indexOf('/v1/approval/instances') !== -1) {
          body = { ok: true, data: [INSTANCE], meta: { page: 1, pageSize: 10, total: 1 } };
        } else if (u.indexOf('/v1/approval/tasks/count') !== -1) {
          body = { ok: true, data: { total: 1 } };
        }
        return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) });
      }
      return route.continue();
    }
    return route.abort();
  });

  try {
    await page.goto(base + '/admin/approval.html', { waitUntil: 'domcontentloaded', timeout: 45000 });
    check('页面未跳转登录', page.url().indexOf('login.html') === -1, page.url());

    await page.waitForSelector('#todoList [data-task-id][data-inst-id]', { timeout: 15000 });
    await page.click('#todoList [data-task-id][data-inst-id]');
    await page.waitForSelector('#apvDrawer.show .apv-facts', { timeout: 15000 });

    const vals = await page.$$eval('#apvDrawer .apv-facts .v', els => els.map(e => (e.textContent || '').trim()));
    console.log('VALUES=' + JSON.stringify(vals));

    const mustHave = ['系统自动审批', '待处理', '定制场次', '个人', '官网', '否', '0', '12'];
    const rawVals = ['system:approval', 'pending', 'custom', 'personal', 'website'];
    for (const v of mustHave) check('显示中文「' + v + '」', vals.indexOf(v) !== -1, JSON.stringify(vals));
    for (const v of rawVals) check('不再出现英文原值「' + v + '」', vals.indexOf(v) === -1, JSON.stringify(vals));
    check('数值内容未被改写（0 / 12）', vals.indexOf('0') !== -1 && vals.indexOf('12') !== -1, JSON.stringify(vals));
  } catch (e) {
    check('执行异常', false, e && e.message ? e.message : e);
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }

  let failed = 0;
  for (const r of results) { if (!r.ok) failed++; console.log((r.ok ? 'PASS ' : 'FAIL ') + r.label + (r.ok ? '' : '  ' + r.detail)); }
  console.log('\n' + (failed === 0 ? 'ALL PASS (' + results.length + ')' : failed + ' FAILED / ' + results.length));
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error('RUN ERROR', e && e.stack ? e.stack : e); process.exit(1); });
