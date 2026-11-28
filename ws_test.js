/* 实时联动验证：WebSocket hello + 后台 rebroadcast 广播 + 版本号推进 */
const path = require('path');
const WebSocket = require(path.join(process.cwd(), 'server', 'node_modules', 'ws'));

const API = 'http://127.0.0.1:3901';
const WS = 'ws://127.0.0.1:3902/ws';

async function json(url, opt) {
  const r = await fetch(url, opt);
  const t = await r.text();
  let d;
  try { d = JSON.parse(t); } catch (_) { d = t; }
  return { status: r.status, body: d };
}

(async () => {
  const out = { ts: new Date().toISOString(), steps: [] };
  const v0 = await json(`${API}/v1/realtime/version`);
  out.steps.push({ step: 'version-before', status: v0.status, body: v0.body });

  const login = await json(`${API}/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'e2e_admin', password: 'E2e@Test1234' })
  });
  const token = login.body && login.body.data && login.body.data.accessToken;
  out.steps.push({ step: 'login', status: login.status, token: token ? 'ok' : 'missing' });

  const messages = [];
  const ws = new WebSocket(WS);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS 连接超时')), 8000);
    ws.on('open', () => { clearTimeout(timer); resolve(); });
    ws.on('error', e => { clearTimeout(timer); reject(e); });
  });
  out.steps.push({ step: 'ws-open', ok: true });
  ws.on('message', raw => {
    try { messages.push(JSON.parse(String(raw))); } catch (_) {}
  });

  await new Promise(r => setTimeout(r, 1200));
  out.steps.push({ step: 'hello', received: messages.find(m => m.type === 'hello') || null });

  const rb = await json(`${API}/v1/admin/realtime/rebroadcast`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
  });
  out.steps.push({ step: 'rebroadcast', status: rb.status, body: rb.body });

  const deadline = Date.now() + 6000;
  while (Date.now() < deadline && !messages.some(m => m.type === 'change')) {
    await new Promise(r => setTimeout(r, 200));
  }
  const change = messages.find(m => m.type === 'change') || null;
  out.steps.push({ step: 'ws-change-event', received: change });

  const v1 = await json(`${API}/v1/realtime/version`);
  out.steps.push({ step: 'version-after', status: v1.status, body: v1.body });

  const v0n = Number(v0.body && v0.body.data && v0.body.data.maxVersion || 0);
  const v1n = Number(v1.body && v1.body.data && v1.body.data.maxVersion || 0);
  out.pass = {
    login: !!token,
    wsHello: !!out.steps.find(s => s.step === 'hello').received,
    wsChange: !!change,
    versionAdvanced: v1n > v0n,
    rebroadcastOk: rb.status === 200
  };
  ws.close();
  console.log(JSON.stringify(out, null, 2));
  const fs = require('fs');
  fs.writeFileSync(path.join(process.cwd(), '_tmp', 'ws-result.json'), JSON.stringify(out, null, 2), 'utf8');
  if (!Object.values(out.pass).every(Boolean)) process.exitCode = 2;
})().catch(e => { console.error('WS_TEST_FAILED', e.message); process.exit(1); });
