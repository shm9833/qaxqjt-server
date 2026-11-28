'use strict';

/**
 * scripts/verify-message-wx-p3.js —— P3 微信订阅渠道接入验证
 *
 * 覆盖：
 *  A. 渠道降级（配额 0 → 仅站内，投递记录 skipped）
 *  B. 有配额 → 登记 pending → 首次发送成功（消耗配额）
 *  C. 发送失败按 1/5/30 分钟退避，3 次后 dead
 *  D. 手工重投（dead → sent，保留重试次数）
 *  E. 模板覆盖 / 默认兜底 / 禁用模板 / 仅站内渠道
 *  F. 投递记录筛选（状态 / 渠道 / 时间 / 分页 / 消息联查）
 *  G. 无 openid 降级
 *
 * 独立临时库 prisma/test-message-p3.db，不触碰 dev.db / 生产库。
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const SERVER_DIR = path.join(__dirname, '..');
const DB_FILE = path.join(SERVER_DIR, 'prisma', 'test-message-p3.db');
process.env.DATABASE_URL = 'file:./test-message-p3.db';
process.env.NODE_ENV = 'test';

[DB_FILE, `${DB_FILE}-journal`, `${DB_FILE}-wal`, `${DB_FILE}-shm`].forEach(f => {
  try { fs.unlinkSync(f); } catch (_) {}
});

const prismaCli = path.join(SERVER_DIR, 'node_modules', 'prisma', 'build', 'index.js');
execFileSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate', '--accept-data-loss'], {
  cwd: SERVER_DIR,
  env: process.env,
  stdio: 'ignore'
});

const prisma = require('../src/utils/prisma');
const notify = require('../src/services/notify');
const wxSubscribe = require('../src/services/wx-subscribe');
const runtimeConfig = require('../src/services/runtime-config');
const approvalCtrl = require('../src/controllers/approval');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log('  PASS ' + name);
  } else {
    fail += 1;
    console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''));
  }
}
const ts = () => BigInt(Date.now());

const TMPL = { order: 'TMPL_ORDER_P3', payment: 'TMPL_PAYMENT_P3', reminder: 'TMPL_REMINDER_P3' };
const OPENID = 'openid_p3_main';
const WX_UID = 'twx_p3_main';

async function setSetting(key, value) {
  await prisma.setting.upsert({
    where: { key },
    create: { id: 'sett_' + key.toLowerCase(), key, value: String(value), group: 'wx', isPublic: false, ts: ts() },
    update: { value: String(value), ts: ts() }
  });
}

async function seedAuthorize(openid, templateId, status = 'accept') {
  await prisma.ticketSubscribeLogV1.create({
    data: {
      id: 'tsl_' + Math.random().toString(36).slice(2, 12),
      openid,
      scene: 'order',
      templateId,
      action: 'authorize',
      status,
      ts: ts()
    }
  });
}

async function emitTo(code, bizId, vars, extra) {
  return notify.emit(Object.assign({
    code,
    userType: 'customer',
    userId: WX_UID,
    vars: vars || {},
    biz: { type: 'appointment', id: bizId },
    dedupeKey: 'p3:' + bizId + ':' + code
  }, extra || {}));
}

function mockCtx(query) {
  return {
    query: query || {},
    params: {},
    request: { body: {} },
    state: { user: { sub: 'acc_p3', username: 'p3_admin', realName: 'P3验证' } },
    ip: '127.0.0.1',
    headers: { 'user-agent': 'p3-verify' },
    get() { return ''; }
  };
}

let senderMode = 'ok';
let senderCalls = 0;
notify.setWxSender(async ({ message, payload }) => {
  senderCalls += 1;
  if (senderMode === 'fail') throw new Error('mock wx 500');
  // 模拟真实 sendRaw 成功后的 send 日志（配额按 sent 计数消耗）
  const snap = payload || {};
  if (snap.openid && snap.templateId) {
    await prisma.ticketSubscribeLogV1.create({
      data: {
        id: 'tsl_' + Math.random().toString(36).slice(2, 12),
        openid: snap.openid,
        scene: snap.scene || 'order',
        templateId: snap.templateId,
        action: 'send',
        status: 'sent',
        ts: ts()
      }
    });
  }
  return { ok: true, errcode: 0, errmsg: 'ok' };
});

(async () => {
  try {
    await setSetting('WX_SUBSCRIBE_TMPL_ORDER', TMPL.order);
    await setSetting('WX_SUBSCRIBE_TMPL_PAYMENT', TMPL.payment);
    await setSetting('WX_SUBSCRIBE_TMPL_REMINDER', TMPL.reminder);
    await runtimeConfig.reload();

    await prisma.ticketWxUserV1.create({
      data: { id: WX_UID, openid: OPENID, phone: '13900000009', nickname: 'P3测试用户', ts: ts() }
    });
    await prisma.messageTemplate.create({
      data: {
        id: 'msgTpl_appointment_confirmed',
        code: 'appointment_confirmed',
        category: 'appointment',
        titleTpl: '预约已确认：{{title}}',
        bodyTpl: '演出时间 {{scheduleDate}}，请按时到场',
        channels: 'inapp,wx',
        pagePath: '/pages/my-tickets/index?tab=appointment',
        enabled: true,
        ts: ts()
      }
    });

    /* ---------- A. 配额为 0 → 降级只发站内 ---------- */
    console.log('[A] 配额为 0 渠道降级');
    senderCalls = 0;
    const a1 = await emitTo('appointment_confirmed', 'p3_apt_a1', {
      title: '火焰驹', scheduleDate: '2026-12-01 19:30', orderNo: 'P3A1'
    });
    const msgA1 = await prisma.message.findUnique({ where: { id: a1.messageId } });
    const dlvA1 = await prisma.messageDelivery.findFirst({ where: { messageId: a1.messageId } });
    check('站内消息已落库', Boolean(msgA1) && msgA1.title.indexOf('预约已确认') === 0, msgA1 && msgA1.title);
    check('微信投递登记为 skipped/quota_exhausted',
      dlvA1 && dlvA1.status === 'skipped' && dlvA1.lastError === 'quota_exhausted' && dlvA1.attempts === 0,
      dlvA1);
    const a1retry = await notify.retryOnce({ now: new Date(Date.now() + 60 * 1000) });
    check('skipped 不进入重试队列', a1retry.scanned === 0 && senderCalls === 0, { a1retry, senderCalls });

    /* ---------- B. 有配额 → 登记并首次发送成功 ---------- */
    console.log('[B] 有配额：登记 pending → 发送成功');
    await seedAuthorize(OPENID, TMPL.order, 'accept');
    const b1 = await emitTo('appointment_confirmed', 'p3_apt_b1', {
      title: '三滴血', scheduleDate: '2026-12-02 19:30', orderNo: 'P3B1', amount: 0
    });
    const dlvB1 = await prisma.messageDelivery.findFirst({ where: { messageId: b1.messageId } });
    check('投递登记含 openid/场景/模板/快照',
      dlvB1 && dlvB1.status === 'pending' && dlvB1.openid === OPENID && dlvB1.scene === 'order' &&
      dlvB1.templateId === TMPL.order && !!dlvB1.payloadJson,
      dlvB1);
    const snap = JSON.parse(dlvB1.payloadJson || '{}');
    check('快照数据键符合 order 模板', snap.data && snap.data.thing1 === '三滴血' && snap.data.thing2 === '2026-12-02 19:30' && snap.data.amount4 === '0.00元', snap.data);
    check('登记时配额充足', (await wxSubscribe.quotaOf(OPENID, TMPL.order)) === 1);
    senderMode = 'ok';
    const b2 = await notify.retryOnce({ now: new Date() });
    const dlvB1b = await prisma.messageDelivery.findUnique({ where: { id: dlvB1.id } });
    check('首次发送成功 attempts=1 / sent',
      b2.sent === 1 && dlvB1b.status === 'sent' && dlvB1b.attempts === 1 && !!dlvB1b.sentAt,
      { b2, status: dlvB1b.status, attempts: dlvB1b.attempts });
    check('发送成功消耗 1 次配额', (await wxSubscribe.quotaOf(OPENID, TMPL.order)) === 0);

    /* ---------- C. 失败重试 1/5/30 → dead ---------- */
    console.log('[C] 失败重试到 dead');
    await seedAuthorize(OPENID, TMPL.order, 'accept');
    const c1 = await emitTo('appointment_confirmed', 'p3_apt_c1', {
      title: '窦娥冤', scheduleDate: '2026-12-03 19:30', orderNo: 'P3C1'
    });
    const dlvC = await prisma.messageDelivery.findFirst({ where: { messageId: c1.messageId } });
    senderMode = 'fail';
    const t0 = new Date('2026-12-01T10:00:00.000Z');
    await notify.retryOnce({ now: t0 });
    let row = await prisma.messageDelivery.findUnique({ where: { id: dlvC.id } });
    check('第 1 次失败：pending + 1 分钟后重试', row.status === 'pending' && row.attempts === 1 &&
      row.nextRetryAt && Math.round((row.nextRetryAt.getTime() - t0.getTime()) / 60000) === 1, row);
    const early = await notify.retryOnce({ now: new Date(t0.getTime() + 59 * 1000) });
    check('未到重试时间不扫描', early.scanned === 0, early);
    const t1 = new Date(t0.getTime() + 61 * 1000);
    await notify.retryOnce({ now: t1 });
    row = await prisma.messageDelivery.findUnique({ where: { id: dlvC.id } });
    check('第 2 次失败：pending + 5 分钟后重试', row.status === 'pending' && row.attempts === 2 &&
      row.nextRetryAt && Math.round((row.nextRetryAt.getTime() - t1.getTime()) / 60000) === 5, row);
    const t2 = new Date(t1.getTime() + 5 * 60 * 1000 + 1000);
    await notify.retryOnce({ now: t2 });
    row = await prisma.messageDelivery.findUnique({ where: { id: dlvC.id } });
    check('第 3 次失败：dead + 最后错误', row.status === 'dead' && row.attempts === 3 &&
      row.nextRetryAt === null && /mock wx 500/.test(row.lastError || ''), row);

    /* ---------- D. 手工重投 ---------- */
    console.log('[D] 手工重投');
    senderMode = 'ok';
    const d1 = await notify.retryDelivery(dlvC.id, 'p3_admin');
    const rowD = await prisma.messageDelivery.findUnique({ where: { id: dlvC.id } });
    check('dead 重投成功 → sent，保留累计次数', d1.ok === true && rowD.status === 'sent' && rowD.attempts === 4, rowD);
    check('重投留痕操作人与时间', rowD.retriedBy === 'p3_admin' && !!rowD.lastRetryAt, { by: rowD.retriedBy });
    const d2 = await notify.retryDelivery(dlvC.id, 'p3_admin');
    check('已发送记录拒绝重投', d2.ok === false && d2.reason === 'already_sent', d2);
    const inappRow = await prisma.messageDelivery.create({
      data: { id: 'mdl_inapp_p3', messageId: c1.messageId, channel: 'inapp', status: 'pending', attempts: 0, ts: ts() }
    });
    const d3 = await notify.retryDelivery(inappRow.id, 'p3_admin');
    check('非微信渠道拒绝重投', d3.ok === false && d3.reason === 'channel_not_supported', d3);

    /* ---------- E. 模板覆盖 / 兜底 / 禁用 / 仅站内 ---------- */
    console.log('[E] 模板覆盖与兜底');
    const e1 = await emitTo('appointment_confirmed', 'p3_apt_e1', { title: '柜中缘', scheduleDate: '2026-12-04 19:30' });
    const msgE1 = await prisma.message.findUnique({ where: { id: e1.messageId } });
    check('数据库模板覆盖生效（标题前缀）', msgE1.title === '预约已确认：柜中缘', msgE1.title);

    await prisma.messageTemplate.delete({ where: { code: 'appointment_confirmed' } });
    const e2 = await emitTo('appointment_confirmed', 'p3_apt_e2', { title: '游龟山', scheduleDate: '2026-12-05 19:30' });
    const msgE2 = await prisma.message.findUnique({ where: { id: e2.messageId } });
    check('无自定义模板时走内置兜底', Boolean(msgE2) && msgE2.title.length > 0 && msgE2.title !== msgE1.title, msgE2 && msgE2.title);
    const unknown = await notify.emit({ code: 'not_exist_code', userType: 'customer', userId: WX_UID, dedupeKey: 'p3:unknown:1' });
    check('未知模板 code 跳过', unknown.skipped === true && unknown.reason === 'template_not_found', unknown);

    await prisma.messageTemplate.create({
      data: {
        id: 'msgTpl_appointment_confirmed2', code: 'appointment_confirmed', category: 'appointment',
        titleTpl: '禁用模板标题', bodyTpl: 'x', channels: 'inapp,wx', enabled: false, ts: ts()
      }
    });
    const e3 = await emitTo('appointment_confirmed', 'p3_apt_e3', { title: '禁用' });
    check('禁用模板不发送', e3.skipped === true && e3.reason === 'template_not_found', e3);

    await prisma.messageTemplate.update({
      where: { code: 'appointment_confirmed' },
      data: { enabled: true, channels: 'inapp', titleTpl: '仅站内 {{title}}', ts: ts() }
    });
    const e4 = await emitTo('appointment_confirmed', 'p3_apt_e4', { title: '仅站内' });
    const dlvE4 = await prisma.messageDelivery.count({ where: { messageId: e4.messageId } });
    check('仅 inapp 渠道不登记微信投递', dlvE4 === 0, dlvE4);

    /* ---------- F. 投递记录筛选 ---------- */
    console.log('[F] 投递记录筛选');
    const fCtx1 = mockCtx({ status: 'skipped', page: '1', pageSize: '10' });
    await approvalCtrl.listDeliveries(fCtx1);
    const f1 = fCtx1.body;
    check('按状态筛选 skipped', f1.ok === true && f1.data.length >= 1 && f1.data.every(x => x.status === 'skipped'), f1.meta);
    check('记录联查消息标题/类型', f1.data[0] && f1.data[0].message && Boolean(f1.data[0].message.type), f1.data[0] && f1.data[0].message);

    const fCtx2 = mockCtx({ channel: 'wx', page: '1', pageSize: '50' });
    await approvalCtrl.listDeliveries(fCtx2);
    const f2 = fCtx2.body;
    check('按渠道筛选 wx', f2.ok === true && f2.data.length >= 2 && f2.data.every(x => x.channel === 'wx'), f2.meta);

    const future = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
    const fCtx3 = mockCtx({ from: future, page: '1', pageSize: '10' });
    await approvalCtrl.listDeliveries(fCtx3);
    check('按时间筛选（未来起点无记录）', fCtx3.body.meta.total === 0, fCtx3.body.meta);

    const fCtx4 = mockCtx({ page: '1', pageSize: '2' });
    await approvalCtrl.listDeliveries(fCtx4);
    check('分页生效', fCtx4.body.data.length === 2 && fCtx4.body.meta.pageCount >= 2, fCtx4.body.meta);

    /* ---------- G. 无 openid 降级 ---------- */
    console.log('[G] 无 openid 降级');
    await prisma.messageTemplate.update({
      where: { code: 'appointment_confirmed' },
      data: { channels: 'inapp,wx', ts: ts() }
    });
    const g1 = await notify.emit({
      code: 'appointment_confirmed', userType: 'customer', userId: 'twx_not_exist',
      vars: { title: '无用户' }, biz: { type: 'appointment', id: 'p3_apt_g1' }, dedupeKey: 'p3:g1'
    });
    const dlvG = await prisma.messageDelivery.findFirst({ where: { messageId: g1.messageId } });
    check('无 openid 记录 skipped/no_openid', dlvG && dlvG.status === 'skipped' && dlvG.lastError === 'no_openid', dlvG);

    /* ---------- 手工重投接口（控制器） ---------- */
    console.log('[H] 后台重投接口');
    const allDead = await prisma.messageDelivery.findFirst({ where: { status: 'dead' } });
    if (!allDead) {
      // 造一条 dead 记录验证接口
      await prisma.messageDelivery.create({
        data: {
          id: 'mdl_dead_p3', messageId: c1.messageId, channel: 'wx', status: 'dead', attempts: 3,
          lastError: 'mock', openid: OPENID, scene: 'order', templateId: TMPL.order,
          payloadJson: JSON.stringify({ openid: OPENID, scene: 'order', templateId: TMPL.order, page: '', data: {}, orderNo: 'P3C1' }),
          ts: ts()
        }
      });
    }
    const deadRow = await prisma.messageDelivery.findFirst({ where: { status: 'dead' } });
    const hCtx = mockCtx({});
    hCtx.params = { id: deadRow.id };
    await approvalCtrl.retryDelivery(hCtx);
    check('后台手工重投返回 sent', hCtx.body.ok === true && hCtx.body.data.delivery.status === 'sent', hCtx.body);
    const hCtx2 = mockCtx({});
    hCtx2.params = { id: 'mdl_not_exist' };
    let hErr = null;
    try { await approvalCtrl.retryDelivery(hCtx2); } catch (e) { hErr = e; }
    check('不存在的记录返回 NOT_FOUND', hErr && hErr.key === 'NOT_FOUND', hErr && hErr.message);
  } catch (e) {
    fail += 1;
    console.log('  ERROR ' + e.stack);
  } finally {
    console.log('\n结果：PASS ' + pass + ' / FAIL ' + fail);
    await prisma.$disconnect();
    [DB_FILE, `${DB_FILE}-journal`, `${DB_FILE}-wal`, `${DB_FILE}-shm`].forEach(f => {
      try { fs.unlinkSync(f); } catch (_) {}
    });
    process.exit(fail === 0 ? 0 : 1);
  }
})();
