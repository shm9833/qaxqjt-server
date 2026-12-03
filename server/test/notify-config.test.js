'use strict';

/**
 * 单元测试：审批场景消息模板、渠道配置与去重
 * 用内存桩替换 prisma / wx-subscribe / realtime，不连数据库、不写盘。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const state = { templates: [], messages: [], deliveries: [] };

const prisma = {
  messageTemplate: {
    findUnique: async ({ where }) => state.templates.find(t => t.code === where.code) || null
  },
  message: {
    findUnique: async ({ where }) => state.messages.find(m => m.dedupeKey === where.dedupeKey) || null,
    create: async ({ data }) => {
      state.messages.push(Object.assign({}, data));
      return data;
    }
  },
  messageDelivery: {
    create: async ({ data }) => {
      state.deliveries.push(Object.assign({}, data));
      return data;
    }
  }
};
const prismaId = require.resolve('../src/utils/prisma');
const wxId = require.resolve('../src/services/wx-subscribe');
const realtimeId = require.resolve('../src/services/realtime');
require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: prisma };
require.cache[wxId] = {
  id: wxId,
  filename: wxId,
  loaded: true,
  exports: {
    SCENES: {},
    templateIdOf: () => '',
    quotaOf: async () => 0,
    sendRaw: async () => ({ ok: true }),
    buildDataFromVars: () => ({}),
    notifyOrderSuccess: async () => ({ ok: true })
  }
};
require.cache[realtimeId] = {
  id: realtimeId,
  filename: realtimeId,
  loaded: true,
  exports: { bump() {}, bumpMany() {} }
};

const notify = require('../src/services/notify');

function reset() {
  state.templates = [];
  state.messages = [];
  state.deliveries = [];
}

test('getTemplate: 数据库无记录时返回内置审批模板（含接收对象）', async () => {
  reset();
  const tpl = await notify.getTemplate('approval_pending');
  assert.ok(tpl);
  assert.equal(tpl.enabled, true);
  assert.equal(tpl.recipients, 'approver');
  assert.match(tpl.titleTpl, /nodeName/);
});

test('getTemplate: 数据库禁用模板返回 enabled=false（供调用方跳过发送）', async () => {
  reset();
  state.templates.push({
    code: 'approval_approved',
    titleTpl: 't',
    bodyTpl: 'b',
    channels: 'inapp',
    recipients: 'initiator',
    enabled: false
  });
  const tpl = await notify.getTemplate('approval_approved');
  assert.equal(tpl.enabled, false);
});

test('emit: 模板禁用时不落库（template_not_found）', async () => {
  reset();
  state.templates.push({
    code: 'approval_submitted',
    titleTpl: 't',
    bodyTpl: 'b',
    channels: 'inapp',
    recipients: 'initiator',
    enabled: false
  });
  const r = await notify.emit({ code: 'approval_submitted', userType: 'admin', userId: 'u1', vars: {} });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'template_not_found');
  assert.equal(state.messages.length, 0);
});

test('emit: 审批待办渲染变量并落库站内消息', async () => {
  reset();
  const r = await notify.emit({
    code: 'approval_pending',
    userType: 'admin',
    userId: 'u_dir1',
    vars: { flowName: '退款审批', bizType: 'refund', bizId: 'R1', nodeName: '部门审批' },
    biz: { type: 'refund', id: 'R1' },
    dedupeKey: 'approval:i1:n1:pending:u_dir1'
  });
  assert.equal(r.ok, true);
  assert.equal(state.messages.length, 1);
  const msg = state.messages[0];
  assert.equal(msg.title, '待您审批：部门审批');
  assert.match(msg.body, /退款审批/);
  assert.doesNotMatch(msg.body, /\{\{/);
  assert.equal(msg.category, 'approval');
});

test('emit: 相同 dedupeKey 重复触发仅落 1 条消息', async () => {
  reset();
  const payload = {
    code: 'approval_pending',
    userType: 'admin',
    userId: 'u_dir1',
    vars: { flowName: '退款审批', nodeName: '部门审批' },
    dedupeKey: 'approval:i1:n1:pending:u_dir1'
  };
  const first = await notify.emit(payload);
  const second = await notify.emit(payload);
  assert.equal(first.ok, true);
  assert.equal(second.skipped, true);
  assert.equal(second.reason, 'duplicate');
  assert.equal(state.messages.length, 1);
});

test('emit: 微信渠道同时登记投递记录', async () => {
  reset();
  state.templates.push({
    code: 'approval_approved',
    titleTpl: '审批已通过',
    bodyTpl: '{{flowName}} 已通过',
    channels: 'inapp,wx',
    recipients: 'initiator',
    enabled: true,
    category: 'approval'
  });
  const r = await notify.emit({
    code: 'approval_approved',
    userType: 'customer',
    userId: 'u1',
    vars: { flowName: '退款审批', openid: 'openid_1' },
    dedupeKey: 'approval:i2:flow:approved:u1'
  });
  assert.equal(r.ok, true);
  assert.equal(state.deliveries.length, 1);
  assert.equal(state.deliveries[0].channel, 'wx');
});

test('render: 缺失变量替换为空串，不残留占位符', () => {
  assert.equal(notify.render('{{a}}/{{b}}', { a: 'x' }), 'x/');
});
