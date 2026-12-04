'use strict';

/**
 * 三期演示数据：2 笔订单，满足统计卡口径
 *   - 待处理 1 单：¥46,000，未付款
 *   - 已完成 1 单：¥68,000，已付 ¥68,000
 *   合计 ¥114,000 / 已付 ¥68,000；完成率 50%；已收比例约 60%
 *
 * 幂等：按 orderNo upsert，可重复执行。
 * 运行：node prisma/seed-demo-orders.js
 */
require('dotenv').config();
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

const CUSTOMER = {
  id: 'demo-cust-qax-2026',
  customerType: 'organization',
  customerName: '秦安县文旅投资有限公司',
  organization: '秦安县文旅投资有限公司',
  contactPerson: '王主任',
  phone: '13800001234',
  region: '甘肃省天水市秦安县',
  sourceChannel: 'demo_seed',
  level: 'A',
  status: 'active'
};

const ORDERS = [
  {
    id: 'demo-ord-qax-2026-001',
    orderNo: 'DEMO-2026-001',
    status: 'pending',
    totalAmount: 46000,
    finalAmount: 46000,
    paidAmount: 0,
    performanceStartDate: new Date('2026-10-12T00:00:00+08:00'),
    performanceEndDate: new Date('2026-10-12T00:00:00+08:00'),
    performanceCount: 1,
    venueFullAddress: '秦安县兴国镇文化广场',
    specialRequirements: '庙会包场，需 3 场连演',
    internalRemark: '演示数据：待处理订单'
  },
  {
    id: 'demo-ord-qax-2026-002',
    orderNo: 'DEMO-2026-002',
    status: 'completed',
    totalAmount: 68000,
    finalAmount: 68000,
    paidAmount: 68000,
    performanceStartDate: new Date('2026-08-20T00:00:00+08:00'),
    performanceEndDate: new Date('2026-08-21T00:00:00+08:00'),
    performanceCount: 2,
    venueFullAddress: '秦安县大剧院',
    specialRequirements: '商业演出，两场',
    internalRemark: '演示数据：已完成订单',
    completedDate: new Date('2026-08-21T12:00:00+08:00')
  }
];

async function main() {
  const ts = BigInt(Date.now());
  await prisma.customersV1.upsert({
    where: { id: CUSTOMER.id },
    update: { customerName: CUSTOMER.customerName, phone: CUSTOMER.phone, ts },
    create: {
      ...CUSTOMER,
      totalOrdersCount: ORDERS.length,
      totalOrdersAmount: ORDERS.reduce((sum, o) => sum + o.totalAmount, 0),
      firstContactDate: new Date('2026-08-01T00:00:00+08:00'),
      createdBy: 'demo_seed',
      createdAt: new Date(),
      updatedAt: new Date(),
      ts
    }
  });

  let created = 0;
  let updated = 0;
  for (const order of ORDERS) {
    const payload = {
      orderType: 'performance',
      status: order.status,
      customerId: CUSTOMER.id,
      customerName: CUSTOMER.customerName,
      organization: CUSTOMER.organization,
      phone: CUSTOMER.phone,
      orderDate: order.performanceStartDate,
      totalAmount: order.totalAmount,
      discountAmount: 0,
      finalAmount: order.finalAmount,
      paidAmount: order.paidAmount,
      performanceStartDate: order.performanceStartDate,
      performanceEndDate: order.performanceEndDate,
      performanceCount: order.performanceCount,
      venueFullAddress: order.venueFullAddress,
      specialRequirements: order.specialRequirements,
      internalRemark: order.internalRemark,
      completedDate: order.completedDate || null,
      createdBy: 'demo_seed',
      ts
    };
    const existing = await prisma.order.findUnique({ where: { orderNo: order.orderNo } });
    if (existing) {
      await prisma.order.update({ where: { orderNo: order.orderNo }, data: payload });
      updated += 1;
    } else {
      await prisma.order.create({
        data: {
          id: order.id,
          orderNo: order.orderNo,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...payload
        }
      });
      created += 1;
    }
  }

  process.stdout.write(
    `[seed-demo-orders] 完成：新增 ${created} 单，更新 ${updated} 单；合计 ¥114,000 / 已付 ¥68,000\n`
  );
}

main()
  .catch(err => {
    console.error('[seed-demo-orders] 失败：', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
