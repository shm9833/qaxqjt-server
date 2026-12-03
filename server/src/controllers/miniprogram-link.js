'use strict';

/**
 * src/controllers/miniprogram-link.js —— 小程序 URL Link（公开接口，无鉴权）
 *
 * GET /v1/public/miniprogram-link
 * 返回 https://wxmpurl.cn/xxx 形式的 URL Link：微信内置浏览器（手机 / PC 微信）
 * 点击后直接拉起小程序指定页面，不依赖公众号开放标签（个人主体订阅号不可用）。
 *
 * 稳定性策略：
 *   - URL Link 有效期 30 天，本进程缓存 12 小时后自动换新，前台无需感知；
 *   - 微信接口临时失败时，回退最近一次成功生成的链接（stale=true）；
 *   - 从未成功过才返回 503，前端据此走“放大二维码 + 长按识别”降级。
 */
const runtimeConfig = require('../services/runtime-config');
const { success, fail } = require('../utils/response');
const logger = require('../utils/logger');

const PAGE_PATH = 'pages/plays/index';
const PAGE_QUERY = 'from=web';
const LINK_TTL_DAYS = 30;
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

let cache = { url: '', expiresAt: 0, fetchedAt: 0 };

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    throw new Error('http ' + res.status);
  }
  return res.json();
}

async function generate() {
  const appid = String(runtimeConfig.get('WXPAY_APPID') || '').trim();
  const secret = String(runtimeConfig.get('WXPAY_APP_SECRET') || '').trim();
  if (!appid || !secret) {
    throw new Error('miniprogram appid/secret not configured');
  }

  const token = await postJson('https://api.weixin.qq.com/cgi-bin/stable_token', {
    grant_type: 'client_credential',
    appid,
    secret,
    force_refresh: false
  });
  if (!token.access_token) {
    throw new Error('stable_token failed: ' + token.errcode + ' ' + token.errmsg);
  }

  const link = await postJson(
    'https://api.weixin.qq.com/wxa/generate_urllink?access_token=' + encodeURIComponent(token.access_token),
    {
      path: PAGE_PATH,
      query: PAGE_QUERY,
      expire_type: 1,
      expire_interval: LINK_TTL_DAYS,
      env_version: 'release'
    }
  );
  if (!link.url_link) {
    throw new Error('generate_urllink failed: ' + link.errcode + ' ' + link.errmsg);
  }

  return {
    url: link.url_link,
    // 微信返回 expire_time（秒级时间戳）；缺省时按 30 天推算
    expiresAt: link.expire_time ? Number(link.expire_time) * 1000 : Date.now() + LINK_TTL_DAYS * 86400000
  };
}

const getLink = async ctx => {
  ctx.set('Cache-Control', 'no-store');
  const now = Date.now();
  if (cache.url && now - cache.fetchedAt < CACHE_TTL_MS) {
    return success(ctx, { url: cache.url, expiresAt: cache.expiresAt, cached: true });
  }
  try {
    const r = await generate();
    cache = { url: r.url, expiresAt: r.expiresAt, fetchedAt: now };
    return success(ctx, { url: cache.url, expiresAt: cache.expiresAt, cached: false });
  } catch (e) {
    logger.warn('[miniprogram-link] generate failed: ' + (e && e.message));
    if (cache.url) {
      return success(ctx, { url: cache.url, expiresAt: cache.expiresAt, cached: true, stale: true });
    }
    return fail(ctx, 'MINIPROGRAM_LINK_UNAVAILABLE', '小程序链接暂时不可用', undefined, 503);
  }
};

module.exports = { getLink };
