'use strict';

/**
 * src/controllers/messages.js —— 小程序端消息中心
 * 身份来自客户态 token（requireCustomer 注入 ctx.state.customer），不接收客户端自报 userId。
 * 路径：/v1/messages
 */
const { success, parsePage, pagedSuccess } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const notify = require('../services/notify');

const USER_TYPE = 'customer';

function _customerId(ctx) {
    const customer = ctx.state.customer;
    if (!customer || !customer.id) throw new BusinessError('UNAUTHORIZED', '请先登录');
    return customer.id;
}

/** GET /v1/messages?category&page&pageSize&since */
const list = async ctx => {
    const { page, pageSize } = parsePage(ctx.query);
    const { rows, total } = await notify.listMessages({
        userType: USER_TYPE,
        userId: _customerId(ctx),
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

/** GET /v1/messages/unread —— 仅返回未读数量（小程序角标） */
const unread = async ctx => {
    const count = await notify.unreadCount(USER_TYPE, _customerId(ctx));
    return success(ctx, { count });
};

/** POST /v1/messages/:id/read */
const readOne = async ctx => {
    const result = await notify.markRead({
        userType: USER_TYPE,
        userId: _customerId(ctx),
        id: ctx.params.id
    });
    if (!result.ok) throw new BusinessError('NOT_FOUND', '消息不存在');
    const count = await notify.unreadCount(USER_TYPE, _customerId(ctx));
    return success(ctx, { id: ctx.params.id, updated: result.updated, unread: count });
};

/** POST /v1/messages/read-all?category */
const readAll = async ctx => {
    const result = await notify.markAllRead({
        userType: USER_TYPE,
        userId: _customerId(ctx),
        category: ctx.query.category || (ctx.request.body || {}).category
    });
    return success(ctx, { updated: result.updated, unread: 0 });
};

module.exports = { list, unread, readOne, readAll };
