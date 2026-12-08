/**
 * message-guard.js —— 后台消息列表全链路校验（浏览器 / Node 共用，零依赖）
 * 职责：类型识别、条目完整性校验、状态单接口返回值校验、自动回复状态枚举归一。
 * 不触发跳转、不操作 DOM；异常一律返回结构化结果，由调用方决定降级展示。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MsgGuard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var KINDS = {
    APPOINTMENT: 'appointment', // 演出预约
    SEAT: 'seat',               // 订座
    APPROVAL: 'approval',
    PAGE: 'page',
    UNKNOWN: 'unknown',
    INVALID: 'invalid'
  };

  var APPOINTMENT_STATUS = ['pending', 'confirmed', 'rejected', 'cancelled', 'converted'];
  var SEAT_STATUS = ['pending_payment', 'paid', 'issued', 'checked_in', 'cancelled', 'expired', 'refunded'];

  var REPLY_MAP = {
    replied: { code: 'replied', label: '已回复' },
    handled: { code: 'replied', label: '已回复' },
    done: { code: 'replied', label: '已回复' },
    auto: { code: 'auto', label: '自动回复' },
    auto_replied: { code: 'auto', label: '自动回复' },
    new: { code: 'pending', label: '待回复' },
    pending: { code: 'pending', label: '待回复' },
    pending_reply: { code: 'pending', label: '待回复' },
    ignored: { code: 'none', label: '无需回复' },
    no_reply: { code: 'none', label: '无需回复' },
    not_needed: { code: 'none', label: '无需回复' },
    none: { code: 'none', label: '无需回复' }
  };

  function text(v, max) {
    if (v === null || v === undefined) return '';
    var s = typeof v === 'string' ? v : String(v);
    return max > 0 ? s.slice(0, max) : s;
  }
  function lower(v) { return text(v).toLowerCase(); }
  function has(str, words) {
    for (var i = 0; i < words.length; i += 1) if (str.indexOf(words[i]) >= 0) return true;
    return false;
  }

  /** 安全解析 payloadJson：字符串/对象/损坏值都返回对象，绝不抛错 */
  function parsePayload(m) {
    // 兼容两种输入：接口原始消息（payloadJson）与已归一消息（payload 对象）
    if (m && m.payload && typeof m.payload === 'object' && !Array.isArray(m.payload)) return m.payload;
    var p = m && m.payloadJson;
    if (!p) return {};
    if (typeof p === 'object') return p;
    try {
      var v = JSON.parse(String(p));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (_) { return {}; }
  }

  /** 类型识别：订座优先于预约，避免带 appointmentNo 的订单消息被误判 */
  function classify(m) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) {
      return { kind: KINDS.INVALID, valid: false, reason: '消息条目不是对象' };
    }
    var p = parsePayload(m);
    var hay = [
      lower(m.type), lower(m.category), lower(m.bizType), lower(m.pagePath),
      lower(p.type), lower(p.bizType), lower(p.scene), lower(p.kind)
    ].join(' ');

    if (has(hay, ['订座', '座位预订', 'seat', 'ticket_order', 'ticketorder', 'ticketing', 'booking_seat', 'seat_reservation']) ||
        (has(hay, ['order']) && has(hay, ['ticket', 'orderno']))) {
      return { kind: KINDS.SEAT, valid: true, reason: '', payload: p };
    }
    if (has(hay, ['演出预约', '预约受理', 'appointment'])) {
      return { kind: KINDS.APPOINTMENT, valid: true, reason: '', payload: p };
    }
    if (has(hay, ['approval_', 'approval.html', 'flowcode'])) {
      return { kind: KINDS.APPROVAL, valid: true, reason: '', payload: p };
    }
    if (/^\/admin\//i.test(text(m.pagePath))) {
      return { kind: KINDS.PAGE, valid: true, reason: '', payload: p };
    }
    return {
      kind: KINDS.UNKNOWN, valid: false,
      reason: '消息类型未定义（type=' + (text(m.type) || '空') + '）',
      payload: p
    };
  }

  /** 消息条目完整性：保留问题清单，但不阻断渲染（由上层降级展示） */
  function validateMessage(m) {
    var issues = [];
    if (!m || typeof m !== 'object' || Array.isArray(m)) {
      return { valid: false, issues: ['消息条目不是对象'], normalized: null };
    }
    if (!text(m.id)) issues.push('缺少消息 id');
    var cls = classify(m);
    if (!cls.valid) issues.push(cls.reason);
    if (!text(m.title)) issues.push('缺少标题');
    if (m.body === null || m.body === undefined) issues.push('缺少正文');
    var p = cls.payload || {};
    if (m.payloadJson && !p.__parsed && Object.keys(p).length === 0 && String(m.payloadJson).trim() !== '{}') {
      // 损坏的 payload 不视为致命：正文与关联信息仍可展示
      issues.push('payloadJson 无法解析，已按空关联信息处理');
    }
    var normalized = {
      id: text(m.id),
      type: text(m.type) || 'unknown',
      category: text(m.category) || 'system',
      bizType: text(m.bizType) || text(p.bizType),
      bizId: text(m.bizId) || text(p.bizId),
      title: text(m.title) || '未命名消息',
      body: m.body === null || m.body === undefined ? '' : text(m.body, 20000),
      read: !!(m.read || m.readAt),
      createdAt: m.createdAt || '',
      pagePath: text(m.pagePath),
      payload: p,
      kind: cls.kind,
      classification: cls
    };
    return { valid: issues.length === 0, issues: issues, normalized: normalized };
  }

  /** 从消息里提取业务单号：优先 payload，其次 bizId */
  function relationOf(m) {
    var p = parsePayload(m);
    return {
      appointmentNo: text(p.appointmentNo || p.appointment_no) || (classify(m).kind === KINDS.APPOINTMENT ? text(p.no || m.bizId) : ''),
      orderNo: text(p.orderNo || p.order_no || p.ticketOrderNo) || (classify(m).kind === KINDS.SEAT ? text(m.bizId) : ''),
      customerName: text(p.customerName || p.customer_name),
      phone: text(p.phone),
      status: text(p.status || p.appointmentStatus || p.orderStatus),
      eventTitle: text(p.eventTitle || p.playTitle || p.title)
    };
  }

  /** 附件：兼容常见字段名；没有附件时返回空数组（前端展示「无附件」） */
  function attachmentsOf(m) {
    var p = parsePayload(m);
    var raw = p.attachments || p.files || p.images || [];
    if (typeof raw === 'string') raw = raw.split(/[,，\s]+/).filter(Boolean);
    if (!Array.isArray(raw)) return [];
    return raw.map(function (x) {
      if (typeof x === 'string') return { name: x.split('/').pop() || x, url: x };
      if (!x || typeof x !== 'object') return null;
      return {
        name: text(x.name || x.fileName || x.title || x.url || '附件'),
        url: text(x.url || x.href || x.path)
      };
    }).filter(Boolean);
  }

  /** 自动回复状态归一：所有未知值显式落到 unknown，绝不冒充「自动回复」 */
  function normalizeReplyStatus(raw) {
    if (raw && typeof raw === 'object') {
      if (raw.code !== undefined) return normalizeReplyStatus(raw.code);
      if (raw.status !== undefined) return normalizeReplyStatus(raw.status);
      if (raw.autoReply !== undefined) return normalizeReplyStatus(raw.autoReply);
    }
    if (typeof raw === 'boolean') return raw ? { code: 'auto', label: '自动回复', raw: raw } : { code: 'none', label: '无需回复', raw: raw };
    if (raw === null || raw === undefined || raw === '') return { code: 'unknown', label: '状态未知', raw: raw };
    var key = lower(raw).replace(/[\s-]+/g, '_');
    var hit = REPLY_MAP[key] || REPLY_MAP[lower(raw)];
    return hit
      ? { code: hit.code, label: hit.label, raw: raw, valid: true }
      : { code: 'unknown', label: '状态未知', raw: raw, valid: false };
  }

  /** 状态单接口返回值校验：支持数组 / {data} / {items} / {rows} 四种包装 */
  function unwrap(payload) {
    if (Array.isArray(payload)) return payload;
    if (!payload || typeof payload !== 'object') return [];
    if (Array.isArray(payload.data)) return payload.data;
    if (Array.isArray(payload.items)) return payload.items;
    if (Array.isArray(payload.rows)) return payload.rows;
    if (payload.data && typeof payload.data === 'object') return unwrap(payload.data);
    return [];
  }

  function validateStatus(kind, payload) {
    var issues = [];
    if (!payload || typeof payload !== 'object') {
      return { valid: false, issues: ['接口未返回对象'], data: null };
    }
    if (payload.ok === false) {
      return { valid: false, issues: [text(payload.error && payload.error.message) || '接口返回失败'], data: null };
    }
    var rows = unwrap(payload);
    var row = payload && !Array.isArray(payload) && !rows.length && payload.status ? payload : rows[0];
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      return { valid: false, issues: ['状态单数据为空或格式异常'], data: null };
    }
    if (kind === KINDS.APPOINTMENT) {
      if (!text(row.id || row.appointmentNo || row.appointment_no)) issues.push('缺少预约单号');
      if (!APPOINTMENT_STATUS.includes(lower(row.status))) issues.push('预约状态不在合法枚举内：' + text(row.status) || '空');
    } else if (kind === KINDS.SEAT) {
      if (!text(row.id || row.orderNo || row.order_no)) issues.push('缺少订座订单号');
      if (!SEAT_STATUS.includes(lower(row.status))) issues.push('订座状态不在合法枚举内：' + text(row.status) || '空');
    } else {
      issues.push('未知状态单类型：' + text(kind));
    }
    return {
      valid: issues.length === 0,
      issues: issues,
      data: {
        id: text(row.id || row.appointmentNo || row.orderNo),
        status: text(row.status),
        customerName: text(row.customerName),
        phone: text(row.phone),
        createdAt: text(row.createdAt || row.created_at),
        eventTitle: text(row.eventTitle || row.playTitle || (row.event && row.event.title)),
        appointmentNo: text(row.appointmentNo || row.appointment_no),
        orderNo: text(row.orderNo || row.order_no),
        raw: row
      }
    };
  }

  return {
    KINDS: KINDS,
    APPOINTMENT_STATUS: APPOINTMENT_STATUS,
    SEAT_STATUS: SEAT_STATUS,
    parsePayload: parsePayload,
    classify: classify,
    validateMessage: validateMessage,
    validateStatus: validateStatus,
    normalizeReplyStatus: normalizeReplyStatus,
    relationOf: relationOf,
    attachmentsOf: attachmentsOf,
    unwrap: unwrap
  };
});
