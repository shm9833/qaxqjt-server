'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { PrismaClient } = require('@prisma/client');

const ORDER_NOS = ['ORD2612030039FTHJ', 'ORD26120300363RWD'];
const ORDER_IDS = ['ord_lOMamBixpThv', 'ord_RFWM4BMnI5o'];
const APPT_NOS = ['APT202612030036HM38', 'APT202612030039WA-9'];
const APPT_IDS = ['apt_wtFHQO1gQqRNJB', 'apt_JH4wRRisD8YN'];
const CUS_IDS = ['cus_1YfadXPdtXQn', 'cus_51LZhqffhb'];
// 如需按手机号补充校验，运行前设置 VERIFY_PHONES=phone1,phone2；默认不写入任何手机号
const PHONES = (process.env.VERIFY_PHONES || '')
  .split(',')
  .map(v => v.trim())
  .filter(Boolean);

async function check(p, label) {
  const orders = await p.order.count({ where: { orderNo: { in: ORDER_NOS } } });
  const appts = await p.appointment.count({ where: { appointmentNo: { in: APPT_NOS } } });
  const customers = await p.customersV1.count({ where: { id: { in: CUS_IDS } } });
  const messages = await p.message.count({
    where: {
      OR: [
        { bizId: { in: [...ORDER_IDS, ...APPT_IDS] } },
        { userType: 'customer', userId: { in: [...CUS_IDS, ...PHONES] } }
      ]
    }
  });
  const audits = await p.auditLog.count({
    where: {
      OR: [
        { targetId: { in: [...ORDER_IDS, ...ORDER_NOS, ...CUS_IDS, ...APPT_IDS, ...APPT_NOS] } },
        ...ORDER_NOS.map(n => ({ detailJson: { contains: n } }))
      ]
    }
  });
  const totals = {
    orders: await p.order.count(),
    appointments: await p.appointment.count(),
    customers: await p.customersV1.count(),
    messages: await p.message.count(),
    auditLogs: await p.auditLog.count()
  };
  console.log(
    label +
      ' ' +
      JSON.stringify({
        targetOrders: orders,
        targetAppointments: appts,
        targetCustomers: customers,
        targetMessages: messages,
        targetAudits: audits,
        totals
      })
  );
  return { orders, appts, customers, messages, audits };
}

(async () => {
  const live = new PrismaClient();
  const liveResult = await check(live, 'LIVE');
  await live.$disconnect();

  const backupUrl = 'file:C:/qaxqjt-server/prisma/backups/dev.db.bak-clean-20261203165819';
  const backup = new PrismaClient({ datasources: { db: { url: backupUrl } } });
  const backupResult = await check(backup, 'BACKUP');
  await backup.$disconnect();

  const liveClean =
    liveResult.orders === 0 &&
    liveResult.appts === 0 &&
    liveResult.customers === 0 &&
    liveResult.messages === 0 &&
    liveResult.audits === 0;
  const backupHasData =
    backupResult.orders === 2 &&
    backupResult.appts === 2 &&
    backupResult.customers === 2 &&
    backupResult.messages === 16 &&
    backupResult.audits === 8;

  console.log('LIVE_CLEAN=' + liveClean);
  console.log('BACKUP_HAS_DATA=' + backupHasData);
  if (!liveClean || !backupHasData) process.exitCode = 1;
})().catch(e => {
  console.error('VERIFY_FAIL ' + e.message);
  process.exitCode = 1;
});
