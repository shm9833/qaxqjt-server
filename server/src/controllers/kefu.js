'use strict';

/**
 * src/controllers/kefu.js —— 官网智能客服问答留痕
 * ---------------------------------------------------------------------------
 * 前端 js/kefu.js 在本地命中文案库后回传「问到了什么、命中了哪条」；
 * 本地答不上来的问题上报为待办，由运营在后台查看、补充知识库或回电。
 *
 * 设计约束
 *   1. 匿名可写：官网访客不登录，写入路径不能要 token
 *   2. 绝不阻塞前端：写库失败一律吞掉，返回 accepted 即可
 *   3. 防刷：按 IP 每分钟限额 + 单条长度截断
 */

const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { success, pageMeta, fail } = require('../utils/response');
const { idByCtx, nowMs } = require('../config');
const kefuTodo = require('../services/kefu-todo');
const { audit } = require('../services/audit-service');

/** 分页参数归一（pageMeta 需要 total 才能算页数，这里先取参数本身） */
function pmOf(ctx) {
  return pageMeta(ctx.query.page, ctx.query.pageSize, 0);
}

const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 12;
const buckets = new Map();

function rateLimited(ip) {
  const key = ip || 'unknown';
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) {
    b = { n: 0, reset: now + WINDOW_MS };
    buckets.set(key, b);
  }
  b.n += 1;
  if (buckets.size > 5000) {
    buckets.clear();
  }
  return b.n > MAX_PER_WINDOW;
}

function clean(v, max) {
  return (
    String(v == null ? '' : v)
      // 控制字符必须清洗为空格（用户输入净化），此处正则属预期用法
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max || 300)
  );
}

function clientIp(ctx) {
  const xf = ctx.get('x-forwarded-for');
  const ip = (xf ? String(xf).split(',')[0] : '') || ctx.ip || '';
  return clean(ip, 60);
}

async function record(ctx, forceUnmatched) {
  if (rateLimited(clientIp(ctx))) {
    return fail(ctx, 'KEFU_RATE_LIMIT', '提问太频繁，请稍后再试', null, 429);
  }
  const b = ctx.request.body || {};
  const question = clean(b.question, 300);
  if (!question) {
    return fail(ctx, 'KEFU_EMPTY', '问题不能为空', null, 400);
  }

  const matched = forceUnmatched ? false : b.matched === true;
  let savedId = null;
  try {
    const created = await prisma.kefuQuestion.create({
      data: {
        id: idByCtx('kefu', 16, nanoid),
        question,
        matched,
        answerId: matched ? clean(b.answerId, 40) || null : null,
        page: clean(b.page, 120) || null,
        refUrl: clean(b.ref, 240) || null,
        ua: clean(b.ua || ctx.get('user-agent'), 240) || null,
        ip: clientIp(ctx) || null,
        status: matched ? 'auto' : 'new',
        ts: BigInt(nowMs())
      }
    });
    savedId = created && created.id ? created.id : null;
    // 待办闭环：未命中即登记待办（自动分类 + SLA + 轮转分配），失败不影响访客
    if (!matched) {
      try {
        await kefuTodo.enroll(created);
      } catch (e2) {
        console.warn('[kefu] enroll todo failed:', e2 && e2.message);
      }
    }
  } catch (e) {
    // 留痕失败不影响访客体验；只在服务端日志留痕
    console.warn('[kefu] record failed:', e && e.message);
  }
  // 回传本次留痕 id，供访客“清空聊天记录”时精确删除本会话数据
  return success(ctx, { accepted: true, matched, id: savedId });
}

// 命中回执（前台 FAQ 命中时调用）
const ask = ctx => record(ctx, false);

// 未命中上报
const unanswered = ctx => record(ctx, true);

// 后台：待处理问题列表
const list = async ctx => {
  const pm = pageMeta(ctx.query.page, ctx.query.pageSize, 0);
  const where = {};
  const status = clean(ctx.query.status, 20);
  if (status) {
    where.status = status;
  }
  if (ctx.query.matched === 'true') {
    where.matched = true;
  }
  if (ctx.query.matched === 'false') {
    where.matched = false;
  }
  const kw = clean(ctx.query.keyword, 60);
  if (kw) {
    where.question = { contains: kw };
  }

  const [rows, total] = await Promise.all([
    prisma.kefuQuestion.findMany({
      where,
      skip: pm.skip,
      take: pm.take,
      orderBy: { createdAt: 'desc' }
    }),
    prisma.kefuQuestion.count({ where })
  ]);
  return success(ctx, rows, { page: pm.page, pageSize: pm.pageSize, total, pageCount: Math.ceil(total / pm.pageSize) });
};

// 后台：标记处理状态
const mark = async ctx => {
  const id = String(ctx.params.id || '');
  const b = ctx.request.body || {};
  const status = clean(b.status, 20) || 'handled';
  if (!['new', 'assigned', 'handled', 'ignored', 'auto'].includes(status)) {
    return fail(ctx, 'KEFU_BAD_STATUS', '状态不合法', null, 400);
  }
  const row = await prisma.kefuQuestion.update({
    where: { id },
    data: {
      status,
      note: clean(b.note, 500) || null,
      handledAt: status === 'new' || status === 'assigned' ? null : new Date(),
      closedAt: status === 'handled' || status === 'ignored' ? new Date() : null,
      ts: BigInt(nowMs())
    }
  });
  return success(ctx, row);
};

// 后台：待处理数量（用于后台红点）—— 含「待认领 + 处理中」与超时数
const pending = async ctx => {
  const now = new Date();
  const [n, overdue, assigned] = await Promise.all([
    prisma.kefuQuestion.count({ where: { status: 'new' } }),
    prisma.kefuQuestion.count({ where: { status: { in: ['new', 'assigned'] }, dueAt: { lt: now } } }),
    prisma.kefuQuestion.count({ where: { status: 'assigned' } })
  ]);
  return success(ctx, { pending: n, overdue, assigned });
};

// ─────────────── 待办闭环（0024）───────────────

/** GET /v1/kefu/todos —— 待办看板：按状态 + 受理人 + 分类筛选，带 SLA 剩余分钟 */
const todos = async ctx => {
  const pm = pmOf(ctx);
  const where = {};
  const scope = clean(ctx.query.scope, 20); // open / mine / overdue / closed / all
  const now = new Date();
  if (scope === 'open') where.status = { in: ['new', 'assigned'] };
  else if (scope === 'overdue') {
    where.status = { in: ['new', 'assigned'] };
    where.dueAt = { lt: now };
  } else if (scope === 'closed') where.status = { in: ['handled', 'ignored'] };
  // 20261214fix：'all' 只列真正的待办（new/assigned/handled/ignored）；
  // 命中日志（status='auto'）是访客问答留痕，混进待办看板会让人误判为未处理工单
  else if (scope === 'all') where.status = { in: ['new', 'assigned', 'handled', 'ignored'] };
  else if (ctx.query.status) where.status = clean(ctx.query.status, 20);
  if (ctx.query.assigneeId) where.assigneeId = String(ctx.query.assigneeId);
  if (ctx.query.mine === 'true') where.assigneeId = ctx.state.user?.sub || 'none';
  if (ctx.query.category) where.category = clean(ctx.query.category, 30);
  const kw = clean(ctx.query.keyword, 60);
  if (kw) where.question = { contains: kw };

  const [rows, total] = await Promise.all([
    prisma.kefuQuestion.findMany({
      where,
      skip: pm.skip,
      take: pm.take,
      orderBy: [{ priority: 'asc' }, { dueAt: 'asc' }, { createdAt: 'desc' }]
    }),
    prisma.kefuQuestion.count({ where })
  ]);
  const PRI = kefuTodo.PRIORITY_ORDER;
  const list = rows
    .map(r => {
      const dueMs = r.dueAt ? new Date(r.dueAt).getTime() : null;
      const overdueMin = dueMs ? Math.max(0, Math.round((Date.now() - dueMs) / 60000)) : null;
      return {
        id: r.id,
        question: r.question,
        page: r.page,
        status: r.status,
        category: r.category,
        categoryLabel: kefuTodo.CATEGORY_LABEL[r.category] || r.category || '未分类',
        priority: r.priority,
        priorityLabel: kefuTodo.PRIORITY_LABEL[r.priority] || r.priority,
        assigneeId: r.assigneeId,
        assigneeName: r.assigneeName || '待认领',
        dueAt: r.dueAt,
        slaMinutes: r.slaMinutes,
        overdueMinutes: overdueMin && overdueMin > 0 ? overdueMin : 0,
        escalatedAt: r.escalatedAt,
        note: r.note,
        autoNote: r.autoNote,
        createdAt: r.createdAt,
        closedAt: r.closedAt
      };
    })
    .sort((a, b) => (PRI[a.priority] ?? 9) - (PRI[b.priority] ?? 9));
  return success(ctx, list, { page: pm.page, pageSize: pm.pageSize, total, pageCount: Math.ceil(total / pm.pageSize) });
};

/** GET /v1/kefu/summary —— 待办统计 + 类别分布 + 受理人负载 */
const summary = async ctx => {
  const [st, byCat, loads, agents] = await Promise.all([
    kefuTodo.stats(),
    prisma.kefuQuestion.groupBy({
      by: ['category'],
      where: { status: { in: ['new', 'assigned'] } },
      _count: { _all: true }
    }),
    prisma.kefuQuestion.groupBy({
      by: ['assigneeName'],
      where: { status: { in: ['new', 'assigned'] } },
      _count: { _all: true }
    }),
    kefuTodo.pickAssignee
      ? prisma.accountsV2.findMany({
          where: { status: 'active', role: { in: ['ops', 'director', 'super_admin'] } },
          select: { id: true, realName: true, username: true }
        })
      : []
  ]);
  return success(ctx, {
    stats: st,
    byCategory: byCat.map(r => ({
      category: r.category || 'other',
      label: kefuTodo.CATEGORY_LABEL[r.category] || '未分类',
      count: r._count._all
    })),
    byAssignee: loads.map(r => ({ name: r.assigneeName || '待认领', count: r._count._all })),
    agents: agents.map(a => ({ id: a.id, name: a.realName || a.username }))
  });
};

/** POST /v1/kefu/todos/:id/assign —— 认领 / 改派（assigneeId 为空 = 退回待认领池） */
const assignTodo = async ctx => {
  const id = String(ctx.params.id || '');
  const b = ctx.request.body || {};
  const row = await kefuTodo.assign(id, b.assigneeId ? String(b.assigneeId) : null, ctx.state.user?.sub);
  return success(ctx, row);
};

/** POST /v1/kefu/todos/:id/close —— 闭环（写入处置说明与 closedAt） */
const closeTodo = async ctx => {
  const id = String(ctx.params.id || '');
  const b = ctx.request.body || {};
  const row = await kefuTodo.close(id, clean(b.note, 500), ctx.state.user?.sub);
  return success(ctx, row);
};

/** POST /v1/kefu/todos/:id/ignore —— 忽略（不计入闭环率） */
const ignoreTodo = async ctx => {
  const id = String(ctx.params.id || '');
  const b = ctx.request.body || {};
  const row = await kefuTodo.ignore(id, clean(b.note, 500));
  return success(ctx, row);
};

/** GET /v1/kefu/todos/:id/suggestion —— 处置建议（话术 + 下一步动作） */
const suggestTodo = async ctx => {
  const row = await prisma.kefuQuestion.findUnique({ where: { id: String(ctx.params.id || '') } });
  if (!row) return fail(ctx, 'NOT_FOUND', '待办不存在', null, 404);
  return success(ctx, kefuTodo.suggestionFor(row.question));
};

/** POST /v1/kefu/todos/sweep —— 手动触发超时扫描（worker 也会定时跑） */
const sweepTodos = async ctx => {
  const r = await kefuTodo.sweep({ limit: Number(ctx.request.body?.limit) || 100 });
  return success(ctx, r);
};

/**
 * POST /v1/kefu/session/clear —— 访客自助清空本次会话聊天记录（后端数据）
 * 安全性：只按前端回传的“本次会话产生的留痕 id”精确删除，且限制数量与 id 格式，
 *         绝不按 IP 批量删，杜绝公网 NAT 下误删其他访客数据。
 */
const clearSession = async ctx => {
  const body = ctx.request.body || {};
  const ids = Array.isArray(body.ids) ? body.ids.slice(0, 100) : [];
  if (!ids.length) return success(ctx, { deleted: 0 });
  const cleanIds = ids.map(v => clean(v, 40)).filter(v => /^[A-Za-z0-9_-]{8,40}$/.test(v));
  if (!cleanIds.length) return success(ctx, { deleted: 0 });
  let deleted = 0;
  try {
    const r = await prisma.kefuQuestion.deleteMany({ where: { id: { in: cleanIds } } });
    deleted = r && r.count ? r.count : 0;
  } catch (e) {
    console.warn('[kefu] clearSession failed:', e && e.message);
  }
  try {
    await audit({
      ctx,
      module: 'kefu',
      action: 'KEFU_SESSION_CLEAR',
      detail: { requested: cleanIds.length, deleted }
    });
  } catch (_) {}
  return success(ctx, { deleted });
};

/**
 * POST /v1/kefu/clear-all —— 管理员清空全部聊天记录（后台数据清理）
 */
const clearAll = async ctx => {
  let deleted = 0;
  try {
    const r = await prisma.kefuQuestion.deleteMany({});
    deleted = r && r.count ? r.count : 0;
  } catch (e) {
    console.warn('[kefu] clearAll failed:', e && e.message);
  }
  try {
    await audit({
      ctx,
      module: 'kefu',
      action: 'KEFU_CLEAR_ALL',
      detail: { deleted }
    });
  } catch (_) {}
  return success(ctx, { deleted });
};

module.exports = {
  ask,
  unanswered,
  clearSession,
  clearAll,
  list,
  mark,
  pending,
  todos,
  summary,
  assignTodo,
  closeTodo,
  ignoreTodo,
  suggestTodo,
  sweepTodos
};
