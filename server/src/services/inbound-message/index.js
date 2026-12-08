'use strict';

/**
 * 入站消息模块入口
 * 业务模块可在启动时调用 register(type, handler) 注册真实处理器；
 * 内置 system.ping 仅用于全流程冒烟与连通性验证。
 */
const registry = require('./registry');
const service = require('./service');
const worker = require('./worker');

// 内置冒烟处理器：POST type=system.ping → done，结果回显 payload.echo
registry.register('system.ping', async (payload, ctx) => ({
  pong: true,
  type: ctx.record.type,
  echo: payload && payload.echo !== undefined ? payload.echo : null,
  at: new Date().toISOString()
}));

// 业务处理器骨架（external.event 等），按需扩展
require('./handlers').registerBuiltinHandlers();

module.exports = {
  ...service,
  ...worker,
  registry
};
