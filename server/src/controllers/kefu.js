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
  try {
    await prisma.kefuQuestion.create({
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
  } catch (e) {
    // 留痕失败不影响访客体验；只在服务端日志留痕
    console.warn('[kefu] record failed:', e && e.message);
  }
  return success(ctx, { accepted: true, matched });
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
  if (!['new', 'handled', 'ignored', 'auto'].includes(status)) {
    return fail(ctx, 'KEFU_BAD_STATUS', '状态不合法', null, 400);
  }
  const row = await prisma.kefuQuestion.update({
    where: { id },
    data: {
      status,
      note: clean(b.note, 500) || null,
      handledAt: status === 'new' ? null : new Date(),
      ts: BigInt(nowMs())
    }
  });
  return success(ctx, row);
};

// 后台：待处理数量（用于后台红点）
const pending = async ctx => {
  const n = await prisma.kefuQuestion.count({ where: { status: 'new' } });
  return success(ctx, { pending: n });
};

module.exports = { ask, unanswered, list, mark, pending };
