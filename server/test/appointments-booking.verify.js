/* ==========================================================================
 * server/test/appointments-booking.verify.js
 * 档期预约全流程 + 并发一致性 + 接口幂等 · 端到端验证脚本
 *
 *   node server/test/appointments-booking.verify.js
 *
 * 架构（与 voucher-void-integration.test.js 一致）：
 *   Phase 0  临时 SQLite（os.tmpdir，ASCII 路径）→ prisma db push →
 *            注入 DATABASE_URL / JWT 密钥 → require app → 本地 HTTP 服务
 *   Phase 1  数据准备：客户 / 订单 / 档期（票池 10） / 剧目
 *   Phase 2  幂等：同 requestId 串行重放 + 并发重放，只落一单、只扣一次名额
 *   Phase 3  全流程：我的预约 → 单条状态查询 → 后台审核 → 取消 → 重复取消
 *   Phase 4  并发：票池 3，8 并发抢约，验证不超卖、计数与落单严格一致
 *   Phase 5  实时同步：booking 域版本号递增（三端同步依据）
 *   Phase 6  清理：关服务、断连、删临时库
 *
 * 退出码：0=全部通过；2=存在失败项；3=环境准备失败
 * ========================================================================== */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execSync } = require('child_process');

const SERVER_ROOT = path.resolve(__dirname, '..');
const RUN_TAG = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const TMP_DB = path.join(os.tmpdir(), `qaxqjt-appt-${RUN_TAG}.db`);
const DB_URL = 'file:' + TMP_DB.replace(/\\/g, '/');

/* ────────────────────────── 极简断言引擎 ────────────────────────── */
const CHECKS = [];
let SEQ = 0;
function check(group, name, expected, actual, extra) {
  const pass = JSON.stringify(expected) === JSON.stringify(actual);
  CHECKS.push({ seq: ++SEQ, group, name, expected, actual, pass, note: extra || '' });
  return pass;
}
function checkTrue(group, name, cond, extra) {
  return check(group, name, true, !!cond, extra);
}

let prisma = null;
let server = null;
let BASE = '';
let TOKENS = {};
let SEED = {};

/* ────────────────────────── HTTP 客户端 ────────────────────────── */
async function req(method, p, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
  const init = { method, headers };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const res = await fetch(BASE + p, init);
  let json = null;
  try {
    json = await res.json();
  } catch (_) {
    json = null;
  }
  return { status: res.status, json };
}
const dataOf = r => (r.json && r.json.data) || null;
const codeOf = r => (r.json && r.json.error && r.json.error.code) || '';

/* ────────────────────────── Phase 0：环境准备 ────────────────────────── */
async function setup() {
  console.log('════════════════════════════════════════════════════════════');
  console.log(' 档期预约 · 全流程 / 并发 / 幂等验证  RUN ' + RUN_TAG);
  console.log('════════════════════════════════════════════════════════════');
  console.log('[Phase 0] 环境准备');
  console.log('  临时 SQLite : ' + TMP_DB);

  // ① 建表（此时 app 尚未 require，Prisma 单例还没被创建）
  execSync('node node_modules/prisma/build/index.js db push --accept-data-loss --skip-generate', {
    cwd: SERVER_ROOT,
    env: Object.assign({}, process.env, { DATABASE_URL: DB_URL }),
    stdio: 'pipe',
    timeout: 240000
  });
  console.log('  prisma db push : OK');

  // ② 注入运行配置（必须在 require config/app 之前）
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = DB_URL;
  process.env.JWT_ACCESS_SECRET = 'it-appt-access-secret-0123456789abcdef';
  process.env.JWT_REFRESH_SECRET = 'it-appt-refresh-secret-0123456789abcdef';
  process.env.LOG_LEVEL = 'error';

  // ③ 后台定时器 unref，避免阻止进程退出
  const _origSetInterval = global.setInterval;
  global.setInterval = function () {
    const h = _origSetInterval.apply(null, arguments);
    try {
      if (h && typeof h.unref === 'function') h.unref();
    } catch (_) {}
    return h;
  };

  const app = require('../src/app');
  prisma = require('../src/utils/prisma');
  const { signAccess } = require('../src/utils/crypto');
  await prisma.$queryRawUnsafe('SELECT 1');
  console.log('  PrismaClient 连接自检 OK（临时库）');

  const mk = (sub, username, role) =>
    signAccess({ sub, username, role, realName: 'IT-' + role, roles: [role] });
  TOKENS = {
    superAdmin: mk('acc_it_super', 'it_super', 'super_admin'),
    ops: mk('acc_it_ops', 'it_ops', 'ops')
  };

  server = http.createServer(app.callback());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  console.log('  HTTP 服务已起 : ' + BASE);
}

/* ────────────────────────── Phase 1：数据准备 ────────────────────────── */
async function seed() {
  console.log('[Phase 1] 数据准备');
  const ts = BigInt(Date.now());
  const future = new Date();
  future.setDate(future.getDate() + 7);
  future.setHours(19, 30, 0, 0);
  const dateStr = future.toISOString().slice(0, 10);

  const customer = await prisma.customersV1.create({
    data: {
      id: 'cus_it_' + RUN_TAG,
      customerName: '集成测试客户',
      phone: '13900000001',
      createdAt: new Date(),
      ts
    }
  });
  const order = await prisma.order.create({
    data: {
      id: 'ord_it_' + RUN_TAG,
      orderNo: 'ORDIT' + RUN_TAG,
      customerId: customer.id,
      customerName: customer.customerName,
      orderDate: new Date(),
      createdAt: new Date(),
      ts
    }
  });
  const schedule = await prisma.scheduleV2.create({
    data: {
      id: 'sch_it_' + RUN_TAG,
      scheduleNo: 'SCHIT' + RUN_TAG,
      orderId: order.id,
      status: 'scheduled',
      playTitle: '集成测试剧目',
      scheduleDateStart: future,
      scheduleDateEnd: future,
      performanceTime: '19:30',
      venueDistrict: '秦安县',
      venueAddress: '集成测试剧场',
      ticketCapacity: 10,
      ticketBooked: 0,
      createdAt: new Date(),
      ts
    }
  });
  const schedule2 = await prisma.scheduleV2.create({
    data: {
      id: 'sch_it2_' + RUN_TAG,
      scheduleNo: 'SCHIT2' + RUN_TAG,
      orderId: order.id,
      status: 'scheduled',
      playTitle: '集成测试剧目·并发场',
      scheduleDateStart: future,
      scheduleDateEnd: future,
      performanceTime: '20:30',
      venueDistrict: '秦安县',
      venueAddress: '集成测试剧场',
      ticketCapacity: 3,
      ticketBooked: 0,
      createdAt: new Date(),
      ts
    }
  });
  const play = await prisma.play.create({
    data: {
      id: 'pla_it_' + RUN_TAG,
      title: '集成测试剧目',
      createdAt: new Date(),
      ts
    }
  });

  SEED = { customer, order, schedule, schedule2, play, dateStr, future };

  const c1 = await prisma.appointment.count();
  check('P1 数据准备', '初始预约为 0', 0, c1);
  check('P1 数据准备', '票池 10 / 已占 0', { cap: 10, booked: 0 }, {
    cap: schedule.ticketCapacity,
    booked: schedule.ticketBooked
  });
  console.log('  已备：客户 / 订单 / 档期(10 名额) / 并发档期(3 名额) / 剧目');
}

/* ────────────────────────── 请求体工厂 ────────────────────────── */
function bodyOf(over) {
  return Object.assign(
    {
      customerName: '集成测试预约人',
      phone: '13900000002',
      preferredStartDate: SEED.dateStr,
      preferredEndDate: SEED.dateStr,
      performanceCount: 1,
      scheduleId: SEED.schedule.id,
      ticketCount: 1,
      packageType: 'custom',
      sourceChannel: 'miniapp',
      venueDistrict: '秦安县',
      venueAddress: '集成测试剧场',
      plays: [
        {
          playId: SEED.play.id,
          sortOrder: 1,
          performanceDate: SEED.dateStr,
          performanceTime: '19:30',
          note: '集成测试'
        }
      ]
    },
    over || {}
  );
}

/* ────────────────────────── Phase 2：幂等 ────────────────────────── */
async function phaseIdempotent() {
  const G = 'P2 接口幂等';
  console.log('[Phase 2] 幂等验证');

  const key = 'idem_seq_' + RUN_TAG;
  const b1 = bodyOf({ requestId: key, phone: '13900000002', ticketCount: 2 });
  const r1 = await req('POST', '/v1/appointments', { body: b1 });
  check(G, '首次提交 HTTP 201', 201, r1.status, 'code=' + codeOf(r1));
  const no1 = dataOf(r1) && dataOf(r1).appointmentNo;
  checkTrue(G, '首次提交返回预约号', !!no1);

  const r2 = await req('POST', '/v1/appointments', { body: b1 });
  check(G, '同 requestId 重放 HTTP 200', 200, r2.status, 'code=' + codeOf(r2));
  check(G, '重放返回同一预约号', no1, dataOf(r2) && dataOf(r2).appointmentNo);
  check(G, '重放标记 idempotent', true, r2.json && r2.json.meta && r2.json.meta.idempotent === true);

  const cntA = await prisma.appointment.count({ where: { phone: '13900000002' } });
  check(G, '重放不重复建档', 1, cntA);
  const s1 = await prisma.scheduleV2.findUnique({ where: { id: SEED.schedule.id } });
  check(G, '重放不重复占名额', 2, s1.ticketBooked);

  // 并发重放：5 个并发同 requestId，只允许落 1 单
  const key2 = 'idem_par_' + RUN_TAG;
  const b2 = bodyOf({ requestId: key2, phone: '13900000003', ticketCount: 3 });
  const results = await Promise.all(
    Array.from({ length: 5 }).map(() => req('POST', '/v1/appointments', { body: b2 }))
  );
  checkTrue(
    G,
    '并发重放全部 2xx',
    results.every(r => r.status === 200 || r.status === 201),
    results.map(r => r.status).join(',')
  );
  const nos = new Set(results.map(r => dataOf(r) && dataOf(r).appointmentNo).filter(Boolean));
  check(G, '并发重放预约号唯一', 1, nos.size);
  const cntB = await prisma.appointment.count({ where: { phone: '13900000003' } });
  check(G, '并发重放只建档 1 单', 1, cntB);
  const s2 = await prisma.scheduleV2.findUnique({ where: { id: SEED.schedule.id } });
  check(G, '并发重放只扣 3 个名额', 5, s2.ticketBooked);
  const idemAudits = await prisma.appointmentAudit.count({
    where: { actionType: 'IDEMPOTENCY_KEY', detailJson: { contains: `"requestId":"${key2}"` } }
  });
  check(G, '并发幂等记录仅 1 条', 1, idemAudits);

  SEED.idemNo = no1;
  SEED.idemConcurrentNo = [...nos][0];
}

/* ────────────────────────── Phase 3：全流程 ────────────────────────── */
async function phaseFlow() {
  const G = 'P3 预约全流程';
  console.log('[Phase 3] 我的预约 / 状态查询 / 审核 / 取消');

  const no = SEED.idemConcurrentNo;
  const phone = '13900000003';

  const mine = await req('GET', `/v1/appointments/public/mine?phone=${phone}`);
  check(G, '我的预约 HTTP 200', 200, mine.status);
  const list = (dataOf(mine) && dataOf(mine).list) || [];
  check(G, '我的预约返回 1 条', 1, list.length);
  check(G, '我的预约状态文案', '待确认', list[0] && list[0].statusText);
  check(G, '我的预约带档期摘要', SEED.schedule.id, list[0] && list[0].schedule && list[0].schedule.id);
  check(G, '档期摘要余量', 5, list[0] && list[0].schedule && list[0].schedule.remaining);

  const wrong = await req('GET', `/v1/appointments/public/${no}?phone=13900000009`);
  check(G, '手机号不匹配 HTTP 403', 403, wrong.status, 'code=' + codeOf(wrong));

  const detail = await req('GET', `/v1/appointments/public/${no}?phone=${phone}`);
  check(G, '状态查询 HTTP 200', 200, detail.status);
  const d = dataOf(detail) || {};
  check(G, '状态查询状态文案', '待确认', d.statusText);
  checkTrue(G, '状态查询含时间线', Array.isArray(d.timeline) && d.timeline.length > 0);
  check(G, '状态查询手机号脱敏', '139****0003', d.phone);

  const appt = await prisma.appointment.findFirst({ where: { appointmentNo: no } });
  SEED.apptId = appt.id;

  const t1 = await req('POST', `/v1/appointments/${appt.id}/transition`, {
    token: TOKENS.superAdmin,
    body: { to: 'confirmed', reason: '集成测试审核通过' }
  });
  check(G, '审核确认 HTTP 200', 200, t1.status, 'code=' + codeOf(t1));
  check(G, '审核后状态 confirmed', 'confirmed', dataOf(t1) && dataOf(t1).status);

  const t2 = await req('POST', `/v1/appointments/${appt.id}/transition`, {
    token: TOKENS.superAdmin,
    body: { to: 'confirmed', reason: '重复审核' }
  });
  check(G, '重复审核 HTTP 200（幂等）', 200, t2.status);
  const tAudits = await prisma.appointmentAudit.count({
    where: { appointmentId: appt.id, actionType: 'STATUS_CHANGE', toStatus: 'confirmed' }
  });
  check(G, '重复审核不重复写时间线', 1, tAudits);

  const before = await prisma.scheduleV2.findUnique({ where: { id: SEED.schedule.id } });
  const c1 = await req('POST', `/v1/appointments/public/${no}/cancel`, {
    body: { phone }
  });
  check(G, '取消预约 HTTP 200', 200, c1.status, 'code=' + codeOf(c1));
  const after = await prisma.scheduleV2.findUnique({ where: { id: SEED.schedule.id } });
  check(G, '取消后归还名额', 2, after.ticketBooked, `before=${before.ticketBooked}`);

  const c2 = await req('POST', `/v1/appointments/public/${no}/cancel`, {
    body: { phone }
  });
  check(G, '重复取消 HTTP 200（幂等）', 200, c2.status);
  check(G, '重复取消标记 idempotent', true, dataOf(c2) && dataOf(c2).idempotent === true);
  const after2 = await prisma.scheduleV2.findUnique({ where: { id: SEED.schedule.id } });
  check(G, '重复取消不二次归还名额', 2, after2.ticketBooked);

  const detail2 = await req('GET', `/v1/appointments/public/${no}?phone=${phone}`);
  check(G, '取消后状态文案', '已取消', dataOf(detail2) && dataOf(detail2).statusText);
}

/* ────────────────────────── Phase 4：并发抢约 ────────────────────────── */
async function phaseConcurrency() {
  const G = 'P4 并发票池一致性';
  console.log('[Phase 4] 8 并发抢 3 个名额');

  const requests = Array.from({ length: 8 }).map((_, i) =>
    req('POST', '/v1/appointments', {
      body: bodyOf({
        requestId: `conc_${RUN_TAG}_${i}`,
        phone: `1391000000${i}`,
        customerName: '并发测试' + i,
        scheduleId: SEED.schedule2.id,
        ticketCount: 1
      })
    })
  );
  const results = await Promise.all(requests);
  const success = results.filter(r => r.status === 200 || r.status === 201);
  const rejected = results.filter(r => codeOf(r) === 'CAPACITY_EXCEEDED');
  const unexpected = results.filter(
    r => !(r.status === 200 || r.status === 201) && codeOf(r) !== 'CAPACITY_EXCEEDED'
  );

  check(G, '成功数不超过名额', true, success.length <= 3, 'success=' + success.length);
  check(G, '名额全满即成功 3 单', 3, success.length);
  check(G, '其余明确拒绝为名额不足', 5, rejected.length);
  check(G, '无未知异常', 0, unexpected.length, unexpected.map(r => r.status + ':' + codeOf(r)).join(','));

  const s = await prisma.scheduleV2.findUnique({ where: { id: SEED.schedule2.id } });
  check(G, '票池计数不超卖', 3, s.ticketBooked);
  const cnt = await prisma.appointment.count({ where: { scheduleId: SEED.schedule2.id } });
  check(G, '落单数与扣减严格一致', s.ticketBooked, cnt);
  const nos = new Set(success.map(r => dataOf(r) && dataOf(r).appointmentNo));
  check(G, '成功单号互不重复', success.length, nos.size);
}

/* ────────────────────────── Phase 5：实时同步 ────────────────────────── */
async function phaseRealtime() {
  const G = 'P5 实时同步';
  console.log('[Phase 5] 实时版本号');

  const r = await req('GET', '/v1/realtime/version');
  check(G, '版本接口 HTTP 200', 200, r.status);
  const domains = (dataOf(r) && dataOf(r).domains) || {};
  checkTrue(G, '包含 booking 域', typeof domains.booking === 'number');
  checkTrue(G, 'booking 版本已递增', domains.booking > 0, 'booking=' + domains.booking);
  checkTrue(G, 'schedule 版本已递增', domains.schedule > 0, 'schedule=' + domains.schedule);
}

/* ────────────────────────── 清理与汇总 ────────────────────────── */
async function cleanup() {
  try {
    if (server) await new Promise(r => server.close(r));
  } catch (_) {}
  try {
    if (prisma) await prisma.$disconnect();
  } catch (_) {}
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    try {
      fs.unlinkSync(TMP_DB + suffix);
    } catch (_) {}
  }
}

(async function main() {
  const C = { R: '\x1b[31m', G: '\x1b[32m', Y: '\x1b[33m', BLD: '\x1b[1m', CLR: '\x1b[0m' };
  let fatal = null;
  try {
    await setup();
  } catch (e) {
    console.error(C.R + '❌ FATAL 环境准备失败：' + (e && e.stack ? e.stack : e) + C.CLR);
    process.exit(3);
  }
  try {
    await seed();
    await phaseIdempotent();
    await phaseFlow();
    await phaseConcurrency();
    await phaseRealtime();
  } catch (e) {
    fatal = e;
    console.error(C.R + '❌ 执行期异常：' + (e && e.stack ? e.stack : e) + C.CLR);
  }
  await cleanup();

  const groups = {};
  CHECKS.forEach(c => {
    (groups[c.group] = groups[c.group] || []).push(c);
  });
  let pass = 0;
  console.log('');
  for (const g of Object.keys(groups)) {
    const list = groups[g];
    const ok = list.filter(c => c.pass).length;
    console.log(C.BLD + '── ' + g + '  ' + ok + '/' + list.length + ' ──' + C.CLR);
    list.forEach(c => {
      console.log(
        (c.pass ? C.G + '  ✅' + C.CLR : C.R + '  ❌' + C.CLR) +
          ' ' +
          c.name +
          (c.pass
            ? ''
            : '\n' + C.Y + '       预期=' + JSON.stringify(c.expected) + '  实际=' + JSON.stringify(c.actual) + C.CLR + (c.note ? '  (' + c.note + ')' : ''))
      );
      if (c.pass) pass++;
    });
    console.log('');
  }
  const total = CHECKS.length;
  const allPass = pass === total && !fatal;
  console.log('═'.repeat(64));
  console.log(
    (allPass ? C.G + C.BLD + '✅ 档期预约验证 TOTAL ' : C.R + C.BLD + '❌ 档期预约验证 TOTAL ') +
      pass + '/' + total + ' PASS' + C.CLR
  );
  console.log('═'.repeat(64) + '\n');
  process.exitCode = allPass ? 0 : 2;
  setTimeout(() => process.exit(allPass ? 0 : 2), 1500).unref();
})();
