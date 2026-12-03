'use strict';

/**
 * src/services/wx-auth.js —— 微信登录 / 手机号绑定 / 客户会话
 *
 * 能力：
 *   1) 小程序 code2Session → 落库 ticket_wx_users（openid 唯一，unionid 关联三端）
 *   2) 签发客户态 token（role=customer，7 天）
 *   3) 手机号绑定：getPhoneNumber code（推荐）/ encryptedData+iv（兼容）/ 手动输入
 *
 * 配置复用运行时配置 WXPAY_APPID / WXPAY_APP_SECRET（与微信支付同一小程序）。
 * 只写入新增表 ticket_wx_users，不触碰任何既有表。
 */
const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { env, nowMs, idByCtx } = require('../config');
const runtimeConfig = require('./runtime-config');
const { BusinessError } = require('../middleware/error-handler');
const { signCustomer, verifyAccess } = require('../utils/crypto');
const wxpay = require('./wechat-pay');

const TOKEN_TTL = '7d';
const TOKEN_TTL_SEC = 7 * 24 * 3600;
const ACCESS_TOKEN_SAFE_MS = 5 * 60 * 1000;

const newId = (prefix, size = 10) => idByCtx(prefix, size, nanoid);

let accessTokenCache = { token: '', expireAt: 0 };

function wxConfig() {
  const appid = runtimeConfig.getStr('WXPAY_APPID');
  const secret = runtimeConfig.getStr('WXPAY_APP_SECRET');
  if (!appid || !secret) {
    throw new BusinessError('WXPAY_NOT_CONFIGURED', '微信登录未配置：缺少 AppID 或 AppSecret');
  }
  return { appid, secret };
}

/** 对外用户信息（永不回传 sessionKey） */
function toPublicUser(user) {
  return {
    id: user.id,
    openid: user.openid,
    unionid: user.unionid || '',
    phone: user.phone || '',
    nickname: user.nickname || '',
    avatarUrl: user.avatarUrl || '',
    platform: user.platform || 'miniapp',
    lastLoginAt: user.lastLoginAt || null
  };
}

function issueToken(user) {
  const token = signCustomer(
    {
      sub: user.id,
      role: 'customer',
      username: user.phone || '',
      realName: user.nickname || '',
      openid: user.openid,
      unionid: user.unionid || ''
    },
    TOKEN_TTL
  );
  return { token, expiresIn: TOKEN_TTL_SEC, user: toPublicUser(user) };
}

/** 按 openid 落库（存在则更新 unionid / 会话密钥 / 最近登录） */
async function upsertUser({ openid, unionid, sessionKey, nickname, avatarUrl, platform }) {
  const now = new Date();
  const data = {
    unionid: unionid || undefined,
    sessionKey: sessionKey || undefined,
    nickname: nickname || undefined,
    avatarUrl: avatarUrl || undefined,
    platform: platform || 'miniapp',
    lastLoginAt: now,
    ts: BigInt(nowMs())
  };
  const existing = await prisma.ticketWxUserV1.findUnique({ where: { openid } });
  if (existing) {
    return prisma.ticketWxUserV1.update({
      where: { openid },
      data: {
        unionid: data.unionid || existing.unionid,
        sessionKey: data.sessionKey || existing.sessionKey,
        nickname: data.nickname || existing.nickname,
        avatarUrl: data.avatarUrl || existing.avatarUrl,
        platform: data.platform,
        lastLoginAt: now,
        ts: data.ts
      }
    });
  }
  try {
    return await prisma.ticketWxUserV1.create({
      data: {
        id: newId('wxu'),
        openid,
        unionid: unionid || null,
        phone: null,
        nickname: nickname || null,
        avatarUrl: avatarUrl || null,
        sessionKey: sessionKey || null,
        platform: platform || 'miniapp',
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
        ts: BigInt(nowMs())
      }
    });
  } catch (err) {
    // 并发首登：唯一键冲突后回读
    if (err && err.code === 'P2002') {
      return prisma.ticketWxUserV1.update({
        where: { openid },
        data: { ...data, lastLoginAt: now }
      });
    }
    throw err;
  }
}

/**
 * 小程序登录：授权登录 → 身份校验 → 建立会话
 * @param {{code:string, nickname?:string, avatarUrl?:string, platform?:string}} input
 */
async function login(input) {
  const { code, nickname, avatarUrl, platform } = input || {};
  if (!code) {
    throw new BusinessError('WX_LOGIN_FAILED', '缺少登录 code');
  }

  let session;
  if (env.NODE_ENV !== 'production' && String(code).startsWith('mock_')) {
    // 仅非生产环境可用：本地联调用可注入 openid，生产环境永不进入该分支
    session = {
      openid: String(code).slice(5) || `mock_${Date.now()}`,
      unionid: undefined,
      sessionKey: undefined
    };
  } else {
    session = await wxpay.code2Session(code);
  }
  if (!session || !session.openid) {
    throw new BusinessError('WX_LOGIN_FAILED', '微信未返回 openid');
  }

  const user = await upsertUser({
    openid: session.openid,
    unionid: session.unionid,
    sessionKey: session.sessionKey,
    nickname,
    avatarUrl,
    platform
  });
  if (user.status === 'disabled') {
    throw new BusinessError('WX_USER_DISABLED', '账号已被禁用，如有疑问请联系剧团客服');
  }
  return issueToken(user);
}

/* ==================== 公众号 H5 网页授权 ==================== */
/*
 * 现状（2026-11 起）：公众号为个人主体订阅号，无法微信认证，不具备「网页授权获取用户基本信息」
 * 权限（该权限仅对认证服务号开放）。因此 /v1/ticket/public/wx-oauth/url 会稳定返回
 * 503 WX_MP_NOT_CONFIGURED；即便补齐 WX_MP_APPID / WX_MP_APP_SECRET 也无法完成授权。
 * 接口与代码保留，仅供未来主体升级为企业认证服务号后启用；在此之前微信身份统一走小程序登录。
 */

const OAUTH_STATE_TTL = '10m';
const DEFAULT_H5_ORIGINS = ['https://www.qaxqjt.cn', 'https://qaxqjt.cn'];
const DEFAULT_OAUTH_CALLBACK = 'https://api.qaxqjt.cn/v1/ticket/public/wx-oauth/callback';

function mpConfig() {
  const appid = runtimeConfig.getStr('WX_MP_APPID');
  const secret = runtimeConfig.getStr('WX_MP_APP_SECRET');
  if (!appid || !secret) {
    throw new BusinessError(
      'WX_MP_NOT_CONFIGURED',
      '公众号网页授权不可用：未配置 AppID/AppSecret，或当前主体不支持（个人主体订阅号无网页授权权限，需企业认证服务号）'
    );
  }
  return { appid, secret };
}

/** 回调落点白名单校验，防开放重定向 */
function resolveRedirect(raw) {
  const fallback = runtimeConfig.getStr('WX_H5_REDIRECT') || `${DEFAULT_H5_ORIGINS[0]}/booking.html`;
  let target;
  try {
    target = new URL(String(raw || fallback));
  } catch (_e) {
    throw new BusinessError('WX_OAUTH_REDIRECT_INVALID', '回调地址格式不合法');
  }
  if (!/^https?:$/.test(target.protocol)) {
    throw new BusinessError('WX_OAUTH_REDIRECT_INVALID', '回调地址仅支持 http/https');
  }
  const configured = String(runtimeConfig.getStr('WX_H5_ORIGINS') || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const origins = configured.length ? configured : DEFAULT_H5_ORIGINS;
  const devOk = env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(target.hostname);
  if (!devOk && !origins.includes(target.origin)) {
    throw new BusinessError('WX_OAUTH_REDIRECT_INVALID', `回调域名未在白名单内：${target.origin}`);
  }
  return target.toString();
}

/** 生成公众号网页授权地址（snsapi_userinfo，可拿昵称头像） */
function oauthAuthorizeUrl(input) {
  const { appid } = mpConfig();
  const redirect = resolveRedirect(input && input.redirect);
  // snsapi_base 为静默授权（仅 openid/unionid），snsapi_userinfo 会弹授权页可拿昵称头像
  const scope = input && input.scope === 'snsapi_base' ? 'snsapi_base' : 'snsapi_userinfo';
  const callback = runtimeConfig.getStr('WX_OAUTH_CALLBACK_URL') || DEFAULT_OAUTH_CALLBACK;
  const state = signCustomer({ role: 'oauth_state', redirect, n: nanoid() }, OAUTH_STATE_TTL);
  const url =
    'https://open.weixin.qq.com/connect/oauth2/authorize?appid=' +
    encodeURIComponent(appid) +
    '&redirect_uri=' +
    encodeURIComponent(callback) +
    '&response_type=code&scope=' +
    scope +
    '&state=' +
    encodeURIComponent(state) +
    '#wechat_redirect';
  return { url, state, appid, redirect, callback, scope };
}

/** 校验 state，取出授权完成后的前端落点 */
function parseOAuthState(state) {
  let payload;
  try {
    payload = verifyAccess(String(state || ''));
  } catch (_e) {
    throw new BusinessError('WX_OAUTH_STATE_INVALID', '授权状态已失效，请重新发起登录');
  }
  if (!payload || payload.role !== 'oauth_state' || !payload.redirect) {
    throw new BusinessError('WX_OAUTH_STATE_INVALID', '授权状态无效，请重新发起登录');
  }
  return payload.redirect;
}

/** 公众号 code → openid/unionid → 落库 + 签发客户态 token */
async function oauthLogin(input) {
  const { code, state } = input || {};
  const redirect = parseOAuthState(state);
  if (!code) {
    throw new BusinessError('WX_OAUTH_FAILED', '缺少授权 code');
  }
  const { appid, secret } = mpConfig();
  const res = await fetch(
    'https://api.weixin.qq.com/sns/oauth2/access_token?appid=' +
      encodeURIComponent(appid) +
      '&secret=' +
      encodeURIComponent(secret) +
      '&code=' +
      encodeURIComponent(String(code)) +
      '&grant_type=authorization_code'
  );
  const data = await res.json().catch(() => null);
  if (!data || !data.openid) {
    throw new BusinessError('WX_OAUTH_FAILED', `公众号授权失败：${(data && data.errmsg) || '未知错误'}`, {
      errcode: data && data.errcode
    });
  }
  let nickname = '';
  let avatarUrl = '';
  if (String(data.scope || '').includes('snsapi_userinfo') && data.access_token) {
    try {
      const infoRes = await fetch(
        'https://api.weixin.qq.com/sns/userinfo?access_token=' +
          encodeURIComponent(data.access_token) +
          '&openid=' +
          encodeURIComponent(data.openid) +
          '&lang=zh_CN'
      );
      const info = await infoRes.json().catch(() => null);
      if (info && info.openid) {
        nickname = info.nickname || '';
        avatarUrl = info.headimgurl || '';
      }
    } catch (_e) {
      // 昵称头像非必需，失败不影响登录
    }
  }
  const user = await upsertUser({
    openid: data.openid,
    unionid: data.unionid,
    nickname,
    avatarUrl,
    platform: 'h5'
  });
  return { ...issueToken(user), redirect };
}

/** 获取接口调用凭据（client_credential），带进程内缓存 */
async function getAccessToken() {
  const now = Date.now();
  if (accessTokenCache.token && accessTokenCache.expireAt > now) {
    return accessTokenCache.token;
  }
  const { appid, secret } = wxConfig();
  const url =
    'https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=' +
    encodeURIComponent(appid) +
    '&secret=' +
    encodeURIComponent(secret);
  const res = await fetch(url);
  const data = await res.json().catch(() => null);
  if (!data || !data.access_token) {
    throw new BusinessError('WX_TOKEN_FAILED', `获取微信 access_token 失败：${(data && data.errmsg) || '未知错误'}`, {
      errcode: data && data.errcode
    });
  }
  const ttl = Math.max(60, Number(data.expires_in) || 7200) * 1000;
  accessTokenCache = { token: String(data.access_token), expireAt: now + ttl - ACCESS_TOKEN_SAFE_MS };
  return accessTokenCache.token;
}

/** getPhoneNumber 新版：code → 手机号 */
async function phoneByCode(code) {
  const token = await getAccessToken();
  const res = await fetch(
    `https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${encodeURIComponent(token)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: String(code) })
    }
  );
  const data = await res.json().catch(() => null);
  if (!data || data.errcode !== 0 || !data.phone_info) {
    throw new BusinessError('WX_PHONE_FAILED', `获取手机号失败：${(data && data.errmsg) || '未知错误'}`, {
      errcode: data && data.errcode
    });
  }
  return String(data.phone_info.purePhoneNumber || data.phone_info.phoneNumber || '');
}

/** getPhoneNumber 旧版：encryptedData + iv + 登录时保存的 session_key */
function phoneByEncrypted(user, encryptedData, iv) {
  if (!user.sessionKey) {
    throw new BusinessError('WX_SESSION_KEY_MISSING', '登录会话已失效，请重新登录后重试');
  }
  const key = Buffer.from(String(user.sessionKey), 'base64');
  const ivBuf = Buffer.from(String(iv || ''), 'base64');
  if (key.length !== 16 || ivBuf.length !== 16) {
    throw new BusinessError('WX_PHONE_DECRYPT_FAILED', '手机号解密参数无效，请重新登录后重试');
  }
  let doc;
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, ivBuf);
    decipher.setAutoPadding(true);
    const plain = Buffer.concat([
      decipher.update(Buffer.from(String(encryptedData), 'base64')),
      decipher.final()
    ]).toString('utf8');
    doc = JSON.parse(plain);
  } catch (err) {
    throw new BusinessError('WX_PHONE_DECRYPT_FAILED', '手机号解密失败，请重新登录后重试', { err: err.message });
  }
  const appid = runtimeConfig.getStr('WXPAY_APPID');
  if (doc.watermark && doc.watermark.appid && appid && doc.watermark.appid !== appid) {
    throw new BusinessError('WX_PHONE_DECRYPT_FAILED', '手机号数据来源校验失败');
  }
  return String(doc.purePhoneNumber || doc.phoneNumber || '');
}

/**
 * 绑定手机号
 * @param {{id:string}} customer token 中的客户
 * @param {{code?:string, encryptedData?:string, iv?:string, phone?:string}} body
 */
async function bindPhone(customer, body) {
  if (!customer || !customer.id) {
    throw new BusinessError('UNAUTHORIZED', '请先登录');
  }
  const user = await prisma.ticketWxUserV1.findUnique({ where: { id: customer.id } });
  if (!user) {
    throw new BusinessError('UNAUTHORIZED', '登录会话不存在，请重新登录');
  }
  if (user.status === 'disabled') {
    throw new BusinessError('WX_USER_DISABLED', '账号已被禁用，如有疑问请联系剧团客服');
  }

  let phone = '';
  if (body && body.code) {
    phone = await phoneByCode(body.code);
  } else if (body && body.encryptedData && body.iv) {
    phone = phoneByEncrypted(user, body.encryptedData, body.iv);
  } else if (body && body.phone) {
    phone = String(body.phone).trim();
  }
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    throw new BusinessError('TICKET_PHONE_INVALID', '请填写正确的手机号');
  }

  const updated = await prisma.ticketWxUserV1.update({
    where: { id: user.id },
    data: { phone, ts: BigInt(nowMs()) }
  });
  return {
    token: signCustomer(
      {
        sub: updated.id,
        role: 'customer',
        username: updated.phone || '',
        realName: updated.nickname || '',
        openid: updated.openid,
        unionid: updated.unionid || ''
      },
      TOKEN_TTL
    ),
    expiresIn: TOKEN_TTL_SEC,
    user: toPublicUser(updated)
  };
}

/** 当前登录用户 */
async function me(wxUserId) {
  const user = await prisma.ticketWxUserV1.findUnique({ where: { id: wxUserId } });
  if (!user) {
    throw new BusinessError('UNAUTHORIZED', '登录会话不存在，请重新登录');
  }
  if (user.status === 'disabled') {
    throw new BusinessError('WX_USER_DISABLED', '账号已被禁用，如有疑问请联系剧团客服');
  }
  return { user: toPublicUser(user) };
}

/** 为后台/排障提供：按 openid 查询（不含 sessionKey） */
async function findByOpenid(openid) {
  const user = await prisma.ticketWxUserV1.findUnique({ where: { openid: String(openid || '') } });
  return user ? toPublicUser(user) : null;
}

module.exports = {
  login,
  bindPhone,
  me,
  findByOpenid,
  oauthAuthorizeUrl,
  parseOAuthState,
  oauthLogin
};
