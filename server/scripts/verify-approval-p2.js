'use strict';

/**
 * scripts/verify-approval-p2.js —— P2 审批自动化（规则引擎 + advance 编排）验证
 *
 * 覆盖：
 *  A. 纯函数 evaluate / validateDefinition
 *     1) 正常命中          2) 多规则优先级（priority 降序，同优先级按定义顺序）
 *     3) 字段缺失降级      4) 语法错误降级      5) 字段白名单（配置期拒绝）
 *     6) 金额阈值强制人工  7) 同人复核强制人工  8) 重复 ruleId / 非法 priority
 *     9) 缺省 mode = shadow（auto=false，wouldApprove=true）
 *  B. advance 编排（独立临时库 prisma/test-approval-p2.db）
 *    10) shadow：只落影子实例/任务/日志/审计，预约状态不变、无时间线、无消息
 *    11) shadow 重复事件：duplicate 回放，不重复落库
 *    12) enforce：命中自动通过（pending→confirmed + 时间线 + 审计）
 *    13) 并发事件：只创建一个实例、只执行一次回写
 *    14) 运行期配置非法：落 error 实例 + 任务 errorMsg，不抛错
 *    15) 业务回写器异常：落 error 实例 + 任务 errorMsg，不抛错
 *
 * 使用独立临时库，不触碰 dev.db / 生产库。
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const SERVER_DIR = path.join(__dirname, '..');
const DB_FILE = path.join(SERVER_DIR, 'prisma', 'test-approval-p2.db');
process.env.DATABASE_URL = 'file:./test-approval-p2.db';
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
const engine = require('../src/services/approval-engine');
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

const ts = () => BigInt(Date.now());

function baseFacts(over) {
  return Object.assign(
    {
      'appointment.ticketCount': 2,
      'appointment.estimatedBudget': 5000,
      'appointment.customerType': 'personal',
      'appointment.depositAmount': 0,
      'appointment.cashAmount': 0,
      'appointment.creatorId': 'acc_creator',
      cashAmount: 0,
      creatorId: 'acc_creator'
    },
    over || {}
  );
}

async function seedFlow({ flowCode, bizType, version, definition }) {
  await prisma.approvalFlowDef.upsert({
    where: { flowCode },
    create: {
      id: `afd_${flowCode}`,
      flowCode,
      bizType,
      name: flowCode,
      status: 'active',
      activeVersion: version,
      updatedBy: 'p2-tester',
      ts: ts()
    },
    update: { activeVersion: version, status: 'active', bizType, updatedBy: 'p2-tester', ts: ts() }
  });
  await prisma.approvalFlowVersion.upsert({
    where: { flowCode_version: { flowCode, version } },
    create: {
      id: `afv_${flowCode}_${version}`,
      flowCode,
      version,
      definitionJson: JSON.stringify(definition),
      checksum: `p2-${version}`,
      publishedBy: 'p2-tester',
      ts: ts()
    },
    update: { definitionJson: JSON.stringify(definition), checksum: `p2-${version}`, ts: ts() }
  });
}

async function seedAppointment(id, no, extra) {
  await prisma.appointment.create({
    data: {
      id,
      appointmentNo: no,
      customerId: 'cus_p2',
      customerName: 'P2审批测试客户',
      phone: '13900000008',
      preferredStartDate: new Date(),
      ticketCount: 2,
      status: 'pending',
      ts: ts(),
      ...(extra || {})
    }
  });
}

const SHADOW_DEF = {
  mode: 'shadow',
  rules: [{ id: 'r-ticket', priority: 10, when: { field: 'appointment.ticketCount', op: '<=', value: 5 } }],
  defaultAction: 'manual',
  guard: { maxCashAmount: 0, makerChecker: true }
};

const ENFORCE_DEF = Object.assign({}, SHADOW_DEF, { mode: 'enforce' });

(async () => {
  try {
    await prisma.customersV1.create({
      data: { id: 'cus_p2', customerName: 'P2审批测试客户', phone: '13900000008', ts: ts() }
    });

    /* ==================== A. 纯函数 ==================== */
    console.log('[A1] 正常命中（enforce）');
    const e1 = engine.evaluate(ENFORCE_DEF, baseFacts());
    check('action=approve / auto=true', e1.action === 'approve' && e1.auto === true, e1);
    check('命中规则 r-ticket', e1.ruleId === 'r-ticket', e1.ruleId);
    check('mode=enforce', e1.mode === 'enforce', e1.mode);
    check('命中轨迹含 1 条', e1.logs.length === 1 && e1.logs[0].matched === true, e1.logs.length);

    console.log('[A2] 多规则优先级');
    const prioDef = {
      mode: 'enforce',
      rules: [
        { id: 'r-low', priority: 5, when: { field: 'appointment.ticketCount', op: '<=', value: 99 } },
        { id: 'r-high', priority: 50, when: { field: 'appointment.ticketCount', op: '<=', value: 99 } },
        { id: 'r-mid', priority: 20, when: { field: 'appointment.ticketCount', op: '<=', value: 99 } }
      ],
      defaultAction: 'manual'
    };
    const e2 = engine.evaluate(prioDef, baseFacts());
    check('高优先级先判定并命中 r-high', e2.ruleId === 'r-high', e2.ruleId);
    check('未影响低优先级日志（只记到命中为止）', e2.logs.map(l => l.ruleId).join(',') === 'r-high', e2.logs.map(l => l.ruleId));
    const sameDef = {
      mode: 'enforce',
      rules: [
        { id: 'r-a', when: { field: 'appointment.ticketCount', op: '<=', value: 99 } },
        { id: 'r-b', when: { field: 'appointment.ticketCount', op: '<=', value: 99 } }
      ],
      defaultAction: 'manual'
    };
    const e2b = engine.evaluate(sameDef, baseFacts());
    check('同优先级按定义顺序命中 r-a', e2b.ruleId === 'r-a', e2b.ruleId);

    console.log('[A3] 字段缺失');
    const missingDef = {
      mode: 'enforce',
      rules: [{ id: 'r-dep', when: { field: 'appointment.depositAmount', op: '>', value: 0 } }],
      defaultAction: 'manual'
    };
    const factsMissing = baseFacts();
    delete factsMissing['appointment.depositAmount'];
    const e3 = engine.evaluate(missingDef, factsMissing);
    check('字段缺失 → manual 且不自动通过', e3.action === 'manual' && e3.auto === false, e3);
    check('错误说明指向字段', /depositAmount/.test(e3.error || ''), e3.error);

    console.log('[A4] 语法错误');
    const badSyntax = {
      mode: 'enforce',
      rules: [{ id: 'r-bad', when: { field: 'appointment.ticketCount', op: '~=', value: 1 } }],
      defaultAction: 'manual'
    };
    const v4 = engine.validateDefinition(badSyntax, { bizType: 'appointment' });
    check('校验识别非法操作符', v4.ok === false && v4.errors.some(x => x.code === 'invalid_op'), v4.errors);
    const e4 = engine.evaluate(badSyntax, baseFacts(), { bizType: 'appointment' });
    check('求值降级 manual 并带错误', e4.action === 'manual' && /校验失败/.test(e4.error || ''), e4.error);

    console.log('[A5] 字段白名单');
    const evilDef = {
      mode: 'enforce',
      rules: [{ id: 'r-evil', when: { field: 'appointment.__proto__', op: 'exists' } }],
      defaultAction: 'manual'
    };
    const v5 = engine.validateDefinition(evilDef, { bizType: 'appointment' });
    check('白名单外字段被拒绝', v5.ok === false && v5.errors.some(x => x.code === 'unknown_field'), v5.errors);
    const v5b = engine.validateDefinition(ENFORCE_DEF, { bizType: 'appointment' });
    check('合法定义通过校验', v5b.ok === true, v5b.errors);

    console.log('[A6] 金额阈值强制人工');
    const e6 = engine.evaluate(ENFORCE_DEF, baseFacts({ cashAmount: 100, 'appointment.cashAmount': 100 }));
    check('现金超上限 → manual', e6.action === 'manual' && e6.auto === false, e6);
    check('错误说明含金额阈值', /超过自动审批上限/.test(e6.error || ''), e6.error);
    check('保护项先于规则（无规则日志）', e6.logs.length === 0, e6.logs.length);

    console.log('[A7] 同人复核强制人工');
    const e7 = engine.evaluate(
      ENFORCE_DEF,
      baseFacts({ creatorId: 'acc_same', 'appointment.creatorId': 'acc_same', actor: 'acc_same' })
    );
    check('制单人=审批人 → manual', e7.action === 'manual' && /未分离/.test(e7.error || ''), e7);

    console.log('[A8] 结构校验（重复 id / priority 类型 / 数量）');
    const dupId = {
      mode: 'enforce',
      rules: [
        { id: 'r-x', when: { field: 'appointment.ticketCount', op: '<=', value: 1 } },
        { id: 'r-x', when: { field: 'appointment.ticketCount', op: '<=', value: 2 } }
      ],
      defaultAction: 'manual'
    };
    check('重复 ruleId 被拒绝', engine.validateDefinition(dupId, { bizType: 'appointment' }).errors.some(x => x.code === 'duplicate_id'));
    const badPrio = {
      mode: 'enforce',
      rules: [{ id: 'r-p', priority: 'high', when: { field: 'appointment.ticketCount', op: '<=', value: 1 } }],
      defaultAction: 'manual'
    };
    check('priority 非数字被拒绝', engine.validateDefinition(badPrio, { bizType: 'appointment' }).errors.some(x => x.code === 'invalid_priority'));
    const tooMany = { mode: 'enforce', rules: new Array(11).fill(0).map((_, i) => ({ id: 'r' + i, when: { field: 'appointment.ticketCount', op: 'exists' } })) };
    check('规则数量 > 10 被拒绝', engine.validateDefinition(tooMany, { bizType: 'appointment' }).errors.some(x => x.code === 'too_many_rules'));

    console.log('[A9] 缺省 mode = shadow');
    const e9 = engine.evaluate({ rules: ENFORCE_DEF.rules, defaultAction: 'manual' }, baseFacts());
    check('默认 shadow / auto=false', e9.mode === 'shadow' && e9.auto === false, { mode: e9.mode, auto: e9.auto });
    check('影子判定给出 wouldApprove=true', e9.wouldApprove === true && e9.action === 'approve', { would: e9.wouldApprove, action: e9.action });

    /* ==================== B. advance 编排 ==================== */
    console.log('[B1] shadow 模式：只记录不改状态');
    await seedFlow({ flowCode: 'appointment_created', bizType: 'appointment', version: 1, definition: SHADOW_DEF });
    await seedAppointment('apt_shadow', 'P2-SHADOW');
    const b1 = await engine.advance({
      bizType: 'appointment',
      bizId: 'apt_shadow',
      event: 'created',
      facts: baseFacts(),
      actor: 'system:approval'
    });
    check('返回 shadow=true / auto=false', b1.shadow === true && b1.auto === false, b1);
    check('shadowAction=approve', b1.shadowAction === 'approve', b1.shadowAction);
    check('返回默认幂等键', b1.idempotencyKey === 'appointment:apt_shadow:created', b1.idempotencyKey);
    const apptShadow = await prisma.appointment.findUnique({ where: { id: 'apt_shadow' } });
    check('预约状态保持 pending', apptShadow.status === 'pending', apptShadow.status);
    const instShadow = await prisma.approvalInstance.findUnique({ where: { id: b1.instanceId } });
    check('实例状态 shadow', instShadow.status === 'shadow' && instShadow.currentNode === 'shadow', instShadow.status);
    const taskShadow = await prisma.approvalTask.findFirst({ where: { instanceId: b1.instanceId } });
    check('任务 mode=shadow / decision=approve / autoFlag=false',
      taskShadow.mode === 'shadow' && taskShadow.decision === 'approve' && taskShadow.autoFlag === false, taskShadow);
    const logsShadow = await prisma.approvalRuleLog.findMany({ where: { instanceId: b1.instanceId } });
    check('规则日志 1 条且命中', logsShadow.length === 1 && logsShadow[0].matched === true, logsShadow.length);
    const auditsShadow = await prisma.appointmentAudit.findMany({ where: { appointmentId: 'apt_shadow' } });
    check('未写预约状态时间线', auditsShadow.length === 0, auditsShadow.length);
    const shadowAudit = await prisma.auditLog.findMany({ where: { action: 'APPROVAL_SHADOW_DECISION', targetId: 'apt_shadow' } });
    check('写影子判定审计', shadowAudit.length === 1 && shadowAudit[0].username === 'system:approval', shadowAudit.length);
    const msgsShadow = await prisma.message.count({ where: { bizId: 'apt_shadow' } });
    check('影子模式不发业务消息', msgsShadow === 0, msgsShadow);

    console.log('[B2] shadow 重复事件幂等');
    const b2 = await engine.advance({
      bizType: 'appointment',
      bizId: 'apt_shadow',
      event: 'created',
      facts: baseFacts(),
      actor: 'system:approval'
    });
    const instCountShadow = await prisma.approvalInstance.count({ where: { bizId: 'apt_shadow' } });
    check('重复事件 duplicate=true / shadow 回放', b2.duplicate === true && b2.shadow === true, b2);
    check('实例仍 1 条', instCountShadow === 1, instCountShadow);
    const apptShadow2 = await prisma.appointment.findUnique({ where: { id: 'apt_shadow' } });
    check('预约状态仍 pending', apptShadow2.status === 'pending', apptShadow2.status);

    console.log('[B3] enforce 模式：命中自动通过');
    await seedFlow({ flowCode: 'appointment_created', bizType: 'appointment', version: 2, definition: ENFORCE_DEF });
    await seedAppointment('apt_enforce', 'P2-ENFORCE');
    const b3 = await engine.advance({
      bizType: 'appointment',
      bizId: 'apt_enforce',
      event: 'created',
      facts: baseFacts(),
      actor: 'system:approval'
    });
    check('返回 auto=true / action=approve', b3.auto === true && b3.action === 'approve', b3);
    const apptEnforce = await prisma.appointment.findUnique({ where: { id: 'apt_enforce' } });
    check('预约 pending → confirmed', apptEnforce.status === 'confirmed', apptEnforce.status);
    const instEnforce = await prisma.approvalInstance.findUnique({ where: { id: b3.instanceId } });
    check('实例 approved', instEnforce.status === 'approved', instEnforce.status);
    const timeline = await prisma.appointmentAudit.findMany({ where: { appointmentId: 'apt_enforce' } });
    check('预约时间线 1 条（system:approval）',
      timeline.length === 1 && timeline[0].operatorName === 'system:approval' && timeline[0].toStatus === 'confirmed',
      timeline.length);
    const autoAudit = await prisma.auditLog.findMany({ where: { action: 'APPROVAL_AUTO_APPROVE', targetId: 'apt_enforce' } });
    check('自动通过审计 1 条', autoAudit.length === 1, autoAudit.length);

    console.log('[B4] 并发事件只执行一次');
    await seedAppointment('apt_conc', 'P2-CONC');
    const [c1, c2] = await Promise.all([
      engine.advance({ bizType: 'appointment', bizId: 'apt_conc', event: 'created', facts: baseFacts(), actor: 'system:approval' }),
      engine.advance({ bizType: 'appointment', bizId: 'apt_conc', event: 'created', facts: baseFacts(), actor: 'system:approval' })
    ]);
    const instConc = await prisma.approvalInstance.count({ where: { bizId: 'apt_conc' } });
    const apptConc = await prisma.appointment.findUnique({ where: { id: 'apt_conc' } });
    const timelineConc = await prisma.appointmentAudit.count({ where: { appointmentId: 'apt_conc' } });
    check('实例仅 1 条', instConc === 1, instConc);
    check('预约只确认一次', apptConc.status === 'confirmed' && timelineConc === 1, { status: apptConc.status, timelineConc });
    check('仅一方真实执行（auto=true 恰 1 个）', [c1, c2].filter(r => r.auto === true).length === 1, [c1, c2]);

    console.log('[B5] 运行期配置非法 → error 实例');
    await seedFlow({
      flowCode: 'appointment_bad2_created',
      bizType: 'appointment_bad2',
      version: 1,
      definition: {
        mode: 'enforce',
        rules: [{ id: 'r-unknown', when: { field: 'secret.password', op: '~=', value: 1 } }],
        defaultAction: 'manual'
      }
    });
    let b5;
    let b5Threw = false;
    try {
      b5 = await engine.advance({ bizType: 'appointment_bad2', bizId: 'biz_bad2', event: 'created', facts: baseFacts(), actor: 'system:approval' });
    } catch (err) {
      b5Threw = true;
    }
    check('非法配置不抛错', b5Threw === false);
    check('返回 manual + 校验错误', b5 && b5.action === 'manual' && /校验失败/.test(b5.error || ''), b5);
    const instBad = b5 && b5.instanceId ? await prisma.approvalInstance.findUnique({ where: { id: b5.instanceId } }) : null;
    check('落 error 实例', instBad && instBad.status === 'error', instBad && instBad.status);
    const taskBad = instBad ? await prisma.approvalTask.findFirst({ where: { instanceId: instBad.id }, orderBy: { ts: 'desc' } }) : null;
    check('error 任务含原因', taskBad && /校验失败|白名单/.test(taskBad.errorMsg || ''), taskBad && taskBad.errorMsg);

    console.log('[B6] 业务回写器异常 → error 实例，不抛错');
    engine.registerApplier('demo_biz', async () => {
      throw new Error('mock applier failed');
    });
    await seedFlow({
      flowCode: 'demo_biz_created',
      bizType: 'demo_biz',
      version: 1,
      definition: { mode: 'enforce', rules: [{ id: 'r-ok', when: { field: 'x', op: '=', value: 1 } }], defaultAction: 'manual' }
    });
    let b6;
    let b6Threw = false;
    try {
      b6 = await engine.advance({ bizType: 'demo_biz', bizId: 'biz_err', event: 'created', facts: { x: 1 }, actor: 'system:approval' });
    } catch (err) {
      b6Threw = true;
    }
    check('回写异常不抛错', b6Threw === false);
    check('返回 manual', b6 && b6.action === 'manual' && b6.auto === false, b6);
    const instErr = b6 && b6.instanceId ? await prisma.approvalInstance.findUnique({ where: { id: b6.instanceId } }) : null;
    check('落 error 实例', instErr && instErr.status === 'error', instErr && instErr.status);
    const taskErr = instErr ? await prisma.approvalTask.findFirst({ where: { instanceId: instErr.id }, orderBy: { ts: 'desc' } }) : null;
    check('任务记录回写异常原因', taskErr && /mock applier failed/.test(taskErr.errorMsg || ''), taskErr && taskErr.errorMsg);
    const errMsg = await prisma.message.count({ where: { type: 'approval_error' } });
    check('运营站内异常提醒已落库', errMsg >= 1, errMsg);
    const errAudit = await prisma.auditLog.findMany({ where: { action: 'APPROVAL_ERROR', targetId: 'biz_err' } });
    check('异常审计留痕 1 条', errAudit.length === 1, errAudit.length);

    /* ==================== C. 后台保存 / 发布校验 ==================== */
    console.log('[C1] 流程配置保存与发布校验');
    const approval = require('../src/controllers/approval');
    function apiCtx(body, params) {
      return {
        params: params || {},
        request: { body: body || {} },
        state: { user: { sub: 'acc_p2_admin', username: 'p2_admin', realName: 'P2验证' } },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'p2-verify' },
        get() { return ''; }
      };
    }
    let saveErr = null;
    try {
      await approval.saveFlow(
        apiCtx({
          name: '非法字段流程',
          bizType: 'appointment',
          definition: {
            mode: 'enforce',
            rules: [{ id: 'r-hack', when: { field: 'hack.field', op: 'exists' } }],
            defaultAction: 'manual'
          }
        }, { flowCode: 'appointment_api' })
      );
    } catch (e) {
      saveErr = e;
    }
    check('白名单外字段保存被拒绝', saveErr && /校验未通过|白名单/.test(saveErr.message || ''), saveErr && saveErr.message);

    const okCtx = apiCtx({ name: '预约确认', bizType: 'appointment', definition: SHADOW_DEF }, { flowCode: 'appointment_api' });
    await approval.saveFlow(okCtx);
    check('合法定义保存成功（v1）', okCtx.body && okCtx.body.data && okCtx.body.data.version === 1,
      okCtx.body && okCtx.body.data);

    // 直接注入非法历史版本，发布时应被拦截
    await prisma.approvalFlowVersion.create({
      data: {
        id: 'afv_appointment_api_2',
        flowCode: 'appointment_api',
        version: 2,
        definitionJson: JSON.stringify({
          mode: 'enforce',
          rules: [{ id: 'r-bad', when: { field: 'appointment.ticketCount', op: '~=', value: 1 } }],
          defaultAction: 'manual'
        }),
        checksum: 'bad',
        ts: ts()
      }
    });
    let pubErr = null;
    try {
      await approval.publishFlow(apiCtx({}, { flowCode: 'appointment_api' }));
    } catch (e) {
      pubErr = e;
    }
    check('非法版本禁止发布', pubErr && /禁止发布|校验未通过/.test(pubErr.message || ''), pubErr && pubErr.message);

    const pubCtx = apiCtx({ version: 1 }, { flowCode: 'appointment_api' });
    await approval.publishFlow(pubCtx);
    const defRow = await prisma.approvalFlowDef.findUnique({ where: { flowCode: 'appointment_api' } });
    check('合法版本可发布并生效 v1', defRow.activeVersion === 1 &&
      (pubCtx.body.data.activeVersion === 1), { activeVersion: defRow.activeVersion, resp: pubCtx.body.data });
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
