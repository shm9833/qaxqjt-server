'use strict';

/**
 * scripts/verify-data-retention.js —— 归档与过期清理口径验证
 *
 * 覆盖：
 *  1. 归档：取消后写入 archivedAt / purgeAfter（保留期来自配置）
 *  2. 到期未支付、无流水订单：物理删除并写审计
 *  3. 已支付订单：只归档不删除
 *  4. 有收款流水的订单：只归档不删除
 *  5. 保留期内：不删除
 *  6. 有关联订单的预约：不删除（保护引用）
 *  7. 重复执行：不二次删除、不重复写审计（幂等）
 *
 * 使用独立临时库 prisma/test-data-retention.db，不触碰 dev.db / 生产库。
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const SERVER_DIR = path.join(__dirname, '..');
const DB_FILE = path.join(SERVER_DIR, 'prisma', 'test-data-retention.db');
process.env.DATABASE_URL = 'file:./test-data-retention.db';
process.env.NODE_ENV = 'test';

[DB_FILE, `${DB_FILE}-journal`, `${DB_FILE}-wal`, `${DB_FILE}-shm`].forEach(f => { try { fs.unlinkSync(f); } catch (_) {} });

const prismaCli = path.join(SERVER_DIR, 'node_modules', 'prisma', 'build', 'index.js');
execFileSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate', '--accept-data-loss'], {
  cwd: SERVER_DIR, env: process.env, stdio: 'ignore'
});

const prisma = require('../src/utils/prisma');
const retention = require('../src/services/data-retention');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' -> ' + JSON.stringify(extra) : '')); }
}
const now = new Date();
const past = new Date(now.getTime() - 24 * 3600 * 1000);
const future = new Date(now.getTime() + 6 * 24 * 3600 * 1000);
const ts = BigInt(Date.now());

async function seed() {
  await prisma.customersV1.create({ data: { id: 'cus_t1', customerName: '归档测试客户', phone: '13900000001', ts } });
  const appt = (id, no, extra = {}) => prisma.appointment.create({
    data: {
      id, appointmentNo: no, customerId: 'cus_t1', customerName: '归档测试客户', phone: '13900000001',
      preferredStartDate: now, ticketCount: 1, status: 'cancelled', archivedAt: past, purgeAfter: past, ts, ...extra
    }
  });
  const order = (id, no, extra = {}) => prisma.order.create({
    data: {
      id, orderNo: no, customerId: 'cus_t1', customerName: '归档测试客户', phone: '13900000001',
      orderDate: now, totalAmount: 100, finalAmount: 100, paidAmount: 0, status: 'cancelled',
      archivedAt: past, purgeAfter: past, ts, ...extra
    }
  });
  await appt('apt_t_purge', 'APTT-PURGE');
  await appt('apt_t_keep', 'APTT-KEEP', { purgeAfter: future });
  await order('ord_t_purge', 'ORDT-PURGE');
  await order('ord_t_paid', 'ORDT-PAID', { paidAmount: 100 });
  await order('ord_t_flow', 'ORDT-FLOW');
  await order('ord_t_future', 'ORDT-FUTURE', { purgeAfter: future });
  await prisma.finPaymentV1.create({
    data: { id: 'pay_t1', orderId: 'ord_t_flow', payNo: 'PAYT1', payDate: now, payChannel: 'cash', payType: 'in', amount: 100, ts }
  });
  // 有关联订单的到期预约（保护引用，不删）
  await appt('apt_t_linked', 'APTT-LINKED');
  await order('ord_t_linked', 'ORDT-LINKED', { appointmentId: 'apt_t_linked', status: 'draft', purgeAfter: null, archivedAt: null });
}

(async () => {
  try {
    await seed();

    console.log('[1] 归档字段写入');
    await retention.archiveAppointment(prisma, 'apt_t_keep2');
    await prisma.appointment.create({
      data: { id: 'apt_t_keep2', appointmentNo: 'APTT-KEEP2', customerId: 'cus_t1', customerName: 'x', phone: '1',
        preferredStartDate: now, ticketCount: 1, status: 'cancelled', ts }
    }).catch(() => {});
    await retention.archiveAppointment(prisma, 'apt_t_keep2');
    const a2 = await prisma.appointment.findUnique({ where: { id: 'apt_t_keep2' } });
    check('预约归档写入 archivedAt', !!a2.archivedAt);
    check('预约归档写入 purgeAfter 且约等于 now+7 天', a2.purgeAfter && Math.abs(a2.purgeAfter.getTime() - (Date.now() + 7 * 864e5)) < 60000);
    check('保留期读取为 7 天', retention.retentionMs() === 7 * 864e5, retention.retentionMs());

    console.log('[2] 第一次扫描');
    const r1 = await retention.sweep({ now });
    check('删除到期预约 1 条（有关联订单的跳过）', r1.appointmentsDeleted === 1, r1.appointmentsDeleted);
    check('删除到期未支付订单 1 条', r1.ordersDeleted === 1, r1.ordersDeleted);
    check('跳过已支付/有流水订单 2 条', r1.ordersSkipped === 2, r1.ordersSkipped);
    check('到期预约已物理删除', !(await prisma.appointment.findUnique({ where: { id: 'apt_t_purge' } })));
    check('到期订单已物理删除', !(await prisma.order.findUnique({ where: { id: 'ord_t_purge' } })));
    check('已支付订单保留', !!(await prisma.order.findUnique({ where: { id: 'ord_t_paid' } })));
    check('有流水订单保留', !!(await prisma.order.findUnique({ where: { id: 'ord_t_flow' } })));
    check('未到期订单保留', !!(await prisma.order.findUnique({ where: { id: 'ord_t_future' } })));
    check('未到期预约保留', !!(await prisma.appointment.findUnique({ where: { id: 'apt_t_keep' } })));
    check('有关联订单的预约保留', !!(await prisma.appointment.findUnique({ where: { id: 'apt_t_linked' } })));

    console.log('[3] 审计留痕');
    const audits = await prisma.auditLog.findMany({ where: { action: 'RETENTION_PURGE' } });
    check('删除前写入 2 条审计（预约+订单）', audits.length === 2, audits.length);
    check('审计含预约号', audits.some(a => a.targetId === 'APTT-PURGE'));
    check('审计含订单号', audits.some(a => a.targetId === 'ORDT-PURGE'));

    console.log('[4] 重复执行幂等');
    const r2 = await retention.sweep({ now });
    check('第二次扫描删除 0 条', r2.appointmentsDeleted === 0 && r2.ordersDeleted === 0, r2);
    const audits2 = await prisma.auditLog.count({ where: { action: 'RETENTION_PURGE' } });
    check('审计条数未增加', audits2 === 2, audits2);

    console.log('[5] 开关关闭时不执行');
    await prisma.setting.create({ data: { id: 'sett_retention_enabled', key: 'RETENTION_ENABLED', value: 'false', group: 'data_retention', isPublic: false, ts } });
    const runtimeConfig = require('../src/services/runtime-config');
    await runtimeConfig.reload();
    const r3 = await retention.sweep({ now });
    check('关闭后不删除', r3.enabled === false && r3.appointmentsDeleted === 0 && r3.ordersDeleted === 0, r3);
  } catch (e) {
    fail++;
    console.log('  ERROR ' + e.stack);
  } finally {
    console.log('\n结果：PASS ' + pass + ' / FAIL ' + fail);
    await prisma.$disconnect();
    [DB_FILE, `${DB_FILE}-journal`, `${DB_FILE}-wal`, `${DB_FILE}-shm`].forEach(f => { try { fs.unlinkSync(f); } catch (_) {} });
    process.exit(fail === 0 ? 0 : 1);
  }
})();
