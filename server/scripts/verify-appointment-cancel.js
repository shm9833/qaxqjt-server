'use strict';

/**
 * scripts/verify-appointment-cancel.js —— 预约取消链路一致性验证
 *
 * 覆盖：
 *  1. 后台状态推进 pending → cancelled：状态、票池归还、关联草稿订单关闭、审计留痕
 *  2. 重复取消幂等：不二次扣减名额、不重复写审计
 *  3. cancelled → pending 重新待审：名额重新占用
 *  4. pending → rejected：名额归还并记录驳回原因
 *  5. 小程序自助取消：状态、票池、草稿订单三处一致
 *  6. 重新激活超容量：拒绝并给出明确错误
 *
 * 使用独立临时 SQLite 库（prisma/test-appt-cancel.db），不触碰 dev.db / 生产库。
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const SERVER_DIR = path.join(__dirname, '..');
const DB_FILE = path.join(SERVER_DIR, 'prisma', 'test-appt-cancel.db');
process.env.DATABASE_URL = 'file:./test-appt-cancel.db';
process.env.NODE_ENV = 'test';

const REMOVE_FILES = [DB_FILE, `${DB_FILE}-journal`, `${DB_FILE}-wal`, `${DB_FILE}-shm`];
REMOVE_FILES.forEach(f => { try { fs.unlinkSync(f); } catch (_) { /* 不存在则忽略 */ } });

const prismaCli = path.join(SERVER_DIR, 'node_modules', 'prisma', 'build', 'index.js');
execFileSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate', '--accept-data-loss'], {
  cwd: SERVER_DIR,
  env: process.env,
  stdio: 'ignore'
});

const prisma = require('../src/utils/prisma');
const appointments = require('../src/controllers/appointments');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${extra ? ' -> ' + JSON.stringify(extra) : ''}`);
  }
}

function mockCtx({ body = {}, params = {} } = {}) {
  return {
    params,
    request: { body },
    state: { user: { sub: 'test_admin', username: 'test_admin', realName: '测试管理员' } },
    ip: '127.0.0.1',
    headers: { 'user-agent': 'verify-appointment-cancel' },
    get(key) {
      return this.headers[String(key).toLowerCase()] || '';
    }
  };
}

const ts = () => BigInt(Date.now());

async function seed() {
  await prisma.order.create({
    data: {
      id: 'ord_seed_base',
      orderNo: 'ORDTESTBASE01',
      status: 'confirmed',
      customerId: 'cust_1',
      customerName: '测试客户',
      orderDate: new Date(),
      ts: ts()
    }
  });
  await prisma.scheduleV2.create({
    data: {
      id: 'sched_test_1',
      scheduleNo: 'SCHTEST0001',
      orderId: 'ord_seed_base',
      status: 'scheduled',
      scheduleDateStart: new Date(),
      scheduleDateEnd: new Date(),
      ticketCapacity: 100,
      ticketBooked: 5,
      ts: ts()
    }
  });
  await prisma.appointment.create({
    data: {
      id: 'appt_test_1',
      appointmentNo: 'APTTEST0001',
      status: 'pending',
      customerId: 'cust_1',
      customerName: '测试客户',
      phone: '13800000001',
      preferredStartDate: new Date(),
      scheduleId: 'sched_test_1',
      ticketCount: 3,
      ts: ts()
    }
  });
  await prisma.order.create({
    data: {
      id: 'ord_linked_1',
      orderNo: 'ORDTESTLINK01',
      status: 'draft',
      customerId: 'cust_1',
      customerName: '测试客户',
      appointmentId: 'appt_test_1',
      orderDate: new Date(),
      ts: ts()
    }
  });
}

async function booked() {
  const s = await prisma.scheduleV2.findUnique({ where: { id: 'sched_test_1' } });
  return Number(s.ticketBooked || 0);
}

async function auditCount(id) {
  return prisma.appointmentAudit.count({ where: { appointmentId: id } });
}

(async () => {
  await seed();

  /* ---------- 1. 后台取消：状态 + 票池 + 草稿订单 + 审计 ---------- */
  console.log('\n[1] 后台 transition pending → cancelled');
  const ctx1 = mockCtx({ params: { id: 'appt_test_1' }, body: { to: 'cancelled', reason: '测试取消' } });
  await appointments.transition(ctx1);
  const appt1 = await prisma.appointment.findUnique({ where: { id: 'appt_test_1' } });
  const order1 = await prisma.order.findUnique({ where: { id: 'ord_linked_1' } });
  check('预约状态为 cancelled', appt1.status === 'cancelled', { status: appt1.status });
  check('票池归还 3（5 → 2）', (await booked()) === 2, { booked: await booked() });
  check('关联草稿订单同步取消', order1.status === 'cancelled', { status: order1.status });
  check('写入 1 条状态审计', (await auditCount('appt_test_1')) === 1);

  /* ---------- 2. 重复取消幂等 ---------- */
  console.log('\n[2] 重复取消幂等');
  const ctx2 = mockCtx({ params: { id: 'appt_test_1' }, body: { to: 'cancelled' } });
  await appointments.transition(ctx2);
  check('票池不二次扣减（仍为 2）', (await booked()) === 2, { booked: await booked() });
  check('审计不重复写入（仍为 1）', (await auditCount('appt_test_1')) === 1);

  /* ---------- 3. 重新待审：名额重新占用 ---------- */
  console.log('\n[3] cancelled → pending 重新待审');
  const ctx3 = mockCtx({ params: { id: 'appt_test_1' }, body: { to: 'pending', reason: '重新审核' } });
  await appointments.transition(ctx3);
  const appt3 = await prisma.appointment.findUnique({ where: { id: 'appt_test_1' } });
  check('预约状态回到 pending', appt3.status === 'pending', { status: appt3.status });
  check('票池重新占用 3（2 → 5）', (await booked()) === 5, { booked: await booked() });

  /* ---------- 4. 驳回：名额归还 + 原因 ---------- */
  console.log('\n[4] pending → rejected');
  const ctx4 = mockCtx({ params: { id: 'appt_test_1' }, body: { to: 'rejected', reason: '档期冲突' } });
  await appointments.transition(ctx4);
  const appt4 = await prisma.appointment.findUnique({ where: { id: 'appt_test_1' } });
  check('预约状态为 rejected', appt4.status === 'rejected', { status: appt4.status });
  check('驳回原因已记录', appt4.rejectReason === '档期冲突', { reason: appt4.rejectReason });
  check('票池归还 3（5 → 2）', (await booked()) === 2, { booked: await booked() });

  /* ---------- 5. 小程序自助取消 ---------- */
  console.log('\n[5] 小程序 publicCancel');
  await prisma.scheduleV2.update({ where: { id: 'sched_test_1' }, data: { ticketBooked: { increment: 2 } } });
  await prisma.appointment.create({
    data: {
      id: 'appt_test_2',
      appointmentNo: 'APTTEST0002',
      status: 'confirmed',
      customerId: 'cust_1',
      customerName: '测试客户2',
      phone: '13800000002',
      preferredStartDate: new Date(),
      scheduleId: 'sched_test_1',
      ticketCount: 2,
      ts: ts()
    }
  });
  await prisma.order.create({
    data: {
      id: 'ord_linked_2',
      orderNo: 'ORDTESTLINK02',
      status: 'draft',
      customerId: 'cust_1',
      customerName: '测试客户2',
      appointmentId: 'appt_test_2',
      orderDate: new Date(),
      ts: ts()
    }
  });
  const before5 = await booked();
  const ctx5 = mockCtx({ params: { no: 'APTTEST0002' }, body: { phone: '13800000002' } });
  await appointments.publicCancel(ctx5);
  const appt5 = await prisma.appointment.findUnique({ where: { id: 'appt_test_2' } });
  const order5 = await prisma.order.findUnique({ where: { id: 'ord_linked_2' } });
  check('预约状态为 cancelled', appt5.status === 'cancelled', { status: appt5.status });
  check('票池归还 2', (await booked()) === before5 - 2, { before: before5, after: await booked() });
  check('关联草稿订单同步取消', order5.status === 'cancelled', { status: order5.status });
  check('手机号不匹配被拒绝', await (async () => {
    try {
      await appointments.publicCancel(mockCtx({ params: { no: 'APTTEST0002' }, body: { phone: '13900000000' } }));
      return false;
    } catch (e) {
      return e.code === 'FORBIDDEN' || /手机号/.test(e.message || '');
    }
  })());

  /* ---------- 6. 重新激活超容量 ---------- */
  console.log('\n[6] 重新激活超容量应被拒绝');
  await prisma.appointment.create({
    data: {
      id: 'appt_test_3',
      appointmentNo: 'APTTEST0003',
      status: 'cancelled',
      customerId: 'cust_1',
      customerName: '测试客户3',
      phone: '13800000003',
      preferredStartDate: new Date(),
      scheduleId: 'sched_test_1',
      ticketCount: 5,
      ts: ts()
    }
  });
  await prisma.scheduleV2.update({ where: { id: 'sched_test_1' }, data: { ticketBooked: 99 } });
  let overCapacity = false;
  try {
    await appointments.transition(mockCtx({ params: { id: 'appt_test_3' }, body: { to: 'pending' } }));
  } catch (e) {
    overCapacity = e.code === 'UNPROCESSABLE' || /余量不足/.test(e.message || '');
  }
  check('超容量时拒绝重新激活', overCapacity);
  check('被拒绝时状态与票池未变', await (async () => {
    const a = await prisma.appointment.findUnique({ where: { id: 'appt_test_3' } });
    return a.status === 'cancelled' && (await booked()) === 99;
  })());

  /* ---------- 汇总 ---------- */
  console.log(`\n结果：PASS ${pass} / FAIL ${fail}`);
  await prisma.$disconnect();
  REMOVE_FILES.forEach(f => { try { fs.unlinkSync(f); } catch (_) { /* ignore */ } });
  process.exit(fail === 0 ? 0 : 1);
})().catch(async err => {
  console.error('执行异常：', err);
  try { await prisma.$disconnect(); } catch (_) { /* ignore */ }
  REMOVE_FILES.forEach(f => { try { fs.unlinkSync(f); } catch (_) { /* ignore */ } });
  process.exit(1);
});
