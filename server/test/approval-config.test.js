'use strict';

/**
 * 单元测试：审批流程 v2 配置解析 / 迁移 / 校验 / 导入导出
 * 运行：node --test server/test/approval-config.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const cfg = require('../src/services/approval-config');

function validFlow(overrides) {
  const flow = {
    schemaVersion: 2,
    flowCode: 'refund_approval',
    name: '退款审批',
    nodes: [
      { id: 'start', type: 'start', next: 'n1' },
      {
        id: 'n1',
        type: 'approval',
        name: '部门负责人审批',
        approvers: { mode: 'any', rules: [{ type: 'role', value: 'director' }] },
        condition: { all: [{ field: 'amount', op: 'lte', value: 5000 }] },
        timeout: { hours: 24, action: 'escalate', escalateTo: { type: 'role', value: 'super_admin' } },
        withdraw: { enabled: true, before: 'first_approved' },
        transfer: { enabled: true, roles: ['director'] },
        next: 'end'
      },
      { id: 'end', type: 'end' }
    ]
  };
  return Object.assign(flow, overrides || {});
}

/* ============================== 解析与迁移 ============================== */

test('parseDefinition: v2 原样解析，legacy=false', () => {
  const r = cfg.parseDefinition(JSON.stringify(validFlow()));
  assert.equal(r.ok, true);
  assert.equal(r.legacy, false);
  assert.equal(r.schemaVersion, 2);
  assert.equal(r.definition.nodes.length, 3);
});

test('parseDefinition: 非法 JSON 返回 invalid_json', () => {
  const r = cfg.parseDefinition('{bad json');
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].code, 'invalid_json');
});

test('migrateV1: 旧规则流程补齐 schemaVersion=2 与默认节点，标记 legacy', () => {
  const legacy = {
    mode: 'shadow',
    rules: [{ id: 'r1', when: { field: 'appointment.ticketCount', op: '<=', value: 5 } }],
    defaultAction: 'manual'
  };
  const r = cfg.parseDefinition(legacy);
  assert.equal(r.ok, true);
  assert.equal(r.legacy, true);
  assert.equal(r.definition.schemaVersion, 2);
  assert.equal(r.definition.flowType, 'legacy');
  assert.deepEqual(
    r.definition.nodes.map(n => n.type),
    ['start', 'approval', 'end']
  );
  // 原 rules 保留，历史语义不变
  assert.equal(r.definition.rules.length, 1);
  assert.equal(cfg.isNodesFlow(r.definition), false);
});

/* ============================== 结构校验 ============================== */

test('validateFlow: 合法节点流程通过且零错误', () => {
  const r = cfg.validateFlow(validFlow(), { bizType: 'refund' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.legacy, false);
});

test('validateFlow: 存在环（n1→n2→n1）被拒绝并定位节点', () => {
  const flow = validFlow();
  flow.nodes.splice(1, 0, {
    id: 'n2',
    type: 'approval',
    name: '二级审批',
    approvers: { mode: 'any', rules: [{ type: 'user', value: 'u1' }] },
    next: 'n1'
  });
  flow.nodes[1].next = 'n1'; // n2 → n1
  flow.nodes[2].next = 'n2'; // n1 → n2，形成环
  const r = cfg.validateFlow(flow, { bizType: 'refund' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.code === 'cycle_detected'));
});

test('validateFlow: 不可达节点被拒绝', () => {
  const flow = validFlow();
  flow.nodes.push({
    id: 'n_orphan',
    type: 'approval',
    name: '孤立节点',
    approvers: { mode: 'any', rules: [{ type: 'role', value: 'ops' }] },
    next: 'end'
  });
  const r = cfg.validateFlow(flow, { bizType: 'refund' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.code === 'unreachable_node' && e.nodeId === 'n_orphan'));
});

test('validateFlow: 缺少 start / 多个 end 被拒绝', () => {
  const noStart = validFlow();
  noStart.nodes[0].type = 'approval';
  noStart.nodes[0].approvers = { mode: 'any', rules: [{ type: 'role', value: 'ops' }] };
  let r = cfg.validateFlow(noStart, { bizType: 'refund' });
  assert.ok(r.errors.some(e => e.code === 'missing_start'));

  const twoEnd = validFlow();
  twoEnd.nodes.push({ id: 'end2', type: 'end' });
  r = cfg.validateFlow(twoEnd, { bizType: 'refund' });
  assert.ok(r.errors.some(e => e.code === 'duplicate_end'));
});

test('validateFlow: next 指向不存在节点被拒绝', () => {
  const flow = validFlow();
  flow.nodes[1].next = 'n_missing';
  const r = cfg.validateFlow(flow, { bizType: 'refund' });
  assert.ok(r.errors.some(e => e.code === 'unknown_next'));
});

test('validateFlow: 审批人为空 / 角色非法 / 类型未知被拒绝', () => {
  const empty = validFlow();
  empty.nodes[1].approvers = { mode: 'any', rules: [] };
  let r = cfg.validateFlow(empty, { bizType: 'refund' });
  assert.ok(r.errors.some(e => e.code === 'empty_approvers'));

  const badRole = validFlow();
  badRole.nodes[1].approvers = { mode: 'any', rules: [{ type: 'role', value: 'not_a_role' }] };
  r = cfg.validateFlow(badRole, { bizType: 'refund' });
  assert.ok(r.errors.some(e => e.code === 'unknown_role'));

  const badType = validFlow();
  badType.nodes[1].approvers = { mode: 'any', rules: [{ type: 'group', value: 'x' }] };
  r = cfg.validateFlow(badType, { bizType: 'refund' });
  assert.ok(r.errors.some(e => e.code === 'invalid_approver_type'));
});

test('validateFlow: 条件字段不在白名单 / 操作符非法 / in 值非数组被拒绝', () => {
  const flow = validFlow();
  flow.nodes[1].condition = { all: [{ field: 'appointment.ticketCount', op: 'lte', value: 3 }] };
  let r = cfg.validateFlow(flow, { bizType: 'appointment' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));

  flow.nodes[1].condition = { all: [{ field: 'unknown.field', op: '=', value: 1 }] };
  r = cfg.validateFlow(flow, { bizType: 'appointment' });
  assert.ok(r.errors.some(e => e.code === 'unknown_field'));

  flow.nodes[1].condition = { all: [{ field: 'appointment.ticketCount', op: 'like', value: 1 }] };
  r = cfg.validateFlow(flow, { bizType: 'appointment' });
  assert.ok(r.errors.some(e => e.code === 'invalid_op'));

  flow.nodes[1].condition = { all: [{ field: 'appointment.ticketCount', op: 'in', value: 1 }] };
  r = cfg.validateFlow(flow, { bizType: 'appointment' });
  assert.ok(r.errors.some(e => e.code === 'invalid_value'));
});

test('validateFlow: 超时越界 / escalate 缺目标 / 撤回枚举 / 转交空角色被拒绝', () => {
  const flow = validFlow();
  flow.nodes[1].timeout.hours = 0;
  let r = cfg.validateFlow(flow, { bizType: 'refund' });
  assert.ok(r.errors.some(e => e.code === 'invalid_timeout_hours'));

  flow.nodes[1].timeout = { hours: 24, action: 'escalate' };
  r = cfg.validateFlow(flow, { bizType: 'refund' });
  assert.ok(r.errors.some(e => e.code === 'missing_escalate_target'));

  flow.nodes[1].timeout = { hours: 24, action: 'remind' };
  flow.nodes[1].withdraw = { enabled: true, before: 'never' };
  flow.nodes[1].transfer = { enabled: true, roles: [] };
  r = cfg.validateFlow(flow, { bizType: 'refund' });
  assert.ok(r.errors.some(e => e.code === 'invalid_withdraw_before'));
  assert.ok(r.errors.some(e => e.code === 'empty_transfer_roles'));
});

test('validateFlow: 连线数组支持条件分支且参与可达性检测', () => {
  const flow = validFlow();
  flow.nodes[1].next = [{ to: 'end', when: { field: 'amount', op: 'lte', value: 1000 } }, { to: 'n2' }];
  flow.nodes.splice(2, 0, {
    id: 'n2',
    type: 'approval',
    name: '二级审批',
    approvers: { mode: 'any', rules: [{ type: 'role', value: 'super_admin' }] },
    next: 'end'
  });
  const r = cfg.validateFlow(flow, { bizType: 'refund' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

/* ============================== 模板校验 ============================== */

test('validateTemplate: 审批模板未知变量被拒绝；合法模板通过', () => {
  const bad = cfg.validateTemplate({
    code: 'approval_pending',
    titleTpl: '待审 {{nodeName}}',
    bodyTpl: '{{flowName}} / {{unknownVar}}',
    channels: 'inapp',
    recipients: 'approver'
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some(e => e.code === 'unknown_variable'));

  const ok = cfg.validateTemplate({
    code: 'approval_pending',
    titleTpl: '待审 {{nodeName}}',
    bodyTpl: '{{flowName}} / {{bizId}}',
    channels: ['inapp', 'wx'],
    recipients: ['approver']
  });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.channels, 'inapp,wx');
  assert.deepEqual(ok.recipients, ['approver']);
});

test('validateTemplate: 非法渠道 / 非法接收对象被拒绝', () => {
  const r = cfg.validateTemplate({
    code: 'approval_pending',
    titleTpl: 't',
    channels: 'sms',
    recipients: 'everyone'
  });
  assert.ok(r.errors.some(e => e.code === 'invalid_channel'));
  assert.ok(r.errors.some(e => e.code === 'invalid_recipient'));
});

/* ============================== 导出 / 导入 ============================== */

test('buildExportPackage + verifyImportPackage: 校验和一致且流程模板均可校验', () => {
  const pkg = cfg.buildExportPackage({
    flows: [{ flowCode: 'refund_approval', bizType: 'refund', name: '退款审批', definition: validFlow() }],
    templates: [
      {
        code: 'approval_pending',
        titleTpl: '待审 {{nodeName}}',
        bodyTpl: '{{flowName}}',
        channels: 'inapp',
        recipients: 'approver'
      }
    ]
  });
  assert.equal(pkg.schemaVersion, 2);
  assert.ok(pkg.exportedAt);
  assert.equal(typeof pkg.checksum, 'string');
  const verified = cfg.verifyImportPackage(pkg);
  assert.equal(verified.ok, true, JSON.stringify(verified.errors));
  assert.equal(verified.checksumMatched, true);
});

test('verifyImportPackage: 篡改后校验和不匹配，非法流程被拒绝', () => {
  const pkg = cfg.buildExportPackage({ flows: [{ flowCode: 'f1', definition: validFlow() }] });
  pkg.flows[0].name = '被篡改';
  let r = cfg.verifyImportPackage(pkg);
  assert.ok(r.errors.some(e => e.code === 'checksum_mismatch'));

  const cycle = validFlow();
  cycle.nodes.splice(1, 0, {
    id: 'n2',
    type: 'approval',
    name: '二级',
    approvers: { mode: 'any', rules: [{ type: 'user', value: 'u1' }] },
    next: 'n1'
  });
  cycle.nodes[1].next = 'n1';
  cycle.nodes[2].next = 'n2';
  const bad = cfg.buildExportPackage({ flows: [{ flowCode: 'f2', definition: cycle }] });
  r = cfg.verifyImportPackage(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.code === 'cycle_detected'));
});

test('dedupeKeyOf: 同一实例/节点/事件/用户生成稳定键，可按桶区分提醒', () => {
  const a = cfg.dedupeKeyOf({ instanceId: 'i1', nodeId: 'n1', event: 'pending', userId: 'u1' });
  const b = cfg.dedupeKeyOf({ instanceId: 'i1', nodeId: 'n1', event: 'pending', userId: 'u1' });
  const c = cfg.dedupeKeyOf({ instanceId: 'i1', nodeId: 'n1', event: 'pending', userId: 'u1', bucket: '2026-12-02' });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(a, 'approval:i1:n1:pending:u1');
});

test('previewTemplate: 缺失变量明确返回，不残留 {{var}}', () => {
  const p = cfg.previewTemplate(
    { titleTpl: '待审 {{nodeName}}', bodyTpl: '{{flowName}}/{{reason}}' },
    { nodeName: '部门审批' }
  );
  assert.equal(p.title, '待审 部门审批');
  assert.equal(p.body, '/');
  assert.deepEqual(p.missing.sort(), ['flowName', 'reason']);
});
