'use strict';

/**
 * src/services/kefu-todo.js —— 智能客服待办闭环
 * ---------------------------------------------------------------------------
 * 目标（用户诉求：触发 → 分配 → 处理 → 闭环 全链路自动化）：
 *   触发：访客在官网/小程序问了一个本地知识库答不上来的问题 → kefu_question 落库
 *   分类：按关键词规则自动判定 业务类别 + 优先级 + SLA 时限（无需人工标注）
 *   分配：按「在办量最少」轮转给运营账号，落 assignee / dueAt；无人可分配则留在待认领池
 *   处理：后台待办看板可认领 / 改派 / 记录处置说明；处置即进入闭环候选
 *   闭环：标记已处理写入 closedAt（形成可统计的处理时长），或忽略（不计入闭环率）
 *   升级：sweep() 扫描超时未闭环待办 → 提优先级 + escalatedAt + 飞书提醒（不静默堆积）
 *
 * 设计约束：
 *   - 纯函数式分类规则，便于单测；不依赖外部模型，零成本
 *   - 任何一步失败都不能影响访客侧上报（调用方 try/catch）
 *   - 幂等：重复 enroll 不会重置已存在的 dueAt / assignee
 */

const prisma = require('../utils/prisma');
const { nowMs } = require('../config');

/** 业务类别规则表：命中即用，先到先得（顺序敏感：支付类优先于预约类） */
const CATEGORY_RULES = [
  {
    key: 'payment',
    label: '支付/扣款异常',
    priority: 'urgent',
    slaMinutes: 120,
    keywords: ['支付', '付款', '扣款', '退款失败', '未到账', '重复扣', '微信支付', '支付宝', '收款']
  },
  {
    key: 'complaint',
    label: '投诉/服务态度',
    priority: 'urgent',
    slaMinutes: 120,
    keywords: ['投诉', '态度', '差评', '举报', '骗', '太差', '不满意']
  },
  {
    key: 'refund',
    label: '退款/退票',
    priority: 'high',
    slaMinutes: 240,
    keywords: ['退款', '退票', '退钱', '取消订单', '退单', '违约金']
  },
  {
    key: 'reschedule',
    label: '改期/档期变更',
    priority: 'high',
    slaMinutes: 240,
    keywords: ['改期', '改签', '换日期', '档期', '延期', '提前', '时间冲突', '场次变更']
  },
  {
    key: 'invoice',
    label: '发票/凭证',
    priority: 'normal',
    slaMinutes: 480,
    keywords: ['发票', '开票', '收据', '专票', '普票', '凭证', '报销']
  },
  {
    key: 'booking',
    label: '预约/名额',
    priority: 'normal',
    slaMinutes: 480,
    keywords: ['预约', '名额', '订票', '票池', '约满', '抢不到', '签到', '核销', '二维码']
  },
  {
    key: 'contract',
    label: '签约/合同',
    priority: 'normal',
    slaMinutes: 480,
    keywords: ['合同', '签约', '协议', '盖章', '条款', '确认单']
  },
  {
    key: 'account',
    label: '账号/登录',
    priority: 'normal',
    slaMinutes: 480,
    keywords: ['登录', '密码', '验证码', '账号', '注册', '绑定手机']
  }
];

const DEFAULT_CATEGORY = { key: 'other', label: '其他咨询', priority: 'normal', slaMinutes: 1440 };

const PRIORITY_ORDER = { urgent: 0, high: 1, normal: 2, low: 3 };
const PRIORITY_LABEL = { urgent: '紧急', high: '高', normal: '普通', low: '低' };
const CATEGORY_KEYS = CATEGORY_RULES.map(r => r.key).concat([DEFAULT_CATEGORY.key]);
const CATEGORY_LABEL = CATEGORY_RULES.reduce(
  (m, r) => {
    m[r.key] = r.label;
    return m;
  },
  { [DEFAULT_CATEGORY.key]: DEFAULT_CATEGORY.label }
);

/** 分类：关键词命中 → 类别/优先级/SLA；命中多个取 SLA 最短的（最紧急） */
function classify(question) {
  const text = String(question || '');
  const hits = CATEGORY_RULES.filter(r => r.keywords.some(k => text.indexOf(k) >= 0));
  if (!hits.length) return Object.assign({}, DEFAULT_CATEGORY, { matchedKeyword: null });
  const best = hits.reduce((a, b) => (b.slaMinutes < a.slaMinutes ? b : a));
  const kw = best.keywords.find(k => text.indexOf(k) >= 0) || null;
  return { key: best.key, label: best.label, priority: best.priority, slaMinutes: best.slaMinutes, matchedKeyword: kw };
}

function bumpPriority(p) {
  const seq = ['low', 'normal', 'high', 'urgent'];
  const i = seq.indexOf(p);
  return seq[Math.min(seq.length - 1, (i < 0 ? 1 : i) + 1)];
}

/** 可受理账号：运营 / 团长 / 超管，且在职 */
async function candidates(client) {
  const db = client || prisma;
  return db.accountsV2.findMany({
    where: { status: 'active', role: { in: ['ops', 'director', 'super_admin'] } },
    select: { id: true, realName: true, username: true },
    orderBy: { createdAt: 'asc' },
    take: 30
  });
}

/** 轮转分配：取「在办量最少」的账号（并列时优先 id 升序，保证可复现） */
async function pickAssignee(client) {
  const db = client || prisma;
  const list = await candidates(db);
  if (!list.length) return null;
  const loads = await db.kefuQuestion.groupBy({
    by: ['assigneeId'],
    where: { status: { in: ['new', 'assigned'] } },
    _count: { _all: true }
  });
  const loadMap = {};
  for (const l of loads) loadMap[l.assigneeId] = l._count._all;
  list.sort((a, b) => (loadMap[a.id] || 0) - (loadMap[b.id] || 0) || String(a.id).localeCompare(String(b.id)));
  return list[0];
}

/**
 * 把一条新问题登记成「待办」：分类 + 定时限 + 自动分配
 * 幂等：已有 dueAt 的记录不会被重置（避免重复上报把 SLA 刷新）
 */
async function enroll(record, opts = {}) {
  if (!record || !record.id) return null;
  const c = classify(record.question);
  const now = Date.now();
  const due = new Date(now + c.slaMinutes * 60 * 1000);
  const assignee = opts.autoAssign === false ? null : await pickAssignee();
  const data = {
    category: c.key,
    priority: c.priority,
    slaMinutes: c.slaMinutes,
    autoNote: `自动分类：${c.label}${c.matchedKeyword ? `（命中「${c.matchedKeyword}」）` : ''}；SLA ${c.slaMinutes} 分钟`,
    ts: BigInt(nowMs())
  };
  if (!record.dueAt) data.dueAt = due;
  if (!record.assigneeId && assignee) {
    data.assigneeId = assignee.id;
    data.assigneeName = assignee.realName || assignee.username;
    if (record.status === 'new') data.status = 'assigned';
  }
  return prisma.kefuQuestion.update({ where: { id: record.id }, data });
}

/** 改派 / 认领 */
async function assign(id, assigneeId, actor) {
  const q = await prisma.kefuQuestion.findUnique({ where: { id: String(id) } });
  if (!q) {
    const e = new Error('待办不存在');
    e.code = 'NOT_FOUND';
    throw e;
  }
  let name = null;
  if (assigneeId) {
    const acc = await prisma.accountsV2.findUnique({
      where: { id: String(assigneeId) },
      select: { id: true, realName: true, username: true }
    });
    if (!acc) {
      const e = new Error('受理人不存在');
      e.code = 'VALIDATION_ERROR';
      throw e;
    }
    name = acc.realName || acc.username;
  }
  const status = q.status === 'new' ? 'assigned' : q.status;
  return prisma.kefuQuestion.update({
    where: { id: q.id },
    data: { assigneeId: assigneeId ? String(assigneeId) : null, assigneeName: name, status, ts: BigInt(nowMs()) }
  });
}

/** 闭环：标记已处理（写 closedAt，参与处理时长统计） */
async function close(id, note, actor) {
  const q = await prisma.kefuQuestion.findUnique({ where: { id: String(id) } });
  if (!q) {
    const e = new Error('待办不存在');
    e.code = 'NOT_FOUND';
    throw e;
  }
  const now = new Date();
  return prisma.kefuQuestion.update({
    where: { id: q.id },
    data: {
      status: 'handled',
      note: String(note || q.note || '').slice(0, 500),
      handledAt: now,
      closedAt: now,
      ts: BigInt(nowMs())
    }
  });
}

/** 忽略（不计入闭环率，但也不算未处理） */
async function ignore(id, note) {
  const now = new Date();
  return prisma.kefuQuestion.update({
    where: { id: String(id) },
    data: { status: 'ignored', note: String(note || '').slice(0, 500), closedAt: now, ts: BigInt(nowMs()) }
  });
}

/**
 * 超时扫描（worker / 手动触发）：未闭环且 dueAt < now
 *  - 首次超时：提一级优先级 + escalatedAt
 *  - 已升级且再次超时 2 个 SLA 周期：优先级推到 urgent（不再重复升级）
 * @returns {Promise<{scanned:number, escalated:number, items:Array}>}
 */
async function sweep(opts = {}) {
  const now = new Date();
  const rows = await prisma.kefuQuestion.findMany({
    where: { status: { in: ['new', 'assigned'] }, dueAt: { lt: now } },
    orderBy: { dueAt: 'asc' },
    take: Math.min(200, Number(opts.limit) || 100)
  });
  const items = [];
  for (const q of rows) {
    const overdueMs = now.getTime() - new Date(q.dueAt).getTime();
    const already = Boolean(q.escalatedAt);
    const twiceOver = q.slaMinutes ? overdueMs > q.slaMinutes * 60 * 1000 * 2 : false;
    const nextPriority = already ? (twiceOver ? 'urgent' : q.priority) : bumpPriority(q.priority);
    const updated = await prisma.kefuQuestion.update({
      where: { id: q.id },
      data: {
        priority: nextPriority,
        escalatedAt: q.escalatedAt || now,
        autoNote: `超时升级：已超时 ${Math.round(overdueMs / 60000)} 分钟${already ? '（再次扫描）' : ''}`,
        ts: BigInt(nowMs())
      }
    });
    items.push({
      id: q.id,
      question: q.question,
      category: CATEGORY_LABEL[q.category] || q.category,
      priority: PRIORITY_LABEL[nextPriority] || nextPriority,
      assignee: q.assigneeName || '待认领',
      overdueMinutes: Math.round(overdueMs / 60000)
    });
  }
  return { scanned: rows.length, escalated: items.length, items };
}

/** 看板统计：今日新增 / 待认领 / 处理中 / 超时 / 闭环率 / 平均处理时长 */
async function stats() {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const now = new Date();
  const [todayNew, unassigned, inProgress, overdue, handledToday, handledAll, allCount, closedRows] = await Promise.all(
    [
      prisma.kefuQuestion.count({ where: { createdAt: { gte: dayStart } } }),
      prisma.kefuQuestion.count({ where: { status: 'new' } }),
      prisma.kefuQuestion.count({ where: { status: 'assigned' } }),
      prisma.kefuQuestion.count({ where: { status: { in: ['new', 'assigned'] }, dueAt: { lt: now } } }),
      prisma.kefuQuestion.count({ where: { status: 'handled', closedAt: { gte: dayStart } } }),
      prisma.kefuQuestion.count({ where: { status: 'handled' } }),
      prisma.kefuQuestion.count(),
      prisma.kefuQuestion.findMany({
        where: { status: 'handled', closedAt: { not: null } },
        select: { createdAt: true, closedAt: true },
        orderBy: { closedAt: 'desc' },
        take: 200
      })
    ]
  );
  let avgMinutes = null;
  if (closedRows.length) {
    const sum = closedRows.reduce(
      (s, r) => s + Math.max(0, new Date(r.closedAt).getTime() - new Date(r.createdAt).getTime()),
      0
    );
    avgMinutes = Math.round(sum / closedRows.length / 60000);
  }
  const closeRate = allCount ? Math.round((handledAll / allCount) * 1000) / 10 : null;
  return { todayNew, unassigned, inProgress, overdue, handledToday, handledAll, allCount, closeRate, avgMinutes };
}

/** 处置建议：给出可粘贴的回复话术 + 下一步动作（降低人工编写成本） */
function suggestionFor(question) {
  const c = classify(question);
  const map = {
    payment: '已核实您的支付流水，若存在重复扣款将在 1 个工作日内原路退回；请提供微信支付订单号后四位便于定位。',
    complaint: '非常抱歉给您带来不好的体验，我们已记录并安排负责人今日内与您联系核实处理。',
    refund: '退款申请已受理，按支付渠道原路退回，通常 1–3 个工作日到账；如需加急请提供订单号。',
    reschedule: '档期调整需确认新日期是否空闲，我们已为您查询可约档期，稍后把可选日期发给您确认。',
    invoice: '发票可按订单金额开具电子普通发票，请提供抬头与税号，1 个工作日内发送至您的邮箱。',
    booking: '预约名额以支付成功为准，若显示约满可关注退票释放的名额，或留下联系方式由客服协助。',
    contract: '合同/确认单可在线签署，签署完成后可在「我的订单」查看下载；如需纸质件请提供收件地址。',
    account: '请确认验证码是否在 5 分钟内有效；多次失败可稍后重试或由客服协助重置。',
    other: '您的问题已收到，客服会在工作时间内与您联系，请保持电话畅通。'
  };
  return {
    category: c.key,
    categoryLabel: c.label,
    priority: c.priority,
    priorityLabel: PRIORITY_LABEL[c.priority],
    slaMinutes: c.slaMinutes,
    reply: map[c.key] || map.other,
    nextAction:
      c.key === 'reschedule'
        ? '查询档期可用性后回复可选日期'
        : c.key === 'refund'
          ? '核对订单支付状态后发起退款'
          : '按话术回复并记录处置结果'
  };
}

module.exports = {
  CATEGORY_RULES,
  DEFAULT_CATEGORY,
  PRIORITY_LABEL,
  CATEGORY_LABEL,
  CATEGORY_KEYS,
  PRIORITY_ORDER,
  classify,
  pickAssignee,
  enroll,
  assign,
  close,
  ignore,
  sweep,
  stats,
  suggestionFor
};
