'use strict';

/**
 * src/controllers/wx-users.js —— 小程序用户管理（后台）
 *
 * GET    /v1/wx-users            列表（关键字 / 状态 / 平台 / 注册时间，分页）
 * GET    /v1/wx-users/export     导出 CSV（同一筛选条件）
 * GET    /v1/wx-users/:id        详情（聚合预约、票务订单、电子票）
 * PATCH  /v1/wx-users/:id        更新状态（启用/禁用）与内部备注
 *
 * 说明：
 *   - 仅读取/更新 ticket_wx_users，不触碰订单与预约主数据；
 *   - sessionKey 永不返回；
 *   - 禁用后在 wx-auth 登录链路拦截，既有 token 到期自然失效，不影响其他用户。
 */
const prisma = require('../utils/prisma');
const { success, parsePage, pagedSuccess } = require('../utils/response');
const { nowMs } = require('../config');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');

const STATUS = ['active', 'disabled'];
const PLATFORMS = ['miniapp', 'h5', 'app'];

/** 公共用户字段（不含 sessionKey） */
function toUser(row) {
  return {
    id: row.id,
    openid: row.openid,
    unionid: row.unionid || '',
    phone: row.phone || '',
    nickname: row.nickname || '',
    avatarUrl: row.avatarUrl || '',
    platform: row.platform || 'miniapp',
    status: row.status || 'active',
    remark: row.remark || '',
    disabledAt: row.disabledAt || null,
    disabledBy: row.disabledBy || null,
    lastLoginAt: row.lastLoginAt || null,
    createdAt: row.createdAt || null
  };
}

function buildWhere(query = {}) {
  const where = {};
  const kw = String(query.keyword || '').trim();
  if (kw) {
    where.OR = [
      { phone: { contains: kw } },
      { nickname: { contains: kw } },
      { openid: { contains: kw } },
      { unionid: { contains: kw } }
    ];
  }
  const status = String(query.status || '').trim();
  if (status && status !== 'all') {
    where.status = status;
  }
  const platform = String(query.platform || '').trim();
  if (platform) {
    where.platform = platform;
  }

  const from = String(query.fromDate || '').trim();
  const to = String(query.toDate || '').trim();
  if (from || to) {
    where.createdAt = {};
    if (from) {
      const d = new Date(from);
      if (!Number.isNaN(d.getTime())) {
        where.createdAt.gte = d;
      }
    }
    if (to) {
      const d = new Date(to);
      if (!Number.isNaN(d.getTime())) {
        d.setHours(23, 59, 59, 999);
        where.createdAt.lte = d;
      }
    }
    if (!Object.keys(where.createdAt).length) {
      delete where.createdAt;
    }
  }
  return where;
}

const list = async ctx => {
  const { page, pageSize, skip, take } = parsePage(ctx.query);
  const where = buildWhere(ctx.query);
  const [rows, total] = await Promise.all([
    prisma.ticketWxUserV1.findMany({
      where,
      skip,
      take,
      orderBy: [{ lastLoginAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        openid: true,
        unionid: true,
        phone: true,
        nickname: true,
        avatarUrl: true,
        platform: true,
        status: true,
        remark: true,
        disabledAt: true,
        disabledBy: true,
        lastLoginAt: true,
        createdAt: true
      }
    }),
    prisma.ticketWxUserV1.count({ where })
  ]);
  return pagedSuccess(ctx, rows.map(toUser), total, page, pageSize);
};

const detail = async ctx => {
  const id = String(ctx.params.id || '');
  const row = await prisma.ticketWxUserV1.findUnique({ where: { id } });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '小程序用户不存在');
  }

  const phone = String(row.phone || '').trim();
  const openid = String(row.openid || '').trim();

  // 预约：按手机号归属（预约为匿名提交，手机号是唯一稳定标识）
  const apptWhere = phone ? { phone } : { id: '__none__' };
  // 票务订单：手机号或微信 openid 命中均算本人
  const orderOr = [];
  if (phone) {
    orderOr.push({ phone });
  }
  if (openid) {
    orderOr.push({ openid });
  }
  const orderWhere = orderOr.length ? { OR: orderOr } : { id: '__none__' };

  const [appointmentCount, appointments, orderCount, orders, paidAgg] = await Promise.all([
    prisma.appointment.count({ where: apptWhere }),
    prisma.appointment.findMany({
      where: apptWhere,
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        appointmentNo: true,
        status: true,
        customerName: true,
        phone: true,
        organization: true,
        preferredStartDate: true,
        performanceCount: true,
        ticketCount: true,
        sourceChannel: true,
        venueAddress: true,
        createdAt: true
      }
    }),
    prisma.ticketOrderV1.count({ where: orderWhere }),
    prisma.ticketOrderV1.findMany({
      where: orderWhere,
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        orderNo: true,
        eventId: true,
        sessionId: true,
        orderType: true,
        channel: true,
        status: true,
        totalAmount: true,
        paidAmount: true,
        createdAt: true,
        paidAt: true
      }
    }),
    prisma.ticketOrderV1.aggregate({
      where: { ...orderWhere, status: { in: ['paid', 'issued', 'checked_in'] } },
      _sum: { paidAmount: true }
    })
  ]);

  // 补充演出与场次标题
  const eventIds = Array.from(new Set(orders.map(o => o.eventId).filter(Boolean)));
  const sessionIds = Array.from(new Set(orders.map(o => o.sessionId).filter(Boolean)));
  const [events, sessions] = await Promise.all([
    eventIds.length
      ? prisma.ticketEventV1.findMany({
          where: { id: { in: eventIds } },
          select: { id: true, title: true, type: true }
        })
      : Promise.resolve([]),
    sessionIds.length
      ? prisma.ticketSessionV1.findMany({
          where: { id: { in: sessionIds } },
          select: { id: true, startAt: true, venueId: true }
        })
      : Promise.resolve([])
  ]);
  const eventMap = new Map(events.map(e => [e.id, e]));
  const sessionMap = new Map(sessions.map(s => [s.id, s]));

  // 电子票（按订单归属）
  const orderIds = orders.map(o => o.id);
  const tickets = orderIds.length
    ? await prisma.ticketETicketV1.findMany({
        where: { orderId: { in: orderIds } },
        orderBy: { issuedAt: 'desc' },
        take: 200,
        select: {
          ticketNo: true,
          orderId: true,
          sessionId: true,
          seatLabel: true,
          status: true,
          issuedAt: true,
          usedAt: true
        }
      })
    : [];

  return success(ctx, {
    user: toUser(row),
    summary: {
      appointmentCount,
      orderCount,
      ticketCount: tickets.length,
      paidAmount: Number(paidAgg?._sum?.paidAmount || 0)
    },
    appointments,
    orders: orders.map(o => {
      const ev = eventMap.get(o.eventId);
      const se = sessionMap.get(o.sessionId);
      return {
        ...o,
        eventTitle: ev ? ev.title : '',
        eventType: ev ? ev.type : '',
        sessionStartAt: se ? se.startAt : null
      };
    }),
    tickets
  });
};

const update = async ctx => {
  const id = String(ctx.params.id || '');
  const body = ctx.request.body || {};
  const existing = await prisma.ticketWxUserV1.findUnique({ where: { id } });
  if (!existing) {
    throw new BusinessError('NOT_FOUND', '小程序用户不存在');
  }

  const data = { ts: BigInt(nowMs()) };
  const changed = [];

  if (body.status !== undefined) {
    const status = String(body.status || '');
    if (!STATUS.includes(status)) {
      throw new BusinessError('VALIDATION_ERROR', '状态仅支持 active / disabled');
    }
    if ((existing.status || 'active') !== status) {
      data.status = status;
      if (status === 'disabled') {
        data.disabledAt = new Date();
        data.disabledBy = (ctx.state.user && (ctx.state.user.username || ctx.state.user.sub)) || 'admin';
      } else {
        data.disabledAt = null;
        data.disabledBy = null;
      }
      changed.push({ field: 'status', from: existing.status || 'active', to: status });
    }
  }

  if (body.remark !== undefined) {
    const remark = String(body.remark || '')
      .trim()
      .slice(0, 200);
    if ((existing.remark || '') !== remark) {
      data.remark = remark || null;
      changed.push({ field: 'remark', from: existing.remark || '', to: remark });
    }
  }

  if (!changed.length) {
    return success(ctx, { user: toUser(existing), changed: 0 });
  }

  const row = await prisma.ticketWxUserV1.update({ where: { id }, data });

  await audit({
    ctx,
    module: 'wx_user',
    action: body.status !== undefined ? 'WX_USER_STATUS' : 'WX_USER_REMARK',
    targetType: 'ticket_wx_user',
    targetId: id,
    detail: { openid: existing.openid, phone: existing.phone || '', changes: changed }
  });

  return success(ctx, { user: toUser(row), changed: changed.length });
};

/** CSV 转义：双引号包裹并转义内部双引号 */
function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return '"' + s.replace(/"/g, '""') + '"';
}

const exportCsv = async ctx => {
  const where = buildWhere(ctx.query);
  const rows = await prisma.ticketWxUserV1.findMany({
    where,
    orderBy: [{ lastLoginAt: 'desc' }, { createdAt: 'desc' }],
    take: 5000,
    select: {
      id: true,
      openid: true,
      unionid: true,
      phone: true,
      nickname: true,
      platform: true,
      status: true,
      remark: true,
      lastLoginAt: true,
      createdAt: true
    }
  });

  const header = ['用户ID', '手机号', '昵称', 'openid', 'unionid', '平台', '状态', '最近登录', '注册时间', '备注'];
  const lines = [header.map(csvCell).join(',')];
  rows.forEach(r => {
    lines.push(
      [
        r.id,
        r.phone || '',
        r.nickname || '',
        r.openid,
        r.unionid || '',
        r.platform || '',
        r.status === 'disabled' ? '已禁用' : '正常',
        r.lastLoginAt ? new Date(r.lastLoginAt).toISOString() : '',
        r.createdAt ? new Date(r.createdAt).toISOString() : '',
        r.remark || ''
      ]
        .map(csvCell)
        .join(',')
    );
  });

  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  ctx.set('Content-Type', 'text/csv; charset=utf-8');
  ctx.set(
    'Content-Disposition',
    'attachment; filename="wx-users-' +
      stamp +
      ".csv\"; filename*=UTF-8''" +
      encodeURIComponent('小程序用户-' + stamp + '.csv')
  );
  ctx.status = 200;
  ctx.body = '\uFEFF' + lines.join('\r\n');
};

module.exports = { list, detail, update, exportCsv, STATUS, PLATFORMS };
