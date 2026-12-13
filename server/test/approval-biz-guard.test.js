'use strict';

/**
 * 回归守卫：业务对象已终止时的审批收尾
 *
 * 真实故障：预约已被取消（或被删除），审批中心仍挂着待办；点「通过」时
 * 业务回写器 _checkFlow('cancelled','confirmed') 抛错 → 整个事务回滚 →
 * 用户看到「非法状态流转：cancelled → confirmed」，待办永久滞留。
 *
 * 锁死两件事：
 *   1) 回写器遇到非 pending 的业务状态必须返回 bizSkipped，而不是抛错；
 *   2) 引擎收到 bizSkipped 必须把实例收尾为 cancelled、待办置 skipped；
 *   3) closeInstancesForBiz 能在取消/删除预约时主动收尾（含幂等与已终态跳过）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SRC = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* 引擎模块级依赖桩：closeInstancesForBiz 只用传入的 tx，不碰真实 prisma */
const prismaId = require.resolve('../src/utils/prisma');
const notifyId = require.resolve('../src/services/notify');
const realtimeId = require.resolve('../src/services/realtime');
const auditId = require.resolve('../src/services/audit-service');
require.cache[prismaId] = {
  id: prismaId,
  filename: prismaId,
  loaded: true,
  exports: { $transaction: async fn => fn({}) }
};
require.cache[notifyId] = {
  id: notifyId,
  filename: notifyId,
  loaded: true,
  exports: { emit: async () => ({ ok: true }) }
};
require.cache[realtimeId] = {
  id: realtimeId,
  filename: realtimeId,
  loaded: true,
  exports: { bump() {}, bumpMany() {} }
};
require.cache[auditId] = { id: auditId, filename: auditId, loaded: true, exports: { audit: async () => {} } };

const engine = require('../src/services/approval-engine');

function makeTx(seed) {
  const state = {
    instances: seed.instances.map(r => Object.assign({}, r)),
    tasks: seed.tasks.map(r => Object.assign({}, r)),
    updates: []
  };
  return {
    state,
    client: {
      approvalInstance: {
        findMany: async ({ where }) =>
          state.instances.filter(
            i => i.bizType === where.bizType && i.bizId === where.bizId && (where.status.in || []).includes(i.status)
          ),
        update: async ({ where, data }) => {
          const row = state.instances.find(i => i.id === where.id);
          Object.assign(row, data, { id: where.id });
          state.updates.push(['instance', where.id, data.status]);
          return row;
        }
      },
      approvalTask: {
        updateMany: async ({ where, data }) => {
          let n = 0;
          for (const t of state.tasks) {
            if (t.instanceId === where.instanceId && t.decision === where.decision) {
              Object.assign(t, data);
              n++;
            }
          }
          state.updates.push(['task', where.instanceId, n]);
          return { count: n };
        }
      }
    }
  };
}

test('closeInstancesForBiz：关闭 running 实例并把待办置 skipped', async () => {
  const { state, client } = makeTx({
    instances: [
      { id: 'i1', bizType: 'appointment', bizId: 'a1', status: 'running' },
      { id: 'i2', bizType: 'appointment', bizId: 'a1', status: 'shadow' }
    ],
    tasks: [
      { id: 't1', instanceId: 'i1', decision: 'pending' },
      { id: 't2', instanceId: 'i1', decision: 'approve' }
    ]
  });
  const r = await engine.closeInstancesForBiz({
    tx: client,
    bizType: 'appointment',
    bizId: 'a1',
    reason: '用户已取消预约'
  });
  assert.equal(r.closed, 1);
  assert.equal(r.skipped, 1);
  assert.equal(state.instances.find(i => i.id === 'i1').status, 'cancelled');
  assert.equal(state.instances.find(i => i.id === 'i1').currentNode, 'cancelled');
  assert.ok(state.instances.find(i => i.id === 'i1').finishedAt, '必须写入 finishedAt');
  assert.equal(state.tasks.find(t => t.id === 't1').decision, 'skipped');
  assert.equal(state.tasks.find(t => t.id === 't1').comment, '用户已取消预约');
  assert.equal(state.tasks.find(t => t.id === 't2').decision, 'approve', '已处理待办不得被改动');
  assert.equal(state.instances.find(i => i.id === 'i2').status, 'shadow', '影子实例不在收尾范围');
});

test('closeInstancesForBiz：无 running 实例时零副作用（可重复调用）', async () => {
  const { state, client } = makeTx({
    instances: [{ id: 'i1', bizType: 'appointment', bizId: 'a1', status: 'approved' }],
    tasks: [{ id: 't1', instanceId: 'i1', decision: 'approve' }]
  });
  const r = await engine.closeInstancesForBiz({ tx: client, bizType: 'appointment', bizId: 'a1' });
  assert.equal(r.closed, 0);
  assert.equal(state.updates.length, 0);
  assert.equal(state.instances[0].status, 'approved');
  // 缺参数直接返回，不抛错
  assert.deepEqual(await engine.closeInstancesForBiz({ bizType: '', bizId: '' }), { closed: 0, skipped: 0 });
});

test('预约回写器：非 pending 状态返回 bizSkipped，绝不再抛非法状态流转', () => {
  const src = SRC('src/controllers/appointments.js');
  const start = src.indexOf('const _applyApprovalApprove');
  assert.ok(start > 0, '必须存在审批业务回写器');
  const body = src.slice(start, src.indexOf('approvalEngine.registerApplier', start));
  assert.match(body, /bizSkipped: true/, '非 pending 必须返回 bizSkipped');
  assert.doesNotMatch(
    body,
    /throw new BusinessError\('NOT_FOUND', '预约不存在'\)/,
    '预约缺失不能抛错（会回滚整个审批事务）'
  );
  // _checkFlow 只允许在确认过 pending 之后调用
  const checkIdx = body.indexOf('_checkFlow(fresh.status');
  const guardIdx = body.indexOf("fresh.status !== 'pending'");
  assert.ok(guardIdx > 0 && checkIdx > guardIdx, '_checkFlow 必须在 pending 判定之后');
});

test('审批引擎：收到 bizSkipped 收尾实例为 cancelled，且不发“已通过”通知', () => {
  const src = SRC('src/services/approval-engine.js');
  assert.match(src, /let bizSkipped = null/, 'decideTask 必须识别 bizSkipped');
  assert.match(src, /status: 'cancelled', currentNode: 'cancelled'/, '实例必须收尾为 cancelled');
  assert.match(src, /APPROVAL_BIZ_CLOSED/, '必须留审计痕迹');
  // bizSkipped 分支必须在 decideTask 的“已通过”通知之前返回
  const skipIdx = src.indexOf('if (result.bizSkipped)');
  const approvedIdx = src.indexOf("_notifyV2('approval_approved'", skipIdx);
  assert.ok(skipIdx > 0 && approvedIdx > skipIdx, 'bizSkipped 分支必须在已通过通知之前');
});

test('预约取消/删除必须联动关闭审批实例', () => {
  const src = SRC('src/controllers/appointments.js');
  const count = (src.match(/closeInstancesForBiz/g) || []).length;
  assert.ok(count >= 3, '管理端取消/驳回、用户自助取消、删除预约三处都要联动，实际 ' + count);
  assert.match(src, /预约已\$?\{?/, '取消原因需可读');
});
