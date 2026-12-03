'use strict';

/**
 * src/services/wx-subscribe.js —— 小程序订阅消息
 *
 * 能力：
 *   1) 模板 ID 一律从配置中心读取（registry: WX_SUBSCRIBE_TMPL_ORDER / _PAYMENT / _REMINDER），不写死在代码里
 *   2) access_token 缓存 + 失效重取，发送失败不抛给业务（通知属旁路能力）
 *   3) 授权结果（小程序 requestSubscribeMessage 回执）与发送结果统一落 ticket_subscribe_logs_v1
 *   4) 开演前提醒：定时扫描即将开演的场次，对已出票订单发送一次（按日志表去重）
 *   5) 供管理端人工触发的 sendTest()
 *
 * 注意：一次性订阅是「一次授权一条消息」，前端必须先 requestSubscribeMessage 拿到用户勾选。
 */

const { env, nowMs } = require('../config');
const prisma = require('../utils/prisma');
const runtimeConfig = require('./runtime-config');
const logger = require('../utils/logger');
const { BusinessError } = require('../middleware/error-handler');

const TOKEN_CACHE_EARLY_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;
const THING_MAX = 20;
const CHARACTER_STRING_MAX = 32;

const SCENES = {
  order: {
    label: '预约提交成功',
    cfgKey: 'WX_SUBSCRIBE_TMPL_ORDER',
    page: 'pages/my-tickets/index'
  },
  payment: {
    label: '支付成功',
    cfgKey: 'WX_SUBSCRIBE_TMPL_PAYMENT',
    page: 'pages/my-tickets/index'
  },
  reminder: {
    label: '开演前提醒',
    cfgKey: 'WX_SUBSCRIBE_TMPL_REMINDER',
    page: 'pages/my-tickets/index'
  }
};

let tokenCache = { token: '', expireAt: 0 };

function apiBase() {
  return String(env.WX_SUBSCRIBE_API_BASE || 'https://api.weixin.qq.com').replace(/\/+$/, '');
}

/** 模板 ID（空串表示未配置） */
function templateIdOf(scene) {
  const meta = SCENES[scene];
  if (!meta) {
    return '';
  }
  return String(runtimeConfig.getStr(meta.cfgKey) || '').trim();
}

/** 三个场景的模板 ID（供小程序取用；未配置的返回空串） */
function templateIds() {
  return {
    order: templateIdOf('order'),
    payment: templateIdOf('payment'),
    reminder: templateIdOf('reminder')
  };
}

function isConfigured(scene) {
  const appid = String(runtimeConfig.getStr('WXPAY_APPID') || '').trim();
  const secret = String(runtimeConfig.getStr('WXPAY_APP_SECRET') || '').trim();
  return Boolean(appid && secret && templateIdOf(scene));
}

function truncate(text, max) {
  const arr = Array.from(String(text === undefined || text === null ? '' : text).trim());
  return arr.length > max ? arr.slice(0, max).join('') : arr.join('');
}

function thingOf(value, fallback) {
  const text = truncate(value, THING_MAX);
  return text || truncate(fallback, THING_MAX);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 统一时间格式：yyyy-MM-dd HH:mm（半角冒号，符合 date/time 类型校验） */
function fmtDateTime(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  );
}

function amountOf(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return '0.00元';
  }
  return `${(Math.round(num * 100) / 100).toFixed(2)}元`;
}

/** access_token：内存缓存，提前 5 分钟过期；40001/42001 时强制重取一次 */
async function getAccessToken(force) {
  const now = Date.now();
  if (!force && tokenCache.token && tokenCache.expireAt > now) {
    return tokenCache.token;
  }
  const appid = String(runtimeConfig.getStr('WXPAY_APPID') || '').trim();
  const secret = String(runtimeConfig.getStr('WXPAY_APP_SECRET') || '').trim();
  if (!appid || !secret) {
    throw new BusinessError('WX_SUBSCRIBE_NOT_CONFIGURED', '未配置小程序 AppID / AppSecret');
  }
  const url =
    `${apiBase()}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(appid)}` +
    `&secret=${encodeURIComponent(secret)}`;
  const res = await fetch(url, { signal: timeoutSignal() });
  const data = await res.json().catch(() => null);
  if (!data || !data.access_token) {
    throw new BusinessError(
      'WX_SUBSCRIBE_TOKEN_FAILED',
      `获取 access_token 失败：${(data && (data.errmsg || data.errcode)) || 'unknown'}`
    );
  }
  const expiresIn = Number(data.expires_in) || 7200;
  tokenCache = {
    token: String(data.access_token),
    expireAt: now + Math.max(60, expiresIn) * 1000 - TOKEN_CACHE_EARLY_MS
  };
  return tokenCache.token;
}

function timeoutSignal() {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS).unref?.();
  return controller.signal;
}

async function writeLog(entry) {
  try {
    await prisma.ticketSubscribeLogV1.create({
      data: {
        id: `tsl_${nowMs().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        openid: String(entry.openid || '').slice(0, 64),
        orderNo: entry.orderNo ? String(entry.orderNo).slice(0, 40) : null,
        scene: String(entry.scene || ''),
        templateId: String(entry.templateId || '').slice(0, 64),
        action: String(entry.action || ''),
        status: String(entry.status || ''),
        errcode: entry.errcode === undefined || entry.errcode === null ? null : Number(entry.errcode),
        errmsg: entry.errmsg ? String(entry.errmsg).slice(0, 300) : null,
        detail: entry.detail ? String(entry.detail).slice(0, 2000) : null,
        ts: BigInt(nowMs())
      }
    });
  } catch (err) {
    logger.warn({ err: err.message, scene: entry.scene }, '订阅消息日志写入失败');
  }
}

/** 读取订单上下文（演出 / 场次 / 场馆 / 明细） */
async function loadOrderContext(orderNo) {
  const order = await prisma.ticketOrderV1.findUnique({ where: { orderNo } });
  if (!order) {
    throw new BusinessError('TICKET_ORDER_NOT_FOUND', '订单不存在');
  }
  const [event, session, items] = await Promise.all([
    prisma.ticketEventV1.findUnique({ where: { id: order.eventId } }),
    prisma.ticketSessionV1.findUnique({ where: { id: order.sessionId } }),
    prisma.ticketOrderItemV1.findMany({ where: { orderId: order.id } })
  ]);
  const venue =
    session && session.venueId ? await prisma.ticketVenueV1.findUnique({ where: { id: session.venueId } }) : null;
  return { order, event, session, venue, items };
}

function seatsText(items) {
  return (items || [])
    .map(i => i.seatLabels || '')
    .filter(Boolean)
    .join('、');
}

function ticketNames(items) {
  return (items || [])
    .map(i => i.ticketName || '')
    .filter(Boolean)
    .join('、');
}

/**
 * 组装各场景的 data（字段 key 与微信模板一一对应，见 docs/订阅消息模板对照表-20261128.md）
 * @returns {{data: object, missing: string[]}}
 */
function buildData(scene, ctx) {
  const { order, event, session, venue, items } = ctx;
  const title = event ? event.title : '';
  const sessionText = session ? fmtDateTime(session.startAt) : '';
  const seats = seatsText(items);
  const venueName = venue ? venue.name : '';
  const orderNo = order ? order.orderNo : '';

  if (scene === 'order') {
    return {
      data: {
        thing1: { value: thingOf(title, '演出门票') },
        thing2: { value: thingOf(sessionText, '以订单详情为准') },
        thing3: { value: thingOf(seats, '见订单详情') },
        amount4: { value: amountOf(order.payableAmount) },
        thing5: { value: thingOf('请凭订单号到剧场取票', '请凭订单号取票') }
      },
      missing: []
    };
  }

  if (scene === 'payment') {
    return {
      data: {
        thing1: { value: thingOf(ticketNames(items), '演出门票') },
        amount2: { value: amountOf(order.paidAmount || order.payableAmount) },
        time3: { value: thingOf(sessionText, '以订单详情为准') },
        thing4: { value: thingOf(venueName, '剧场') },
        character_string5: { value: truncate(orderNo, CHARACTER_STRING_MAX) || '无' }
      },
      missing: []
    };
  }

  if (scene === 'reminder') {
    const startText = sessionText ? sessionText.slice(11) : '';
    return {
      data: {
        thing1: { value: thingOf(title, '演出门票') },
        date2: { value: thingOf(sessionText, '以订单详情为准') },
        thing3: { value: thingOf(venueName, '剧场') },
        thing4: {
          value: thingOf(
            startText ? `演出 ${startText} 开演，请提前 30 分钟入场` : '演出即将开始，请尽快入场',
            '请尽快入场'
          )
        },
        thing5: { value: thingOf(seats, '见订单详情') }
      },
      missing: []
    };
  }

  throw new BusinessError('WX_SUBSCRIBE_SCENE_INVALID', `未知订阅消息场景：${scene}`);
}

/**
 * 发送订阅消息（内部方法，失败不抛）
 * @returns {Promise<{ok:boolean, skipped?:boolean, errcode?:number, errmsg?:string, templateId?:string}>}
 */
async function send({ openid, scene, ctx, orderNo, page }) {
  const templateId = templateIdOf(scene);
  if (!openid) {
    return { ok: false, skipped: true, reason: 'no_openid' };
  }
  if (!templateId) {
    return { ok: false, skipped: true, reason: 'template_not_configured' };
  }
  if (!isConfigured(scene)) {
    return { ok: false, skipped: true, reason: 'wx_not_configured' };
  }

  let payload;
  try {
    payload = buildData(scene, ctx);
  } catch (err) {
    await writeLog({ openid, orderNo, scene, templateId, action: 'send', status: 'failed', errmsg: err.message });
    return { ok: false, errmsg: err.message, templateId };
  }

  const body = {
    touser: String(openid),
    template_id: templateId,
    page: page || `${SCENES[scene].page}${orderNo ? `?orderNo=${encodeURIComponent(orderNo)}` : ''}`,
    miniprogram_state: String(env.NODE_ENV === 'production' ? 'formal' : 'developer'),
    lang: 'zh_CN',
    data: payload.data
  };

  let data = null;
  try {
    data = await postSend(body);
    if (data && (data.errcode === 40001 || data.errcode === 42001)) {
      tokenCache = { token: '', expireAt: 0 };
      data = await postSend(body);
    }
  } catch (err) {
    await writeLog({
      openid,
      orderNo,
      scene,
      templateId,
      action: 'send',
      status: 'failed',
      errmsg: err.message,
      detail: JSON.stringify(body.data)
    });
    logger.warn({ err: err.message, scene, orderNo }, '订阅消息发送异常');
    return { ok: false, errmsg: err.message, templateId };
  }

  const errcode = Number((data && data.errcode) || 0);
  const ok = errcode === 0;
  await writeLog({
    openid,
    orderNo,
    scene,
    templateId,
    action: 'send',
    status: ok ? 'sent' : 'failed',
    errcode,
    errmsg: data && data.errmsg,
    detail: ok ? JSON.stringify(body.data) : JSON.stringify(data || {})
  });
  if (!ok) {
    logger.warn({ errcode, errmsg: data && data.errmsg, scene, orderNo }, '订阅消息发送失败');
  }
  return { ok, errcode, errmsg: (data && data.errmsg) || '', templateId };
}

/**
 * 一次性订阅配额：该用户在某模板上「已授权(accept)次数 - 已成功发送次数」
 * P3 消息中心复用该口径判断是否还能发微信订阅消息；<=0 时降级只发站内
 */
async function quotaOf(openid, templateId) {
  const uid = String(openid || '').trim();
  const tid = String(templateId || '').trim();
  if (!uid || !tid) {
    return 0;
  }
  const [accepted, sent] = await Promise.all([
    prisma.ticketSubscribeLogV1.count({
      where: { openid: uid, templateId: tid, action: 'authorize', status: 'accept' }
    }),
    prisma.ticketSubscribeLogV1.count({ where: { openid: uid, templateId: tid, action: 'send', status: 'sent' } })
  ]);
  return Math.max(0, accepted - sent);
}

/**
 * 把消息变量映射为既有订阅模板的数据键（复用 order / payment / reminder，不新增模板）
 * @param {'order'|'payment'|'reminder'} scene
 * @param {object} vars 消息变量
 * @param {{title?:string, body?:string, type?:string}} [fallback] 渲染后的站内标题/正文兜底
 */
function buildDataFromVars(scene, vars, fallback) {
  const v = vars || {};
  const fb = fallback || {};
  const title = thingOf(v.title || v.name || fb.title, '秦腔演出通知');
  const time = thingOf(v.scheduleDate || v.time || v.startAt || fmtDateTime(new Date()), '以消息中心为准');
  const detail = thingOf(v.detail || v.seats || v.content || fb.body, '请在小程序消息中心查看详情');
  const rawAmount =
    v.amount !== undefined
      ? v.amount
      : v.totalAmount !== undefined
        ? v.totalAmount
        : v.payableAmount !== undefined
          ? v.payableAmount
          : 0;
  const amount = amountOf(rawAmount);
  const orderNo = truncate(v.orderNo || v.orderNumber || v.appointmentNo || '', CHARACTER_STRING_MAX) || '无';
  const venue = thingOf(v.venue || v.place, '秦安县秦剧团剧场');
  if (scene === 'payment') {
    return { thing1: title, amount2: amount, time3: time, thing4: venue, character_string5: orderNo };
  }
  if (scene === 'reminder') {
    return { thing1: title, date2: time, thing3: venue, thing4: thingOf(v.tip, '请提前 30 分钟入场'), thing5: detail };
  }
  return {
    thing1: title,
    thing2: time,
    thing3: detail,
    amount4: amount,
    thing5: thingOf(v.tip, '请在小程序消息中心查看详情')
  };
}

/**
 * 通用发送（P3）：按投递快照直接调用订阅消息接口，成功后写 send 日志（消耗一次配额）
 * @param {{openid:string, templateId:string, page?:string, data:object, scene?:string, orderNo?:string}} snap
 */
async function sendRaw(snap) {
  const s = snap || {};
  const openid = String(s.openid || '').trim();
  const templateId = String(s.templateId || '').trim();
  if (!openid) {
    return { ok: false, skipped: true, reason: 'no_openid' };
  }
  if (!templateId) {
    return { ok: false, skipped: true, reason: 'template_not_configured' };
  }
  const scene = s.scene || 'order';
  const body = {
    touser: openid,
    template_id: templateId,
    page: s.page || (SCENES[scene] && SCENES[scene].page) || SCENES.order.page,
    miniprogram_state: env.NODE_ENV === 'production' ? 'formal' : 'developer',
    lang: 'zh_CN',
    data: s.data || {}
  };
  let resp;
  try {
    resp = await postSend(body);
  } catch (err) {
    await writeLog({
      openid,
      orderNo: s.orderNo || '',
      scene,
      templateId,
      action: 'send',
      status: 'failed',
      errmsg: String(err.message || err).slice(0, 500)
    });
    return { ok: false, errmsg: err.message, templateId };
  }
  const errcode = Number((resp && resp.errcode) || 0);
  const ok = errcode === 0;
  // 43101（用户未订阅）等按 skipped 记录：不计入已发送，因此不消耗配额
  const status = ok ? 'sent' : errcode === 43101 ? 'skipped' : 'failed';
  await writeLog({
    openid,
    orderNo: s.orderNo || '',
    scene,
    templateId,
    action: 'send',
    status,
    errmsg: (resp && resp.errmsg) || ''
  });
  if (!ok) {
    logger.warn({ errcode, errmsg: resp && resp.errmsg, scene }, '订阅消息发送失败');
  }
  return { ok, errcode, errmsg: (resp && resp.errmsg) || '', templateId };
}

async function postSend(body) {
  const token = await getAccessToken();
  const res = await fetch(`${apiBase()}/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: timeoutSignal()
  });
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch (_) {
    return { errcode: -1, errmsg: `响应非 JSON：${text.slice(0, 200)}` };
  }
}

/**
 * 等待该订单的订阅授权回执落库（accept / reject）
 * 小程序弹窗与下单是并行的，用户点「允许」通常晚于订单创建数秒；
 * 若下单后立刻发送会命中 43101（用户尚未授权），故先短暂等待回执。
 * @returns {Promise<'accept'|'reject'|'timeout'>}
 */
async function waitAuthorize(orderNo, { timeoutMs } = {}) {
  const waitSec = Number(timeoutMs || env.WX_SUBSCRIBE_AUTHORIZE_WAIT_SEC) || 20;
  const deadline = Date.now() + waitSec * 1000;
  for (;;) {
    const rows = await prisma.ticketSubscribeLogV1.findMany({
      where: { orderNo, scene: 'order', action: 'authorize' },
      select: { status: true },
      take: 10
    });
    if (rows.some(r => r.status === 'accept')) {
      return 'accept';
    }
    if (rows.some(r => r.status === 'reject' || r.status === 'ban')) {
      return 'reject';
    }
    if (Date.now() >= deadline) {
      return 'timeout';
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

/** 预约提交成功（下单后触发；免费订单同样发送） */
async function notifyOrderSuccess(orderNo) {
  try {
    const ctx = await loadOrderContext(orderNo);
    if (!ctx.order.openid) {
      return { ok: false, skipped: true, reason: 'no_openid' };
    }

    const auth = await waitAuthorize(orderNo);
    if (auth !== 'accept') {
      // 用户拒收或超时未授权：不发送，留痕便于审计
      await writeLog({
        openid: ctx.order.openid,
        orderNo,
        scene: 'order',
        templateId: templateIdOf('order'),
        action: 'send',
        status: 'skipped',
        errmsg: auth === 'reject' ? 'user_reject' : 'authorize_timeout'
      });
      return { ok: false, skipped: true, reason: auth === 'reject' ? 'user_reject' : 'authorize_timeout' };
    }
    return await send({ openid: ctx.order.openid, scene: 'order', ctx, orderNo });
  } catch (err) {
    logger.warn({ err: err.message, orderNo }, '预约成功通知发送失败');
    return { ok: false, errmsg: err.message };
  }
}

/** 支付成功（免费/零元订单不发） */
async function notifyOrderPaid(orderNo) {
  try {
    const ctx = await loadOrderContext(orderNo);
    if (!ctx.order.openid) {
      return { ok: false, skipped: true, reason: 'no_openid' };
    }
    if (String(ctx.order.paymentMethod || '') === 'free') {
      return { ok: false, skipped: true, reason: 'free_order' };
    }
    if (Number(ctx.order.paidAmount) <= 0) {
      return { ok: false, skipped: true, reason: 'zero_amount' };
    }
    return await send({ openid: ctx.order.openid, scene: 'payment', ctx, orderNo });
  } catch (err) {
    logger.warn({ err: err.message, orderNo }, '支付成功通知发送失败');
    return { ok: false, errmsg: err.message };
  }
}

/**
 * 开演前提醒扫描：场次开演时间落在 (now, now + leadMin] 的已出票订单，每单只发一次
 * @returns {Promise<{scanned:number, sent:number, skipped:number, failed:number}>}
 */
async function scanReminders({ now = new Date(), leadMin } = {}) {
  const lead = Number(leadMin || env.WX_SUBSCRIBE_REMINDER_LEAD_MIN) || 120;
  const until = new Date(now.getTime() + lead * 60 * 1000);
  const sessions = await prisma.ticketSessionV1.findMany({
    where: {
      startAt: { gt: now, lte: until },
      status: { notIn: ['cancelled', 'finished'] }
    },
    select: { id: true }
  });
  if (!sessions.length) {
    return { scanned: 0, sent: 0, skipped: 0, failed: 0 };
  }

  const orders = await prisma.ticketOrderV1.findMany({
    where: {
      sessionId: { in: sessions.map(s => s.id) },
      status: { in: ['paid', 'issued'] },
      openid: { not: null }
    },
    select: { orderNo: true, openid: true }
  });
  if (!orders.length) {
    return { scanned: 0, sent: 0, skipped: 0, failed: 0 };
  }

  const orderNos = orders.map(o => o.orderNo);
  const done = await prisma.ticketSubscribeLogV1.findMany({
    where: { orderNo: { in: orderNos }, scene: 'reminder', action: 'send', status: 'sent' },
    select: { orderNo: true }
  });
  const doneSet = new Set(done.map(r => r.orderNo));

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of orders) {
    if (doneSet.has(row.orderNo)) {
      skipped += 1;
      continue;
    }
    const result = await send({
      openid: row.openid,
      scene: 'reminder',
      ctx: await loadOrderContext(row.orderNo),
      orderNo: row.orderNo
    });
    if (result.ok) {
      sent += 1;
    } else if (result.skipped) {
      skipped += 1;
    } else {
      failed += 1;
    }
  }
  return { scanned: orders.length, sent, skipped, failed };
}

let reminderTimer = null;
/** 开演提醒定时器（默认每 5 分钟扫一次；未配置模板时内部直接跳过） */
function startReminderWorker(intervalMs = 5 * 60 * 1000) {
  if (reminderTimer) {
    return reminderTimer;
  }
  reminderTimer = setInterval(
    () => {
      scanReminders().catch(err => logger.warn({ err: err.message }, '开演提醒扫描失败'));
    },
    Math.max(60000, Number(intervalMs) || 5 * 60 * 1000)
  );
  if (reminderTimer.unref) {
    reminderTimer.unref();
  }
  return reminderTimer;
}

function stopReminderWorker() {
  if (reminderTimer) {
    clearInterval(reminderTimer);
  }
  reminderTimer = null;
}

/**
 * 记录小程序授权回执
 * @param {{openid:string, scene:string, orderNo?:string, results:Array<{templateId:string,status:string}>}} input
 */
async function recordAuthorize(input) {
  const openid = String((input && input.openid) || '').trim();
  if (!openid) {
    throw new BusinessError('TICKET_ORDER_FORBIDDEN', '请先微信登录');
  }
  const scene = String((input && input.scene) || 'order');
  if (!SCENES[scene]) {
    throw new BusinessError('WX_SUBSCRIBE_SCENE_INVALID', `未知订阅消息场景：${scene}`);
  }
  const allowed = new Set(Object.values(templateIds()).filter(Boolean));
  const results = Array.isArray(input && input.results) ? input.results : [];
  if (!results.length) {
    throw new BusinessError('VALIDATION_ERROR', '缺少授权结果');
  }

  let recorded = 0;
  for (const row of results) {
    const templateId = String((row && row.templateId) || '').trim();
    if (!templateId || !allowed.has(templateId)) {
      continue;
    }
    const status = String((row && row.status) || '').trim() || 'unknown';
    await writeLog({
      openid,
      orderNo: input.orderNo,
      scene,
      templateId,
      action: 'authorize',
      status,
      detail: JSON.stringify(row)
    });
    recorded += 1;
  }
  return { recorded, scene, orderNo: input.orderNo || null };
}

/** 管理端人工触发（模板 ID 未配置时明确报错，便于排查） */
async function sendTest({ openid, scene = 'order', orderNo } = {}) {
  const target = String(scene || 'order');
  if (!SCENES[target]) {
    throw new BusinessError('WX_SUBSCRIBE_SCENE_INVALID', `未知订阅消息场景：${target}`);
  }
  if (!templateIdOf(target)) {
    throw new BusinessError('WX_SUBSCRIBE_NOT_CONFIGURED', `配置中心尚未填写「${SCENES[target].label}」模板 ID`);
  }
  if (!isConfigured(target)) {
    throw new BusinessError('WX_SUBSCRIBE_NOT_CONFIGURED', '未配置小程序 AppID / AppSecret');
  }
  if (!openid) {
    throw new BusinessError('VALIDATION_ERROR', '缺少 openid');
  }
  const ctx = orderNo ? await loadOrderContext(orderNo) : sampleContext();
  const result = await send({ openid, scene: target, ctx, orderNo: orderNo || (ctx.order && ctx.order.orderNo) });
  return Object.assign({ scene: target, openid, orderNo: orderNo || null }, result);
}

/** 人工触发时的示例数据（没有真实订单也能验证字段拼装） */
function sampleContext() {
  const startAt = new Date(Date.now() + 90 * 60 * 1000);
  return {
    order: {
      orderNo: 'TEST' + nowMs(),
      payableAmount: 99,
      paidAmount: 99,
      paymentMethod: 'wxpay',
      openid: 'sample'
    },
    event: { title: '秦腔经典折子戏专场' },
    session: { startAt },
    venue: { name: '秦安县秦剧团剧场' },
    items: [{ ticketName: '甲票', seatLabels: '6排12号、6排13号' }]
  };
}

/** 只读核对：返回配置与最近日志，便于本地验证与管理端排查 */
async function status() {
  const ids = templateIds();
  const recent = await prisma.ticketSubscribeLogV1.findMany({ orderBy: { createdAt: 'desc' }, take: 10 });
  return {
    configured: {
      order: Boolean(ids.order),
      payment: Boolean(ids.payment),
      reminder: Boolean(ids.reminder)
    },
    templateIds: ids,
    appidConfigured: Boolean(String(runtimeConfig.getStr('WXPAY_APPID') || '').trim()),
    secretConfigured: Boolean(String(runtimeConfig.getStr('WXPAY_APP_SECRET') || '').trim()),
    apiBase: apiBase(),
    reminderLeadMin: Number(env.WX_SUBSCRIBE_REMINDER_LEAD_MIN) || 120,
    recent: recent.map(r => ({
      scene: r.scene,
      action: r.action,
      status: r.status,
      orderNo: r.orderNo,
      errcode: r.errcode,
      createdAt: r.createdAt
    }))
  };
}

module.exports = {
  SCENES,
  templateIds,
  templateIdOf,
  isConfigured,
  quotaOf,
  buildDataFromVars,
  sendRaw,
  buildData,
  send,
  notifyOrderSuccess,
  notifyOrderPaid,
  scanReminders,
  startReminderWorker,
  stopReminderWorker,
  recordAuthorize,
  sendTest,
  status
};
