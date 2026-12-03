'use strict';

/**
 * src/controllers/global-search.js —— 后台全局搜索
 * ----------------------------------------------------------------------------
 * GET /v1/admin/search?q=<关键词>&mode=keyword|regex|fuzzy&scope=all&limit=6
 *
 * 检索覆盖全部业务模块（剧目 / 演职人员 / 订单 / 档期 / 客户 / 预约 / 内容 /
 * 库存 / 排演表 / 财务凭证 / 考勤 / 账号 / 票务活动 / 票务订单 / 场馆 /
 * 软件客户 / 二维码邀请）。
 *
 * 三种模式：
 *   keyword —— 数据库 LIKE（Prisma contains）预筛，命中量可控时性能最好；
 *   regex   —— 扫描窗口内数据在内存中用 RegExp 匹配（SQLite 无原生 REGEXP）；
 *   fuzzy   —— 多词全包含 + 单字串子序列兜底，容忍错位与漏字。
 *
 * 性能策略：
 *   1. 每个实体只 select 检索所需字段，避免整行回表；
 *   2. keyword 走索引/DB 过滤 + take(limit)，不做全表扫描；
 *   3. regex/fuzzy 单实体扫描上限 SCAN_LIMIT，且各实体并行；
 *   4. 任一实体查询失败（表不存在/数据异常）只跳过该实体，不影响整体结果。
 */
const prisma = require('../utils/prisma');
const { success } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');

const DEFAULT_LIMIT = 6;
const MAX_LIMIT = 20;
const SCAN_LIMIT = 1200; // regex / fuzzy 单实体扫描行数上限
const SNIPPET_PAD = 30; // 片段上下文左右各保留字符数
const MAX_MATCHES_PER_ROW = 2;

const PAGE = {
  plays: 'operas.html',
  performers: 'staff.html',
  orders: 'orders.html',
  schedules: 'schedule.html',
  customers: 'orders.html',
  appointments: 'orders.html',
  contents: 'content.html',
  inventory: 'inventory.html',
  castSheets: 'cast-sheet.html',
  financeLedger: 'finance.html',
  attendance: 'attendance.html',
  accounts: 'accounts.html',
  ticketEvents: 'tickets.html',
  ticketOrders: 'tickets.html',
  ticketVenues: 'tickets.html',
  softwareCustomers: 'software-customers.html',
  qrInvites: 'qr-manage.html',
  financePayments: 'finance.html',
  financeRefunds: 'finance.html',
  financeInvoices: 'finance.html'
};

const ENTITIES = [
  {
    type: 'plays',
    label: '剧目',
    icon: '🎭',
    delegate: 'play',
    fields: [
      ['title', '剧目名称'],
      ['playCode', '剧目编号'],
      ['author', '编剧'],
      ['genre', '剧种']
    ],
    title: r => r.title,
    subtitle: r => [r.playCode, r.genre, r.status].filter(Boolean).join(' · '),
    select: { id: true, title: true, playCode: true, genre: true, author: true, status: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' }
  },
  {
    type: 'performers',
    label: '演职人员',
    icon: '👥',
    delegate: 'performersDbV1',
    fields: [
      ['name', '姓名'],
      ['staffNo', '工号'],
      ['phone', '手机号'],
      ['primaryRole', '主工行当']
    ],
    title: r => r.name,
    subtitle: r => [r.staffNo, r.primaryRole, r.rankGrade, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      name: true,
      staffNo: true,
      phone: true,
      primaryRole: true,
      rankGrade: true,
      status: true,
      updatedAt: true
    },
    orderBy: { updatedAt: 'desc' }
  },
  {
    type: 'orders',
    label: '订单',
    icon: '📋',
    delegate: 'order',
    fields: [
      ['orderNo', '订单号'],
      ['customerName', '客户名称'],
      ['organization', '单位'],
      ['phone', '联系电话'],
      ['contractNo', '合同号']
    ],
    title: r => r.orderNo,
    subtitle: r => [r.customerName, r.organization, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      orderNo: true,
      customerName: true,
      organization: true,
      phone: true,
      contractNo: true,
      status: true,
      orderDate: true
    },
    orderBy: { orderDate: 'desc' }
  },
  {
    type: 'schedules',
    label: '演出档期',
    icon: '📅',
    delegate: 'scheduleV2',
    fields: [
      ['scheduleNo', '场次编号'],
      ['playTitle', '剧目'],
      ['venueCity', '城市'],
      ['venueAddress', '演出地址']
    ],
    title: r => r.playTitle || r.scheduleNo,
    subtitle: r => [r.scheduleNo, dateStr(r.scheduleDateStart), r.venueCity, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      scheduleNo: true,
      playTitle: true,
      venueCity: true,
      venueDistrict: true,
      venueAddress: true,
      scheduleDateStart: true,
      status: true
    },
    orderBy: { scheduleDateStart: 'desc' }
  },
  {
    type: 'customers',
    label: '客户',
    icon: '🤝',
    delegate: 'customersV1',
    fields: [
      ['customerName', '客户名称'],
      ['organization', '单位'],
      ['phone', '手机号'],
      ['contactPerson', '联系人']
    ],
    title: r => r.customerName,
    subtitle: r => [r.organization, r.phone, r.level, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      customerName: true,
      organization: true,
      phone: true,
      contactPerson: true,
      level: true,
      status: true,
      updatedAt: true
    },
    orderBy: { updatedAt: 'desc' }
  },
  {
    type: 'appointments',
    label: '预约申请',
    icon: '📝',
    delegate: 'appointment',
    fields: [
      ['appointmentNo', '预约编号'],
      ['customerName', '客户名称'],
      ['phone', '手机号'],
      ['organization', '单位']
    ],
    title: r => r.appointmentNo,
    subtitle: r => [r.customerName, r.organization, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      appointmentNo: true,
      customerName: true,
      phone: true,
      organization: true,
      status: true,
      preferredStartDate: true
    },
    orderBy: { createdAt: 'desc' }
  },
  {
    type: 'contents',
    label: '内容管理',
    icon: '📰',
    delegate: 'contentV2',
    fields: [
      ['title', '标题'],
      ['subtitle', '副标题'],
      ['summary', '摘要'],
      ['authorName', '作者']
    ],
    title: r => r.title,
    subtitle: r => [r.type, r.publishStatus, r.authorName].filter(Boolean).join(' · '),
    select: {
      id: true,
      title: true,
      subtitle: true,
      summary: true,
      authorName: true,
      type: true,
      publishStatus: true,
      updatedAt: true
    },
    orderBy: { updatedAt: 'desc' }
  },
  {
    type: 'inventory',
    label: '库存物资',
    icon: '📦',
    delegate: 'inventoryItem',
    fields: [
      ['name', '物品名称'],
      ['sku', '编码'],
      ['category', '分类'],
      ['location', '存放位置']
    ],
    title: r => r.name,
    subtitle: r => [r.sku, r.category, '库存 ' + r.quantity, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      name: true,
      sku: true,
      category: true,
      location: true,
      quantity: true,
      status: true,
      updatedAt: true
    },
    orderBy: { updatedAt: 'desc' }
  },
  {
    type: 'castSheets',
    label: '排演表',
    icon: '🎬',
    delegate: 'castSheetsV1',
    fields: [
      ['sheetNo', '排演表编号'],
      ['playTitle', '剧目'],
      ['venueFull', '演出地点'],
      ['directorName', '导演'],
      ['conductorName', '司鼓']
    ],
    title: r => r.playTitle || r.sheetNo,
    subtitle: r => [r.sheetNo, dateStr(r.performanceDate), r.venueFull, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      sheetNo: true,
      playTitle: true,
      venueFull: true,
      directorName: true,
      conductorName: true,
      performanceDate: true,
      status: true
    },
    orderBy: { performanceDate: 'desc' }
  },
  {
    type: 'financeLedger',
    label: '财务凭证',
    icon: '💰',
    delegate: 'finLedgerV1',
    fields: [
      ['voucherNo', '凭证号'],
      ['summary', '摘要'],
      ['offsetAccount', '对方科目']
    ],
    title: r => r.voucherNo,
    subtitle: r => [dateStr(r.voucherDate), r.voucherType, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      voucherNo: true,
      summary: true,
      offsetAccount: true,
      voucherType: true,
      status: true,
      voucherDate: true
    },
    orderBy: { voucherDate: 'desc' }
  },
  {
    type: 'attendance',
    label: '考勤记录',
    icon: '🕒',
    delegate: 'attendanceV1',
    fields: [
      ['staffName', '员工姓名'],
      ['remark', '备注'],
      ['attendanceMonth', '考勤月份']
    ],
    title: r => r.staffName,
    subtitle: r => [r.attendanceMonth, r.attendanceType, dateStr(r.attendanceDate)].filter(Boolean).join(' · '),
    select: {
      id: true,
      staffName: true,
      remark: true,
      attendanceMonth: true,
      attendanceType: true,
      attendanceDate: true,
      updatedAt: true
    },
    orderBy: { attendanceDate: 'desc' }
  },
  {
    type: 'accounts',
    label: '系统账号',
    icon: '🔐',
    delegate: 'accountsV2',
    roles: ['super_admin'],
    fields: [
      ['username', '账号'],
      ['realName', '姓名'],
      ['phone', '手机号']
    ],
    title: r => r.realName || r.username,
    subtitle: r => [r.username, r.role, r.status].filter(Boolean).join(' · '),
    select: { id: true, username: true, realName: true, phone: true, role: true, status: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' }
  },
  {
    type: 'ticketEvents',
    label: '票务活动',
    icon: '🎫',
    delegate: 'ticketEventV1',
    fields: [
      ['eventNo', '活动编号'],
      ['title', '活动名称'],
      ['subtitle', '副标题'],
      ['organizer', '主办方']
    ],
    title: r => r.title,
    subtitle: r => [r.eventNo, r.type, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      eventNo: true,
      title: true,
      subtitle: true,
      organizer: true,
      type: true,
      status: true,
      updatedAt: true
    },
    orderBy: { updatedAt: 'desc' }
  },
  {
    type: 'ticketOrders',
    label: '票务订单',
    icon: '🎟️',
    delegate: 'ticketOrderV1',
    fields: [
      ['orderNo', '票务订单号'],
      ['customerName', '购票人'],
      ['phone', '手机号'],
      ['transactionId', '交易号']
    ],
    title: r => r.orderNo,
    subtitle: r => [r.customerName, r.phone, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      orderNo: true,
      customerName: true,
      phone: true,
      transactionId: true,
      status: true,
      createdAt: true
    },
    orderBy: { createdAt: 'desc' }
  },
  {
    type: 'ticketVenues',
    label: '演出场馆',
    icon: '🏛️',
    delegate: 'ticketVenueV1',
    fields: [
      ['venueNo', '场馆编号'],
      ['name', '场馆名称'],
      ['address', '地址'],
      ['contactName', '联系人']
    ],
    title: r => r.name,
    subtitle: r => [r.venueNo, r.address, r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      venueNo: true,
      name: true,
      address: true,
      contactName: true,
      contactPhone: true,
      status: true,
      updatedAt: true
    },
    orderBy: { updatedAt: 'desc' }
  },
  {
    type: 'softwareCustomers',
    label: '软件客户',
    icon: '💻',
    delegate: 'softwareCustomerV1',
    fields: [
      ['customerNo', '客户编号'],
      ['customerName', '客户名称'],
      ['contactPerson', '联系人'],
      ['phone', '手机号'],
      ['email', '邮箱'],
      ['machineCode', '机器码']
    ],
    title: r => r.customerName,
    subtitle: r => [r.customerNo, r.contactPerson, r.paymentStatus, r.deliveryStatus].filter(Boolean).join(' · '),
    select: {
      id: true,
      customerNo: true,
      customerName: true,
      contactPerson: true,
      phone: true,
      email: true,
      machineCode: true,
      paymentStatus: true,
      deliveryStatus: true,
      status: true,
      updatedAt: true
    },
    orderBy: { updatedAt: 'desc' }
  },
  {
    type: 'qrInvites',
    label: '二维码邀请',
    icon: '📱',
    delegate: 'qrCodeInviteV1',
    fields: [
      ['title', '标题'],
      ['qrToken', '令牌'],
      ['createdBy', '创建人']
    ],
    title: r => r.title,
    subtitle: r => [r.status, '已用 ' + r.usedCount + ' 次'].filter(Boolean).join(' · '),
    select: { id: true, title: true, qrToken: true, createdBy: true, status: true, usedCount: true, createdAt: true },
    orderBy: { createdAt: 'desc' }
  },
  {
    type: 'financePayments',
    label: '收付款记录',
    icon: '💳',
    delegate: 'finPaymentV1',
    fields: [
      ['payNo', '收款单号'],
      ['payerName', '付款方'],
      ['payerAccount', '付款账号'],
      ['receiverName', '收款方'],
      ['receiverAccount', '收款账号'],
      ['voucherNo', '凭证号'],
      ['remark', '备注'],
      ['amount', '金额', 'num']
    ],
    title: r => r.payNo,
    subtitle: r =>
      [r.payerName || r.receiverName, r.payChannel, r.payType === 'out' ? '付款' : '收款', r.status]
        .filter(Boolean)
        .join(' · '),
    select: {
      id: true,
      orderId: true,
      payNo: true,
      payDate: true,
      payChannel: true,
      payType: true,
      amount: true,
      payerAccount: true,
      payerName: true,
      receiverAccount: true,
      receiverName: true,
      voucherNo: true,
      status: true,
      remark: true
    },
    orderBy: { payDate: 'desc' }
  },
  {
    type: 'financeRefunds',
    label: '退款记录',
    icon: '↩️',
    delegate: 'orderRefund',
    fields: [
      ['refundNo', '退款单号'],
      ['refundChannel', '退款渠道'],
      ['reason', '退款原因'],
      ['approvedBy', '审批人'],
      ['amount', '退款金额', 'num']
    ],
    title: r => r.refundNo,
    subtitle: r => [r.refundChannel, r.status, r.orderId].filter(Boolean).join(' · '),
    select: {
      id: true,
      orderId: true,
      refundNo: true,
      refundDate: true,
      refundChannel: true,
      amount: true,
      reason: true,
      status: true,
      approvedBy: true
    },
    orderBy: { refundDate: 'desc' }
  },
  {
    type: 'financeInvoices',
    label: '发票',
    icon: '🧾',
    delegate: 'finInvoicesV1',
    fields: [
      ['invoiceNo', '发票号'],
      ['title', '发票抬头'],
      ['taxNo', '税号'],
      ['address', '地址'],
      ['bankInfo', '开户行账号'],
      ['issuedBy', '开票人'],
      ['totalAmount', '价税合计', 'num'],
      ['taxAmount', '税额', 'num']
    ],
    title: r => r.invoiceNo,
    subtitle: r => [r.title, r.invoiceType, r.redFlag ? '红冲' : '', r.status].filter(Boolean).join(' · '),
    select: {
      id: true,
      invoiceNo: true,
      invoiceType: true,
      orderId: true,
      issueDate: true,
      title: true,
      taxNo: true,
      address: true,
      bankInfo: true,
      totalAmount: true,
      taxAmount: true,
      status: true,
      redFlag: true,
      issuedBy: true
    },
    orderBy: { issueDate: 'desc' }
  }
].map(e => Object.assign(e, { page: PAGE[e.type] }));

/* ------------------------------ 工具函数 ------------------------------ */

function norm(v) {
  return v === null || v === undefined ? '' : String(v);
}

function dateStr(v) {
  if (!v) {
    return '';
  }
  try {
    return new Date(v).toISOString().slice(0, 10);
  } catch (_e) {
    return '';
  }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function snippetOf(value, start, len) {
  const text = norm(value);
  const s = Math.max(0, start - SNIPPET_PAD);
  const e = Math.min(text.length, start + len + SNIPPET_PAD);
  const prefix = s > 0 ? '…' : '';
  const suffix = e < text.length ? '…' : '';
  return {
    snippet: prefix + text.slice(s, e) + suffix,
    matchStart: prefix.length + (start - s),
    matchLength: len
  };
}

// 子序列匹配：q 的字符按顺序出现在 text 中即可（用于模糊模式兜底）
function subsequence(text, q) {
  let ti = 0;
  let first = -1;
  let last = -1;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    const found = text.indexOf(ch, ti);
    if (found < 0) {
      return null;
    }
    if (first < 0) {
      first = found;
    }
    last = found;
    ti = found + 1;
  }
  return first < 0 ? null : { start: first, len: last - first + 1 };
}

function buildMatcher(q, mode) {
  const qLower = q.toLowerCase();
  if (mode === 'regex') {
    let re;
    try {
      re = new RegExp(q, 'i');
    } catch (e) {
      throw new BusinessError('VALIDATION_ERROR', '正则表达式无效：' + e.message);
    }
    return text => {
      const m = re.exec(text);
      return m && m[0].length > 0 ? { start: m.index, len: m[0].length } : null;
    };
  }
  if (mode === 'fuzzy') {
    const tokens = qLower.split(/\s+/).filter(Boolean);
    return text => {
      const lower = text.toLowerCase();
      let start = -1;
      let end = -1;
      for (let i = 0; i < tokens.length; i++) {
        const idx = lower.indexOf(tokens[i]);
        if (idx < 0) {
          if (tokens.length === 1 && tokens[i].length >= 2) {
            return subsequence(lower, tokens[i]);
          }
          return null;
        }
        if (start < 0 || idx < start) {
          start = idx;
        }
        if (idx + tokens[i].length > end) {
          end = idx + tokens[i].length;
        }
      }
      return start < 0 ? null : { start, len: end - start };
    };
  }
  // keyword
  return text => {
    const idx = text.toLowerCase().indexOf(qLower);
    return idx < 0 ? null : { start: idx, len: q.length };
  };
}

function matchRow(entity, row, matcher) {
  const matches = [];
  for (let i = 0; i < entity.fields.length; i++) {
    const key = entity.fields[i][0];
    const label = entity.fields[i][1];
    const value = norm(row[key]);
    if (!value) {
      continue;
    }
    const m = matcher(value);
    if (!m) {
      continue;
    }
    const sn = snippetOf(value, m.start, m.len);
    const first = m.start === 0;
    matches.push({
      field: key,
      label,
      snippet: sn.snippet,
      matchStart: sn.matchStart,
      matchLength: sn.matchLength,
      score:
        (key === 'title' || key === 'customerName' || key === 'name' || key === 'staffName' ? 100 : 50) +
        (first ? 20 : 0)
    });
    if (matches.length >= MAX_MATCHES_PER_ROW) {
      break;
    }
  }
  return matches;
}

function makeItem(entity, row, matches) {
  const id = row.id;
  return {
    type: entity.type,
    id,
    title: norm(entity.title(row)),
    subtitle: norm(entity.subtitle(row)),
    url: entity.page + '?focus=' + encodeURIComponent(id) + '&from=global-search',
    matches: matches.map(m => ({
      field: m.field,
      label: m.label,
      snippet: m.snippet,
      matchStart: m.matchStart,
      matchLength: m.matchLength
    })),
    score: matches.reduce((s, m) => Math.max(s, m.score), 0)
  };
}

function keywordWhere(entity, q) {
  const num = Number(String(q).replace(/,/g, '').trim());
  const useNum = String(q).trim() !== '' && Number.isFinite(num);
  const clauses = [];
  for (let i = 0; i < entity.fields.length; i++) {
    const f = entity.fields[i];
    // 第三元素为 'num' 的字段是 Decimal 列，只能用等值匹配（contains 对数值列会报错）
    if (f[2] === 'num') {
      if (useNum) {
        clauses.push({ [f[0]]: num });
      }
    } else {
      clauses.push({ [f[0]]: { contains: q } });
    }
  }
  return clauses.length ? clauses : [{ id: { contains: q } }];
}

async function searchEntity(entity, q, mode, limit) {
  const model = prisma[entity.delegate];
  if (!model || typeof model.findMany !== 'function') {
    return { items: [], scanned: 0, capped: false };
  }

  let rows = [];
  let total = 0;
  let scanned = 0;
  let capped = false;

  if (mode === 'keyword') {
    const where = { OR: keywordWhere(entity, q) };
    const [list, count] = await Promise.all([
      model.findMany({ where, select: entity.select, orderBy: entity.orderBy, take: limit }),
      typeof model.count === 'function' ? model.count({ where }) : Promise.resolve(0)
    ]);
    rows = list;
    total = count;
    scanned = list.length;
  } else {
    rows = await model.findMany({ select: entity.select, orderBy: entity.orderBy, take: SCAN_LIMIT });
    scanned = rows.length;
    capped = rows.length >= SCAN_LIMIT;
  }

  const matcher = buildMatcher(q, mode);
  const items = [];
  for (let i = 0; i < rows.length && items.length < limit; i++) {
    const matches = matchRow(entity, rows[i], matcher);
    if (!matches.length) {
      continue;
    }
    items.push(makeItem(entity, rows[i], matches));
  }

  items.sort((a, b) => b.score - a.score);
  return {
    items,
    total: mode === 'keyword' ? total : items.length,
    scanned,
    capped: mode !== 'keyword' ? capped : total > items.length
  };
}

/* ------------------------------ 控制器 ------------------------------ */

const search = async ctx => {
  const startedAt = Date.now();
  const q = String(ctx.query.q || '').trim();
  const mode = ctx.query.mode || 'keyword';
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(ctx.query.limit) || DEFAULT_LIMIT));
  const scopeRaw = String(ctx.query.scope || 'all');

  if (!q) {
    throw new BusinessError('VALIDATION_ERROR', '请输入搜索关键词');
  }
  if (q.length > 120) {
    throw new BusinessError('VALIDATION_ERROR', '关键词长度不能超过 120 个字符');
  }

  const role = ctx.state.user && ctx.state.user.role;
  const visible = ENTITIES.filter(e => !e.roles || e.roles.includes(role));

  let scoped = visible;
  if (scopeRaw !== 'all') {
    const wanted = scopeRaw
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    scoped = visible.filter(e => wanted.includes(e.type));
    if (!scoped.length) {
      throw new BusinessError('VALIDATION_ERROR', 'scope 未匹配到可检索模块');
    }
  }

  // 先编译正则，模式非法时尽早返回 400
  buildMatcher(q, mode);

  const settled = await Promise.allSettled(scoped.map(e => searchEntity(e, q, mode, limit)));

  const groups = [];
  let totalMatches = 0;
  let scannedRows = 0;
  const failed = [];

  settled.forEach((r, i) => {
    const entity = scoped[i];
    if (r.status !== 'fulfilled') {
      failed.push({ type: entity.type, label: entity.label, reason: (r.reason && r.reason.message) || 'query_failed' });
      return;
    }
    scannedRows += r.value.scanned;
    if (!r.value.items.length) {
      return;
    }
    totalMatches += r.value.total || r.value.items.length;
    groups.push({
      type: entity.type,
      label: entity.label,
      icon: entity.icon,
      page: entity.page,
      count: r.value.items.length,
      total: r.value.total,
      capped: r.value.capped,
      items: r.value.items
    });
  });

  groups.sort((a, b) => (b.total || b.count) - (a.total || a.count));

  ctx.set('Cache-Control', 'no-store');
  return success(ctx, {
    q,
    mode,
    scope: scopeRaw,
    limit,
    totalMatches,
    groupCount: groups.length,
    scannedRows,
    tookMs: Date.now() - startedAt,
    groups,
    failed
  });
};

module.exports = { search, ENTITIES };
