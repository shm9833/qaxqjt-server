'use strict';

/**
 * src/controllers/admin-messages.js —— 后台消息提醒（运营信箱）
 * 身份来自后台 JWT（requireRole 注入 ctx.state.user），不接受客户端自报 userId。
 * 数据口径：userType='admin' + userId='ops'（与 appointments / callback-worker / approval-engine 的写入保持一致）
 * 路径：/v1/admin/messages
 */
const { success, parsePage, pagedSuccess } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const notify = require('../services/notify');

const USER_TYPE = 'admin';
const MAILBOX = 'ops';

/** GET /v1/admin/messages?category&page&pageSize&since */
const list = async ctx => {
  const { page, pageSize } = parsePage(ctx.query);
  const { rows, total } = await notify.listMessages({
    userType: USER_TYPE,
    userId: MAILBOX,
    category: ctx.query.category,
    page,
    pageSize,
    since: ctx.query.since
  });
  return pagedSuccess(
    ctx,
    rows.map(row => ({ ...row, read: !!row.readAt })),
    total,
    page,
    pageSize
  );
};

/** GET /v1/admin/messages/unread —— 后台头部角标 */
const unread = async ctx => {
  const count = await notify.unreadCount(USER_TYPE, MAILBOX);
  return success(ctx, { count });
};

/** POST /v1/admin/messages/:id/read */
const readOne = async ctx => {
  const result = await notify.markRead({
    userType: USER_TYPE,
    userId: MAILBOX,
    id: ctx.params.id
  });
  if (!result.ok) {
    throw new BusinessError('NOT_FOUND', '消息不存在');
  }
  const count = await notify.unreadCount(USER_TYPE, MAILBOX);
  return success(ctx, { id: ctx.params.id, updated: result.updated, unread: count });
};

/** POST /v1/admin/messages/read-all?category */
const readAll = async ctx => {
  const result = await notify.markAllRead({
    userType: USER_TYPE,
    userId: MAILBOX,
    category: ctx.query.category || (ctx.request.body || {}).category
  });
  return success(ctx, { updated: result.updated, unread: 0 });
};

module.exports = { list, unread, readOne, readAll };
