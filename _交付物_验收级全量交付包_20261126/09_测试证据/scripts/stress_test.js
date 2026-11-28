/* 本地压力测试：仅针对 http://127.0.0.1:3901（隔离库 e2e.db），绝不访问生产。
 * 场景：公开只读混合、鉴权只读；并发 10/50/100。
 * 产出 _tmp/stress-result.json。 */
const http = require('http');

const HOST = '127.0.0.1';
const PORT = 3901;

const PUBLIC_EPS = [
  '/v1/healthz',
  '/v1/plays/public?page=1&pageSize=20',
  '/v1/schedules/public?page=1&pageSize=20',
  '/v1/stats/public',
  '/v1/realtime/version'
];

function request(agent, path, headers = {}) {
  return new Promise(resolve => {
    const t0 = process.hrtime.bigint();
    const req = http.request({ host: HOST, port: PORT, path, method: 'GET', agent, headers }, res => {
      res.resume();
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        resolve({ status: res.statusCode, ms });
      });
    });
    req.on('error', e => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      resolve({ status: 0, ms, error: e.code || e.message });
    });
    req.end();
  });
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

async function run({ name, eps, concurrency, seconds, headers = {} }) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: concurrency });
  const stopAt = Date.now() + seconds * 1000;
  const lat = [];
  let ok = 0, non2xx = 0, errors = 0;
  const statuses = {};

  async function worker(idx) {
    let i = idx;
    while (Date.now() < stopAt) {
      const r = await request(agent, eps[i++ % eps.length], headers);
      lat.push(r.ms);
      statuses[r.status] = (statuses[r.status] || 0) + 1;
      if (r.status >= 200 && r.status < 300) ok++;
      else if (r.status === 0) errors++;
      else non2xx++;
    }
  }

  const t0 = Date.now();
  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
  const dur = (Date.now() - t0) / 1000;
  agent.destroy();

  lat.sort((a, b) => a - b);
  const total = lat.length;
  return {
    name,
    concurrency,
    seconds: dur.toFixed(2),
    total,
    ok,
    non2xx,
    errors,
    successRate: total ? +(ok / total * 100).toFixed(2) : 0,
    rps: +(total / dur).toFixed(1),
    latencyMs: {
      avg: +(lat.reduce((a, b) => a + b, 0) / Math.max(1, total)).toFixed(2),
      p50: +pct(lat, 50).toFixed(2),
      p90: +pct(lat, 90).toFixed(2),
      p95: +pct(lat, 95).toFixed(2),
      p99: +pct(lat, 99).toFixed(2),
      max: +(lat[lat.length - 1] || 0).toFixed(2)
    },
    statuses
  };
}

(async () => {
  const result = {
    target: `http://${HOST}:${PORT}`,
    note: '本地隔离环境（e2e.db 副本），非生产；只读接口为主',
    startedAt: new Date().toISOString(),
    node: process.version,
    scenarios: []
  };

  // 登录拿 token（鉴权场景）
  const loginBody = JSON.stringify({ username: 'e2e_admin', password: 'E2e@Test1234' });
  const login = await new Promise(resolve => {
    const req = http.request({
      host: HOST, port: PORT, path: '/v1/auth/login', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(loginBody) }
    }, res => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => {
        try { resolve(JSON.parse(b).data.accessToken); } catch (_) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.write(loginBody); req.end();
  });

  // 预热
  const warmAgent = new http.Agent({ keepAlive: true });
  for (let i = 0; i < 40; i++) await request(warmAgent, PUBLIC_EPS[i % PUBLIC_EPS.length]);
  warmAgent.destroy();

  for (const c of [10, 50, 100]) {
    const r = await run({ name: `公开只读混合 c=${c}`, eps: PUBLIC_EPS, concurrency: c, seconds: 10 });
    result.scenarios.push(r);
    console.log(`${r.name}: rps=${r.rps} p95=${r.latencyMs.p95}ms p99=${r.latencyMs.p99}ms success=${r.successRate}%`);
  }

  if (login) {
    const authEps = ['/v1/accounts?page=1&pageSize=20', '/v1/orders?page=1&pageSize=20', '/v1/performers?page=1&pageSize=20'];
    const r = await run({
      name: '鉴权只读混合 c=20', eps: authEps, concurrency: 20, seconds: 8,
      headers: { Authorization: `Bearer ${login}` }
    });
    result.scenarios.push(r);
    console.log(`${r.name}: rps=${r.rps} p95=${r.latencyMs.p95}ms p99=${r.latencyMs.p99}ms success=${r.successRate}%`);
  } else {
    result.scenarios.push({ name: '鉴权只读混合 c=20', skipped: 'login failed' });
  }

  result.finishedAt = new Date().toISOString();
  const fs = require('fs');
  fs.writeFileSync(require('path').join(process.cwd(), '_tmp', 'stress-result.json'), JSON.stringify(result, null, 2), 'utf8');
  console.log('WROTE _tmp/stress-result.json');
})().catch(e => { console.error('STRESS_FAILED', e); process.exit(1); });
