'use strict';

/**
 * src/services/wechat-pay.js —— 微信支付 APIv3（Native 扫码）真实协议实现
 *
 * 仅用 Node 18 自带 fetch + crypto，无第三方依赖：
 *   1) 商户请求签名：WECHATPAY2-SHA256-RSA2048（RSA-SHA256 私钥签名）
 *   2) 平台证书：GET /v3/certificates → APIv3 密钥 AES-256-GCM 解密 → 缓存 12 小时 → 按 serial 验签
 *   3) 支付回调：验签 + resource 解密
 *
 * 配置（src/config，.env）：
 *   WXPAY_ENABLED / WXPAY_MCHID / WXPAY_APPID / WXPAY_SERIAL_NO
 *   WXPAY_PRIVATE_KEY（PEM 文本，优先）/ WXPAY_PRIVATE_KEY_PATH（文件路径）
 *   WXPAY_APIV3_KEY / WXPAY_NOTIFY_URL / WXPAY_API_BASE
 */

const fs = require('fs');
const crypto = require('crypto');
const { env } = require('../config');
// 商户密钥支持后台配置（加密入库、保存即生效）；WXPAY_API_BASE 属内部常量仍走 .env
const runtimeConfig = require('./runtime-config');
const logger = require('../utils/logger');
const { BusinessError } = require('../middleware/error-handler');

const CERT_CACHE_MS = 12 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;

let privateKeyCache = null;
let privateKeySource = null;
let certCache = { at: 0, map: new Map() };

/** 读取商户私钥（PEM 文本优先，其次读文件）；配置变化后自动重建缓存 */
function loadPrivateKey() {
  const inline = runtimeConfig.getStr('WXPAY_PRIVATE_KEY');
  const keyPath = runtimeConfig.getStr('WXPAY_PRIVATE_KEY_PATH');
  const source = inline ? `inline:${inline}` : `file:${keyPath}`;
  if (privateKeyCache && privateKeySource === source) {
    return privateKeyCache;
  }
  privateKeySource = source;
  try {
    if (inline) {
      privateKeyCache = crypto.createPrivateKey(String(inline));
      return privateKeyCache;
    }
    if (keyPath && fs.existsSync(keyPath)) {
      privateKeyCache = crypto.createPrivateKey(fs.readFileSync(keyPath));
      return privateKeyCache;
    }
  } catch (err) {
    logger.warn({ err: err.message }, '微信支付商户私钥加载失败');
  }
  privateKeyCache = null;
  return null;
}

/** 支付能力是否就绪 */
function isPayEnabled() {
  return Boolean(
    runtimeConfig.getBool('WXPAY_ENABLED') &&
    runtimeConfig.getStr('WXPAY_MCHID') &&
    runtimeConfig.getStr('WXPAY_APPID') &&
    runtimeConfig.getStr('WXPAY_SERIAL_NO') &&
    runtimeConfig.getStr('WXPAY_APIV3_KEY') &&
    loadPrivateKey()
  );
}

/** 构造请求头 Authorization */
function buildAuthorization(method, urlPath, body) {
  const privateKey = loadPrivateKey();
  if (!privateKey) {
    throw new Error('WXPAY_PRIVATE_KEY_MISSING');
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const nonceStr = crypto.randomBytes(16).toString('hex');
  const message = `${method}\n${urlPath}\n${timestamp}\n${nonceStr}\n${body}\n`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(message, 'utf8'), privateKey).toString('base64');
  return (
    `WECHATPAY2-SHA256-RSA2048 mchid="${runtimeConfig.getStr('WXPAY_MCHID')}",nonce_str="${nonceStr}",` +
    `timestamp="${timestamp}",serial_no="${runtimeConfig.getStr('WXPAY_SERIAL_NO')}",signature="${signature}"`
  );
}

/** 统一请求：path 必须包含 query，body 为对象（GET 传 undefined） */
async function request(method, urlPath, body) {
  if (!isPayEnabled()) {
    throw new Error('WXPAY_NOT_ENABLED');
  }
  const bodyText = body === undefined || body === null ? '' : JSON.stringify(body);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${env.WXPAY_API_BASE}${urlPath}`, {
      method,
      headers: {
        Authorization: buildAuthorization(method, urlPath, bodyText),
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'qaxqjt-cloud',
        'Wechatpay-Serial': runtimeConfig.getStr('WXPAY_SERIAL_NO')
      },
      body: bodyText || undefined,
      signal: controller.signal
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (_) {
      data = { raw: text };
    }
    if (!res.ok) {
      const msg = (data && (data.message || data.code)) || text || `HTTP ${res.status}`;
      const err = new Error(`WXPAY_API_ERROR ${res.status} ${msg}`);
      err.status = res.status;
      err.detail = data;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/** AES-256-GCM 解密（key = APIv3 密钥）；密文 base64 末 16 字节为 authTag */
function decryptGcm(payload) {
  const key = Buffer.from(String(runtimeConfig.getStr('WXPAY_APIV3_KEY') || ''), 'utf8');
  if (key.length !== 32) {
    throw new Error('WXPAY_APIV3_KEY_LENGTH_INVALID');
  }
  const cipherBuf = Buffer.from(String(payload.ciphertext || ''), 'base64');
  if (cipherBuf.length <= 16) {
    throw new Error('WXPAY_CIPHERTEXT_INVALID');
  }
  const authTag = cipherBuf.subarray(cipherBuf.length - 16);
  const data = cipherBuf.subarray(0, cipherBuf.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(String(payload.nonce || ''), 'utf8'));
  decipher.setAuthTag(authTag);
  const aad = payload.associated_data || payload.associatedData;
  if (aad) {
    decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  }
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/** 拉取并缓存微信支付平台证书（12 小时） */
async function platformCertificates(force) {
  const now = Date.now();
  if (!force && certCache.map.size && now - certCache.at < CERT_CACHE_MS) {
    return certCache.map;
  }
  const data = await request('GET', '/v3/certificates', undefined);
  const map = new Map();
  (data && data.data ? data.data : []).forEach(item => {
    try {
      const pem = decryptGcm(item.encrypt_certificate || {});
      map.set(String(item.serial_no), crypto.createPublicKey(pem));
    } catch (err) {
      logger.warn({ err: err.message, serial: item.serial_no }, '微信支付平台证书解密失败');
    }
  });
  if (!map.size) {
    throw new Error('WXPAY_CERT_DECRYPT_FAILED');
  }
  certCache = { at: now, map };
  return map;
}

/**
 * 支付回调验签
 * @param {object} headers 小写/原样大小写均可
 * @param {string|Buffer} rawBody 原始请求体
 * @returns {Promise<boolean>} 验签通过返回 true，失败抛错
 */
async function verifyNotify(headers, rawBody) {
  const h = headers || {};
  const timestamp = h['wechatpay-timestamp'] || h['Wechatpay-Timestamp'];
  const nonce = h['wechatpay-nonce'] || h['Wechatpay-Nonce'];
  const signature = h['wechatpay-signature'] || h['Wechatpay-Signature'];
  const serial = String(h['wechatpay-serial'] || h['Wechatpay-Serial'] || '');
  if (!timestamp || !nonce || !signature || !serial) {
    throw new Error('WXPAY_NOTIFY_HEADER_MISSING');
  }

  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  let certs = await platformCertificates(false);
  if (!certs.has(serial)) {
    certs = await platformCertificates(true);
  }
  const publicKey = certs.get(serial);
  if (!publicKey) {
    throw new Error(`WXPAY_PLATFORM_CERT_NOT_FOUND ${serial}`);
  }

  const ok = crypto
    .createVerify('RSA-SHA256')
    .update(`${timestamp}\n${nonce}\n${body}\n`, 'utf8')
    .verify(publicKey, String(signature), 'base64');
  if (!ok) {
    throw new Error('WXPAY_NOTIFY_SIGNATURE_INVALID');
  }
  return true;
}

/**
 * 解密并解析回调报文
 * @param {string|Buffer} rawBody
 * @returns {{outTradeNo:string,transactionId:string,amountFen:number,tradeState:string,successTime:string|null}}
 */
function parseNotify(rawBody) {
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  let doc;
  try {
    doc = JSON.parse(body);
  } catch (err) {
    throw new Error(`WXPAY_NOTIFY_BODY_INVALID ${err.message}`, { cause: err });
  }
  if (!doc || !doc.resource) {
    throw new Error('WXPAY_NOTIFY_RESOURCE_MISSING');
  }
  const plain = decryptGcm(doc.resource);
  const tx = JSON.parse(plain);
  return {
    outTradeNo: String(tx.out_trade_no || ''),
    transactionId: String(tx.transaction_id || ''),
    amountFen: Number((tx.amount && tx.amount.total) || 0),
    tradeState: String(tx.trade_state || ''),
    successTime: tx.success_time || null
  };
}

/**
 * Native 下单（返回二维码内容 code_url）
 * @param {{outTradeNo:string, description:string, amountFen:number, attach?:string, notifyUrl?:string}} input
 */
async function createNativeOrder(input) {
  const notifyUrl = String(input.notifyUrl || runtimeConfig.getStr('WXPAY_NOTIFY_URL') || '').trim();
  if (!notifyUrl) {
    throw new Error('WXPAY_NOTIFY_URL_MISSING');
  }
  const data = await request('POST', '/v3/pay/transactions/native', {
    appid: runtimeConfig.getStr('WXPAY_APPID'),
    mchid: runtimeConfig.getStr('WXPAY_MCHID'),
    description: String(input.description || '软件授权'),
    out_trade_no: String(input.outTradeNo),
    notify_url: notifyUrl,
    attach: input.attach ? String(input.attach) : undefined,
    amount: { total: Number(input.amountFen), currency: 'CNY' }
  });
  return { codeUrl: String((data && data.code_url) || '') };
}

/** 按商户订单号查单 */
async function queryOrder(outTradeNo) {
  const path = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${encodeURIComponent(runtimeConfig.getStr('WXPAY_MCHID'))}`;
  const data = await request('GET', path, undefined);
  return {
    outTradeNo: String((data && data.out_trade_no) || outTradeNo),
    transactionId: String((data && data.transaction_id) || ''),
    tradeState: String((data && data.trade_state) || ''),
    amountFen: Number((data && data.amount && data.amount.total) || 0),
    successTime: (data && data.success_time) || null,
    raw: data
  };
}

/** 关闭订单（仅未支付可用） */
async function closeOrder(outTradeNo) {
  const path = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}/close`;
  await request('POST', path, { mchid: runtimeConfig.getStr('WXPAY_MCHID') });
  return { ok: true };
}

/**
 * 小程序 JSAPI 下单
 * @param {{outTradeNo:string, description:string, amountFen:number, openid:string, attach?:string, notifyUrl?:string}} input
 * @returns {Promise<{prepayId:string}>}
 */
async function createJsapiOrder(input) {
  const notifyUrl = String(input.notifyUrl || runtimeConfig.getStr('WXPAY_NOTIFY_URL') || '').trim();
  if (!notifyUrl) {
    throw new Error('WXPAY_NOTIFY_URL_MISSING');
  }
  if (!input.openid) {
    throw new Error('WXPAY_OPENID_MISSING');
  }
  const data = await request('POST', '/v3/pay/transactions/jsapi', {
    appid: runtimeConfig.getStr('WXPAY_APPID'),
    mchid: runtimeConfig.getStr('WXPAY_MCHID'),
    description: String(input.description || '演出票务'),
    out_trade_no: String(input.outTradeNo),
    notify_url: notifyUrl,
    attach: input.attach ? String(input.attach) : undefined,
    payer: { openid: String(input.openid) },
    amount: { total: Number(input.amountFen), currency: 'CNY' }
  });
  const prepayId = String((data && data.prepay_id) || '');
  if (!prepayId) {
    throw new Error('WXPAY_PREPAY_ID_MISSING');
  }
  return { prepayId };
}

/** 生成小程序 wx.requestPayment 参数（RSA 签名） */
function buildMiniProgramPayParams(prepayId) {
  const privateKey = loadPrivateKey();
  if (!privateKey) {
    throw new Error('WXPAY_PRIVATE_KEY_MISSING');
  }
  const appId = runtimeConfig.getStr('WXPAY_APPID');
  const timeStamp = String(Math.floor(Date.now() / 1000));
  const nonceStr = crypto.randomBytes(16).toString('hex');
  const pkg = `prepay_id=${prepayId}`;
  const message = `${appId}\n${timeStamp}\n${nonceStr}\n${pkg}\n`;
  const paySign = crypto.sign('RSA-SHA256', Buffer.from(message, 'utf8'), privateKey).toString('base64');
  return { timeStamp, nonceStr, package: pkg, signType: 'RSA', paySign };
}

/** 小程序登录：code → openid/unionid/session_key（需配置 WXPAY_APPID + WXPAY_APP_SECRET） */
async function code2Session(code) {
  const appid = runtimeConfig.getStr('WXPAY_APPID');
  const secret = runtimeConfig.getStr('WXPAY_APP_SECRET');
  if (!appid || !secret) {
    throw new BusinessError('WXPAY_NOT_CONFIGURED', '微信登录未配置：缺少 AppID 或 AppSecret');
  }
  const url =
    'https://api.weixin.qq.com/sns/jscode2session?appid=' +
    encodeURIComponent(appid) +
    '&secret=' +
    encodeURIComponent(secret) +
    '&js_code=' +
    encodeURIComponent(String(code || '')) +
    '&grant_type=authorization_code';
  const res = await fetch(url);
  const data = await res.json();
  if (!data || data.errcode || !data.openid) {
    const errmsg = (data && (data.errmsg || data.errcode)) || 'unknown';
    throw new BusinessError('WX_LOGIN_FAILED', `微信登录失败：${errmsg}`, {
      errcode: data && data.errcode,
      errmsg: data && data.errmsg
    });
  }
  return {
    openid: String(data.openid),
    unionid: data.unionid ? String(data.unionid) : undefined,
    sessionKey: data.session_key ? String(data.session_key) : undefined
  };
}

/**
 * 申请原路退款（I-09）
 * 微信支付 v3：POST /v3/refund/domestic/refunds
 * 金额单位为「分」。out_refund_no 为商户退款单号，**幂等键**：重复提交同一 out_refund_no 不会重复出款。
 *
 * @param {{transactionId:string, outRefundNo:string, totalFen:number, refundFen:number, reason?:string}} input
 * @returns {Promise<{ok:boolean, refundId:string, status:string, outRefundNo:string, raw:object}>}
 */
async function refundPayment(input) {
  const transactionId = String((input && input.transactionId) || '').trim();
  const outRefundNo = String((input && input.outRefundNo) || '').trim();
  const totalFen = Math.round(Number((input && input.totalFen) || 0));
  const refundFen = Math.round(Number((input && input.refundFen) || 0));
  if (!transactionId) throw new Error('WXPAY_REFUND_TRANSACTION_ID_MISSING');
  if (!outRefundNo) throw new Error('WXPAY_REFUND_OUT_NO_MISSING');
  if (!(refundFen > 0)) throw new Error('WXPAY_REFUND_AMOUNT_INVALID');
  if (totalFen > 0 && refundFen > totalFen) throw new Error('WXPAY_REFUND_AMOUNT_EXCEEDS_TOTAL');

  const body = {
    transaction_id: transactionId,
    out_refund_no: outRefundNo,
    reason: String((input && input.reason) || '用户申请退款').slice(0, 80),
    amount: { total: totalFen, refund: refundFen, currency: 'CNY' }
  };
  const notifyUrl = String(runtimeConfig.getStr('WXPAY_REFUND_NOTIFY_URL') || '').trim();
  if (notifyUrl) body.notify_url = notifyUrl;

  const data = await request('POST', '/v3/refund/domestic/refunds', body);
  const status = String((data && data.status) || '');
  return {
    ok: true,
    refundId: String((data && data.refund_id) || ''),
    status, // SUCCESS / CLOSED / PROCESSING / ABNORMAL
    outRefundNo: String((data && data.out_refund_no) || outRefundNo),
    raw: data
  };
}

/** 查询退款状态 */
async function queryRefund(outRefundNo) {
  const no = String(outRefundNo || '').trim();
  if (!no) throw new Error('WXPAY_REFUND_OUT_NO_MISSING');
  const data = await request('GET', `/v3/refund/domestic/refunds/${encodeURIComponent(no)}`, undefined);
  return {
    refundId: String((data && data.refund_id) || ''),
    status: String((data && data.status) || ''),
    outRefundNo: String((data && data.out_refund_no) || no),
    amount: (data && data.amount) || null,
    raw: data
  };
}

module.exports = {
  isPayEnabled,
  createNativeOrder,
  createJsapiOrder,
  buildMiniProgramPayParams,
  code2Session,
  queryOrder,
  closeOrder,
  verifyNotify,
  parseNotify,
  refundPayment,
  queryRefund
};
