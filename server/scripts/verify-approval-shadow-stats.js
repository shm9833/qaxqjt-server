'use strict';

/**
 * scripts/verify-approval-shadow-stats.js —— 影子对比统计口径验证（规则 v2）
 *
 * 规则 v2：
 *   small-regular-personal      个人 + 票数≤2 + 预算<3000 + 现金≤0
 *   small-regular-organization  单位 + 票数≤5 + 预算<10000 + 现金≤0
 *   defaultAction = manual，guard: maxCashAmount=0 / makerChecker
 *
 * 覆盖：
 *  A. 空态
 *  B. 个人收紧后的边界（预算 3000 不再自动通过）与命中
 *  C. 单位低风险子规则命中
 *  D. 三类保护项：金额阈值 / 同人复核 / 规则异常
 *  E. 一致与两类分歧（FP 高危 / FN 保守）、未决
 *  F. 命中规则分布（两条规则并存）
 *  G. 分歧明细分页 + 驳回原因透出
 *  H. 只读：调用前后预约状态不变
 *
 * 使用独立临时库 prisma/test-shadow-stats.db。
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const SERVER_DIR = path.join(__dirname, '..');
const DB_FILE = path.join(SERVER_DIR, 'prisma', 'test-shadow-stats.db');
process.env.DATABASE_URL = 'file:./test-shadow-stats.db';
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
const approvalEngine = require('../src/services/approval-engine');
const approvalCtrl = require('../src/controllers/approval');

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

const ts = BigInt(Date.now());
const DEFINITION = {
  mode: 'shadow',
  rules: [
    {
      id: 'small-regular-personal',
      priority: 20,
      when: {
        all: [
          { field: 'appointment.ticketCount', op: '<=', value: 2 },
          { field: 'appointment.estimatedBudget', op: '<', value: 3000 },
          { field: 'appointment.customerType', op: '=', value: 'personal' },
          { field: 'appointment.cashAmount', op: '<=', value: 0 }
        ]
      }
    },
    {
      id: 'small-regular-organization',
      priority: 10,
      when: {
        all: [
          { field: 'appointment.ticketCount', op: '<=', value: 5 },
          { field: 'appointment.estimatedBudget', op: '<', value: 10000 },
          { field: 'appointment.customerType', op: '=', value: 'organization' },
          { field: 'appointment.cashAmount', op: '<=', value: 0 }
        ]
      }
    }
  ],
  defaultAction: 'manual',
  guard: { maxCashAmount: 0, makerChecker: true }
};

async function callStats(query) {
  const ctx = { query: query || {}, state: {}, status: 0, body: null };
  await approvalCtrl.shadowStats(ctx);
  return ctx.body && ctx.body.data;
}

(async () => {
  try {
    console.log('[A] 空态');
    const empty = await callStats({ flowCode: 'no_such_flow' });
    check('空态样本数 0', empty.summary.samples === 0, empty.summary);
    check('空态一致率为 null', empty.summary.agreeRate === null, empty.summary.agreeRate);
    check('空态规则分布为空', Array.isArray(empty.rules) && empty.rules.length === 0);
    check('空态分歧为空且 total=0', empty.disputes.length === 0 && empty.meta.total === 0);

    await prisma.customersV1.create({
      data: { id: 'cus_sp', customerType: 'personal', customerName: '影子个人', phone: '13900000031', ts }
    });
    await prisma.customersV1.create({
      data: { id: 'cus_so', customerType: 'organization', customerName: '影子单位', organization: '测试单位', phone: '13900000032', ts }
    });
    await prisma.approvalFlowDef.create({
      data: {
        id: 'afd_appointment_created',
        flowCode: 'appointment_created',
        bizType: 'appointment',
        name: '预约创建（影子 v2）',
        status: 'active',
        activeVersion: 2,
        updatedBy: 'tester',
        ts
      }
    });
    await prisma.approvalFlowVersion.create({
      data: {
        id: 'afv_appointment_created_2',
        flowCode: 'appointment_created',
        version: 2,
        definitionJson: JSON.stringify(DEFINITION),
        checksum: 'shadow-checksum-v2',
        publishedBy: 'tester',
        ts
      }
    });

    async function seedAppt(id, no, status, cust, reason) {
      await prisma.appointment.create({
        data: {
          id,
          appointmentNo: no,
          status,
          customerId: cust === 'organization' ? 'cus_so' : 'cus_sp',
          customerName: cust === 'organization' ? '影子单位' : '影子个人',
          customerType: cust,
          phone: '13900000031',
          preferredStartDate: new Date(),
          ticketCount: 1,
          rejectReason: reason || null,
          ts
        }
      });
    }

    // p1 个人低风险（2 票 / 2000）→ 会通过，人工通过 → 一致
    await seedAppt('apt_t1', 'SHD2-1', 'confirmed', 'personal');
    // p2 个人预算边界（2 票 / 3000，不满足 <3000）→ 转人工，人工通过 → 保守 FN
    await seedAppt('apt_t2', 'SHD2-2', 'confirmed', 'personal');
    // p3 个人票数 3 → 转人工，人工驳回 → 一致
    await seedAppt('apt_t3', 'SHD2-3', 'rejected', 'personal', '档期冲突');
    // p4 个人 2 票 / 2600 → 会通过，人工驳回 → 高危 FP
    await seedAppt('apt_t4', 'SHD2-4', 'rejected', 'personal', '预算不符');
    // p5 单位低风险（3 票 / 5000）→ 会通过，人工通过 → 一致
    await seedAppt('apt_t5', 'SHD2-5', 'confirmed', 'organization');
    // p6 单位超限（8 票 / 12000）→ 转人工，人工驳回 → 一致
    await seedAppt('apt_t6', 'SHD2-6', 'rejected', 'organization', '单位客户人数过多');
    // p7 单位低风险但未决
    await seedAppt('apt_t7', 'SHD2-7', 'pending', 'organization');
    // p8 现金阈值保护，人工通过 → 保守 FN
    await seedAppt('apt_t8', 'SHD2-8', 'confirmed', 'personal');
    // p9 现金阈值保护，人工驳回 → 一致
    await seedAppt('apt_t9', 'SHD2-9', 'rejected', 'personal', '现金金额超限');
    // p10 同人复核保护，未决
    await seedAppt('apt_t10', 'SHD2-10', 'pending', 'personal');

    function facts(over) {
      return Object.assign(
        {
          'appointment.cashAmount': 0,
          cashAmount: 0,
          creatorId: 'acc_creator',
          'appointment.creatorId': 'acc_creator',
          'appointment.customerType': 'personal'
        },
        over
      );
    }
    async function advance(bizId, f, actor) {
      return approvalEngine.advance({
        bizType: 'appointment',
        bizId,
        event: 'created',
        facts: f,
        actor: actor || 'acc_ops'
      });
    }

    const r1 = await advance('apt_t1', facts({
      'appointment.ticketCount': 2,
      'appointment.estimatedBudget': 2000
    }));
    check('[B] 个人 2 票/2000 → 命中 small-regular-personal',
      r1.shadow === true && r1.shadowAction === 'approve' && r1.ruleId === 'small-regular-personal', r1);

    const r2 = await advance('apt_t2', facts({
      'appointment.ticketCount': 2,
      'appointment.estimatedBudget': 3000
    }));
    check('[B] 个人预算 3000 边界 → 转人工（收紧生效）', r2.shadowAction === 'manual' && !r2.ruleId, r2);

    await advance('apt_t3', facts({
      'appointment.ticketCount': 3,
      'appointment.estimatedBudget': 4800
    }));
    await advance('apt_t4', facts({
      'appointment.ticketCount': 2,
      'appointment.estimatedBudget': 2600
    }));

    const r5 = await advance('apt_t5', facts({
      'appointment.ticketCount': 3,
      'appointment.estimatedBudget': 5000,
      'appointment.customerType': 'organization'
    }));
    check('[C] 单位 3 票/5000 → 命中 small-regular-organization',
      r5.shadowAction === 'approve' && r5.ruleId === 'small-regular-organization', r5);

    await advance('apt_t6', facts({
      'appointment.ticketCount': 8,
      'appointment.estimatedBudget': 12000,
      'appointment.customerType': 'organization'
    }));
    await advance('apt_t7', facts({
      'appointment.ticketCount': 3,
      'appointment.estimatedBudget': 5000,
      'appointment.customerType': 'organization'
    }));
    await advance('apt_t8', facts({
      'appointment.ticketCount': 2,
      'appointment.estimatedBudget': 3000,
      'appointment.cashAmount': 500,
      cashAmount: 500
    }));
    await advance('apt_t9', facts({
      'appointment.ticketCount': 2,
      'appointment.estimatedBudget': 3000,
      'appointment.cashAmount': 800,
      cashAmount: 800
    }));
    await advance('apt_t10', facts({
      'appointment.ticketCount': 2,
      'appointment.estimatedBudget': 3000,
      'creatorId': 'acc_same',
      'appointment.creatorId': 'acc_same'
    }), 'acc_same');

    const statusBefore = await prisma.appointment.findMany({ select: { id: true, status: true }, orderBy: { id: 'asc' } });

    console.log('[D/E/F/G] 汇总与明细');
    const stats = await callStats({ flowCode: 'appointment_created', page: 1, pageSize: 20 });
    const s = stats.summary;

    check('样本 = 10', s.samples === 10, s.samples);
    check('会通过 = 4', s.wouldApprove === 4, s.wouldApprove);
    check('会转人工 = 6', s.wouldManual === 6, s.wouldManual);
    check('已决 8 / 未决 2', s.decided === 8 && s.undecided === 2, { decided: s.decided, undecided: s.undecided });
    check('一致 5 / 分歧 3', s.agree === 5 && s.disagree === 3, { agree: s.agree, disagree: s.disagree });
    check('一致率 62.5%', s.agreeRate === 62.5, s.agreeRate);
    check('高危 FP = 1', s.highRisk === 1, s.highRisk);
    check('保守 FN = 2', s.conservative === 2, s.conservative);
    check('金额阈值 2 / 同人复核 1 / 规则异常 0',
      s.guard.cashAmount === 2 && s.guard.makerChecker === 1 && s.guard.ruleError === 0, s.guard);

    const ruleMap = {};
    stats.rules.forEach(r => { ruleMap[r.ruleId] = r.hits; });
    check('规则分布：个人 2 / 单位 2',
      ruleMap['small-regular-personal'] === 2 && ruleMap['small-regular-organization'] === 2, stats.rules);

    const fp = stats.disputes.find(x => x.disputeType === 'FP');
    check('FP 为 t4 且带驳回原因「预算不符」',
      !!fp && fp.bizId === 'apt_t4' && fp.rejectReason === '预算不符', fp);
    check('FN 含 t2（预算边界）与 t8（现金保护）',
      ['apt_t2', 'apt_t8'].every(id => stats.disputes.some(x => x.bizId === id && x.disputeType === 'FN')),
      stats.disputes.map(x => x.bizId + ':' + x.disputeType));

    const page2 = await callStats({ flowCode: 'appointment_created', page: 2, pageSize: 2 });
    check('分歧分页：total=3 / pageCount=2 / 第 2 页 1 条',
      page2.meta.total === 3 && page2.meta.pageCount === 2 && page2.disputes.length === 1, page2.meta);

    console.log('[H] 只读与筛选');
    const statusAfter = await prisma.appointment.findMany({ select: { id: true, status: true }, orderBy: { id: 'asc' } });
    check('统计前后预约状态不变', JSON.stringify(statusBefore) === JSON.stringify(statusAfter));
    const future = await callStats({ flowCode: 'appointment_created', from: '2099-01-01T00:00:00' });
    check('未来时间起点 → 样本 0', future.summary.samples === 0, future.summary.samples);

    console.log('\n结果：PASS ' + pass + ' / FAIL ' + fail);
    process.exitCode = fail ? 1 : 0;
  } catch (e) {
    console.error('FATAL', e && e.stack ? e.stack : e);
    process.exitCode = 1;
  } finally {
    try {
      await prisma.$disconnect();
    } catch (_) {}
    [DB_FILE, `${DB_FILE}-journal`, `${DB_FILE}-wal`, `${DB_FILE}-shm`].forEach(f => {
      try {
        fs.unlinkSync(f);
      } catch (_) {}
    });
  }
})();
