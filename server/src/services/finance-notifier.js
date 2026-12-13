'use strict';

/**
 * src/services/finance-notifier.js
 * 统一通知通道封装（邮件 + 企业微信机器人 + 飞书机器人）
 *
 * 背景（补建方案 G1）：
 *   整改前 finance-alerts / finance-reports 的推送只调 smtp-sender，
 *   核查报告步骤 3 原文要求「企微/邮件推送」，实际只兑现了邮件一半。
 *   项目里本就有成熟的企业微信机器人通道（SOFTWARE_ALERT_WEBHOOK + self-order-service
 *   的 postAlertWebhook），本模块复用它，不新造轮子、不引第三方依赖。
 *
 * 设计要点：
 *   ① 多通道统一出口：email（smtp-sender）+ wecom（企微群机器人）+ feishu（飞书自定义机器人）
 *   ② 逐渠道返回结果，调用方据此决定落库/告警，避免"一荣俱荣"的假成功
 *   ③ 失败绝不抛出到上层业务路径——告警落库才是主路径，通知是尽力而为
 *   ④ webhook 地址属敏感信息：日志与落库一律脱敏
 *   ⑤ 每个 webhook 通道都必须解析平台自身的业务错误码（企微 errcode / 飞书 code），
 *      不能只看 HTTP 200 —— 否则会重演 D1「静默失败却记 success」
 */

const crypto = require('crypto');
const logger = require('../utils/logger');
const runtimeConfig = require('./runtime-config');

const WECOM_TIMEOUT_MS = 5000;
// 飞书告警常发生在夜间/弱网时段，实测同一台机器对 open.feishu.cn 的访问会偶发
// 「fetch failed / 超时」（5s 超时下尤其明显），一次抖动就会把真实告警吞掉。
// 因此超时放宽到 12s，并对「网络类失败」自动重试一次（签名/业务错误不重试，重试无意义）。
const FEISHU_TIMEOUT_MS = 12000;

/**
 * 飞书 webhook 地址脱敏
 * 形如 https://open.feishu.cn/open-apis/bot/v2/hook/{token}
 * token 位于路径末段而非查询参数，需单独处理
 */
const maskFeishu = target => {
  const s = String(target || '');
  if (!s) return '';
  const cut = s.replace(/\/(hook)\/[A-Za-z0-9_-]{6,}/, '/$1/****');
  if (cut.length <= 20) return cut.slice(0, 8) + '****';
  return cut.slice(0, cut.length - 4) + '****';
};

/**
 * 企微 webhook 地址脱敏：仅保留尾部 6 位，避免日志/落库泄露完整 key
 *
 * 2026-12-10：飞书 token 在 URL 路径里而非 key= 查询参数，
 *   若直接用本函数会**泄露 token 明文**（尾部截断只能盖住末 6 位）。
 *   故先识别飞书形态并转交 maskFeishu，保证任何飞书地址都不会被企微脱敏器放行。
 */
const maskTarget = target => {
  const s = String(target || '');
  if (!s) return '';
  // 飞书形态优先走飞书脱敏（token 在路径末段）
  if (/\/open-apis\/bot\/v2\/hook\//.test(s)) return maskFeishu(s);
  if (s.length <= 12) return s.slice(0, 2) + '****';
  return s.slice(0, s.length - 6).replace(/key=[^&]*/, 'key=****') + '...' + s.slice(-6);
};

/**
 * 读取企微 webhook 地址
 * 优先取账务专用配置 FINANCE_ALERT_WECOM_WEBHOOK；
 * 未配置时回落 SOFTWARE_ALERT_WEBHOOK（与自助订单共用，保持单通道也能用）
 */
const wecomWebhookOf = () => {
  const dedicated = String(runtimeConfig.getStr('FINANCE_ALERT_WECOM_WEBHOOK') || '').trim();
  if (dedicated) return dedicated;
  return String(runtimeConfig.getStr('SOFTWARE_ALERT_WEBHOOK') || '').trim();
};

/**
 * 读取飞书 webhook 地址
 * 优先取账务专用配置 FINANCE_ALERT_FEISHU_WEBHOOK；
 * 未配置时回落 FINANCE_FEISHU_WEBHOOK（通用）
 */
const feishuWebhookOf = () => {
  const dedicated = String(runtimeConfig.getStr('FINANCE_ALERT_FEISHU_WEBHOOK') || '').trim();
  if (dedicated) return dedicated;
  return String(runtimeConfig.getStr('FINANCE_FEISHU_WEBHOOK') || '').trim();
};

/**
 * 读取飞书签名密钥（secret）
 * 飞书自定义机器人若开启「签名校验」，必须在请求体带 timestamp + sign。
 * 优先取账务专用 FINANCE_ALERT_FEISHU_SECRET，回落通用 FINANCE_FEISHU_SECRET。
 * 未配置时返回空串 → sendFeishu 不签名（兼容未开启签名校验的机器人）。
 */
const feishuSecretOf = () => {
  const dedicated = String(runtimeConfig.getStr('FINANCE_ALERT_FEISHU_SECRET') || '').trim();
  if (dedicated) return dedicated;
  return String(runtimeConfig.getStr('FINANCE_FEISHU_SECRET') || '').trim();
};

/**
 * 飞书签名密钥的「形态校验」。
 *
 * 真实 Secret 是飞书机器人生成的一串字符（约 30~50 位，字母数字组合），
 * 绝不以 http:// 或 https:// 开头 —— 那是 Webhook 地址。
 * 线上出现过的高频误填：把 Webhook 整条粘进了「签名密钥」框。
 * 此时会用 URL 当 HMAC key 去算签名，必然算出错误签名，
 * 飞书统一回 code=19021「sign match fail or timestamp is not within one hour」，
 * 报错文案会把人误导向「服务器时间不对」或「银行认证失败」，实际只是密钥填错。
 *
 * @returns {{ok:boolean, code:string, reason:string}}
 */
const secretShape = secret => {
  const s = String(secret || '').trim();
  if (!s) return { ok: false, code: 'EMPTY', reason: '未填写签名密钥' };
  if (/^https?:\/\//i.test(s))
    return { ok: false, code: 'LOOKS_LIKE_WEBHOOK', reason: '签名密钥被填成了 Webhook 地址' };
  if (/\s/.test(s)) return { ok: false, code: 'HAS_WHITESPACE', reason: '签名密钥含空白字符（可能跨行/带空格粘贴）' };
  if (s.length < 8) return { ok: false, code: 'TOO_SHORT', reason: '签名密钥长度明显过短' };
  return { ok: true, code: 'OK', reason: '' };
};

/** 签名失败时给业务方的可操作指引（前后端共用同一口径） */
const FEISHU_SIGN_HINT =
  '去飞书群 → 群设置 → 群机器人 → 选中该机器人 → 安全设置 → 签名校验 → 复制 Secret，' +
  '填到「飞书消息中心 → ① Webhook 与签名 → 签名密钥」后点保存再测。' +
  '注意：Secret 是一串字符，不是以 https:// 开头的 Webhook 地址。';

/**
 * 飞书签名配置体检（只读，不发请求）。
 * 供后台「自助配置向导 / 签名体检条」直接展示，让业务方在点发送前就知道配没配对。
 * @returns {{state:string, reason:string, hasWebhook:boolean, hasSecret:boolean,
 *            sameAsWebhook:boolean, hint:string}}
 *   state: ok | no_webhook | no_secret | same_as_webhook | invalid
 */
const feishuSignState = () => {
  const webhook = String(feishuWebhookOf() || '').trim();
  const secret = String(feishuSecretOf() || '').trim();
  const shape = secretShape(secret);
  const same = Boolean(webhook && secret && webhook === secret);
  let state = 'ok';
  let reason = 'Webhook 与签名密钥均已配置';
  if (!webhook) {
    state = 'no_webhook';
    reason = 'Webhook 未配置，消息发不出去';
  } else if (!secret) {
    state = 'no_secret';
    reason = '未填签名密钥；若机器人已开启「签名校验」，发送会被飞书拒绝（code 19021）';
  } else if (same) {
    state = 'same_as_webhook';
    reason = '签名密钥与 Webhook 完全相同，几乎可以确定是把 Webhook 粘进了密钥框';
  } else if (!shape.ok) {
    state = 'invalid';
    reason = shape.reason;
  }
  return {
    state,
    reason,
    detail: shape.reason,
    hasWebhook: Boolean(webhook),
    hasSecret: Boolean(secret),
    sameAsWebhook: same,
    hint: state === 'ok' ? '' : FEISHU_SIGN_HINT
  };
};

/**
 * 生成飞书自定义机器人签名（官方算法）
 *   stringToSign = timestamp + "\n" + secret   (timestamp 单位：秒)
 *   sign = base64( HMAC-SHA256(key=stringToSign, msg="") )
 * timestamp 为当前秒级 Unix 时间戳（字符串）；飞书要求偏差 ≤ 1 小时。
 * @returns {{timestamp:string, sign:string}}
 */
const feishuSign = secret => {
  // 飞书官方算法（见「自定义机器人使用指南」）：
  //   stringToSign = timestamp + "\n" + secret
  //   sign = base64( HMAC-SHA256(key=stringToSign, msg=空字符串) )
  // 注意 key 是 stringToSign 而不是 secret，message 为空；timestamp 单位为秒(s)。
  // 对应 Python: hmac.new(stringToSign.encode('utf-8'), digestmod=sha256).digest()
  const timestamp = String(Math.floor(Date.now() / 1000));
  const stringToSign = timestamp + '\n' + secret;
  const sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
  return { timestamp, sign };
};

/** 通道是否就绪（不实际发送，仅探测） */
const channelsOf = async kind => {
  const out = [];
  try {
    const smtp = require('./smtp-sender');
    if (smtp.isMailerReady()) out.push('email');
  } catch (e) {
    /* ignore */
  }
  if (wecomWebhookOf()) out.push('wecom');
  if (feishuWebhookOf()) out.push('feishu');
  if (kind === 'report') {
    // 报表推送可被开关单独关闭
    const emailOn = Number(runtimeConfig.getNum('FINANCE_REPORT_EMAIL_ENABLED') ?? 1) === 1;
    const wecomOn = Number(runtimeConfig.getNum('FINANCE_REPORT_WECOM_ENABLED') ?? 1) === 1;
    const feishuOn = Number(runtimeConfig.getNum('FINANCE_REPORT_FEISHU_ENABLED') ?? 1) === 1;
    return out.filter(c => (c === 'email' ? emailOn : c === 'wecom' ? wecomOn : feishuOn));
  }
  return out;
};

/**
 * 发送邮件
 * @returns {Promise<{ok:boolean, code?:string, error?:string}>}
 */
const sendEmail = async (to, subject, text) => {
  try {
    const smtp = require('./smtp-sender');
    if (!smtp.isMailerReady()) return { ok: false, code: 'MAIL_NOT_CONFIGURED', error: 'SMTP 未配置' };
    await smtp.sendMail({ to, subject, text });
    return { ok: true };
  } catch (e) {
    return { ok: false, code: (e && e.code) || 'MAIL_FAILED', error: (e && e.message) || String(e) };
  }
};

/**
 * 发送企业微信机器人消息
 * @param {object} payload { webhook?, markdown }
 * @returns {Promise<{ok:boolean, code?:string, error?:string}>}
 */
const sendWecom = async payload => {
  const url = String((payload && payload.webhook) || wecomWebhookOf()).trim();
  if (!url) return { ok: false, code: 'WECOM_NOT_CONFIGURED', error: '企微 Webhook 未配置' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WECOM_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        msgtype: 'markdown',
        markdown: { content: (payload && payload.markdown) || '' }
      }),
      signal: controller.signal
    });
    if (!res.ok) {
      const err = `WECOM_HTTP_${res.status}`;
      logger.warn({ status: res.status, url: maskTarget(url) }, '[finance-notifier] 企微推送返回非 2xx');
      return { ok: false, code: err, error: `企微返回 HTTP ${res.status}` };
    }
    // 企微对业务错误也会返回 200，需解析 errcode
    let body = null;
    try {
      body = await res.json();
    } catch (e) {
      body = null;
    }
    if (body && typeof body.errcode === 'number' && body.errcode !== 0) {
      return { ok: false, code: `WECOM_ERR_${body.errcode}`, error: body.errmsg || '企微业务错误' };
    }
    return { ok: true };
  } catch (e) {
    const aborted = e && e.name === 'AbortError';
    const err = aborted ? 'WECOM_TIMEOUT' : 'WECOM_FAILED';
    logger.warn({ err: (e && e.message) || String(e), url: maskTarget(url) }, '[finance-notifier] 企微推送失败');
    return { ok: false, code: err, error: aborted ? '企微推送超时' : (e && e.message) || String(e) };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * 发送飞书自定义机器人消息
 *
 * 飞书自定义机器人 Webhook（https://open.feishu.cn/open-apis/bot/v2/hook/{token}）：
 *   - 请求体：{ msg_type: 'text', content: { text: '...' } }
 *     （text 类型无需 card 配置，兼容性最好；富文本/卡片需另配）
 *   - 成功返回：{ code: 0, msg: 'success' }；HTTP 始终 200，业务成败看 code
 *   - 失败示例：{ code: 19024, msg: 'Key Words Not Found' }（关键词校验失败）
 *              { code: 11232, msg: '...' }（频率限制）
 *   - 限速：单租户单机器人 100 次/分钟、5 次/秒；超限消息直接丢弃不排队
 *
 * 与企微的关键差异：飞书用 msg_type/content 结构，错误码在 body.code 而非 body.errcode。
 * 这里必须解析 code，否则会把业务失败当成成功（与企微 errcode 同口径）。
 *
 * @param {object} payload { webhook?, title?, text }
 * @returns {Promise<{ok:boolean, code?:string, error?:string}>}
 */
const sendFeishu = async payload => {
  const url = String((payload && payload.webhook) || feishuWebhookOf()).trim();
  if (!url) return { ok: false, code: 'FEISHU_NOT_CONFIGURED', error: '飞书 Webhook 未配置' };
  const title = String((payload && payload.title) || '').trim();
  const body = String((payload && payload.text) || '').trim();
  const content = title ? `${title}\n${body}` : body;
  // 签名校验：机器人开启「签名校验」时必须带 timestamp + sign，否则飞书返回
  // "sign match fail or timestamp is not within one hour from current time"。
  // payload.secret 优先（供显式指定），否则从配置中心读取；无 secret 则不加签（兼容未开校验的机器人）。
  // 形态非法的 secret（典型：误填成 Webhook 地址）一律按「未配置」处理：
  //   - 机器人未开校验 → 不加签直接发，能成功；
  //   - 机器人已开校验 → 飞书回 19021，我们翻译成「密钥填错」的可操作指引。
  // 绝不拿错误的 key 去算出「看起来有签名」的假签名，否则会把配置错误伪装成签名不匹配。
  const rawSecret = String((payload && payload.secret) || feishuSecretOf() || '').trim();
  const shape = secretShape(rawSecret);
  const secret = shape.ok ? rawSecret : '';
  const signState = rawSecret ? (shape.ok ? 'signed' : 'invalid_secret') : 'unsigned';

  // 每次实际请求都重新生成 timestamp/sign（重试时时间戳会变化，复用旧签名可能被判超期）
  const buildMsg = () => {
    const msg = { msg_type: 'text', content: { text: content } };
    if (secret) {
      const sg = feishuSign(secret);
      msg.timestamp = sg.timestamp;
      msg.sign = sg.sign;
    }
    return msg;
  };

  /** 单次投递（含超时控制） */
  const once = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FEISHU_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildMsg()),
        signal: controller.signal
      });
      if (!res.ok) {
        const err = `FEISHU_HTTP_${res.status}`;
        logger.warn({ status: res.status, url: maskFeishu(url) }, '[finance-notifier] 飞书推送返回非 2xx');
        return { ok: false, code: err, error: `飞书返回 HTTP ${res.status}` };
      }
      // 飞书业务错误同样返回 200，必须解析 code（0 = 成功）
      let body2 = null;
      try {
        body2 = await res.json();
      } catch (e) {
        body2 = null;
      }
      if (body2 && typeof body2.code === 'number' && body2.code !== 0) {
        const bizCode = body2.code;
        const bizMsg = String(body2.msg || '');
        // 19021：签名不匹配 / 时间戳超期 / 未提供签名 —— 三者共用同一文案。
        // 这里把「配置面」的原因独立出来，避免业务方被英文原文误导去排查服务器时间。
        if (bizCode === 19021 || /sign match fail/i.test(bizMsg)) {
          return {
            ok: false,
            code: 'FEISHU_SIGN_INVALID',
            error: shape.ok
              ? '飞书拒绝签名：密钥与该机器人不匹配（或机器人重新生成过 Secret）'
              : `飞书要求签名校验，但系统没有可用的签名密钥（${shape.reason}）`,
            hint: FEISHU_SIGN_HINT,
            signState: shape.ok ? 'mismatch' : 'invalid_secret',
            bizCode,
            bizMsg
          };
        }
        return {
          ok: false,
          code: `FEISHU_ERR_${bizCode}`,
          error: bizMsg || '飞书业务错误',
          signState,
          bizCode,
          bizMsg
        };
      }
      // body 非 JSON 且 HTTP 200：无法确认业务结果，按失败处理（宁可不发也不误报成功）
      if (!body2 || typeof body2.code !== 'number') {
        return { ok: false, code: 'FEISHU_BAD_RESPONSE', error: '飞书响应格式无法识别', signState };
      }
      return { ok: true, signState };
    } catch (e) {
      const aborted = e && e.name === 'AbortError';
      const err = aborted ? 'FEISHU_TIMEOUT' : 'FEISHU_FAILED';
      logger.warn({ err: (e && e.message) || String(e), url: maskFeishu(url) }, '[finance-notifier] 飞书推送失败');
      return {
        ok: false,
        code: err,
        error: aborted ? `飞书推送超时（${FEISHU_TIMEOUT_MS / 1000}s）` : (e && e.message) || String(e),
        signState
      };
    } finally {
      clearTimeout(timer);
    }
  };

  let r = await once();
  r.attempts = 1;
  // 只对网络类失败重试一次：签名错/业务错重发结果一样，重试只会拖慢告警链路
  if (!r.ok && (r.code === 'FEISHU_TIMEOUT' || r.code === 'FEISHU_FAILED')) {
    await new Promise(res => setTimeout(res, 600));
    const r2 = await once();
    r2.attempts = 2;
    if (r2.ok) r2.retried = true;
    else r2.firstCode = r.code;
    r = r2;
  }
  return r;
};

/**
 * 生成告警的企微 markdown 内容
 */ const buildAlertMarkdown = alert => {
  const sevIcon = { critical: '🔴', warning: '🟡', info: '🔵' }[alert.severity] || '⚪';
  const sevText = { critical: '严重', warning: '警告', info: '提示' }[alert.severity] || alert.severity;
  return [
    `## ${sevIcon} 账务告警【${sevText}】`,
    `> **告警编号**：${alert.alertNo || '-'}`,
    `> **类型**：${alert.alertType || '-'}`,
    `> **标题**：${alert.title || '-'}`,
    `> **详情**：${alert.detail || '-'}`,
    `> **发生次数**：${alert.occurrences == null ? '-' : alert.occurrences}`,
    `> **首次发现**：${alert.firstSeenAt ? new Date(alert.firstSeenAt).toLocaleString('zh-CN') : '-'}`,
    `> **最近发现**：${alert.lastSeenAt ? new Date(alert.lastSeenAt).toLocaleString('zh-CN') : '-'}`,
    '',
    '请登录后台财务中心处置。'
  ].join('\n');
};

/**
 * 生成报表的企微 markdown 内容
 */
const buildReportMarkdown = snap => {
  return [
    `## 📑 财务报表推送`,
    `> **报表**：${snap.title || snap.reportKey}`,
    `> **期间**：${snap.period}`,
    `> **记录数**：${snap.rowCount == null ? '-' : snap.rowCount}`,
    snap.checksum ? `> **校验摘要**：${String(snap.checksum).slice(0, 16)}` : '',
    '',
    '明细请登录后台财务中心「报表」页签查看或导出。'
  ]
    .filter(Boolean)
    .join('\n');
};

/**
 * 生成告警的飞书纯文本内容
 *
 * 飞书自定义机器人的 text 类型按纯文本渲染，markdown 的 ** / > 语法会原样显示。
 * 这里转成「标签 + 值」的可读排版，避免用户看到一堆符号。
 */
const buildAlertTextFeishu = alert => {
  const sevText = { critical: '严重', warning: '警告', info: '提示' }[alert.severity] || alert.severity;
  return [
    `【账务告警 · ${sevText}】${alert.title || '-'}`,
    '',
    `告警编号：${alert.alertNo || '-'}`,
    `类型：${alert.alertType || '-'}`,
    `详情：${alert.detail || '-'}`,
    `发生次数：${alert.occurrences == null ? '-' : alert.occurrences}`,
    `首次发现：${alert.firstSeenAt ? new Date(alert.firstSeenAt).toLocaleString('zh-CN') : '-'}`,
    `最近发现：${alert.lastSeenAt ? new Date(alert.lastSeenAt).toLocaleString('zh-CN') : '-'}`,
    '',
    '请登录后台财务中心处置。'
  ].join('\n');
};

/**
 * 生成报表的飞书纯文本内容
 */
const buildReportTextFeishu = snap => {
  return [
    '【财务报表推送】',
    `报表：${snap.title || snap.reportKey}`,
    `期间：${snap.period}`,
    `记录数：${snap.rowCount == null ? '-' : snap.rowCount}`,
    snap.checksum ? `校验摘要：${String(snap.checksum).slice(0, 16)}` : '',
    '',
    '明细请登录后台财务中心「报表」页签查看或导出。'
  ]
    .filter(Boolean)
    .join('\n');
};

module.exports = {
  WECOM_TIMEOUT_MS,
  FEISHU_TIMEOUT_MS,
  maskTarget,
  maskFeishu,
  wecomWebhookOf,
  feishuWebhookOf,
  feishuSecretOf,
  feishuSign,
  feishuSignState,
  secretShape,
  FEISHU_SIGN_HINT,
  channelsOf,
  sendEmail,
  sendWecom,
  sendFeishu,
  buildAlertMarkdown,
  buildReportMarkdown,
  buildAlertTextFeishu,
  buildReportTextFeishu
};
