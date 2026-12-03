'use strict';

/**
 * 集成测试：审批引擎 v2 全链路（发起→待办→通过/驳回→转交→撤回→超时升级）
 * 用内存桩替换 prisma / notify / realtime / audit，不连数据库、不写盘。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

/* ============================== 内存 Prisma 桩 ============================== */

const state = {
  flows: {},
  versions: [],
  instances: [],
  tasks: [],
  logs: [],
  accounts: [
    { id: 'u_dir1', username: 'dir1', realName: '张主任', role: 'director', createdBy: 'u_super', status: 'active' },
    { id: 'u_dir2', username: 'dir2', realName: '李主任', role: 'director', createdBy: 'u_super', status: 'active' },
    { id: 'u_super', username: 'root', realName: '超管', role: 'super_admin', createdBy: null, status: 'active' }
  ]
};

function eqValue(a, b) {
  if (a instanceof Date || b instanceof Date) return new Date(a).getTime() === new Date(b).getTime();
  return String(a) === String(b);
}

function matchWhere(row, where) {
  if (!where) return true;
  for (const key of Object.keys(where)) {
    const cond = where[key];
    if (key === 'OR') {
      if (!Array.isArray(cond) || !cond.some(w => matchWhere(row, w))) return false;
      continue;
    }
    if (key === 'AND') {
      if (!Array.isArray(cond) || !cond.every(w => matchWhere(row, w))) return false;
      continue;
    }
    if (key === 'NOT') {
      if (matchWhere(row, cond)) return false;
      continue;
    }
    const val = row[key];
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('in' in cond && !cond.in.some(x => eqValue(x, val))) return false;
      if ('not' in cond && eqValue(cond.not, val)) return false;
      if ('lte' in cond && !(new Date(val).getTime() <= new Date(cond.lte).getTime())) return false;
      if ('gte' in cond && !(new Date(val).getTime() >= new Date(cond.gte).getTime())) return false;
      if ('lt' in cond && !(new Date(val).getTime() < new Date(cond.lt).getTime())) return false;
      if ('gt' in cond && !(new Date(val).getTime() > new Date(cond.gt).getTime())) return false;
    } else if (!eqValue(val, cond)) {
      return false;
    }
  }
  return true;
}

function pickFirst(rows, orderBy) {
  if (!orderBy) return rows[0] || null;
  const key = Object.keys(orderBy)[0];
  const dir = orderBy[key] === 'asc' ? 1 : -1;
  return rows.slice().sort((a, b) => (a[key] > b[key] ? dir : a[key] < b[key] ? -dir : 0))[0] || null;
}

const prisma = {
  approvalFlowDef: {
    findUnique: async ({ where }) => state.flows[where.flowCode] || null,
    findMany: async ({ where }) => Object.values(state.flows).filter(f => matchWhere(f, where)),
    upsert: async ({ where, create, update }) => {
      const old = state.flows[where.flowCode];
      if (old) {
        Object.assign(old, update);
        return old;
      }
      state.flows[create.flowCode] = Object.assign({}, create);
      return state.flows[create.flowCode];
    },
    update: async ({ where, data }) => {
      const row = state.flows[where.flowCode];
      Object.assign(row, data);
      return row;
    }
  },
  approvalFlowVersion: {
    findUnique: async ({ where }) => {
      const w = where.flowCode_version;
      return state.versions.find(v => v.flowCode === w.flowCode && v.version === w.version) || null;
    },
    findFirst: async ({ where, orderBy }) =>
      pickFirst(
        state.versions.filter(v => matchWhere(v, where)),
        orderBy
      ),
    findMany: async ({ where }) => state.versions.filter(v => matchWhere(v, where)),
    create: async ({ data }) => {
      state.versions.push(Object.assign({}, data));
      return data;
    },
    update: async ({ where, data }) => {
      const row =
        state.versions.find(v => v.id === where.id) ||
        state.versions.find(v => v.flowCode === where.flowCode && v.version === where.version);
      Object.assign(row, data);
      return row;
    }
  },
  approvalInstance: {
    findUnique: async ({ where }) => {
      if (where.id) return state.instances.find(i => i.id === where.id) || null;
      if (where.bizType_bizId_flowCode) {
        const w = where.bizType_bizId_flowCode;
        return (
          state.instances.find(i => i.bizType === w.bizType && i.bizId === w.bizId && i.flowCode === w.flowCode) || null
        );
      }
      return null;
    },
    create: async ({ data }) => {
      state.instances.push(Object.assign({}, data));
      return data;
    },
    update: async ({ where, data }) => {
      const row = state.instances.find(i => i.id === where.id);
      Object.assign(row, data);
      return row;
    },
    findMany: async ({ where }) => state.instances.filter(i => matchWhere(i, where))
  },
  approvalTask: {
    findUnique: async ({ where }) => state.tasks.find(t => t.id === where.id) || null,
    findFirst: async ({ where }) => state.tasks.find(t => matchWhere(t, where)) || null,
    create: async ({ data }) => {
      state.tasks.push(Object.assign({}, data));
      return data;
    },
    update: async ({ where, data }) => {
      const row = state.tasks.find(t => t.id === where.id);
      Object.assign(row, data);
      return row;
    },
    updateMany: async ({ where, data }) => {
      const rows = state.tasks.filter(t => matchWhere(t, where));
      rows.forEach(r => Object.assign(r, data));
      return { count: rows.length };
    },
    count: async ({ where }) => state.tasks.filter(t => matchWhere(t, where)).length,
    findMany: async ({ where, orderBy, take }) => {
      let rows = state.tasks.filter(t => matchWhere(t, where));
      if (orderBy) {
        const key = Object.keys(orderBy)[0];
        const dir = orderBy[key] === 'asc' ? 1 : -1;
        rows = rows.slice().sort((a, b) => {
          const av = a[key] instanceof Date ? a[key].getTime() : a[key];
          const bv = b[key] instanceof Date ? b[key].getTime() : b[key];
          return av > bv ? dir : av < bv ? -dir : 0;
        });
      }
      return take ? rows.slice(0, take) : rows;
    }
  },
  approvalRuleLog: {
    create: async ({ data }) => {
      state.logs.push(Object.assign({}, data));
      return data;
    }
  },
  accountsV2: {
    findMany: async ({ where }) => state.accounts.filter(a => matchWhere(a, where)),
    findFirst: async ({ where }) => state.accounts.find(a => matchWhere(a, where)) || null
  },
  messageTemplate: { findUnique: async () => null },
  message: { findUnique: async () => null, create: async ({ data }) => data },
  messageDelivery: { create: async ({ data }) => data },
  $transaction: async fn => fn(prisma)
};

const emitted = [];
const notifyStub = {
  getTemplate: async code => ({
    code,
    enabled: true,
    recipients:
      {
        approval_submitted: 'initiator',
        approval_pending: 'approver',
        approval_approved: 'initiator',
        approval_rejected: 'initiator',
        approval_transferred: 'transferFrom,transferTo'
      }[code] || 'initiator',
    titleTpl: 't',
    bodyTpl: 'b',
    category: 'approval',
    channels: 'inapp'
  }),
  emit: async arg => {
    emitted.push(arg);
    return { ok: true, messageId: `m_${emitted.length}` };
  }
};

// 注入桩（必须在 require 引擎之前）
const prismaId = require.resolve('../src/utils/prisma');
const notifyId = require.resolve('../src/services/notify');
const realtimeId = require.resolve('../src/services/realtime');
const auditId = require.resolve('../src/services/audit-service');
require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: prisma };
require.cache[notifyId] = { id: notifyId, filename: notifyId, loaded: true, exports: notifyStub };
require.cache[realtimeId] = {
  id: realtimeId,
  filename: realtimeId,
  loaded: true,
  exports: { bump() {}, bumpMany() {} }
};
require.cache[auditId] = { id: auditId, filename: auditId, loaded: true, exports: { audit: async () => {} } };

const engine = require('../src/services/approval-engine');

/* ============================== 测试数据 ============================== */

function baseDefinition(extra) {
  return Object.assign(
    {
      schemaVersion: 2,
      flowCode: 'test_created',
      name: '测试审批',
      nodes: [
        { id: 'start', type: 'start', next: 'n1' },
        {
          id: 'n1',
          type: 'approval',
          name: '一级审批',
          approvers: { mode: 'any', rules: [{ type: 'role', value: 'director' }] },
          timeout: { hours: 2, action: 'escalate', escalateTo: { type: 'role', value: 'super_admin' } },
          withdraw: { enabled: true, before: 'first_approved' },
          transfer: { enabled: true, roles: ['director'] },
          next: 'n2'
        },
        {
          id: 'n2',
          type: 'approval',
          name: '二级审批',
          approvers: { mode: 'all', rules: [{ type: 'user', value: 'u_super' }] },
          next: 'end'
        },
        { id: 'end', type: 'end' }
      ]
    },
    extra || {}
  );
}

function installFlow(def) {
  state.flows[def.flowCode] = {
    id: `flow_${def.flowCode}`,
    flowCode: def.flowCode,
    bizType: 'test',
    name: def.name,
    status: 'active',
    activeVersion: 1
  };
  state.versions = state.versions.filter(v => v.flowCode !== def.flowCode);
  state.versions.push({
    id: `ver_${def.flowCode}_1`,
    flowCode: def.flowCode,
    version: 1,
    definitionJson: JSON.stringify(def),
    checksum: 'x',
    schemaVersion: 2,
    status: 'published'
  });
}

function resetData() {
  state.instances = [];
  state.tasks = [];
  state.logs = [];
  emitted.length = 0;
}

function pendingTasks(bizId) {
  const inst = state.instances.find(i => i.bizId === bizId);
  return state.tasks.filter(t => t.instanceId === inst.id && t.decision === 'pending');
}

/* ============================== 用例 ============================== */

test('v2 发起：创建或签任务并推送发起/待办通知', async () => {
  resetData();
  installFlow(baseDefinition());
  const r = await engine.advance({
    bizType: 'test',
    bizId: 'b1',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  assert.equal(r.status, 'running');
  assert.equal(r.currentNode, 'n1');
  const inst = state.instances.find(i => i.bizId === 'b1');
  assert.equal(inst.initiator, 'u_dir1');
  const tasks = pendingTasks('b1');
  assert.equal(tasks.length, 2);
  assert.ok(tasks.every(t => t.assignee && t.dueAt instanceof Date));
  assert.ok(emitted.some(e => e.code === 'approval_submitted' && e.userId === 'u_dir1'));
  assert.equal(emitted.filter(e => e.code === 'approval_pending').length, 2);
});

test('节点条件：不满足时跳过且不建任务，满足时正常建待办', async () => {
  resetData();
  installFlow({
    schemaVersion: 2,
    flowCode: 'cond_created',
    name: '条件审批',
    nodes: [
      { id: 'start', type: 'start', next: 'n1' },
      {
        id: 'n1',
        type: 'approval',
        name: '大额审批',
        approvers: { mode: 'any', rules: [{ type: 'user', value: 'u_super' }] },
        condition: { all: [{ field: 'appointment.ticketCount', op: '>', value: 5 }] },
        next: 'end'
      },
      { id: 'end', type: 'end' }
    ]
  });

  // 3 票：条件不满足 → 跳过 n1 直达 end
  const skip = await engine.advance({
    bizType: 'cond',
    bizId: 'cond_skip',
    event: 'created',
    facts: { creatorId: 'u_dir1', appointment: { ticketCount: 3 } },
    actor: 'u_dir1'
  });
  assert.equal(skip.status, 'approved');
  const instSkip = state.instances.find(i => i.bizId === 'cond_skip');
  assert.equal(state.tasks.filter(t => t.instanceId === instSkip.id).length, 0);

  // 9 票：条件满足 → 创建待办
  const hit = await engine.advance({
    bizType: 'cond',
    bizId: 'cond_hit',
    event: 'created',
    facts: { creatorId: 'u_dir1', appointment: { ticketCount: 9 } },
    actor: 'u_dir1'
  });
  assert.equal(hit.status, 'running');
  const instHit = state.instances.find(i => i.bizId === 'cond_hit');
  const tasks = state.tasks.filter(t => t.instanceId === instHit.id && t.decision === 'pending');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].assignee, 'u_super');
});

test('或签通过：任一审批人通过后其余跳过并推进到下一节点', async () => {
  resetData();
  installFlow(baseDefinition());
  await engine.advance({
    bizType: 'test',
    bizId: 'b2',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  const first = pendingTasks('b2')[0];
  const r = await engine.decideTask({ taskId: first.id, actor: 'u_dir1', decision: 'approve', comment: '同意' });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'running');
  assert.equal(r.currentNode, 'n2');
  const n1Tasks = state.tasks.filter(t => t.instanceId === first.instanceId && t.nodeKey === 'n1');
  assert.equal(n1Tasks.filter(t => t.decision === 'pending').length, 0);
  assert.equal(n1Tasks.filter(t => t.decision === 'skipped').length, 1);
  const n2Tasks = state.tasks.filter(t => t.instanceId === first.instanceId && t.nodeKey === 'n2');
  assert.equal(n2Tasks.length, 1);
  assert.equal(n2Tasks[0].assignee, 'u_super');
});

test('会签/最终通过：全部节点通过后实例 approved，重复处理幂等', async () => {
  resetData();
  installFlow(baseDefinition());
  await engine.advance({
    bizType: 'test',
    bizId: 'b3',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  const first = pendingTasks('b3')[0];
  await engine.decideTask({ taskId: first.id, actor: 'u_dir1', decision: 'approve' });
  const second = pendingTasks('b3')[0];
  const done = await engine.decideTask({ taskId: second.id, actor: 'u_super', decision: 'approve' });
  assert.equal(done.status, 'approved');
  const dup = await engine.decideTask({ taskId: second.id, actor: 'u_super', decision: 'approve' });
  assert.equal(dup.duplicate, true);
  assert.ok(emitted.some(e => e.code === 'approval_approved' && e.userId === 'u_dir1'));
});

test('驳回：实例 rejected，未处理任务全部 skipped，并通知发起人', async () => {
  resetData();
  installFlow(baseDefinition());
  await engine.advance({
    bizType: 'test',
    bizId: 'b4',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  const first = pendingTasks('b4')[0];
  const r = await engine.decideTask({ taskId: first.id, actor: 'u_dir1', decision: 'reject', comment: '金额不符' });
  assert.equal(r.status, 'rejected');
  const inst = state.instances.find(i => i.bizId === 'b4');
  assert.equal(inst.status, 'rejected');
  assert.equal(state.tasks.filter(t => t.instanceId === inst.id && t.decision === 'pending').length, 0);
  assert.ok(emitted.some(e => e.code === 'approval_rejected' && e.userId === 'u_dir1'));
});

test('撤回：发起人在首次通过前撤回成功；重复撤回被拒绝', async () => {
  resetData();
  installFlow(baseDefinition());
  await engine.advance({
    bizType: 'test',
    bizId: 'b5',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  const inst = state.instances.find(i => i.bizId === 'b5');
  const r = await engine.withdrawInstance({ instanceId: inst.id, actor: 'u_dir1', comment: '不需要了' });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'withdrawn');
  assert.equal(state.tasks.filter(t => t.instanceId === inst.id && t.decision === 'pending').length, 0);
  const again = await engine.withdrawInstance({ instanceId: inst.id, actor: 'u_dir1' });
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'instance_not_running');
});

test('撤回：非发起人被拒绝', async () => {
  resetData();
  installFlow(baseDefinition());
  await engine.advance({
    bizType: 'test',
    bizId: 'b5b',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  const inst = state.instances.find(i => i.bizId === 'b5b');
  const r = await engine.withdrawInstance({ instanceId: inst.id, actor: 'u_dir2' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_initiator');
});

test('转交：授权角色可转交给有效账号，任务归属变更并通知双方', async () => {
  resetData();
  installFlow(baseDefinition());
  await engine.advance({
    bizType: 'test',
    bizId: 'b6',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  const task = pendingTasks('b6').find(t => t.assignee === 'u_dir2');
  const r = await engine.transferTask({ taskId: task.id, toUserId: 'u_dir1', actor: 'u_dir2', comment: '请代审' });
  assert.equal(r.ok, true);
  assert.equal(r.assignee, 'u_dir1');
  const updated = state.tasks.find(t => t.id === task.id);
  assert.equal(updated.transferFrom, 'u_dir2');
  assert.ok(emitted.some(e => e.code === 'approval_transferred'));
  assert.ok(emitted.some(e => e.code === 'approval_pending' && e.userId === 'u_dir1'));
});

test('转交：目标账号不存在时拒绝', async () => {
  resetData();
  installFlow(baseDefinition());
  await engine.advance({
    bizType: 'test',
    bizId: 'b6b',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  const task = pendingTasks('b6b')[0];
  const r = await engine.transferTask({ taskId: task.id, toUserId: 'no_such_user', actor: 'u_dir1' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'target_not_found');
});

test('超时升级：到期任务标记 skipped 并生成升级任务', async () => {
  resetData();
  installFlow(baseDefinition());
  await engine.advance({
    bizType: 'test',
    bizId: 'b7',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  const tasks = pendingTasks('b7');
  tasks.forEach(t => {
    t.dueAt = new Date(Date.now() - 60 * 1000);
  });
  const summary = await engine.scanTimeouts({ now: new Date() });
  assert.equal(summary.escalated, 2);
  // 同一节点同一升级人只保留一条待办，避免重复升级任务
  const escalated = state.tasks.filter(t => t.instanceId === tasks[0].instanceId && t.assignee === 'u_super');
  assert.equal(escalated.length, 1);
  assert.equal(state.tasks.filter(t => tasks.some(x => x.id === t.id) && t.decision === 'skipped').length, 2);
});

test('通知去重键：同一实例/节点/事件/用户稳定且唯一', async () => {
  resetData();
  installFlow(baseDefinition());
  await engine.advance({
    bizType: 'test',
    bizId: 'b8',
    event: 'created',
    facts: { creatorId: 'u_dir1' },
    actor: 'u_dir1'
  });
  const keys = emitted.map(e => e.dedupeKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.every(k => /^approval:/.test(k)));
});
