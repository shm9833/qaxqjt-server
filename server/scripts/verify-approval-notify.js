'use strict';

/**
 * scripts/verify-approval-notify.js —— 审批引擎 + 消息中心口径验证
 *
 * 覆盖：
 *  1. 规则命中 → 自动通过（pending→confirmed、写 instance/task/rule_log、审计 system:approval）
 *  2. 未命中 → 转人工（预约状态不变、实例 running）
 *  3. 有支付/流水金额 → 强制人工（guard.maxCashAmount）
 *  4. 制单人与审批人同人 → 强制人工（maker/checker）
 *  5. 重复事件幂等（实例 1 条、状态只变一次、审计 1 条）
 *  6. 非法规则语法 → 不抛错且降级 manual
 *  7. 消息去重键只落 1 条
 *  8. 未读计数与已读幂等
 *  9. delivery 重试退避到 dead（1/5/30 分钟，3 次）
 *
 * 使用独立临时库 prisma/test-approval.db，不触碰 dev.db / 生产库。
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const SERVER_DIR = path.join(__dirname, '..');
const DB_FILE = path.join(SERVER_DIR, 'prisma', 'test-approval.db');
process.env.DATABASE_URL = 'file:./test-approval.db';
process.env.NODE_ENV = 'test';

[DB_FILE, `${DB_FILE}-journal`, `${DB_FILE}-wal`, `${DB_FILE}-shm`].forEach(f => {
  try {
    fs.unlinkSync(f);
  } catch (_) {}
});

const prismaCli = path.join(SERVER_DIR, 'node_modules', 'prisma', 'build', 'index.js');
execFileSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate', '--accept-data-loss'], {
  cwd: SERVER_DIR,
  env: process.env,
  stdio: 'ignore'
});

const prisma = require('../src/utils/prisma');
// 引入 appointments 控制器：注册审批引擎的业务回写器（复用其状态机）
require('../src/controllers/appointments');
const approvalEngine = require('../src/services/approval-engine');
const notify = require('../src/services/notify');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log('  PASS ' + name);
  } else {
    fail += 1;
    console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''));
  }
}

const now = new Date();
const ts = BigInt(Date.now());

async function seedFlow({ flowCode, bizType, definition }) {
  await prisma.approvalFlowDef.create({
    data: {
      id: `afd_${flowCode}`,
      flowCode,
      bizType,
      name: flowCode,
      status: 'active',
      activeVersion: 1,
      updatedBy: 'tester',
      ts
    }
  });
  await prisma.approvalFlowVersion.create({
    data: {
      id: `afv_${flowCode}`,
      flowCode,
      version: 1,
      definitionJson: JSON.stringify(definition),
      checksum: 'test-checksum',
      publishedBy: 'tester',
      ts
    }
  });
}

async function seedAppointment(id, no, extra = {}) {
  await prisma.appointment.create({
    data: {
      id,
      appointmentNo: no,
      customerId: 'cus_t',
      customerName: '审批测试客户',
      phone: '13900000009',
      preferredStartDate: now,
      ticketCount: 1,
      status: 'pending',
      ts,
      ...extra
    }
  });
}

function factsOf(over = {}) {
  return Object.assign(
    {
      'appointment.ticketCount': 2,
      'appointment.estimatedBudget': 5000,
      'appointment.cashAmount': 0,
      'appointment.creatorId': 'acc_creator',
      cashAmount: 0,
      creatorId: 'acc_creator'
    },
    over
  );
}

(async () => {
  try {
    await prisma.customersV1.create({
      data: { id: 'cus_t', customerName: '审批测试客户', phone: '13900000009', ts }
    });

    // 主流程：票数 ≤5 或 预算 <1万 → 自动通过；否则人工
    await seedFlow({
      flowCode: 'appointment_created',
      bizType: 'appointment',
      definition: {
        mode: 'enforce',
        rules: [
          { id: 'r-ticket', when: { field: 'appointment.ticketCount', op: '<=', value: 5 } },
          { id: 'r-budget', when: { all: [{ field: 'appointment.estimatedBudget', op: '<', value: 10000 }] } }
        ],
        defaultAction: 'manual',
        guard: { maxCashAmount: 0, makerChecker: true }
      }
    });

    console.log('[1] 规则命中自动通过');
    await seedAppointment('apt_auto', 'APTT-AUTO', { ticketCount: 2 });
    const r1 = await approvalEngine.advance({
      bizType: 'appointment',
      bizId: 'apt_auto',
      event: 'created',
      facts: factsOf(),
      actor: 'system:approval'
    });
    check('返回 auto=true / action=approve', r1.auto === true && r1.action === 'approve', r1);
    const appt1 = await prisma.appointment.findUnique({ where: { id: 'apt_auto' } });
    check('预约 pending → confirmed', appt1 && appt1.status === 'confirmed', appt1 && appt1.status);
    const inst1 = await prisma.approvalInstance.findUnique({ where: { id: r1.instanceId } });
    check('实例状态 approved', inst1 && inst1.status === 'approved', inst1 && inst1.status);
    check('实例写入 snapshot / facts', Boolean(inst1.snapshotJson) && Boolean(inst1.factsJson));
    const tasks1 = await prisma.approvalTask.findMany({ where: { instanceId: r1.instanceId } });
    check('任务 1 条且为自动通过', tasks1.length === 1 && tasks1[0].decision === 'approve' && tasks1[0].autoFlag === true);
    const logs1 = await prisma.approvalRuleLog.findMany({ where: { instanceId: r1.instanceId } });
    check('规则日志命中 r-ticket', logs1.some(l => l.ruleId === 'r-ticket' && l.matched === true), logs1.length);
    const auditRows = await prisma.auditLog.findMany({ where: { action: 'APPROVAL_AUTO_APPROVE' } });
    check(
      '审计留痕 actor=system:approval',
      auditRows.some(a => a.username === 'system:approval' && a.targetId === 'apt_auto'),
      auditRows.map(a => a.username)
    );
    const apptAudits1 = await prisma.appointmentAudit.findMany({ where: { appointmentId: 'apt_auto' } });
    check(
      '预约时间线记录 system:approval',
      apptAudits1.length === 1 && apptAudits1[0].operatorName === 'system:approval' && apptAudits1[0].toStatus === 'confirmed'
    );

    console.log('[2] 未命中转人工');
    await seedAppointment('apt_manual', 'APTT-MANUAL', { ticketCount: 50 });
    const r2 = await approvalEngine.advance({
      bizType: 'appointment',
      bizId: 'apt_manual',
      event: 'created',
      facts: factsOf({
        'appointment.ticketCount': 50,
        'appointment.estimatedBudget': 99999
      }),
      actor: 'system:approval'
    });
    const appt2 = await prisma.appointment.findUnique({ where: { id: 'apt_manual' } });
    const inst2 = await prisma.approvalInstance.findUnique({ where: { id: r2.instanceId } });
    check('返回 auto=false / action=manual', r2.auto === false && r2.action === 'manual', r2);
    check('预约状态仍为 pending', appt2.status === 'pending', appt2.status);
    check('实例状态 running', inst2.status === 'running', inst2.status);

    console.log('[3] 有支付流水强制人工');
    await seedAppointment('apt_cash', 'APTT-CASH', { ticketCount: 1 });
    const r3 = await approvalEngine.advance({
      bizType: 'appointment',
      bizId: 'apt_cash',
      event: 'created',
      facts: factsOf({ cashAmount: 100, 'appointment.cashAmount': 100 }),
      actor: 'system:approval'
    });
    const appt3 = await prisma.appointment.findUnique({ where: { id: 'apt_cash' } });
    check('现金 > 上限 → 人工', r3.auto === false && r3.action === 'manual' && /超过自动审批上限/.test(r3.error || ''), r3);
    check('预约未被自动确认', appt3.status === 'pending', appt3.status);

    console.log('[4] 制单人与审批人同人强制人工');
    await seedAppointment('apt_same', 'APTT-SAME', { ticketCount: 1 });
    const r4 = await approvalEngine.advance({
      bizType: 'appointment',
      bizId: 'apt_same',
      event: 'created',
      facts: factsOf({ creatorId: 'acc_same', 'appointment.creatorId': 'acc_same' }),
      actor: 'acc_same'
    });
    const appt4 = await prisma.appointment.findUnique({ where: { id: 'apt_same' } });
    check('maker/checker 同人 → 人工', r4.auto === false && /未分离/.test(r4.error || ''), r4);
    check('预约未被自动确认', appt4.status === 'pending', appt4.status);

    console.log('[5] 重复事件幂等');
    const r5 = await approvalEngine.advance({
      bizType: 'appointment',
      bizId: 'apt_auto',
      event: 'created',
      facts: factsOf(),
      actor: 'system:approval'
    });
    const instCount = await prisma.approvalInstance.count({ where: { bizId: 'apt_auto' } });
    const timeLineCount = await prisma.appointmentAudit.count({ where: { appointmentId: 'apt_auto' } });
    const auditCount = await prisma.auditLog.count({ where: { action: 'APPROVAL_AUTO_APPROVE', targetId: 'apt_auto' } });
    const appt5 = await prisma.appointment.findUnique({ where: { id: 'apt_auto' } });
    check('重复事件返回 duplicate', r5.duplicate === true, r5);
    check('实例仅 1 条', instCount === 1, instCount);
    check('状态变更时间线仅 1 条（只变一次）', timeLineCount === 1, timeLineCount);
    check('自动通过审计仅 1 条', auditCount === 1, auditCount);
    check('预约仍为 confirmed', appt5.status === 'confirmed', appt5.status);

    console.log('[6] 非法规则语法降级 manual');
    await seedFlow({
      flowCode: 'appointment_bad_created',
      bizType: 'appointment_bad',
      definition: {
        rules: [{ id: 'r-bad', when: { field: 'appointment.ticketCount', op: '~=', value: 1 } }],
        defaultAction: 'manual'
      }
    });
    let r6;
    try {
      r6 = await approvalEngine.advance({
        bizType: 'appointment_bad',
        bizId: 'apt_bad',
        event: 'created',
        facts: factsOf(),
        actor: 'system:approval'
      });
      check('非法语法不抛错', true);
    } catch (err) {
      check('非法语法不抛错', false, err.message);
    }
    check('非法语法降级 manual', r6 && r6.auto === false && r6.action === 'manual', r6);
    const inst6 = r6 && r6.instanceId ? await prisma.approvalInstance.findUnique({ where: { id: r6.instanceId } }) : null;
    check('非法配置落 error 实例', inst6 && inst6.status === 'error', inst6 && inst6.status);
    const task6 = inst6
      ? await prisma.approvalTask.findFirst({ where: { instanceId: inst6.id }, orderBy: { ts: 'desc' } })
      : null;
    check('error 任务记录原因', task6 && /校验失败|操作符/.test(task6.errorMsg || ''), task6 && task6.errorMsg);

    console.log('[7] 消息去重键只落 1 条');
    await prisma.messageTemplate.create({
      data: {
        id: 'mt_confirmed',
        code: 'appointment_confirmed',
        category: 'appointment',
        titleTpl: '预约 {{appointmentNo}} 已确认',
        bodyTpl: '演出日期 {{date}}，共 {{count}} 人',
        channels: 'inapp,wx',
        pagePath: 'pages/booking/detail',
        enabled: true,
        ts
      }
    });
    // P3：wx 投递需要订阅模板配置 + 用户 openid + 一次性授权配额，否则会降级 skipped
    await prisma.setting.upsert({
      where: { key: 'WX_SUBSCRIBE_TMPL_ORDER' },
      create: { id: 'sett_wx_subscribe_tmpl_order', key: 'WX_SUBSCRIBE_TMPL_ORDER', value: 'TMPL_ORDER_TEST', ts: ts },
      update: { value: 'TMPL_ORDER_TEST', ts: ts }
    });
    require('../src/services/runtime-config').reload();
    await prisma.ticketWxUserV1.create({
      data: { id: 'cus_t', openid: 'openid_cus_t', phone: '13900000001', ts: ts }
    });
    await prisma.ticketSubscribeLogV1.create({
      data: {
        id: 'tsl_p3_auth_1',
        openid: 'openid_cus_t',
        scene: 'order',
        templateId: 'TMPL_ORDER_TEST',
        action: 'authorize',
        status: 'accept',
        ts: ts
      }
    });
    const emitInput = {
      code: 'appointment_confirmed',
      userType: 'customer',
      userId: 'cus_t',
      vars: { appointmentNo: 'APTT-AUTO', date: '2026-12-01', count: 2 },
      biz: { type: 'appointment', id: 'apt_auto' },
      dedupeKey: 'appointment_confirmed:apt_auto',
      category: 'appointment'
    };
    const e1 = await notify.emit(emitInput);
    const e2 = await notify.emit(emitInput);
    const msgCount = await prisma.message.count({ where: { dedupeKey: 'appointment_confirmed:apt_auto' } });
    const dlvCount = await prisma.messageDelivery.count();
    check('首次发送成功', e1.ok === true && !e1.skipped, e1);
    check('重复发送命中去重跳过', e2.skipped === true && e2.reason === 'duplicate', e2);
    check('消息仅 1 条', msgCount === 1, msgCount);
    check('wx 渠道投递仅 1 条 pending', dlvCount === 1, dlvCount);

    console.log('[8] 未读计数与已读幂等');
    const unread0 = await notify.unreadCount('customer', 'cus_t');
    check('未读计数 = 1', unread0 === 1, unread0);
    const message = await prisma.message.findFirst({ where: { dedupeKey: 'appointment_confirmed:apt_auto' } });
    const read1 = await notify.markRead({ userType: 'customer', userId: 'cus_t', id: message.id });
    const read2 = await notify.markRead({ userType: 'customer', userId: 'cus_t', id: message.id });
    const unread1 = await notify.unreadCount('customer', 'cus_t');
    check('首次已读 update=1', read1.ok === true && read1.updated === 1, read1);
    check('重复已读幂等 update=0', read2.ok === true && read2.updated === 0, read2);
    check('已读后未读 = 0', unread1 === 0, unread1);
    const all1 = await notify.markAllRead({ userType: 'customer', userId: 'cus_t' });
    const all2 = await notify.markAllRead({ userType: 'customer', userId: 'cus_t' });
    check('全部已读幂等', all1.updated === 0 && all2.updated === 0, [all1.updated, all2.updated]);

    console.log('[9] delivery 重试退避到 dead');
    notify.setWxSender(async () => {
      throw new Error('mock wx send failed');
    });
    const t0 = new Date(Date.now() + 1000);
    const rt1 = await notify.retryOnce({ now: t0 });
    let dlv = await prisma.messageDelivery.findFirst();
    check('第 1 次失败 attempts=1 / pending', rt1.failed === 1 && dlv.attempts === 1 && dlv.status === 'pending', {
      rt1,
      attempts: dlv.attempts,
      status: dlv.status
    });
    check('第 1 次退避约 1 分钟', dlv.nextRetryAt && dlv.nextRetryAt.getTime() - t0.getTime() === 60000, dlv.nextRetryAt);
    const t1 = new Date(t0.getTime() + 2 * 60 * 1000);
    const rt2 = await notify.retryOnce({ now: t1 });
    dlv = await prisma.messageDelivery.findFirst();
    check('第 2 次失败 attempts=2 / pending', rt2.failed === 1 && dlv.attempts === 2 && dlv.status === 'pending', {
      rt2,
      attempts: dlv.attempts
    });
    check('第 2 次退避约 5 分钟', dlv.nextRetryAt && dlv.nextRetryAt.getTime() - t1.getTime() === 5 * 60000, dlv.nextRetryAt);
    const t2 = new Date(t1.getTime() + 10 * 60 * 1000);
    const rt3 = await notify.retryOnce({ now: t2 });
    dlv = await prisma.messageDelivery.findFirst();
    check('第 3 次失败置 dead', rt3.dead === 1 && dlv.status === 'dead' && dlv.attempts === 3, {
      rt3,
      status: dlv.status,
      attempts: dlv.attempts
    });
    check('dead 记录保留最后错误', /mock wx send failed/.test(dlv.lastError || ''), dlv.lastError);
  } catch (e) {
    fail += 1;
    console.log('  ERROR ' + e.stack);
  } finally {
    console.log('\n结果：PASS ' + pass + ' / FAIL ' + fail);
    await prisma.$disconnect();
    [DB_FILE, `${DB_FILE}-journal`, `${DB_FILE}-wal`, `${DB_FILE}-shm`].forEach(f => {
      try {
        fs.unlinkSync(f);
      } catch (_) {}
    });
    process.exit(fail === 0 ? 0 : 1);
  }
})();
