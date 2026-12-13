'use strict';

/**
 * 单元测试：审批通知的群/邮件广播渠道（feishu / email）
 *
 * 背景：此前审批模板只支持 inapp / wx，审批待办与结果只进站内信，
 * 飞书群与邮箱完全没有出口。本测试锁死三件事：
 *   1) feishu / email 是合法渠道，且被规范化为事件级广播
 *   2) emitBroadcast 每个事件只广播一次（不按接收人重复），并按渠道各登记一条投递
 *   3) 已存在的去重键不会重复广播
 *
 * 用内存桩替换 prisma / realtime，不连数据库、不发真实请求。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const state = { templates: [], messages: [], deliveries: [] };

const prisma = {
  messageTemplate: {
    findUnique: async ({ where }) => state.templates.find(t => t.code === where.code) || null
  },
  message: {
    findUnique: async ({ where }) => {
      if (!where || where.dedupeKey === undefined) {
        return null;
      }
      return state.messages.find(m => m.dedupeKey === where.dedupeKey) || null;
    },
    create: async ({ data }) => {
      state.messages.push(Object.assign({}, data));
      return data;
    }
  },
  messageDelivery: {
    create: async ({ data }) => {
      state.deliveries.push(Object.assign({}, data));
      return data;
    },
    update: async ({ where, data }) => {
      const row = state.deliveries.find(d => d.id === where.id);
      if (row) {
        Object.assign(row, data);
      }
      return row || data;
    }
  }
};

const prismaId = require.resolve('../src/utils/prisma');
const realtimeId = require.resolve('../src/services/realtime');
require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: prisma };
require.cache[realtimeId] = {
  id: realtimeId,
  filename: realtimeId,
  loaded: true,
  exports: { bump() {}, bumpMany() {} }
};

const notify = require('../src/services/notify');
const approvalConfig = require('../src/services/approval-config');

function reset() {
  state.templates = [];
  state.messages = [];
  state.deliveries = [];
}

function useTemplate(code, channels, extra) {
  state.templates.push(
    Object.assign(
      {
        code,
        category: 'approval',
        titleTpl: '待您审批：{{nodeName}}',
        bodyTpl: '{{flowName}} 有待办：{{bizType}}/{{bizId}}',
        channels,
        recipients: 'approver',
        enabled: true
      },
      extra || {}
    )
  );
}

/* ------------------------- 渠道白名单 ------------------------- */

test('normalizeChannels: feishu / email 为合法渠道并保留顺序去重', () => {
  assert.equal(approvalConfig.normalizeChannels(['inapp', 'feishu', 'email']), 'inapp,feishu,email');
  assert.equal(approvalConfig.normalizeChannels('feishu,email,feishu'), 'feishu,email');
  // 不支持的渠道被丢弃，兜底回 inapp
  assert.equal(approvalConfig.normalizeChannels('sms'), 'inapp');
  assert.equal(approvalConfig.normalizeChannels(''), 'inapp');
});

test('validateTemplate: 接受 feishu / email，拒绝未知渠道', () => {
  const ok = approvalConfig.validateTemplate({
    code: 'approval_pending',
    titleTpl: '待您审批：{{nodeName}}',
    bodyTpl: '{{flowName}} {{bizType}} {{bizId}}',
    channels: ['inapp', 'feishu', 'email'],
    recipients: ['approver']
  });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.channels, 'inapp,feishu,email');

  const bad = approvalConfig.validateTemplate({
    code: 'approval_pending',
    titleTpl: 'x {{nodeName}}',
    bodyTpl: 'y',
    channels: ['inapp', 'sms'],
    recipients: ['approver']
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some(e => e.code === 'invalid_channel'));
});

/* ------------------------- 广播登记 ------------------------- */

test('emitBroadcast: 每个事件只广播一次，按渠道各登记一条投递', async () => {
  reset();
  useTemplate('approval_pending', 'inapp,feishu,email');
  const r = await notify.emitBroadcast({
    code: 'approval_pending',
    vars: { flowName: '预约审批', bizType: 'appointment', bizId: 'A1', nodeName: '管理员复核' },
    biz: { type: 'appointment', id: 'A1' },
    dedupeKey: 'approval:i1:n1:pending:__broadcast__',
    immediate: false
  });
  assert.equal(r.ok, true);
  assert.equal(r.deliveries, 2);
  assert.deepEqual(r.channels, ['feishu', 'email']);
  assert.equal(state.messages.length, 1, '只应落 1 条广播消息，不按接收人重复');
  assert.equal(state.messages[0].userId, '__broadcast__');
  assert.equal(state.deliveries.length, 2);
  assert.deepEqual(
    state.deliveries.map(d => d.channel),
    ['feishu', 'email']
  );
  assert.ok(state.deliveries.every(d => d.status === 'pending'));
});

test('emitBroadcast: 相同去重键不重复广播', async () => {
  reset();
  useTemplate('approval_pending', 'inapp,feishu');
  const input = {
    code: 'approval_pending',
    vars: { flowName: 'F', bizType: 'appointment', bizId: 'A2', nodeName: 'n' },
    dedupeKey: 'approval:i2:n1:pending:__broadcast__',
    immediate: false
  };
  const first = await notify.emitBroadcast(input);
  const second = await notify.emitBroadcast(input);
  assert.equal(first.ok, true);
  assert.equal(second.skipped, true);
  assert.equal(second.reason, 'duplicate');
  assert.equal(state.messages.length, 1);
  assert.equal(state.deliveries.length, 1);
});

test('emitBroadcast: 模板没有广播渠道时静默跳过，不落任何记录', async () => {
  reset();
  useTemplate('approval_pending', 'inapp,wx');
  const r = await notify.emitBroadcast({
    code: 'approval_pending',
    vars: { flowName: 'F', bizType: 'x', bizId: '1', nodeName: 'n' },
    dedupeKey: 'approval:i3:n1:pending:__broadcast__',
    immediate: false
  });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, true);
  assert.equal(r.reason, 'no_broadcast_channel');
  assert.equal(state.messages.length, 0);
  assert.equal(state.deliveries.length, 0);
});

test('emitBroadcast: 模板不存在时不抛错（审批主流程不受影响）', async () => {
  reset();
  const r = await notify.emitBroadcast({ code: 'not_exist_tpl', vars: {}, immediate: false });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'template_not_found');
});

/* ------------------------- 发布只认草稿 ------------------------- */

test('publishFlow: 缺省发布必须只取草稿，禁止按最新版本号静默发布', () => {
  // 历史遗留：保存草稿时误写 publishedAt，导致「最新版本」常常是旧定义/legacy 迁移产物，
  // 用 orderBy version desc 缺省发布会把流程悄悄打回影子模式。此处做静态守卫，防回归。
  const src = fs.readFileSync(path.join(__dirname, '../src/controllers/approval.js'), 'utf8');
  const start = src.indexOf('const publishFlow');
  assert.ok(start > 0, '未找到 publishFlow');
  const end = src.indexOf('const listFlowVersions', start);
  const body = src.slice(start, end > 0 ? end : start + 4000);

  assert.match(body, /status: 'draft'/, '缺省发布必须按 status=draft 过滤');
  assert.match(body, /没有待发布的草稿版本/, '无草稿时必须明确报错而不是发布任意版本');

  // saveFlow 不得把草稿标成已发布：publishedAt 是 NOT NULL @default(now())，
  // 既不能显式传 null（Prisma 直接报错 → 保存草稿 500），也不该用它判断发布态
  const saveStart = src.indexOf('const saveFlow');
  const saveEnd = src.indexOf('const publishFlow', saveStart);
  const saveBody = src.slice(saveStart, saveEnd);
  assert.match(saveBody, /status: 'draft'/, '保存必须写 status=draft');
  assert.match(saveBody, /publishedBy: null/, '草稿的 publishedBy 应为空');
  assert.doesNotMatch(saveBody, /publishedAt\s*:/, '保存草稿不得显式写 publishedAt（非空列）');
});

test('saveFlow 之前的 legacy 迁移不会把节点式定义标记成 legacy', () => {
  // parseDefinition 对 schemaVersion=2 且无 flowType 的定义必须判为非 legacy
  const parsed = approvalConfig.parseDefinition({
    schemaVersion: 2,
    mode: 'enforce',
    nodes: [
      { id: 'start', type: 'start', next: 'n1' },
      {
        id: 'n1',
        type: 'approval',
        name: '复核',
        approvers: { mode: 'any', rules: [{ type: 'role', value: 'super_admin' }] },
        next: 'end'
      },
      { id: 'end', type: 'end' }
    ]
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.legacy, false);
  assert.equal(approvalConfig.isNodesFlow(parsed.definition), true);
});

/* ------------------- 正式流程的条件矩阵 ------------------- */

// 切换正式后使用的节点条件：需要人工复核 = 既不满足「个人小额」也不满足「机构小额」
// 与切换前 legacy 规则保持一致，避免一次性把所有预约都压给人工。
// 注意外层必须是 all（not(A) 且 not(B)）；写成 any 会让个人小额也进人工。
const ENFORCE_CONDITION = {
  all: [
    {
      not: {
        all: [
          { field: 'appointment.ticketCount', op: '<=', value: 2 },
          { field: 'appointment.estimatedBudget', op: '<=', value: 3000 },
          { field: 'appointment.customerType', op: '=', value: 'personal' },
          { field: 'appointment.cashAmount', op: '<=', value: 0 },
          { field: 'appointment.source', op: '=', value: 'website' },
          { field: 'appointment.performanceCount', op: '<=', value: 1 }
        ]
      }
    },
    {
      not: {
        all: [
          { field: 'appointment.ticketCount', op: '<=', value: 5 },
          { field: 'appointment.estimatedBudget', op: '<', value: 10000 },
          { field: 'appointment.customerType', op: '=', value: 'organization' },
          { field: 'appointment.cashAmount', op: '<=', value: 0 },
          { field: 'appointment.source', op: '=', value: 'website' },
          { field: 'appointment.performanceCount', op: '<=', value: 1 }
        ]
      }
    }
  ]
};

const BASE_FACTS = {
  'appointment.ticketCount': 1,
  'appointment.estimatedBudget': 1000,
  'appointment.customerType': 'personal',
  'appointment.cashAmount': 0,
  'appointment.source': 'website',
  'appointment.performanceCount': 1
};

test('正式流程条件矩阵：小额自动通过，超限/现金/非官网/多场进人工', () => {
  const engine = require('../src/services/approval-engine');
  const cases = [
    ['个人小额', {}, false],
    [
      '机构小额',
      { 'appointment.ticketCount': 4, 'appointment.estimatedBudget': 8000, 'appointment.customerType': 'organization' },
      false
    ],
    [
      '机构大额',
      {
        'appointment.ticketCount': 20,
        'appointment.estimatedBudget': 50000,
        'appointment.customerType': 'organization',
        'appointment.performanceCount': 2
      },
      true
    ],
    ['个人多场', { 'appointment.performanceCount': 3 }, true],
    ['有现金', { 'appointment.cashAmount': 500 }, true],
    ['电话来源', { 'appointment.source': 'phone' }, true],
    ['票数超2', { 'appointment.ticketCount': 3 }, true],
    ['预算超3000', { 'appointment.estimatedBudget': 5000 }, true],
    ['客户类型为空', { 'appointment.customerType': null }, true]
  ];
  for (const [name, patch, expected] of cases) {
    const facts = Object.assign({}, BASE_FACTS, patch);
    const need = engine._evalNode(ENFORCE_CONDITION, facts, 0);
    assert.equal(need, expected, `${name}：需要人工=${need}，期望=${expected}`);
  }
});
