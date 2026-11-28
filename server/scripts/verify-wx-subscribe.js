'use strict';

/**
 * 本地验证：小程序订阅消息链路
 *
 * 覆盖：
 *   1) 模板 ID 从配置（环境变量 → registry fallback）解析，不在代码里写死
 *   2) access_token 获取与缓存
 *   3) 三个场景的字段拼装（thing/amount/time/date/character_string）
 *   4) 发送结果落库（ticket_subscribe_logs_v1）
 *   5) 开演前提醒扫描 + 按日志去重
 *   6) 小程序授权回执落库
 *
 * 不覆盖（需真实用户授权，本地无法验证）：
 *   - 微信服务器真实下发到用户微信（本脚本用 mock 接口替代）
 *
 * 用法：node scripts/verify-wx-subscribe.js
 * 退出码 0 = 全部通过；非 0 = 有失败项
 */

const http = require('http');
const path = require('path');

const MOCK_PORT = 18081;
const received = [];
let tokenCalls = 0;

const mock = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/cgi-bin/token')) {
    tokenCalls += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'MOCK_TOKEN', expires_in: 7200 }));
    return;
  }
  if (req.method === 'POST' && req.url.startsWith('/cgi-bin/message/subscribe/send')) {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        received.push({ token: req.url, body: JSON.parse(raw || '{}') });
      } catch (_) {
        received.push({ token: req.url, body: null, raw });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }));
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ errcode: 404 }));
});

// 必须在 require 业务代码之前设置（config 在 require 时读取进程环境）
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
process.env.WX_SUBSCRIBE_API_BASE = `http://127.0.0.1:${MOCK_PORT}`;
process.env.WX_SUBSCRIBE_TMPL_ORDER = 'TMPL_ORDER_TEST';
process.env.WX_SUBSCRIBE_TMPL_PAYMENT = 'TMPL_PAYMENT_TEST';
process.env.WX_SUBSCRIBE_TMPL_REMINDER = 'TMPL_REMINDER_TEST';
process.env.WXPAY_APPID = process.env.WXPAY_APPID || 'wxtestappid';
process.env.WXPAY_APP_SECRET = process.env.WXPAY_APP_SECRET || 'testsecret';

const prisma = require(path.join(__dirname, '..', 'src', 'utils', 'prisma'));
const wxSubscribe = require(path.join(__dirname, '..', 'src', 'services', 'wx-subscribe'));

let pass = 0;
let fail = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? ` → ${JSON.stringify(detail)}` : ''}`);
  }
}

const suffix = Date.now().toString(36);
const ids = {
  venue: `tv_verify_${suffix}`,
  event: `te_verify_${suffix}`,
  session: `ts_verify_${suffix}`,
  order: `to_verify_${suffix}`,
  item: `toi_verify_${suffix}`
};
const orderNo = `VERIFY${Date.now()}`;
const openid = `openid_verify_${suffix}`;
const startAt = new Date(Date.now() + 60 * 60 * 1000);
const endAt = new Date(startAt.getTime() + 90 * 60 * 1000);
const nowTs = BigInt(Date.now());

async function seed() {
  await prisma.ticketVenueV1.create({
    data: {
      id: ids.venue,
      venueNo: `VN${suffix}`,
      name: '秦安县秦剧团剧场（验证）',
      address: '甘肃省天水市秦安县验证路 1 号',
      status: 'active',
      ts: nowTs
    }
  });
  await prisma.ticketEventV1.create({
    data: {
      id: ids.event,
      eventNo: `EV${suffix}`,
      type: 'commercial',
      title: '秦腔经典折子戏专场（验证）',
      status: 'published',
      ts: nowTs
    }
  });
  await prisma.ticketSessionV1.create({
    data: {
      id: ids.session,
      sessionNo: `SN${suffix}`,
      eventId: ids.event,
      venueId: ids.venue,
      startAt,
      endAt,
      status: 'onsale',
      totalSeats: 10,
      ts: nowTs
    }
  });
  await prisma.ticketOrderV1.create({
    data: {
      id: ids.order,
      orderNo,
      eventId: ids.event,
      sessionId: ids.session,
      orderType: 'commercial',
      customerName: '验证用户',
      phone: '13800000000',
      openid,
      status: 'paid',
      totalAmount: 199,
      payableAmount: 199,
      paidAmount: 199,
      paymentMethod: 'wxpay',
      paidAt: new Date(),
      expireAt: new Date(Date.now() + 15 * 60 * 1000),
      ts: nowTs
    }
  });
  await prisma.ticketOrderItemV1.create({
    data: {
      id: ids.item,
      orderId: ids.order,
      ticketName: '甲票',
      unitPrice: 99.5,
      quantity: 2,
      seatLabels: '6排12号、6排13号',
      subtotal: 199,
      ts: nowTs
    }
  });
}

async function cleanup() {
  await prisma.ticketSubscribeLogV1.deleteMany({ where: { openid } }).catch(() => {});
  await prisma.ticketSubscribeLogV1.deleteMany({ where: { orderNo } }).catch(() => {});
  await prisma.ticketOrderItemV1.deleteMany({ where: { orderId: ids.order } }).catch(() => {});
  await prisma.ticketOrderV1.deleteMany({ where: { id: ids.order } }).catch(() => {});
  await prisma.ticketSessionV1.deleteMany({ where: { id: ids.session } }).catch(() => {});
  await prisma.ticketEventV1.deleteMany({ where: { id: ids.event } }).catch(() => {});
  await prisma.ticketVenueV1.deleteMany({ where: { id: ids.venue } }).catch(() => {});
}

(async () => {
  await new Promise(resolve => mock.listen(MOCK_PORT, '127.0.0.1', resolve));
  console.log(`mock 微信接口: http://127.0.0.1:${MOCK_PORT}\n`);

  try {
    await seed();

    console.log('1. 配置解析（registry 配置项 → 环境变量 fallback）');
    const tmpl = wxSubscribe.templateIds();
    check('预约成功模板 ID 可读', tmpl.order === 'TMPL_ORDER_TEST', tmpl);
    check('支付成功模板 ID 可读', tmpl.payment === 'TMPL_PAYMENT_TEST', tmpl);
    check('开演提醒模板 ID 可读', tmpl.reminder === 'TMPL_REMINDER_TEST', tmpl);
    check('三场景均判定为已配置', ['order', 'payment', 'reminder'].every(s => wxSubscribe.isConfigured(s)));

    console.log('\n2. 预约提交成功（服务端触发）');
    const r1 = await wxSubscribe.notifyOrderSuccess(orderNo);
    check('返回 ok', r1.ok === true, r1);
    const sent1 = received[0];
    check('调用了一次发送接口', Boolean(sent1));
    check('template_id 正确', sent1 && sent1.body.template_id === 'TMPL_ORDER_TEST', sent1 && sent1.body.template_id);
    check('touser = 订单 openid', sent1 && sent1.body.touser === openid);
    const d1 = (sent1 && sent1.body.data) || {};
    check('thing1 项目名称 ≤20 字', d1.thing1 && Array.from(d1.thing1.value).length <= 20, d1.thing1);
    check('thing2 场次名称含时分', d1.thing2 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(d1.thing2.value), d1.thing2);
    check('thing3 座位拼接', d1.thing3 && d1.thing3.value === '6排12号、6排13号', d1.thing3);
    check('amount4 金额格式', d1.amount4 && d1.amount4.value === '199.00元', d1.amount4);
    check('thing5 备注非空', Boolean(d1.thing5 && d1.thing5.value));
    check('字段数量 = 5', Object.keys(d1).length === 5, Object.keys(d1));

    console.log('\n3. 支付成功（服务端触发）');
    const r2 = await wxSubscribe.notifyOrderPaid(orderNo);
    check('返回 ok', r2.ok === true, r2);
    const sent2 = received[1];
    const d2 = (sent2 && sent2.body.data) || {};
    check('template_id 正确', sent2 && sent2.body.template_id === 'TMPL_PAYMENT_TEST');
    check('thing1 商品名称', d2.thing1 && d2.thing1.value === '甲票', d2.thing1);
    check('amount2 支付金额', d2.amount2 && d2.amount2.value === '199.00元', d2.amount2);
    check('time3 使用时间', d2.time3 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(d2.time3.value), d2.time3);
    check('thing4 使用地点', d2.thing4 && d2.thing4.value.includes('秦安县秦剧团剧场'), d2.thing4);
    check('character_string5 订单编号', d2.character_string5 && d2.character_string5.value === orderNo, d2.character_string5);
    check('字段数量 = 5', Object.keys(d2).length === 5, Object.keys(d2));

    console.log('\n4. 开演前提醒（定时扫描 + 去重）');
    const scan1 = await wxSubscribe.scanReminders({ leadMin: 120 });
    check('首轮扫到并发送 1 单', scan1.sent === 1, scan1);
    const sent3 = received[2];
    const d3 = (sent3 && sent3.body.data) || {};
    check('template_id 正确', sent3 && sent3.body.template_id === 'TMPL_REMINDER_TEST');
    check('date2 演出时间', d3.date2 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(d3.date2.value), d3.date2);
    check('thing4 订单详情含开演时间', d3.thing4 && d3.thing4.value.includes('开演'), d3.thing4);
    check('thing5 座位', d3.thing5 && d3.thing5.value === '6排12号、6排13号', d3.thing5);
    const scan2 = await wxSubscribe.scanReminders({ leadMin: 120 });
    check('第二轮不重复发送', scan2.sent === 0 && scan2.skipped >= 1, scan2);

    console.log('\n5. 小程序授权回执落库');
    const auth = await wxSubscribe.recordAuthorize({
      openid,
      scene: 'order',
      orderNo,
      results: [
        { templateId: 'TMPL_ORDER_TEST', status: 'accept' },
        { templateId: 'TMPL_PAYMENT_TEST', status: 'accept' },
        { templateId: 'TMPL_REMINDER_TEST', status: 'reject' },
        { templateId: 'TMPL_NOT_MINE', status: 'accept' }
      ]
    });
    check('只记录本系统模板（3 条，忽略外部 ID）', auth.recorded === 3, auth);
    const authorizeRows = await prisma.ticketSubscribeLogV1.findMany({ where: { openid, action: 'authorize' } });
    check('授权记录已落库', authorizeRows.length === 3, authorizeRows.length);
    check('reject 状态被保留', authorizeRows.some(r => r.status === 'reject'));

    console.log('\n6. 发送日志与只读状态');
    const sendRows = await prisma.ticketSubscribeLogV1.findMany({ where: { orderNo, action: 'send' } });
    check('发送日志 3 条（order/payment/reminder）', sendRows.length === 3, sendRows.length);
    check('发送状态均为 sent', sendRows.every(r => r.status === 'sent'), sendRows.map(r => r.status));
    const st = await wxSubscribe.status();
    check('status() 三场景 configured=true', Object.values(st.configured).every(Boolean), st.configured);
    check('access_token 命中缓存（token 只取一次）', tokenCalls === 1, tokenCalls);

    console.log('\n7. 未配置时的降级（人工触发应明确报错）');
    // config 的 env 是 require 时的快照，测试内直接改快照模拟「配置中心未填」
    const { env } = require(path.join(__dirname, '..', 'src', 'config'));
    const backupReminder = env.WX_SUBSCRIBE_TMPL_REMINDER;
    env.WX_SUBSCRIBE_TMPL_REMINDER = '';
    let degraded = null;
    try {
      await wxSubscribe.sendTest({ openid, scene: 'reminder' });
    } catch (err) {
      degraded = err;
    }
    check(
      '未配置模板时抛 WX_SUBSCRIBE_NOT_CONFIGURED',
      Boolean(degraded && degraded.key === 'WX_SUBSCRIBE_NOT_CONFIGURED'),
      degraded && (degraded.key || degraded.message)
    );
    env.WX_SUBSCRIBE_TMPL_REMINDER = backupReminder;
  } catch (err) {
    console.error('\n验证过程异常：', err);
    fail += 1;
    failures.push(`exception: ${err.message}`);
  } finally {
    await cleanup();
    mock.close();
    await prisma.$disconnect().catch(() => {});
  }

  console.log(`\n===== 结果：PASS ${pass} / FAIL ${fail} =====`);
  if (fail) {
    console.log('失败项：', failures.join('; '));
    process.exit(1);
  }
  console.log('说明：本次用本地 mock 微信接口验证链路，真实微信下发未验证（需真实用户授权）。');
  process.exit(0);
})();
