'use strict';

/**
 * src/services/notify.js —— 站内消息中心 + 渠道投递（含消息重试任务）
 *
 * 能力：
 *   1) emit()：模板渲染 → dedupeKey 去重（已存在则跳过）→ 落 messages →
 *      推进 message 域版本号（客户端据此按 since 增量拉取）；
 *      wx 渠道落 message_deliveries(pending)，由重试任务按 1/5/30 分钟退避发送
 *   2) 未读计数 / 列表 / 单条已读 / 全部已读（全部幂等）
 *   3) startRetryWorker / stopRetryWorker：每 60 秒扫描一次待投递记录
 *
 * 说明：模板不存在或已禁用时只记 warn 并返回 skipped，绝不抛错，不影响业务主流程。
 */
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const logger = require('../utils/logger');
const realtime = require('./realtime');
const wxSubscribe = require('./wx-subscribe');

// 失败退避（分钟）：第 1 次失败 → 1 分钟；第 2 次 → 5 分钟；第 3 次 → 置 dead
const BACKOFF_MIN = [1, 5, 30];
const MAX_ATTEMPTS = 3;
const RETRY_INTERVAL_MS = 60 * 1000;

let retryTimer = null;

function _ts() {
  return BigInt(nowMs());
}

function _safeJson(text) {
  if (!text) {
    return {};
  }
  try {
    const obj = JSON.parse(text);
    return obj && typeof obj === 'object' ? obj : {};
  } catch (_) {
    return {};
  }
}

/** 简单 {{var}} 渲染；缺失变量替换为空串 */
function render(tpl, vars) {
  const source = String(tpl === undefined || tpl === null ? '' : tpl);
  const data = vars && typeof vars === 'object' ? vars : {};
  return source.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    const value = data[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

/**
 * 内置兜底模板：配置中心尚未建模板时也能正常发消息
 * 说明：DB 中存在同 code 记录时以 DB 为准（含 enabled=false 的禁用语义）
 */
const DEFAULT_TEMPLATES = {
  appointment_submitted: {
    code: 'appointment_submitted',
    category: 'appointment',
    channels: 'inapp',
    titleTpl: '预约已受理',
    pagePath: '/pages/my-tickets/index?tab=appointment',
    bodyTpl:
      '您的预约 {{appointmentNo}} 已受理，业务进行中，剧团专人将在 30 分钟内电话回访（{{phone}}），确认演出剧目、日期、地点、场次等细节。'
  },
  appointment_callback_due: {
    code: 'appointment_callback_due',
    category: 'appointment',
    channels: 'inapp',
    titleTpl: '预约待回访提醒',
    pagePath: '',
    bodyTpl: '预约 {{appointmentNo}}（{{customerName}} / {{phone}}）即将到达 30 分钟回访时限，请尽快电话回访。'
  },
  appointment_callback_overdue: {
    code: 'appointment_callback_overdue',
    category: 'appointment',
    channels: 'inapp',
    titleTpl: '预约回访已超时',
    pagePath: '',
    bodyTpl: '预约 {{appointmentNo}}（{{customerName}} / {{phone}}）已超过 30 分钟回访时限，请立即处理并升级跟进。'
  },
  appointment_confirmed: {
    code: 'appointment_confirmed',
    category: 'appointment',
    channels: 'inapp',
    titleTpl: '预约已确认',
    pagePath: '/pages/my-tickets/index?tab=appointment',
    bodyTpl: '您的预约 {{appointmentNo}} 已确认，演出日期 {{scheduleDate}}，共 {{ticketCount}} 张票。'
  },
  appointment_rejected: {
    code: 'appointment_rejected',
    category: 'appointment',
    channels: 'inapp',
    titleTpl: '预约未通过',
    pagePath: '/pages/my-tickets/index?tab=appointment',
    bodyTpl: '您的预约 {{appointmentNo}} 未通过审核，原因：{{reason}}。'
  },
  appointment_cancelled: {
    code: 'appointment_cancelled',
    category: 'appointment',
    channels: 'inapp',
    titleTpl: '预约已取消',
    pagePath: '/pages/my-tickets/index?tab=appointment',
    bodyTpl: '您的预约 {{appointmentNo}} 已取消。'
  },
  order_cancelled: {
    code: 'order_cancelled',
    category: 'order',
    channels: 'inapp',
    titleTpl: '订单已取消',
    pagePath: '/pages/my-tickets/index?tab=order',
    bodyTpl: '订单 {{orderNo}} 已取消。'
  },
  refund_decided: {
    code: 'refund_decided',
    category: 'refund',
    channels: 'inapp',
    titleTpl: '退款申请已处理',
    pagePath: '/pages/my-tickets/index?tab=order',
    bodyTpl: '退款申请 {{requestNo}} 处理结果：{{status}}。{{note}}'
  },
  approval_error: {
    code: 'approval_error',
    category: 'system',
    channels: 'inapp',
    titleTpl: '自动审批异常',
    pagePath: '',
    bodyTpl: '业务 {{bizType}}/{{bizId}} 自动审批异常，已降级人工处理：{{error}}'
  },
  /* ---------- 审批 5 场景（发起 / 待办 / 通过 / 驳回 / 转交） ---------- */
  approval_submitted: {
    code: 'approval_submitted',
    category: 'approval',
    channels: 'inapp',
    recipients: 'initiator',
    pagePath: '/admin/approval.html',
    titleTpl: '审批已提交',
    bodyTpl: '{{flowName}} 审批已提交：{{bizType}}/{{bizId}}，当前节点「{{nodeName}}」。'
  },
  approval_pending: {
    code: 'approval_pending',
    category: 'approval',
    channels: 'inapp,feishu,email',
    recipients: 'approver',
    pagePath: '/admin/approval.html',
    titleTpl: '待您审批：{{nodeName}}',
    bodyTpl: '{{flowName}} 有新的审批待办：{{bizType}}/{{bizId}}，节点「{{nodeName}}」，请及时处理。'
  },
  approval_approved: {
    code: 'approval_approved',
    category: 'approval',
    channels: 'inapp,feishu,email',
    recipients: 'initiator',
    pagePath: '/admin/approval.html',
    titleTpl: '审批已通过',
    bodyTpl: '{{flowName}} 审批已通过：{{bizType}}/{{bizId}}。'
  },
  approval_rejected: {
    code: 'approval_rejected',
    category: 'approval',
    channels: 'inapp,feishu,email',
    recipients: 'initiator',
    pagePath: '/admin/approval.html',
    titleTpl: '审批已驳回',
    bodyTpl: '{{flowName}} 审批被驳回：{{bizType}}/{{bizId}}，原因：{{reason}}。'
  },
  approval_transferred: {
    code: 'approval_transferred',
    category: 'approval',
    channels: 'inapp',
    recipients: 'transferFrom,transferTo',
    pagePath: '/admin/approval.html',
    titleTpl: '审批已转交',
    bodyTpl: '{{flowName}} 的审批任务已由 {{transferFrom}} 转交给 {{transferTo}}。'
  },
  approval_withdrawn: {
    code: 'approval_withdrawn',
    category: 'approval',
    channels: 'inapp',
    recipients: 'approver',
    pagePath: '/admin/approval.html',
    titleTpl: '审批已撤回',
    bodyTpl: '{{flowName}} 的审批已由发起人撤回：{{bizType}}/{{bizId}}。'
  }
};

/** 读取启用中的模板（禁用视同不存在）；无 DB 记录时回退内置模板 */
async function _loadTemplate(code) {
  if (!code) {
    return null;
  }
  const tpl = await prisma.messageTemplate.findUnique({ where: { code: String(code) } });
  if (tpl) {
    return tpl.enabled ? tpl : null;
  }
  return DEFAULT_TEMPLATES[String(code)] || null;
}

/**
 * 读取模板配置（含禁用状态与接收对象），供审批场景通知与预览使用
 * 内置兜底模板视为启用；DB 无记录时返回默认模板副本
 */
async function getTemplate(code) {
  if (!code) {
    return null;
  }
  const row = await prisma.messageTemplate.findUnique({ where: { code: String(code) } });
  if (row) {
    return row;
  }
  const fallback = DEFAULT_TEMPLATES[String(code)];
  return fallback ? Object.assign({ enabled: true, recipients: '' }, fallback) : null;
}

/**
 * 发送一条站内消息
 * @param {{code:string, userType?:string, userId:string, vars?:object,
 *          biz?:{type?:string,id?:string}, dedupeKey?:string, category?:string}} input
 * @returns {Promise<{ok:boolean, skipped?:boolean, reason?:string, messageId?:string}>}
 */
async function emit({ code, userType = 'customer', userId, vars, biz, dedupeKey, category } = {}) {
  try {
    if (!userId) {
      return { ok: false, skipped: true, reason: 'missing_user' };
    }
    const tpl = await _loadTemplate(code);
    if (!tpl) {
      logger.warn({ code }, '[notify] 消息模板不存在或已禁用，跳过发送');
      return { ok: false, skipped: true, reason: 'template_not_found' };
    }
    const key = dedupeKey ? String(dedupeKey).slice(0, 200) : null;

    // 去重：命中已存在则直接跳过（并发下由唯一索引兜底）
    if (key) {
      const exists = await prisma.message.findUnique({ where: { dedupeKey: key } });
      if (exists) {
        return { ok: true, skipped: true, reason: 'duplicate', messageId: exists.id };
      }
    }

    const title = render(tpl.titleTpl, vars);
    const body = render(tpl.bodyTpl, vars);
    const bizType = biz && biz.type ? String(biz.type) : null;
    const bizId = biz && biz.id ? String(biz.id) : null;

    let message;
    try {
      message = await prisma.message.create({
        data: {
          id: idByCtx('msg', 12, nanoid),
          userType: String(userType),
          userId: String(userId),
          category: category || tpl.category || 'system',
          type: code ? String(code) : 'notice',
          title: title.slice(0, 200),
          body: body || null,
          payloadJson: vars ? JSON.stringify(vars).slice(0, 4000) : null,
          bizType,
          bizId,
          pagePath: tpl.pagePath || null,
          dedupeKey: key,
          ts: _ts()
        }
      });
    } catch (err) {
      if (err && err.code === 'P2002') {
        const exists = await prisma.message.findUnique({ where: { dedupeKey: key } });
        if (exists) {
          return { ok: true, skipped: true, reason: 'duplicate', messageId: exists.id };
        }
      }
      throw err;
    }

    // inapp 渠道：推进 message 域版本号，客户端收到版本变化后按 since 增量拉取
    const channels = String(tpl.channels || 'inapp')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    if (channels.includes('inapp')) {
      realtime.bump('message');
    }

    // wx 渠道：同一事件同时登记微信投递；配额不足/无 openid/模板未配置时降级为 skipped，仅发站内
    if (channels.includes('wx')) {
      const prep = await _prepareWxDelivery({ message, tpl, userType, userId, vars, title, body });
      await prisma.messageDelivery.create({
        data: {
          id: idByCtx('msgDlv', 12, nanoid),
          messageId: message.id,
          channel: 'wx',
          status: prep.skipReason ? 'skipped' : 'pending',
          attempts: 0,
          lastError: prep.skipReason || null,
          openid: prep.openid || null,
          scene: prep.scene || null,
          templateId: prep.templateId || null,
          payloadJson: prep.payload ? JSON.stringify(prep.payload).slice(0, 4000) : null,
          nextRetryAt: prep.skipReason ? null : new Date(),
          ts: _ts()
        }
      });
    }

    return { ok: true, messageId: message.id };
  } catch (err) {
    logger.warn({ code, err: err.message }, '[notify] 消息发送失败（已忽略）');
    return { ok: false, reason: err.message };
  }
}

/**
 * 群 / 邮箱广播（审批通知用）
 *
 * 与 emit 的区别：emit 是「一个接收人一条站内信」，本函数是「一个事件一次广播」。
 * 审批模板的 recipients 是多个人（发起人 + 审批人 + 角色成员），若对每个人都发一次飞书群消息
 * 会在群里刷屏，因此群渠道独立登记、按模板去重键只发一次。
 *
 * - 每个启用的广播渠道登记一条 message_deliveries（pending），由重试任务按 1/5/30 分钟退避投递
 * - immediate=true 时立即投递一次（不等结果返回给业务主流程），失败由重试任务兜底
 * - 模板不存在 / 未启用广播渠道时静默跳过，绝不抛错影响审批主流程
 *
 * @param {{code:string, vars?:object, biz?:{type?:string,id?:string}, dedupeKey?:string, immediate?:boolean}} input
 * @returns {Promise<{ok:boolean, skipped?:boolean, reason?:string, messageId?:string, deliveries?:number}>}
 */
async function emitBroadcast({ code, vars, biz, dedupeKey, immediate } = {}) {
  try {
    const tpl = await _loadTemplate(code);
    if (!tpl) {
      logger.warn({ code }, '[notify] 广播模板不存在或已禁用，跳过');
      return { ok: false, skipped: true, reason: 'template_not_found' };
    }
    const channels = String(tpl.channels || '')
      .split(',')
      .map(s => s.trim())
      .filter(c => BROADCAST_CHANNELS.includes(c));
    if (!channels.length) {
      return { ok: true, skipped: true, reason: 'no_broadcast_channel' };
    }
    const key = dedupeKey ? String(dedupeKey).slice(0, 200) : null;
    if (key) {
      const exists = await prisma.message.findUnique({ where: { dedupeKey: key } });
      if (exists) {
        return { ok: true, skipped: true, reason: 'duplicate', messageId: exists.id };
      }
    }

    const title = render(tpl.titleTpl, vars).slice(0, 200);
    const body = render(tpl.bodyTpl, vars);
    const message = await prisma.message.create({
      data: {
        id: idByCtx('msg', 12, nanoid),
        userType: 'admin',
        userId: BROADCAST_USER,
        category: tpl.category || 'approval',
        type: code ? String(code) : 'notice',
        title,
        body: body || null,
        payloadJson: vars ? JSON.stringify(vars).slice(0, 4000) : null,
        bizType: biz && biz.type ? String(biz.type) : null,
        bizId: biz && biz.id ? String(biz.id) : null,
        pagePath: tpl.pagePath || null,
        dedupeKey: key,
        ts: _ts()
      }
    });

    const created = [];
    for (const channel of channels) {
      created.push(
        await prisma.messageDelivery.create({
          data: {
            id: idByCtx('msgDlv', 12, nanoid),
            messageId: message.id,
            channel,
            status: 'pending',
            attempts: 0,
            lastError: null,
            nextRetryAt: new Date(),
            ts: _ts()
          }
        })
      );
    }

    if (immediate !== false && created.length) {
      // 不阻塞审批主流程：投递结果由重试任务兜底
      setImmediate(() => {
        Promise.all(
          created.map(row =>
            _attemptDelivery(row, new Date()).catch(err =>
              logger.warn({ err: err.message, channel: row.channel }, '[notify] 广播即时投递异常')
            )
          )
        ).catch(() => {});
      });
    }

    return { ok: true, messageId: message.id, deliveries: created.length, channels };
  } catch (err) {
    logger.warn({ code, err: err.message }, '[notify] 广播登记失败（已忽略）');
    return { ok: false, reason: err.message };
  }
}

/**
 * 消息类型 → 微信订阅模板场景（复用既有 3 个订阅模板，不新增模板）
 */
const WX_SCENE_BY_TYPE = {
  appointment_submitted: 'order',
  appointment_confirmed: 'order',
  appointment_rejected: 'order',
  appointment_cancelled: 'order',
  order_cancelled: 'order',
  refund_decided: 'order'
};

/**
 * 准备微信投递登记：解析 openid、选择订阅模板场景、校验一次性配额
 * 返回 payload 快照供重试/手工重投直接使用；skipReason 非空表示降级只发站内
 */
async function _prepareWxDelivery({ message, tpl, userType, userId, vars, title, body }) {
  if (String(userType) !== 'customer') {
    return { skipReason: 'user_type_not_supported' };
  }
  const v = vars || {};
  let openid = v.openid ? String(v.openid) : '';
  if (!openid) {
    try {
      const user = await prisma.ticketWxUserV1.findUnique({ where: { id: String(userId) }, select: { openid: true } });
      openid = user && user.openid ? String(user.openid) : '';
    } catch (_) {
      openid = '';
    }
  }
  if (!openid) {
    return { skipReason: 'no_openid' };
  }

  const scene =
    v.wxScene && wxSubscribe.SCENES[v.wxScene] ? String(v.wxScene) : WX_SCENE_BY_TYPE[message.type] || 'order';
  const templateId = wxSubscribe.templateIdOf(scene);
  if (!templateId) {
    return { openid, scene, skipReason: 'template_not_configured' };
  }

  let quota;
  try {
    quota = await wxSubscribe.quotaOf(openid, templateId);
  } catch (err) {
    logger.warn({ err: err.message, openid }, '[notify] 订阅配额校验失败，降级只发站内');
    return { openid, scene, templateId, skipReason: 'quota_check_failed' };
  }
  if (quota <= 0) {
    return { openid, scene, templateId, skipReason: 'quota_exhausted' };
  }

  const page =
    tpl.pagePath || (wxSubscribe.SCENES[scene] && wxSubscribe.SCENES[scene].page) || 'pages/my-tickets/index';
  const data = wxSubscribe.buildDataFromVars(scene, v, { title, body, type: message.type });
  return {
    openid,
    scene,
    templateId,
    payload: { openid, scene, templateId, page, data, orderNo: v.orderNo ? String(v.orderNo) : '' }
  };
}

/**
 * 按手机号解析小程序消息接收人（TicketWxUserV1.id）
 * 预约/订单的 customerId 指向 CRM 客户，而消息中心的 userId 是小程序用户 id，二者需按手机号桥接
 * @returns {Promise<string|null>}
 */
async function resolveCustomerUserId(phone) {
  const p = String(phone === undefined || phone === null ? '' : phone).trim();
  if (!p) {
    return null;
  }
  try {
    const row = await prisma.ticketWxUserV1.findFirst({ where: { phone: p }, select: { id: true } });
    return row ? row.id : null;
  } catch (err) {
    logger.warn({ err: err.message }, '[notify] 手机号解析小程序用户失败');
    return null;
  }
}

/** 未读数量 */
async function unreadCount(userType, userId) {
  if (!userId) {
    return 0;
  }
  return prisma.message.count({ where: { userType: String(userType), userId: String(userId), readAt: null } });
}

/** 分页列表（含总数） */
async function listMessages({ userType, userId, category, page = 1, pageSize = 20, since } = {}) {
  const where = { userType: String(userType), userId: String(userId) };
  if (category) {
    where.category = String(category);
  }
  if (since) {
    const d = new Date(since);
    if (!Number.isNaN(d.getTime())) {
      where.createdAt = { gte: d };
    }
  }
  const skip = (Math.max(1, Number(page) || 1) - 1) * Math.min(500, Math.max(1, Number(pageSize) || 20));
  const take = Math.min(500, Math.max(1, Number(pageSize) || 20));
  const [rows, total] = await Promise.all([
    prisma.message.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.message.count({ where })
  ]);
  return { rows, total };
}

/** 单条已读（幂等：已读再次调用不报错） */
async function markRead({ userType, userId, id }) {
  if (!id) {
    return { ok: false, updated: 0 };
  }
  const row = await prisma.message.findFirst({
    where: { id: String(id), userType: String(userType), userId: String(userId) }
  });
  if (!row) {
    return { ok: false, updated: 0 };
  }
  const result = await prisma.message.updateMany({
    where: { id: row.id, readAt: null },
    data: { readAt: new Date(), ts: _ts() }
  });
  return { ok: true, updated: result.count };
}

/** 全部已读（幂等） */
async function markAllRead({ userType, userId, category } = {}) {
  const where = { userType: String(userType), userId: String(userId), readAt: null };
  if (category) {
    where.category = String(category);
  }
  const result = await prisma.message.updateMany({ where, data: { readAt: new Date(), ts: _ts() } });
  return { ok: true, updated: result.count };
}

/**
 * 默认微信渠道发送器
 * 小程序订阅消息依赖订单上下文与模板 ID，缺失时直接抛错 → 由重试任务退避至 dead，
 * 便于在日志中暴露「模板未配置」而不是静默丢弃。
 */
async function defaultWxSender({ delivery, _message, payload }) {
  // 优先使用投递快照（P3 起登记时已解析 openid/模板/数据），重试与手工重投无需回查业务上下文
  const snap = (delivery && delivery.payloadJson ? _safeJson(delivery.payloadJson) : null) || null;
  if (snap && snap.openid && snap.templateId) {
    const quota = await wxSubscribe.quotaOf(snap.openid, snap.templateId);
    if (quota <= 0) {
      const err = new Error('订阅消息一次性配额已用尽');
      err.code = 'QUOTA_EXHAUSTED';
      throw err;
    }
    const result = await wxSubscribe.sendRaw(snap);
    if (!result.ok) {
      const err = new Error(result.reason || result.errmsg || '订阅消息发送失败');
      if (result.reason === 'no_openid') {
        err.code = 'NO_OPENID';
      }
      if (result.reason === 'template_not_configured') {
        err.code = 'TEMPLATE_NOT_CONFIGURED';
      }
      throw err;
    }
    return result;
  }
  // 兼容 P3 前的旧记录：按 orderNo 走原订单通知链路
  const orderNo = payload.orderNo ? String(payload.orderNo) : '';
  if (!orderNo) {
    throw new Error('缺少订单上下文（payload.orderNo），无法发送订阅消息');
  }
  const result = await wxSubscribe.notifyOrderSuccess(orderNo);
  if (!result.ok) {
    throw new Error(result.reason || result.errmsg || '订阅消息发送失败');
  }
  return result;
}

let wxSender = defaultWxSender;

/** 替换微信发送器（单测注入 / 后续接入通用模板发送时使用） */
function setWxSender(fn) {
  wxSender = typeof fn === 'function' ? fn : defaultWxSender;
}

/** 群/邮件广播渠道（审批通知用）：由 emitBroadcast 登记，与 per-user 站内信分离 */
const BROADCAST_CHANNELS = ['feishu', 'email'];
/** 广播消息的内置接收账号标识：不是真实账号，不会出现在任何人的站内信列表 */
const BROADCAST_USER = '__broadcast__';

/** 配额/配置类失败不是瞬时错误：直接置 skipped，不占用重试次数 */
function _isSkipError(err) {
  const code = String((err && err.code) || '');
  return [
    'QUOTA_EXHAUSTED',
    'NO_OPENID',
    'TEMPLATE_NOT_CONFIGURED',
    'USER_TYPE_NOT_SUPPORTED',
    // 渠道未配置（Webhook / SMTP / 收件人缺失）属于配置问题，重试无意义
    'FEISHU_NOT_CONFIGURED',
    'MAIL_NOT_CONFIGURED',
    'MAIL_NO_RECIPIENT',
    'CHANNEL_NOT_SUPPORTED',
    // SMTP 认证失败（535）：凭证错误，重试只会把同一条消息失败三次再转死信
    'SMTP_AUTH_FAILED'
  ].includes(code);
}

/** 邮件广播收件人：审批专用配置优先，空则回落到财务告警收件人 */
function _approvalMailRecipients() {
  const runtimeConfig = require('./runtime-config');
  const raw = String(
    runtimeConfig.getStr('APPROVAL_NOTIFY_EMAILS') || runtimeConfig.getStr('FINANCE_ALERT_EMAILS') || ''
  ).trim();
  if (!raw) {
    return [];
  }
  return raw
    .split(/[,;]/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * 按渠道分派一次投递（内部）
 * - wx：走既有订阅消息发送器
 * - feishu / email：群与邮箱广播，复用财务通知器的签名与 SMTP 实现
 * 发送器返回 {ok:false, code} 而非抛错时，这里统一转成带 code 的异常，
 * 以便 _isSkipError 区分「配置缺失」与「瞬时失败」。
 */
async function _dispatchChannel(delivery, message, payload) {
  const channel = String(delivery.channel || 'wx');
  if (channel === 'wx') {
    return wxSender({ delivery, message, payload });
  }
  if (channel === 'feishu' || channel === 'email') {
    const notifier = require('./finance-notifier');
    const title = String(message.title || '');
    const text = String(message.body || message.title || '');
    let res;
    if (channel === 'feishu') {
      res = await notifier.sendFeishu({ title, text });
    } else {
      const to = _approvalMailRecipients();
      if (!to.length) {
        const err = new Error('未配置审批通知收件人');
        err.code = 'MAIL_NO_RECIPIENT';
        throw err;
      }
      res = await notifier.sendEmail(to.join(','), title, text);
    }
    if (!res || !res.ok) {
      const err = new Error((res && (res.error || res.code)) || '投递失败');
      err.code = (res && res.code) || 'CHANNEL_SEND_FAILED';
      throw err;
    }
    return res;
  }
  const err = new Error(`不支持的投递渠道：${channel}`);
  err.code = 'CHANNEL_NOT_SUPPORTED';
  throw err;
}

/**
 * 执行一次投递尝试（内部）：成功 sent；可重试错误按 1/5/30 分钟退避；第 3 次失败置 dead
 * @returns {Promise<object>} 更新后的投递记录
 */
async function _attemptDelivery(delivery, now) {
  const message = await prisma.message.findUnique({ where: { id: delivery.messageId } });
  if (!message) {
    return prisma.messageDelivery.update({
      where: { id: delivery.id },
      data: {
        status: 'dead',
        attempts: delivery.attempts + 1,
        lastError: '消息不存在',
        nextRetryAt: null,
        ts: _ts()
      }
    });
  }
  const payload = _safeJson(delivery.payloadJson) || _safeJson(message.payloadJson) || {};
  try {
    await _dispatchChannel(delivery, message, payload);
    return prisma.messageDelivery.update({
      where: { id: delivery.id },
      data: {
        status: 'sent',
        attempts: delivery.attempts + 1,
        sentAt: new Date(),
        lastError: null,
        nextRetryAt: null,
        ts: _ts()
      }
    });
  } catch (err) {
    if (_isSkipError(err)) {
      return prisma.messageDelivery.update({
        where: { id: delivery.id },
        data: {
          status: 'skipped',
          lastError: String(err.message || err).slice(0, 500),
          nextRetryAt: null,
          ts: _ts()
        }
      });
    }
    const attempts = delivery.attempts + 1;
    const isDead = attempts >= MAX_ATTEMPTS;
    const next = isDead
      ? null
      : new Date(now.getTime() + BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] * 60 * 1000);
    return prisma.messageDelivery.update({
      where: { id: delivery.id },
      data: {
        status: isDead ? 'dead' : 'pending',
        attempts,
        lastError: String(err.message || err).slice(0, 500),
        nextRetryAt: next,
        ts: _ts()
      }
    });
  }
}

/** 执行一轮待投递扫描（供定时任务与单测调用） */
async function retryOnce({ now = new Date() } = {}) {
  const rows = await prisma.messageDelivery.findMany({
    where: { status: 'pending', nextRetryAt: { lte: now } },
    orderBy: { nextRetryAt: 'asc' },
    take: 50
  });
  let sent = 0;
  let failed = 0;
  let dead = 0;
  let skipped = 0;
  for (const delivery of rows) {
    const updated = await _attemptDelivery(delivery, now);
    if (updated.status === 'sent') {
      sent += 1;
    } else if (updated.status === 'dead') {
      dead += 1;
    } else if (updated.status === 'skipped') {
      skipped += 1;
    } else {
      failed += 1;
    }
  }
  return { scanned: rows.length, sent, failed, dead, skipped };
}

/**
 * 手工重投（后台）：允许 dead / skipped / failed / pending 重投一次，立即执行并返回最新记录
 * 不重置 attempts，保证「已重试次数」可追溯；成功后 status=sent
 */
async function retryDelivery(id, actor) {
  const row = await prisma.messageDelivery.findUnique({ where: { id: String(id) } });
  if (!row) {
    return { ok: false, reason: 'not_found' };
  }
  if (!['wx', ...BROADCAST_CHANNELS].includes(String(row.channel || ''))) {
    return { ok: false, reason: 'channel_not_supported' };
  }
  if (row.status === 'sent') {
    return { ok: false, reason: 'already_sent' };
  }
  const now = new Date();
  await prisma.messageDelivery.update({
    where: { id: row.id },
    data: {
      status: 'pending',
      nextRetryAt: now,
      retriedBy: actor || null,
      lastRetryAt: now,
      ts: _ts()
    }
  });
  const fresh = await prisma.messageDelivery.findUnique({ where: { id: row.id } });
  const updated = await _attemptDelivery(fresh, now);
  return {
    ok: updated.status === 'sent',
    reason: updated.status === 'sent' ? undefined : updated.status,
    error: updated.lastError || undefined,
    delivery: updated
  };
}

/** 渠道投递重试任务（默认 60 秒一轮） */
function startRetryWorker(intervalMs = RETRY_INTERVAL_MS) {
  if (retryTimer) {
    return retryTimer;
  }
  retryTimer = setInterval(
    () => {
      retryOnce().catch(err => logger.warn({ err: err.message }, '[notify] 投递重试任务异常'));
    },
    Math.max(10000, Number(intervalMs) || RETRY_INTERVAL_MS)
  );
  if (retryTimer.unref) {
    retryTimer.unref();
  }
  return retryTimer;
}

function stopRetryWorker() {
  if (retryTimer) {
    clearInterval(retryTimer);
  }
  retryTimer = null;
}

module.exports = {
  emit,
  emitBroadcast,
  BROADCAST_CHANNELS,
  render,
  getTemplate,
  DEFAULT_TEMPLATES,
  resolveCustomerUserId,
  unreadCount,
  listMessages,
  markRead,
  markAllRead,
  retryOnce,
  retryDelivery,
  setWxSender,
  startRetryWorker,
  stopRetryWorker
};
