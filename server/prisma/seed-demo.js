'use strict';

/**
 * prisma/seed-demo.js —— 前端开发联调用 Mock 数据（仅本地/测试环境）
 *
 * 用法：
 *   npm run db:seed:demo          # 幂等写入演示数据
 *   npm run db:seed:demo:clean    # 按 demo_ 前缀清理演示数据
 *
 * 覆盖：剧目分类 / 演员 / 剧目 / 剧目演员表 / 资讯 / 客户 / 预约 / 订单+收款 /
 *       档期+场地 / 演员表+阵容 / 票务(场馆/活动/场次/票种/座位)
 *
 * 安全约束：NODE_ENV=production 或 DATABASE_URL 指向 prod.db 时直接拒绝执行，
 *          确需强制写入请显式设置 SEED_DEMO_FORCE=1。
 */

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();
const now = Date.now();
const ts = BigInt(now);

const DAY = 24 * 60 * 60 * 1000;
const day = (offset, hour = 0) => new Date(new Date().setHours(hour, 0, 0, 0) + offset * DAY);

function assertSafeEnv() {
  const url = process.env.DATABASE_URL || '';
  const isProdDb = /prod\.db/i.test(url);
  if ((process.env.NODE_ENV === 'production' || isProdDb) && process.env.SEED_DEMO_FORCE !== '1') {
    console.error('[seed-demo] 已拒绝执行：当前为生产环境或 DATABASE_URL 指向 prod.db。');
    console.error('[seed-demo] 如确需写入，请显式设置 SEED_DEMO_FORCE=1。');
    process.exit(1);
  }
}

// ---------------------------------------------------------------- 基础字典

const categories = [
  ['pcat_demo_traditional', '传统本戏', 10],
  ['pcat_demo_folds', '经典折子戏', 20],
  ['pcat_demo_red', '红色现代戏', 30],
  ['pcat_demo_new_history', '新编历史剧', 40],
  ['pcat_demo_myth', '神话戏', 50]
];

const performers = [
  ['demo_pf_01', 'DEMO001', '张建国', '男', 'A+', '老生', 260],
  ['demo_pf_02', 'DEMO002', '李秀兰', '女', 'A+', '正旦', 240],
  ['demo_pf_03', 'DEMO003', '王海涛', '男', 'A', '花脸', 200],
  ['demo_pf_04', 'DEMO004', '赵玉梅', '女', 'A', '小旦', 200],
  ['demo_pf_05', 'DEMO005', '刘志强', '男', 'B', '丑角', 160],
  ['demo_pf_06', 'DEMO006', '陈晓燕', '女', 'B', '老旦', 160],
  ['demo_pf_07', 'DEMO007', '马文斌', '男', 'B', '武生', 170],
  ['demo_pf_08', 'DEMO008', '孙丽华', '女', 'C', '刀马旦', 140],
  ['demo_pf_09', 'DEMO009', '周天明', '男', 'A', '鼓师', 210],
  ['demo_pf_10', 'DEMO010', '吴春霞', '女', 'C', '服装', 120]
];

const plays = [
  ['demo_play_01', 'DEMO-P001', '火焰驹', '传统本戏', 150, '佚名', true,
    '黄桂英与李彦贵患难相守，义仆艾谦策马火焰驹千里传信，终得昭雪团圆。'],
  ['demo_play_02', 'DEMO-P002', '三滴血', '传统本戏', 140, '范紫东', true,
    '以滴血认亲的荒诞判案为引，讽喻旧时官僚主义，唱腔诙谐、行当齐全。'],
  ['demo_play_03', 'DEMO-P003', '周仁回府', '经典折子戏', 120, '佚名', false,
    '周仁为救义兄之妻舍亲取义，一折「悔路」唱做并重，是须生看家戏。'],
  ['demo_play_04', 'DEMO-P004', '窦娥冤', '经典折子戏', 130, '关汉卿', false,
    '窦娥蒙冤临刑发下三桩誓愿，六月飞雪、血溅白练，悲怆动人。'],
  ['demo_play_05', 'DEMO-P005', '铡美案', '传统本戏', 160, '佚名', true,
    '陈世美负心杀妻，包拯不畏权贵开铡问斩，秦腔花脸经典。'],
  ['demo_play_06', 'DEMO-P006', '赵氏孤儿', '新编历史剧', 155, '纪君祥', false,
    '程婴舍子救孤，十六年忍辱负重，终使真相大白。'],
  ['demo_play_07', 'DEMO-P007', '红灯记', '红色现代戏', 145, '集体创作', true,
    '李玉和一家三代前赴后继护送密电码，革命现代戏代表作。'],
  ['demo_play_08', 'DEMO-P008', '八仙过海', '神话戏', 110, '佚名', false,
    '八仙各显神通渡东海，武戏翻打精彩，适合庙会广场演出。']
];

const castPlan = [
  ['demo_play_01', [['demo_pf_01', '李彦贵', '主演'], ['demo_pf_02', '黄桂英', '主演'], ['demo_pf_05', '艾谦', '配角']]],
  ['demo_play_02', [['demo_pf_01', '晋信书', '主演'], ['demo_pf_04', '李晚春', '主演'], ['demo_pf_05', '周仁瑞', '配角']]],
  ['demo_play_03', [['demo_pf_01', '周仁', '主演'], ['demo_pf_02', '李兰英', '主演']]],
  ['demo_play_04', [['demo_pf_02', '窦娥', '主演'], ['demo_pf_03', '张驴儿', '配角'], ['demo_pf_06', '蔡婆', '配角']]],
  ['demo_play_05', [['demo_pf_03', '包拯', '主演'], ['demo_pf_04', '秦香莲', '主演'], ['demo_pf_07', '韩琪', '配角']]],
  ['demo_play_06', [['demo_pf_01', '程婴', '主演'], ['demo_pf_03', '屠岸贾', '主演'], ['demo_pf_08', '庄姬', '配角']]],
  ['demo_play_07', [['demo_pf_07', '李玉和', '主演'], ['demo_pf_06', '李奶奶', '主演'], ['demo_pf_04', '李铁梅', '主演']]],
  ['demo_play_08', [['demo_pf_07', '吕洞宾', '主演'], ['demo_pf_08', '何仙姑', '主演'], ['demo_pf_05', '铁拐李', '配角']]]
];

const contents = [
  ['demo_ct_01', 'news', '秦剧团 2026 年冬季巡演启动', '走进 12 个乡镇，送上 30 场惠民演出'],
  ['demo_ct_02', 'news', '《火焰驹》复排完成 首演获好评', '经典传统本戏焕新登场'],
  ['demo_ct_03', 'news', '青年演员培训班开班', '夯实基本功 传承秦腔艺术'],
  ['demo_ct_04', 'notice', '关于线上预约系统升级的公告', '预约、改期、退订流程优化说明'],
  ['demo_ct_05', 'notice', '冬季演出安排及观演须知', '请观众提前 30 分钟入场'],
  ['demo_ct_06', 'gallery', '舞台瞬间：秦腔脸谱与行头', '记录台前幕后的精彩片段']
];

const customers = [
  ['demo_cust_01', 'organization', '陇城镇庙会理事会', '陇城镇庙会理事会', '王会长', '13900001001', '秦安县陇城镇', '庙会包场'],
  ['demo_cust_02', 'organization', '秦安县文旅投资有限公司', '秦安县文旅投资有限公司', '刘经理', '13900001002', '秦安县兴国镇', '文旅演出'],
  ['demo_cust_03', 'organization', '兴国镇第一小学', '兴国镇第一小学', '张老师', '13900001003', '秦安县兴国镇', '校园巡演'],
  ['demo_cust_04', 'personal', '李建民', null, '李建民', '13900001004', '秦安县西川镇', '电话咨询'],
  ['demo_cust_05', 'personal', '赵秀英', null, '赵秀英', '13900001005', '秦安县郭嘉镇', '微信预约'],
  ['demo_cust_06', 'organization', '天水市文化馆', '天水市文化馆', '陈主任', '13900001006', '天水市秦州区', '合作单位']
];

const appointments = [
  ['demo_appt_01', 'DEMO-APPT-0001', 'pending', 'demo_cust_01', '陇城镇庙会理事会', '13900001001', 5, 2, '庙会包场', 8000],
  ['demo_appt_02', 'DEMO-APPT-0002', 'confirmed', 'demo_cust_02', '秦安县文旅投资有限公司', '13900001002', 12, 1, '文旅演出', 26000],
  ['demo_appt_03', 'DEMO-APPT-0003', 'pending', 'demo_cust_03', '兴国镇第一小学', '13900001003', 18, 1, '校园巡演', 5000],
  ['demo_appt_04', 'DEMO-APPT-0004', 'confirmed', 'demo_cust_06', '天水市文化馆', '13900001006', 25, 2, '定制', 32000]
];

const orders = [
  ['demo_order_01', 'DEMO-ORD-0001', 'confirmed', 'demo_cust_01', '陇城镇庙会理事会', '13900001001', 8000, 0, 8000, 2400, 5, 6],
  ['demo_order_02', 'DEMO-ORD-0002', 'partial_paid', 'demo_cust_02', '秦安县文旅投资有限公司', '13900001002', 26000, 1000, 25000, 10000, 12, 12],
  ['demo_order_03', 'DEMO-ORD-0003', 'paid', 'demo_cust_04', '李建民', '13900001004', 6000, 0, 6000, 6000, 20, 21],
  ['demo_order_04', 'DEMO-ORD-0004', 'performance', 'demo_cust_06', '天水市文化馆', '13900001006', 32000, 2000, 30000, 30000, 25, 26]
];

const schedules = [
  ['demo_sched_01', 'DEMO-SCH-0001', 'demo_order_01', 'demo_play_01', '火焰驹', 5, '日场', '陇城镇张沟村文化广场', 1200, 500, 120],
  ['demo_sched_02', 'DEMO-SCH-0002', 'demo_order_02', 'demo_play_05', '铡美案', 12, '夜场', '秦安县文化中心剧场', 800, 800, 430],
  ['demo_sched_03', 'DEMO-SCH-0003', 'demo_order_02', 'demo_play_03', '周仁回府', 13, '日场', '秦安县文化中心剧场', 800, 800, 210],
  ['demo_sched_04', 'DEMO-SCH-0004', 'demo_order_03', 'demo_play_02', '三滴血', 20, '夜场', '西川镇文化站', 600, 300, 96],
  ['demo_sched_05', 'DEMO-SCH-0005', 'demo_order_04', 'demo_play_06', '赵氏孤儿', 25, '夜场', '天水市文化馆剧院', 1000, 900, 520],
  ['demo_sched_06', 'DEMO-SCH-0006', 'demo_order_04', 'demo_play_07', '红灯记', 26, '日场', '天水市文化馆剧院', 1000, 900, 300]
];

// ---------------------------------------------------------------- 写入

async function seed() {
  // 1. 剧目分类（已存在的真实分类不覆盖，只补缺失）
  let catCreated = 0;
  for (const [id, name, sortOrder] of categories) {
    const exists = await prisma.playCategory.findFirst({ where: { name }, select: { id: true } });
    if (exists) {
      if (exists.id === id) {
        await prisma.playCategory.update({ where: { id }, data: { sortOrder, ts } });
      }
      continue;
    }
    await prisma.playCategory.create({
      data: { id, name, sortOrder, status: 'active', note: '前端联调演示分类', ts }
    });
    catCreated++;
  }
  console.log(`[seed-demo] 剧目分类 新增 ${catCreated} / 共 ${categories.length}`);

  // 2. 演员
  for (const [id, staffNo, name, gender, rankGrade, primaryRole, dailyRate] of performers) {
    await prisma.performersDbV1.upsert({
      where: { id },
      create: {
        id, staffNo, name, gender, rankGrade, primaryRole,
        phone: `1390000${staffNo.slice(-3)}`, employmentType: '正式',
        hireDate: new Date('2022-03-01'), status: 'active', reviewStatus: 'approved',
        dailyRate, transportType: '双趟', travelFeeAmount: 60, ts
      },
      update: { name, rankGrade, primaryRole, status: 'active', reviewStatus: 'approved', ts }
    });
  }
  console.log(`[seed-demo] 演员 ${performers.length}`);

  // 3. 剧目
  for (let i = 0; i < plays.length; i++) {
    const [id, playCode, title, genre, durationMinutes, author, isHot, synopsis] = plays[i];
    await prisma.play.upsert({
      where: { id },
      create: {
        id, playCode, title, genre, durationMinutes, author,
        posterUrl: `https://picsum.photos/seed/qaxqjt-play-${i + 1}/720/900`,
        images: JSON.stringify([`https://picsum.photos/seed/qaxqjt-play-${i + 1}/1200/675`]),
        synopsis, castSummary: '张建国 李秀兰 王海涛 等', difficultyLevel: 'B',
        isHot, status: 'active', createdBy: 'seed-demo', ts
      },
      update: { title, genre, durationMinutes, isHot, status: 'active', ts }
    });
  }
  console.log(`[seed-demo] 剧目 ${plays.length}`);

  // 4. 剧目演员表
  let castCount = 0;
  for (const [playId, rows] of castPlan) {
    for (let i = 0; i < rows.length; i++) {
      const [performerId, roleName, roleType] = rows[i];
      const id = `demo_pc_${playId.replace('demo_play_', '')}_${i + 1}`;
      await prisma.playCast.upsert({
        where: { id },
        create: { id, playId, performerId, roleName, roleType, sortOrder: i + 1, ts },
        update: { roleName, roleType, performerId, ts }
      });
      castCount++;
    }
  }
  console.log(`[seed-demo] 剧目演员 ${castCount}`);

  // 5. 资讯内容
  for (let i = 0; i < contents.length; i++) {
    const [id, type, title, summary] = contents[i];
    await prisma.contentV2.upsert({
      where: { id },
      create: {
        id, type, title, summary,
        coverImage: `https://picsum.photos/seed/qaxqjt-news-${i + 1}/1200/675`,
        contentBody: `<p>${summary}</p><p>本条为前端联调演示数据，可在后台内容管理中编辑或删除。</p>`,
        publishStatus: 'published', publishDate: day(-(i + 1), 9),
        authorName: '秦剧团办公室', sortWeight: 100 - i, viewCount: 100 + i * 37,
        tagsJson: JSON.stringify(['演示']), createdBy: 'seed-demo', ts
      },
      update: { title, summary, publishStatus: 'published', ts }
    });
  }
  console.log(`[seed-demo] 资讯 ${contents.length}`);

  // 6. 客户
  for (const [id, customerType, customerName, organization, contactPerson, phone, region, sourceChannel] of customers) {
    await prisma.customersV1.upsert({
      where: { id },
      create: {
        id, customerType, customerName, organization, contactPerson, phone,
        region, sourceChannel, level: customerType === 'organization' ? 'A' : 'C',
        creditLevel: 'good', totalOrdersAmount: 0, totalOrdersCount: 0,
        status: 'active', firstContactDate: day(-30), createdBy: 'seed-demo',
        tagsJson: JSON.stringify(['演示']), ts
      },
      update: { customerName, organization, contactPerson, phone, status: 'active', ts }
    });
  }
  console.log(`[seed-demo] 客户 ${customers.length}`);

  // 7. 预约
  for (const [id, appointmentNo, status, customerId, customerName, phone, startOffset, performanceCount, packageType, estimatedBudget] of appointments) {
    await prisma.appointment.upsert({
      where: { id },
      create: {
        id, appointmentNo, source: 'website', status, customerId, customerName,
        phone, contactPerson: customerName, preferredStartDate: day(startOffset, 9),
        preferredEndDate: day(startOffset + performanceCount - 1, 22),
        performanceCount, ticketCount: performanceCount * 50, packageType,
        venueProvince: '甘肃省', venueCity: '天水市', venueDistrict: '秦安县',
        venueAddress: '演示场地地址（联调数据）', estimatedBudget,
        smsVerifiedFlag: true, sourceChannel: 'demo', createdBy: 'seed-demo', ts
      },
      update: { status, customerName, phone, preferredStartDate: day(startOffset, 9), ts }
    });
    const playId = plays[(appointments.findIndex(a => a[0] === id)) % plays.length][0];
    await prisma.appointmentPlay.upsert({
      where: { appointmentId_playId: { appointmentId: id, playId } },
      create: { appointmentId: id, playId, sortOrder: 1, performanceDate: day(startOffset, 14), performanceTime: '日场', ts },
      update: { ts }
    });
  }
  console.log(`[seed-demo] 预约 ${appointments.length}`);

  // 8. 订单 + 明细 + 收款
  for (let i = 0; i < orders.length; i++) {
    const [id, orderNo, status, customerId, customerName, phone, totalAmount, discountAmount, finalAmount, paidAmount, startOffset, endOffset] = orders[i];
    await prisma.order.upsert({
      where: { id },
      create: {
        id, orderNo, orderType: 'performance', status, customerId, customerName, phone,
        orderDate: day(-10 + i), totalAmount, discountAmount, finalAmount,
        depositAmount: Math.round(finalAmount * 0.3), paidAmount,
        performanceStartDate: day(startOffset, 9), performanceEndDate: day(endOffset, 22),
        performanceCount: endOffset - startOffset + 1,
        venueFullAddress: '甘肃省天水市秦安县演示场地（联调数据）',
        salesmanName: '演示业务员', createdBy: 'seed-demo', ts
      },
      update: { status, totalAmount, finalAmount, paidAmount, ts }
    });

    const play = plays[i % plays.length];
    const itemId = `demo_oi_${String(i + 1).padStart(2, '0')}`;
    await prisma.orderItem.upsert({
      where: { id: itemId },
      create: {
        id: itemId, orderId: id, itemType: 'performance', playId: play[0],
        itemName: play[2], quantity: 1, unitPrice: totalAmount, subtotal: totalAmount,
        performanceDate: day(startOffset, 14), ts
      },
      update: { itemName: play[2], unitPrice: totalAmount, subtotal: totalAmount, ts }
    });

    if (paidAmount > 0) {
      const payId = `demo_pay_${String(i + 1).padStart(2, '0')}`;
      await prisma.finPaymentV1.upsert({
        where: { id: payId },
        create: {
          id: payId, orderId: id, payNo: `DEMO-PAY-${String(i + 1).padStart(4, '0')}`,
          payDate: day(-5 + i), payChannel: 'transfer', payType: 'in',
          amount: paidAmount, payerName: customerName, receiverName: '秦安县秦剧团文化演出有限公司',
          status: 'confirmed', remark: '联调演示收款', createdBy: 'seed-demo', ts
        },
        update: { amount: paidAmount, ts }
      });
    }
  }
  console.log(`[seed-demo] 订单 ${orders.length}（含明细与收款）`);

  // 9. 档期 + 场地
  for (const [id, scheduleNo, orderId, playId, playTitle, startOffset, performanceTime, venueAddress, audienceSize, ticketCapacity, ticketBooked] of schedules) {
    await prisma.scheduleV2.upsert({
      where: { id },
      create: {
        id, scheduleNo, orderId, status: 'scheduled', playId, playTitle,
        scheduleDateStart: day(startOffset, 9), scheduleDateEnd: day(startOffset, 22),
        performanceTime, venueProvince: '甘肃省', venueCity: '天水市', venueDistrict: '秦安县',
        venueAddress, audienceSize, ticketCapacity, ticketBooked,
        weatherForecast: '晴 8~16℃', createdBy: 'seed-demo', ts
      },
      update: { status: 'scheduled', playTitle, ticketBooked, ts }
    });
    const venueId = `demo_sv_${id.replace('demo_sched_', '')}`;
    await prisma.scheduleVenue.upsert({
      where: { id: venueId },
      create: {
        id: venueId, scheduleId: id, venueName: venueAddress, contactPerson: '演示场地联系人',
        contactPhone: '13900003001', venueType: '室外广场', capacity: audienceSize,
        stageSize: '12m × 8m', equipment: '基础灯光音响', ts
      },
      update: { venueName: venueAddress, capacity: audienceSize, ts }
    });
  }
  console.log(`[seed-demo] 档期 ${schedules.length}（含场地）`);

  // 10. 演员表 + 阵容
  for (let i = 0; i < 2; i++) {
    const s = schedules[i];
    const id = `demo_cs_0${i + 1}`;
    await prisma.castSheetsV1.upsert({
      where: { id },
      create: {
        id, sheetNo: `DEMO-CS-000${i + 1}`, scheduleId: s[0], status: 'confirmed',
        lockFlag: false, playId: s[3], playTitle: s[4], performanceDate: day(s[5], 14),
        performanceTime: s[6], venueFull: s[7], directorName: '张建国',
        conductorName: '周天明', stageManagerName: '马文斌',
        crewNote: '联调演示阵容', versionNumber: 1, confirmedBy: 'seed-demo',
        confirmedAt: day(-2), createdBy: 'seed-demo', ts
      },
      update: { status: 'confirmed', playTitle: s[4], ts }
    });
    const crew = [
      ['demo_pf_01', '主演', '李彦贵'],
      ['demo_pf_02', '主演', '黄桂英'],
      ['demo_pf_03', '配角', '包拯'],
      ['demo_pf_09', '乐队', '鼓师'],
      ['demo_pf_10', '服装', '服装管理']
    ];
    for (let j = 0; j < crew.length; j++) {
      const [performerId, category, roleName] = crew[j];
      const crewId = `demo_csc_${i + 1}_${j + 1}`;
      await prisma.castSheetCrew.upsert({
        where: { id: crewId },
        create: {
          id: crewId, castSheetId: id, performerId, performerName: performers.find(p => p[0] === performerId)[2],
          category, roleName, sortOrder: j + 1, attendanceType: 'normal', ts
        },
        update: { category, roleName, ts }
      });
    }
  }
  console.log('[seed-demo] 演员表 2');

  // 11. 票务：场馆 / 活动 / 场次 / 票种 / 座位
  const venues = [
    ['demo_tv_01', 'DEMO-VENUE-0001', '秦安县文化中心剧场', '甘肃省', '天水市', '秦安县', '秦安县兴国镇解放路 1 号', 800],
    ['demo_tv_02', 'DEMO-VENUE-0002', '陇城镇庙会广场', '甘肃省', '天水市', '秦安县', '秦安县陇城镇张沟村', 2000]
  ];
  for (const [id, venueNo, name, province, city, district, address, capacity] of venues) {
    await prisma.ticketVenueV1.upsert({
      where: { id },
      create: {
        id, venueNo, name, province, city, district, address, capacity, status: 'active',
        contactName: '演示场馆联系人', contactPhone: '13900004001',
        facilitiesJson: JSON.stringify([{ name: '停车场', desc: '可停 100 辆' }]),
        transportJson: JSON.stringify([{ type: '公交', line: '1 路', tip: '文化中心站下车' }]),
        arrivalGuide: '请提前 30 分钟到场', ts
      },
      update: { name, address, capacity, status: 'active', ts }
    });
  }

  const events = [
    ['demo_te_01', 'DEMO-EVENT-0001', 'temple_fair', '庙会惠民演出《火焰驹》', true, 'published', 'demo_tv_02'],
    ['demo_te_02', 'DEMO-EVENT-0002', 'commercial', '经典秦腔《铡美案》商演', false, 'published', 'demo_tv_01']
  ];
  for (let i = 0; i < events.length; i++) {
    const [id, eventNo, type, title, freeFlag, status] = events[i];
    await prisma.ticketEventV1.upsert({
      where: { id },
      create: {
        id, eventNo, type, title, subtitle: '前端联调演示活动', description: '用于小程序票务页面联调的演示演出。',
        posterUrl: `https://picsum.photos/seed/qaxqjt-event-${i + 1}/1200/675`,
        organizer: '秦安县秦剧团文化演出有限公司', contactPhone: '13993839833',
        freeFlag, identityRequired: false, status, ts
      },
      update: { title, status, freeFlag, ts }
    });
  }

  const sessions = [
    ['demo_ts_01', 'DEMO-SESSION-0001', 'demo_te_01', 'demo_tv_02', 6, 14, 0],
    ['demo_ts_02', 'DEMO-SESSION-0002', 'demo_te_01', 'demo_tv_02', 7, 14, 0],
    ['demo_ts_03', 'DEMO-SESSION-0003', 'demo_te_02', 'demo_tv_01', 14, 19, 80]
  ];
  for (const [id, sessionNo, eventId, venueId, dayOffset, startHour, price] of sessions) {
    const startAt = day(dayOffset, startHour);
    await prisma.ticketSessionV1.upsert({
      where: { id },
      create: {
        id, sessionNo, eventId, venueId, startAt,
        endAt: new Date(startAt.getTime() + 2 * 60 * 60 * 1000),
        doorsOpenAt: new Date(startAt.getTime() - 30 * 60 * 1000),
        salesStartAt: day(-3), salesEndAt: startAt, status: 'onsale',
        layoutJson: JSON.stringify({ areas: ['A', 'B', 'C'], rows: 3, seatsPerRow: 20 }),
        totalSeats: 60, soldSeats: 0, heldSeats: 0, ts
      },
      update: { status: 'onsale', startAt, ts }
    });

    const typeDefs = price === 0
      ? [['普通票', 0, 60], ['儿童票', 0, 20]]
      : [['甲等票', price, 40], ['乙等票', Math.round(price * 0.6), 20]];
    const typeIds = [];
    for (let k = 0; k < typeDefs.length; k++) {
      const [name, p, inventory] = typeDefs[k];
      const typeId = `${id}_type_${k + 1}`;
      typeIds.push(typeId);
      await prisma.ticketTypeV1.upsert({
        where: { id: typeId },
        create: {
          id: typeId, sessionId: id, name, price: p, inventory, sold: 0,
          minPerOrder: 1, maxPerOrder: 6, saleStatus: 'onsale', sortOrder: k + 1,
          description: '联调演示票种', ts
        },
        update: { name, price: p, inventory, ts }
      });
    }

    const existingSeats = await prisma.ticketSeatV1.count({ where: { sessionId: id } });
    if (existingSeats === 0) {
      const seats = [];
      const rows = ['A', 'B', 'C'];
      for (let r = 0; r < rows.length; r++) {
        for (let n = 1; n <= 20; n++) {
          seats.push({
            id: `${id}_seat_${rows[r]}${String(n).padStart(2, '0')}`,
            sessionId: id, areaCode: 'A', areaName: '普通区',
            rowLabel: rows[r], seatNo: String(n).padStart(2, '0'),
            seatLabel: `${rows[r]}排${n}座`,
            ticketTypeId: typeIds[r === 0 ? 0 : 1] || typeIds[0],
            status: 'available', ts
          });
        }
      }
      await prisma.ticketSeatV1.createMany({ data: seats });
    }
  }
  console.log(`[seed-demo] 票务：场馆 ${venues.length} / 活动 ${events.length} / 场次 ${sessions.length}`);

  const summary = {
    playCategory: await prisma.playCategory.count(),
    performers: await prisma.performersDbV1.count(),
    plays: await prisma.play.count(),
    content: await prisma.contentV2.count(),
    customers: await prisma.customersV1.count(),
    appointments: await prisma.appointment.count(),
    orders: await prisma.order.count(),
    schedules: await prisma.scheduleV2.count(),
    castSheets: await prisma.castSheetsV1.count(),
    ticketSessions: await prisma.ticketSessionV1.count()
  };
  console.log('[seed-demo] 数据库当前总量:', JSON.stringify(summary));
  console.log('[seed-demo] 完成');
}

assertSafeEnv();
seed()
  .catch(e => {
    console.error('[seed-demo] FAILED:', e.message);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
