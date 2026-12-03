'use strict';

/**
 * src/controllers/ticket-public.js —— 演出票务公开接口（小程序端）
 * 路径前缀：/v1/ticket/public
 */
const { success, created } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const service = require('../services/ticket-service');
const wxpay = require('../services/wechat-pay');
const wxAuth = require('../services/wx-auth');
const wxSubscribe = require('../services/wx-subscribe');
const prisma = require('../utils/prisma');

function rawBodyOf(ctx) {
  const req = ctx.request;
  if (req.rawBody) {
    return Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody);
  }
  const body = req.body;
  if (Buffer.isBuffer(body)) {
    return body.toString('utf8');
  }
  if (typeof body === 'string') {
    return body;
  }
  if (body && typeof body === 'object') {
    return JSON.stringify(body);
  }
  return '';
}

async function listEvents(ctx) {
  const rows = await service.listPublicEvents({ type: ctx.query.type, keyword: ctx.query.keyword });
  success(ctx, rows);
}

async function eventDetail(ctx) {
  success(ctx, await service.getPublicEvent(ctx.params.id));
}

async function sessionDetail(ctx) {
  success(ctx, await service.getPublicSession(ctx.params.id));
}

async function seatMap(ctx) {
  success(ctx, await service.getSeatMap(ctx.params.id, ctx.query.version));
}

async function holdSeats(ctx) {
  const body = ctx.request.body || {};
  const data = await service.holdSeats({ sessionId: ctx.params.id, seatIds: body.seatIds });
  success(ctx, data);
}

/** 当前请求的微信客户身份（来自客户态 token；公开路由也可能携带 token） */
function customerOf(ctx) {
  if (ctx.state.customer) {
    return ctx.state.customer;
  }
  const payload = ctx.state.jwtPayload;
  if (payload && payload.role === 'customer') {
    return { openid: payload.openid, id: payload.sub };
  }
  return null;
}

async function createOrder(ctx) {
  const body = ctx.request.body || {};
  const customer = customerOf(ctx);
  // 下单归属身份：token 中的 openid（优先）+ 本次填写的手机号；命中禁用用户则拒绝下单
  await assertNotDisabled({ openid: (customer && customer.openid) || '', phone: body.phone });
  const data = await service.createOrder({
    sessionId: body.sessionId,
    holdToken: body.holdToken,
    seatIds: body.seatIds,
    customerName: body.customerName,
    phone: body.phone,
    idCard: body.idCard,
    // 订单归属只信任 token 中的 openid，不采纳客户端自报的 body.openid
    openid: (customer && customer.openid) || undefined,
    remark: body.remark
  });
  created(ctx, data);
}

/** 按 openid / 手机号校验是否命中已禁用的小程序用户，命中则拒绝 */
async function assertNotDisabled({ openid, phone }) {
  const or = [];
  if (openid) {
    or.push({ openid: String(openid) });
  }
  if (phone) {
    or.push({ phone: String(phone) });
  }
  if (!or.length) {
    return;
  }
  const hit = await prisma.ticketWxUserV1.findFirst({
    where: { OR: or, status: 'disabled' },
    select: { id: true }
  });
  if (hit) {
    throw new BusinessError('WX_USER_DISABLED', '账号已被禁用，暂无法下单，如有疑问请联系剧团客服');
  }
}

async function payOrder(ctx) {
  const body = ctx.request.body || {};
  const customer = customerOf(ctx);
  const openid = (customer && customer.openid) || body.openid || undefined;
  success(ctx, await service.preparePayment(ctx.params.orderNo, openid));
}

/** 开发/测试环境模拟支付回调（生产环境必须由微信回调驱动） */
async function mockPay(ctx) {
  const { env } = require('../config');
  if (env.NODE_ENV === 'production' && !env.TICKET_PAY_MOCK) {
    throw new BusinessError('TICKET_ORDER_STATUS', '生产环境不允许模拟支付');
  }
  const data = await service.confirmPayment(ctx.params.orderNo, {
    transactionId: 'MOCK' + Date.now(),
    paymentMethod: 'mock'
  });
  success(ctx, {
    orderNo: data.order.orderNo,
    status: data.order.status,
    tickets: data.tickets.map(t => ({ ticketNo: t.ticketNo, seatLabel: t.seatLabel, qrPayload: t.qrPayload }))
  });
}

async function myOrders(ctx) {
  const customer = customerOf(ctx);
  success(ctx, await service.listMyOrders(customer && customer.openid, ctx.query.phone));
}

async function orderDetail(ctx) {
  const customer = customerOf(ctx);
  success(
    ctx,
    await service.getOrderDetail(ctx.params.orderNo, {
      phone: ctx.query.phone,
      openid: customer && customer.openid
    })
  );
}

async function cancelOrder(ctx) {
  const body = ctx.request.body || {};
  const customer = customerOf(ctx);
  const order = await service.cancelOrder(ctx.params.orderNo, {
    phone: body.phone || ctx.query.phone,
    openid: customer && customer.openid
  });
  success(ctx, { orderNo: order.orderNo, status: order.status });
}

async function venueDetail(ctx) {
  success(ctx, await service.getVenueDetail(ctx.params.id));
}

async function wxSession(ctx) {
  const body = ctx.request.body || {};
  if (!body.code) {
    throw new BusinessError('TICKET_ORDER_STATUS', '缺少登录 code');
  }
  success(ctx, await wxpay.code2Session(body.code));
}

/** 小程序登录：code → 落库 + 签发客户态 token */
async function wxLogin(ctx) {
  const body = ctx.request.body || {};
  success(
    ctx,
    await wxAuth.login({
      code: body.code,
      nickname: body.nickname,
      avatarUrl: body.avatarUrl,
      platform: body.platform
    })
  );
}

/** 绑定手机号：code / encryptedData+iv / 手动输入 */
async function wxBindPhone(ctx) {
  const body = ctx.request.body || {};
  success(ctx, await wxAuth.bindPhone(ctx.state.customer, body));
}

/** 当前登录用户 */
async function wxMe(ctx) {
  success(ctx, await wxAuth.me(ctx.state.customer.id));
}

/** 公众号 H5：获取网页授权地址 */
async function wxOAuthUrl(ctx) {
  success(ctx, wxAuth.oauthAuthorizeUrl({ redirect: ctx.query.redirect, scope: ctx.query.scope }));
}

/** 公众号 H5：授权回调，换 openid → 建会话 → 带 token 回跳页面 */
async function wxOAuthCallback(ctx) {
  const { code, state } = ctx.query;
  // state 无效时无法确定合法落点，直接返回错误（由全局错误处理输出 JSON）
  const redirect = wxAuth.parseOAuthState(state);
  try {
    const data = await wxAuth.oauthLogin({ code, state });
    const target = new URL(redirect);
    target.hash = new URLSearchParams({
      wx_token: data.token,
      wx_openid: data.user.openid,
      wx_platform: 'h5',
      wx_expires: String(data.expiresIn)
    }).toString();
    ctx.redirect(target.toString());
  } catch (err) {
    const target = new URL(redirect);
    target.hash = `wx_error=${encodeURIComponent((err && err.key) || 'WX_OAUTH_FAILED')}`;
    ctx.redirect(target.toString());
  }
}

/** 订阅消息模板 ID（公开只读：小程序用它调 requestSubscribeMessage，不含任何密钥） */
async function subscribeTemplates(ctx) {
  success(ctx, wxSubscribe.templateIds());
}

/** 小程序授权回执落库（用户点「允许/拒绝」后上报） */
async function subscribeAuthorize(ctx) {
  const body = ctx.request.body || {};
  const customer = customerOf(ctx);
  if (!customer || !customer.openid) {
    throw new BusinessError('TICKET_ORDER_FORBIDDEN', '请先微信登录');
  }
  success(
    ctx,
    await wxSubscribe.recordAuthorize({
      openid: customer.openid,
      scene: body.scene,
      orderNo: body.orderNo,
      results: body.results
    })
  );
}

/** 微信支付回调：验签 + 解密 + 幂等确认 */
async function wxpayNotify(ctx) {
  const raw = rawBodyOf(ctx);
  try {
    if (!wxpay.isPayEnabled()) {
      throw new Error('WXPAY_NOT_ENABLED');
    }
    await wxpay.verifyNotify(ctx.headers, raw);
    const info = wxpay.parseNotify(raw);
    if (info.tradeState === 'SUCCESS') {
      await service.confirmPayment(info.outTradeNo, {
        transactionId: info.transactionId,
        paymentMethod: 'wxpay'
      });
    }
    ctx.status = 200;
    ctx.body = { code: 'SUCCESS', message: '成功' };
  } catch (err) {
    ctx.status = 500;
    ctx.body = { code: 'FAIL', message: String(err.message || err) };
  }
}

module.exports = {
  listEvents,
  eventDetail,
  sessionDetail,
  seatMap,
  holdSeats,
  createOrder,
  payOrder,
  mockPay,
  myOrders,
  orderDetail,
  cancelOrder,
  venueDetail,
  wxSession,
  wxLogin,
  wxBindPhone,
  wxMe,
  wxOAuthUrl,
  wxOAuthCallback,
  subscribeTemplates,
  subscribeAuthorize,
  wxpayNotify
};
