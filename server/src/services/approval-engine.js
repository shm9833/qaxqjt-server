'use strict';

/**
 * src/services/approval-engine.js —— 轻量审批流引擎
 *
 * 设计要点：
 *   1) 规则为纯函数 evaluate(definition, facts)：支持 all / any / not 嵌套与
 *      操作符 = != > >= < <= in notIn exists；字段白名单 = facts 中已提供的扁平路径；
 *      任何异常（语法非法、字段缺失、超限）一律降级为 manual，绝不抛给业务主流程
 *   2) advance() 负责落库：按 (bizType,bizId,flowCode) 唯一键幂等建实例，
 *      写 snapshot / facts / rule_log / task；自动通过时在同一事务内调用业务回写器
 *      （回写器由业务模块注册，复用其既有状态机，引擎内不复制任何业务状态机）
 *   3) 保护：guard.maxCashAmount（默认 0，有支付/流水即人工）、maker/checker 不得同人、
 *      规则数量 ≤10、嵌套深度 ≤5
 *   4) 异常：实例置 error + 写任务 errorMsg + 发 approval_error 站内消息，不外抛
 */
const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const logger = require('../utils/logger');
const realtime = require('./realtime');
const { audit } = require('./audit-service');
const approvalConfig = require('./approval-config');

const MAX_RULE_COUNT = 10;
const MAX_DEPTH = 5;
const OPS = ['=', '!=', '>', '>=', '<', '<=', 'in', 'notIn', 'exists'];
// 兼容英文别名（配置样例中常用 lte/gte 等写法）
const OP_ALIASES = { eq: '=', ne: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=', nin: 'notIn' };
const _normOp = op => OP_ALIASES[String(op)] || String(op);
const MODES = ['shadow', 'enforce'];

/**
 * 事实字段白名单（按 bizType）：配置期校验规则引用的字段必须在此表内，
 * 防止规则读到未授权的业务数据；缺省 bizType 时只做语法校验。
 */
const FACT_SCHEMAS = {
  appointment: new Set([
    'appointment.id',
    'appointment.no',
    'appointment.status',
    'appointment.packageType',
    'appointment.performanceCount',
    'appointment.ticketCount',
    'appointment.estimatedBudget',
    'appointment.totalPerformanceFee',
    'appointment.depositAmount',
    'appointment.hasPayment',
    'appointment.cashAmount',
    'appointment.creatorId',
    'appointment.customerType',
    'appointment.source',
    'cashAmount',
    'creatorId',
    'actor'
  ])
};

/** bizType -> 业务回写器 async (tx, ctx) => void */
const appliers = new Map();

/**
 * 注册业务回写器（由业务 controller 调用，复用其内部状态机）
 * @param {string} bizType
 * @param {(tx:any, ctx:object)=>Promise<any>} fn
 */
function registerApplier(bizType, fn) {
  if (typeof fn === 'function') {
    appliers.set(bizType, fn);
  }
}

/** 取事实值：优先扁平键，其次按 . 逐层下钻 */
function _getFact(facts, path) {
  if (!facts || typeof facts !== 'object') {
    return undefined;
  }
  if (Object.prototype.hasOwnProperty.call(facts, path)) {
    return facts[path];
  }
  const parts = String(path).split('.');
  let cur = facts;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return undefined;
    }
    cur = cur[part];
  }
  return cur;
}

/** 字段是否在事实白名单中（自身键或可下钻路径存在） */
function _hasFact(facts, path) {
  if (!facts || typeof facts !== 'object') {
    return false;
  }
  if (Object.prototype.hasOwnProperty.call(facts, path)) {
    return true;
  }
  const parts = String(path).split('.');
  let cur = facts;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return false;
    }
    if (!Object.prototype.hasOwnProperty.call(cur, part)) {
      return false;
    }
    cur = cur[part];
  }
  return true;
}

function _num(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function _looseEqual(a, b) {
  if (a === b) {
    return true;
  }
  const na = _num(a);
  const nb = _num(b);
  if (na !== null && nb !== null) {
    return na === nb;
  }
  return String(a) === String(b);
}

function _inList(left, list) {
  if (!Array.isArray(list)) {
    return false;
  }
  return list.some(item => _looseEqual(item, left));
}

/** 单操作符求值 */
function _applyOp(op, left, right, present) {
  switch (_normOp(op)) {
    case '=':
      return _looseEqual(left, right);
    case '!=':
      return !_looseEqual(left, right);
    case '>':
    case '>=':
    case '<':
    case '<=': {
      const a = _num(left);
      const b = _num(right);
      if (a === null || b === null) {
        return false;
      }
      if (op === '>') {
        return a > b;
      }
      if (op === '>=') {
        return a >= b;
      }
      if (op === '<') {
        return a < b;
      }
      return a <= b;
    }
    case 'in':
      return _inList(left, right);
    case 'notIn':
      return !_inList(left, right);
    case 'exists':
      // 字段存在且非空即视为命中（可选字段的判定方式）
      return present && left !== undefined && left !== null && left !== '';
    default:
      throw new Error(`不支持的操作符：${op}`);
  }
}

/** 递归求值规则节点 */
function _evalNode(node, facts, depth) {
  if (depth > MAX_DEPTH) {
    throw new Error(`规则嵌套深度超过上限 ${MAX_DEPTH}`);
  }
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    throw new Error('规则节点格式非法');
  }
  if (node.all !== undefined) {
    if (!Array.isArray(node.all)) {
      throw new Error('all 必须是数组');
    }
    if (node.all.length > MAX_RULE_COUNT) {
      throw new Error(`all 子规则数量超过上限 ${MAX_RULE_COUNT}`);
    }
    return node.all.every(child => _evalNode(child, facts, depth + 1));
  }
  if (node.any !== undefined) {
    if (!Array.isArray(node.any)) {
      throw new Error('any 必须是数组');
    }
    if (node.any.length > MAX_RULE_COUNT) {
      throw new Error(`any 子规则数量超过上限 ${MAX_RULE_COUNT}`);
    }
    return node.any.some(child => _evalNode(child, facts, depth + 1));
  }
  if (node.not !== undefined) {
    return !_evalNode(node.not, facts, depth + 1);
  }
  if (typeof node.field !== 'string' || !node.field) {
    throw new Error('规则缺少 field');
  }
  const op = _normOp(node.op);
  if (!OPS.includes(op)) {
    throw new Error(`不支持的操作符：${node.op}`);
  }
  const present = _hasFact(facts, node.field);
  if (!present && op !== 'exists') {
    throw new Error(`字段不在事实白名单：${node.field}`);
  }
  const left = _getFact(facts, node.field);
  return _applyOp(op, left, node.value, present);
}

/**
 * 校验单个规则节点：结构、操作符、字段白名单、值的类型、嵌套深度
 * @returns {void} 错误通过 add(path, code, message) 收集
 */
function _validateNode(node, schema, path, depth, add) {
  if (depth > MAX_DEPTH) {
    add(path, 'too_deep', `规则嵌套深度超过上限 ${MAX_DEPTH}`);
    return;
  }
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    add(path, 'invalid_node', '规则节点必须是对象');
    return;
  }
  const groupKey = node.all !== undefined ? 'all' : node.any !== undefined ? 'any' : null;
  if (groupKey) {
    const arr = node[groupKey];
    if (!Array.isArray(arr)) {
      add(`${path}.${groupKey}`, 'invalid_group', `${groupKey} 必须是数组`);
      return;
    }
    if (arr.length > MAX_RULE_COUNT) {
      add(`${path}.${groupKey}`, 'too_many_children', `${groupKey} 子规则数量超过上限 ${MAX_RULE_COUNT}`);
    }
    arr.forEach((child, i) => _validateNode(child, schema, `${path}.${groupKey}[${i}]`, depth + 1, add));
    return;
  }
  if (node.not !== undefined) {
    _validateNode(node.not, schema, `${path}.not`, depth + 1, add);
    return;
  }
  if (typeof node.field !== 'string' || !node.field.trim()) {
    add(`${path}.field`, 'missing_field', '规则缺少 field');
  } else if (schema && !schema.has(node.field)) {
    add(`${path}.field`, 'unknown_field', `字段不在白名单：${node.field}`);
  }
  const op = _normOp(node.op);
  if (!OPS.includes(op)) {
    add(`${path}.op`, 'invalid_op', `不支持的操作符：${node.op}`);
    return;
  }
  if ((op === 'in' || op === 'notIn') && !Array.isArray(node.value)) {
    add(`${path}.value`, 'invalid_value', `${node.op} 的 value 必须是数组`);
  }
  if (['>', '>=', '<', '<='].includes(op) && _num(node.value) === null) {
    add(`${path}.value`, 'invalid_value', `${node.op} 的 value 必须是数字`);
  }
}

/**
 * 流程定义校验（纯函数）：字段白名单、语法、优先级、数量与深度上限
 * @param {object} definition 流程定义
 * @param {{bizType?:string}} [opts]
 * @returns {{ok:boolean, errors:Array<{path:string, code:string, message:string}>}}
 */
function validateDefinition(definition, opts) {
  const errors = [];
  const add = (path, code, message) => errors.push({ path: path || '', code, message });
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    return { ok: false, errors: [{ path: '', code: 'invalid_definition', message: '流程定义必须是对象' }] };
  }
  const bizType = opts && opts.bizType;
  const schema = bizType ? FACT_SCHEMAS[bizType] || null : null;

  const mode = definition.mode === undefined ? 'shadow' : definition.mode;
  if (!MODES.includes(mode)) {
    add('mode', 'invalid_mode', 'mode 只能是 shadow（影子）或 enforce（正式）');
  }

  const rules = definition.rules === undefined ? [] : definition.rules;
  if (!Array.isArray(rules)) {
    add('rules', 'invalid_rules', 'rules 必须是数组');
  } else {
    if (rules.length > MAX_RULE_COUNT) {
      add('rules', 'too_many_rules', `规则数量超过上限 ${MAX_RULE_COUNT}`);
    }
    const ids = new Set();
    rules.forEach((rule, i) => {
      const p = `rules[${i}]`;
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
        add(p, 'invalid_rule', '规则必须是对象');
        return;
      }
      if (typeof rule.id !== 'string' || !rule.id.trim()) {
        add(`${p}.id`, 'missing_id', '规则 id 必填且必须为字符串');
      } else if (ids.has(rule.id)) {
        add(`${p}.id`, 'duplicate_id', `规则 id 重复：${rule.id}`);
      } else {
        ids.add(rule.id);
      }
      if (rule.priority !== undefined && (typeof rule.priority !== 'number' || !Number.isFinite(rule.priority))) {
        add(`${p}.priority`, 'invalid_priority', 'priority 必须是数字（越大越先判定）');
      }
      if (rule.when === undefined) {
        add(`${p}.when`, 'missing_when', '规则缺少 when 条件');
      } else {
        _validateNode(rule.when, schema, `${p}.when`, 0, add);
      }
    });
  }

  if (definition.defaultAction !== undefined && !['approve', 'manual'].includes(definition.defaultAction)) {
    add('defaultAction', 'invalid_default_action', 'defaultAction 只能是 approve / manual');
  }
  if (definition.guard !== undefined) {
    const guard = definition.guard;
    if (!guard || typeof guard !== 'object' || Array.isArray(guard)) {
      add('guard', 'invalid_guard', 'guard 必须是对象');
    } else {
      if (guard.maxCashAmount !== undefined && guard.maxCashAmount !== null && _num(guard.maxCashAmount) === null) {
        add('guard.maxCashAmount', 'invalid_guard', 'guard.maxCashAmount 必须是数字');
      }
      if (guard.makerChecker !== undefined && typeof guard.makerChecker !== 'boolean') {
        add('guard.makerChecker', 'invalid_guard', 'guard.makerChecker 必须是布尔值');
      }
    }
  }
  if (definition.match !== undefined) {
    _validateNode(definition.match, schema, 'match', 0, add);
  }
  return { ok: errors.length === 0, errors };
}

function _evalGuard(definition, facts) {
  const guard = definition && definition.guard;
  if (!guard || typeof guard !== 'object') {
    return null;
  }
  if (guard.maxCashAmount !== undefined && guard.maxCashAmount !== null) {
    const max = _num(guard.maxCashAmount);
    const cash = _num(
      _hasFact(facts, 'cashAmount') ? _getFact(facts, 'cashAmount') : _getFact(facts, 'appointment.cashAmount')
    );
    if (max !== null && cash !== null && cash > max) {
      return `现金/流水金额 ${cash} 超过自动审批上限 ${max}`;
    }
  }
  if (guard.makerChecker !== false) {
    const creator = _hasFact(facts, 'creatorId')
      ? _getFact(facts, 'creatorId')
      : _getFact(facts, 'appointment.creatorId');
    const actor = _getFact(facts, 'actor');
    if (creator && actor && String(creator) === String(actor)) {
      return '制单人与审批人为同一人（maker/checker 未分离）';
    }
  }
  return null;
}

/**
 * 规则求值（纯函数，不访问数据库）
 * - 规则按 priority 降序判定（同优先级按定义顺序），命中第一条即返回
 * - mode=shadow 时只给出影子判定（auto=false，不改任何业务状态）
 * @param {object} definition 流程定义 { mode, rules:[{id,priority,when}], defaultAction, guard, match }
 * @param {object} facts 事实（支持扁平路径，如 'appointment.ticketCount'）
 * @param {{bizType?:string}} [opts]
 * @returns {{action:'approve'|'manual', ruleId:string|null, auto:boolean, mode:'shadow'|'enforce',
 *            wouldApprove:boolean,
 *            logs:Array<{ruleId:string,seq:number,priority:number,matched:boolean,
 *                        conditionJson:string,evalMs:number,error:string|null}>,
 *            error:string|null}}
 */
function evaluate(definition, facts, opts) {
  const started = Date.now();
  const logs = [];
  const mode = definition && definition.mode === 'enforce' ? 'enforce' : 'shadow';
  const manual = (error, ruleId) => ({
    action: 'manual',
    ruleId: ruleId || null,
    auto: false,
    mode,
    wouldApprove: false,
    logs,
    error
  });
  try {
    if (!definition || typeof definition !== 'object') {
      throw new Error('流程定义为空或格式非法');
    }
    const validation = validateDefinition(definition, { bizType: opts && opts.bizType });
    if (!validation.ok) {
      const first = validation.errors[0];
      throw new Error(`流程定义校验失败：${first.path ? first.path + ' ' : ''}${first.message}`);
    }
    // 保护项先于规则：命中即人工
    const guardHit = _evalGuard(definition, facts);
    if (guardHit) {
      return manual(guardHit, null);
    }
    const rules = Array.isArray(definition.rules) ? definition.rules : [];
    // 优先级：数值大者先判定；同优先级保持定义顺序（稳定排序）
    const ordered = rules
      .map((rule, index) => ({ rule, index }))
      .sort((a, b) => {
        const pa = Number(a.rule.priority) || 0;
        const pb = Number(b.rule.priority) || 0;
        return pb - pa || a.index - b.index;
      })
      .map(x => x.rule);
    let seq = 0;
    for (const rule of ordered) {
      const ruleId = rule && rule.id ? String(rule.id) : null;
      const when = rule && rule.when;
      const t0 = Date.now();
      let matched = false;
      let error = null;
      try {
        matched = _evalNode(when, facts || {}, 0);
      } catch (err) {
        error = err.message;
      }
      logs.push({
        ruleId,
        seq: seq++,
        priority: Number(rule && rule.priority) || 0,
        matched,
        conditionJson: JSON.stringify(when === undefined ? null : when),
        evalMs: Date.now() - t0,
        error
      });
      if (error) {
        // 任一规则求值失败（字段缺失/语法非法）→ 整单降级人工，避免带病自动通过
        return manual(error, ruleId);
      }
      if (matched) {
        return {
          action: 'approve',
          ruleId,
          auto: mode === 'enforce',
          mode,
          wouldApprove: true,
          logs,
          error: null
        };
      }
    }
    const defaultAction = definition.defaultAction === 'approve' ? 'approve' : 'manual';
    return {
      action: defaultAction,
      ruleId: null,
      auto: mode === 'enforce' && defaultAction === 'approve',
      mode,
      wouldApprove: defaultAction === 'approve',
      logs,
      error: null
    };
  } catch (err) {
    return manual(`${err.message}（耗时 ${Date.now() - started}ms）`, null);
  }
}

/** 读取流程启用版本的定义 */
async function _loadVersion(def) {
  if (!def || !def.activeVersion || def.activeVersion <= 0) {
    return { version: 0, definition: null };
  }
  const row = await prisma.approvalFlowVersion.findUnique({
    where: { flowCode_version: { flowCode: def.flowCode, version: def.activeVersion } }
  });
  if (!row) {
    return { version: def.activeVersion, definition: null };
  }
  try {
    return { version: row.version, definition: JSON.parse(row.definitionJson) };
  } catch (err) {
    logger.warn({ flowCode: def.flowCode, err: err.message }, '[approval] 流程定义 JSON 解析失败');
    return { version: row.version, definition: null };
  }
}

/**
 * 解析当前业务事件应使用的流程
 * 优先 flowCode = `${bizType}_${event}`；其次同 bizType 的启用流程中 definition.match 命中者
 */
async function _resolveFlow(bizType, event, facts) {
  const exactCode = `${bizType}_${event}`;
  const exact = await prisma.approvalFlowDef.findUnique({ where: { flowCode: exactCode } });
  if (exact && exact.status === 'active') {
    const loaded = await _loadVersion(exact);
    return { def: exact, ...loaded };
  }
  const list = await prisma.approvalFlowDef.findMany({
    where: { bizType, status: 'active' },
    orderBy: { updatedAt: 'desc' }
  });
  for (const def of list) {
    const loaded = await _loadVersion(def);
    if (!loaded.definition || !loaded.definition.match) {
      continue;
    }
    try {
      if (_evalNode(loaded.definition.match, facts || {}, 0)) {
        return { def, ...loaded };
      }
    } catch (_) {
      // 匹配条件非法则跳过该流程
    }
  }
  return null;
}

function _digest(text) {
  return crypto
    .createHash('sha1')
    .update(String(text || ''))
    .digest('hex')
    .slice(0, 32);
}

/** 审批引擎自身的审计上下文（无请求上下文时使用；accountId 置空避免外键悬空） */
function _systemCtx(actor) {
  return {
    state: { user: { sub: null, username: actor || 'system:approval', realName: '审批引擎' } },
    ip: null,
    request: { body: {} },
    get: () => ''
  };
}

/** 自动通过后由引擎统一发版本事件（业务回写器内不动实时通道） */
function _bumpAfterAutoApprove(bizType, bizId) {
  try {
    if (bizType === 'appointment') {
      realtime.bumpMany(['booking', 'schedule'], { action: 'appointment_auto_approve', id: bizId });
    }
  } catch (err) {
    logger.warn({ err: err.message }, '[approval] 实时版本推进失败');
  }
}

/** 失败降级：写 error 实例 + 任务 + 站内消息（不抛错） */
async function _markError({ bizType, bizId, flow, facts, actor, traceId, error, evalResult }) {
  const message = error && error.message ? error.message : String(error || '未知异常');
  let instanceId = null;
  try {
    const where = {
      bizType_bizId_flowCode: {
        bizType,
        bizId,
        flowCode: flow ? flow.flowCode : `${bizType}_error`
      }
    };
    const existing = await prisma.approvalInstance.findUnique({ where });
    let inst;
    if (existing) {
      // 已有实例（已通过/影子/待审）不覆盖为 error，只在 running 时置 error，其余仅追加异常任务留痕
      inst =
        existing.status === 'running'
          ? await prisma.approvalInstance.update({
              where: { id: existing.id },
              data: { status: 'error', currentNode: 'error', finishedAt: new Date(), ts: BigInt(nowMs()) }
            })
          : existing;
    } else {
      inst = await prisma.approvalInstance.create({
        data: {
          id: idByCtx('apprInst', 12, nanoid),
          flowCode: where.bizType_bizId_flowCode.flowCode,
          flowVersion: flow ? flow.version : 0,
          bizType,
          bizId,
          status: 'error',
          currentNode: 'error',
          factsJson: JSON.stringify(facts || {}),
          snapshotJson: flow && flow.definition ? JSON.stringify(flow.definition) : null,
          traceId: traceId || null,
          startedAt: new Date(),
          finishedAt: new Date(),
          ts: BigInt(nowMs())
        }
      });
    }
    instanceId = inst.id;
    await prisma.approvalTask.create({
      data: {
        id: idByCtx('apprTask', 12, nanoid),
        instanceId: inst.id,
        nodeKey: 'error',
        mode: 'auto',
        ruleId: null,
        decision: 'pending',
        actor: actor || 'system:approval',
        autoFlag: false,
        comment: '自动判定异常，已降级人工',
        factsDigest: _digest(JSON.stringify(facts || {})),
        errorMsg: message.slice(0, 500),
        ts: BigInt(nowMs())
      }
    });
    const logs = evalResult && Array.isArray(evalResult.logs) ? evalResult.logs : [];
    for (const log of logs) {
      await prisma.approvalRuleLog.create({
        data: {
          id: idByCtx('apprLog', 12, nanoid),
          instanceId: inst.id,
          nodeKey: 'auto',
          ruleId: log.ruleId,
          matched: !!log.matched,
          conditionJson: log.conditionJson || null,
          factsJson: JSON.stringify(facts || {}).slice(0, 4000),
          evalMs: Number(log.evalMs) || 0,
          errorMsg: log.error || message.slice(0, 500),
          ts: BigInt(nowMs())
        }
      });
    }
  } catch (err) {
    logger.error({ err: err.message }, '[approval] 异常实例落库失败');
  }

  // 站内消息：审批异常提醒运营（模板缺失时 notify 内部会跳过并 warn）
  try {
    const notify = require('./notify');
    await notify.emit({
      code: 'approval_error',
      userType: 'admin',
      userId: 'ops',
      vars: { bizType, bizId, error: message },
      biz: { type: bizType, id: bizId },
      dedupeKey: `approval_error:${bizType}:${bizId}:${new Date().toISOString().slice(0, 10)}`,
      category: 'approval'
    });
  } catch (err) {
    logger.warn({ err: err.message }, '[approval] 异常消息发送失败');
  }
  return instanceId;
}

/** 重复事件的返回：回放既有实例的判定结果，不再执行任何业务动作 */
async function _duplicateResult(inst) {
  let task;
  try {
    task = await prisma.approvalTask.findFirst({
      where: { instanceId: inst.id },
      orderBy: { ts: 'desc' },
      select: { ruleId: true, decision: true, mode: true }
    });
  } catch (_) {
    task = null;
  }
  const shadow = inst.status === 'shadow';
  return {
    instanceId: inst.id,
    action: inst.status === 'approved' ? 'approve' : 'manual',
    auto: false,
    duplicate: true,
    shadow,
    mode: shadow ? 'shadow' : inst.status === 'approved' ? 'enforce' : undefined,
    shadowAction: shadow && task ? (task.decision === 'approve' ? 'approve' : 'manual') : undefined,
    ruleId: task ? task.ruleId : null,
    error: inst.status === 'error' ? 'instance_error' : undefined
  };
}

/**
 * 推进审批：校验定义 → 幂等建实例 → 规则判定 → 自动通过时在同一事务内回写业务
 * - 幂等键：默认 `${bizType}:${bizId}:${event}`，实际去重由实例唯一键
 *   (bizType,bizId,flowCode) 保证；重复事件回放既有结果，不重复执行
 * - shadow 模式：只落影子实例/任务/规则日志与审计，不改业务状态、不发业务消息
 * - 任何异常（配置非法、业务回写失败、并发冲突）都不抛给业务主流程
 * @param {{bizType:string, bizId:string, event:string, facts?:object,
 *          actor?:string, traceId?:string, idempotencyKey?:string}} input
 * @returns {Promise<{instanceId?:string, action?:string, auto:boolean, mode?:string,
 *                    shadow?:boolean, shadowAction?:string, ruleId?:string|null,
 *                    duplicate?:boolean, skipped?:boolean, error?:string,
 *                    idempotencyKey?:string}>}
 */
async function advance({ bizType, bizId, event, facts, actor, traceId, idempotencyKey }) {
  const idemKey = idempotencyKey || `${bizType}:${bizId}:${event}`;
  if (!bizType || !bizId || !event) {
    return { action: 'manual', auto: false, skipped: true, error: 'bizType/bizId/event 必填', idempotencyKey: idemKey };
  }
  const safeFacts = Object.assign({}, facts || {}, { actor: actor || 'system:approval' });
  let flow = null;
  let evalResult = null;
  try {
    flow = await _resolveFlow(bizType, event, safeFacts);
    if (!flow) {
      return { action: 'manual', auto: false, skipped: true, error: 'flow_not_found', idempotencyKey: idemKey };
    }
    if (!flow.definition) {
      return { action: 'manual', auto: false, skipped: true, error: 'flow_not_published', idempotencyKey: idemKey };
    }

    // v2 节点式流程：走人工/会签/条件/超时/撤回/转交运行时
    if (approvalConfig.isNodesFlow(flow.definition)) {
      return await _advanceV2({
        bizType,
        bizId,
        event,
        facts: safeFacts,
        actor,
        traceId,
        idemKey,
        flow
      });
    }

    // 运行期二次校验：配置非法（字段不在白名单 / 语法 / 优先级类型）直接抛错 → 落 error 实例
    const validation = validateDefinition(flow.definition, { bizType });
    if (!validation.ok) {
      const first = validation.errors[0];
      throw new Error(`流程定义校验失败：${first.path ? first.path + ' ' : ''}${first.message}`);
    }

    evalResult = evaluate(flow.definition, safeFacts, { bizType });
    const mode = evalResult.mode;
    const wouldApprove = evalResult.action === 'approve' && !evalResult.error;
    const executed = mode === 'enforce' && wouldApprove;
    const shadowed = mode === 'shadow' && !evalResult.error;

    const result = await prisma.$transaction(async tx => {
      // 幂等：同一 (bizType,bizId,flowCode) 只允许一个实例，重复事件直接返回
      const dup = await tx.approvalInstance.findUnique({
        where: { bizType_bizId_flowCode: { bizType, bizId, flowCode: flow.def.flowCode } }
      });
      if (dup) {
        return { instance: dup, duplicate: true };
      }

      const now = new Date();
      const status = executed ? 'approved' : shadowed ? 'shadow' : 'running';
      const inst = await tx.approvalInstance.create({
        data: {
          id: idByCtx('apprInst', 12, nanoid),
          flowCode: flow.def.flowCode,
          flowVersion: flow.version || 0,
          bizType,
          bizId,
          status,
          currentNode: executed ? 'auto' : shadowed ? 'shadow' : 'manual_review',
          factsJson: JSON.stringify(safeFacts).slice(0, 20000),
          snapshotJson: JSON.stringify(flow.definition).slice(0, 20000),
          traceId: traceId || null,
          startedAt: now,
          finishedAt: executed || shadowed ? now : null,
          ts: BigInt(nowMs())
        }
      });

      for (const log of evalResult.logs) {
        await tx.approvalRuleLog.create({
          data: {
            id: idByCtx('apprLog', 12, nanoid),
            instanceId: inst.id,
            nodeKey: 'auto',
            ruleId: log.ruleId,
            matched: !!log.matched,
            conditionJson: log.conditionJson || null,
            factsJson: JSON.stringify(safeFacts).slice(0, 4000),
            evalMs: Number(log.evalMs) || 0,
            errorMsg: log.error || null,
            ts: BigInt(nowMs())
          }
        });
      }

      if (executed) {
        const applier = appliers.get(bizType);
        if (!applier) {
          throw new Error(`未注册业务回写器：${bizType}`);
        }
        // 自动通过的业务落库与实例落库同事务：任一失败整体回滚，绝不出现半通过
        await applier(tx, {
          instanceId: inst.id,
          bizType,
          bizId,
          decision: 'approve',
          ruleId: evalResult.ruleId,
          actor: actor || 'system:approval',
          facts: safeFacts
        });
      }

      const comment = executed
        ? '规则命中，自动通过'
        : shadowed
          ? wouldApprove
            ? `影子模式：命中规则 ${evalResult.ruleId}，仅记录未执行`
            : '影子模式：未命中自动通过规则，待人工'
          : evalResult.error || '未命中自动通过规则，转人工';

      await tx.approvalTask.create({
        data: {
          id: idByCtx('apprTask', 12, nanoid),
          instanceId: inst.id,
          nodeKey: executed ? 'auto' : shadowed ? 'shadow' : 'manual_review',
          mode: executed ? 'auto' : shadowed ? 'shadow' : 'manual',
          ruleId: evalResult.ruleId,
          decision: executed ? 'approve' : shadowed && wouldApprove ? 'approve' : 'pending',
          actor: actor || 'system:approval',
          autoFlag: executed,
          comment,
          factsDigest: _digest(JSON.stringify(safeFacts)),
          decidedAt: executed ? now : null,
          errorMsg: evalResult.error || null,
          ts: BigInt(nowMs())
        }
      });

      return { instance: inst, duplicate: false };
    });

    if (result.duplicate) {
      return _duplicateResult(result.instance);
    }

    if (executed) {
      await audit({
        ctx: _systemCtx(actor),
        module: 'approval',
        action: 'APPROVAL_AUTO_APPROVE',
        targetType: bizType,
        targetId: bizId,
        detail: { instanceId: result.instance.id, ruleId: evalResult.ruleId, flowCode: flow.def.flowCode }
      });
      _bumpAfterAutoApprove(bizType, bizId);
    } else if (shadowed) {
      // 影子判定也必须留痕，便于人工复盘「本可自动通过」的单量
      await audit({
        ctx: _systemCtx(actor),
        module: 'approval',
        action: 'APPROVAL_SHADOW_DECISION',
        targetType: bizType,
        targetId: bizId,
        detail: {
          instanceId: result.instance.id,
          flowCode: flow.def.flowCode,
          wouldApprove,
          ruleId: evalResult.ruleId
        }
      });
    } else {
      await audit({
        ctx: _systemCtx(actor),
        module: 'approval',
        action: 'APPROVAL_MANUAL_REQUIRED',
        targetType: bizType,
        targetId: bizId,
        detail: {
          instanceId: result.instance.id,
          flowCode: flow.def.flowCode,
          ruleId: evalResult.ruleId,
          error: evalResult.error || null
        }
      });
    }

    return {
      instanceId: result.instance.id,
      action: evalResult.action,
      auto: executed,
      mode,
      shadow: shadowed,
      shadowAction: shadowed ? evalResult.action : undefined,
      ruleId: evalResult.ruleId,
      error: evalResult.error || undefined,
      idempotencyKey: idemKey
    };
  } catch (err) {
    // 并发唯一键冲突 / 事务冲突：并发方可能尚未提交，短暂重试确认实例是否已落库，
    // 一旦存在即视为重复事件，回放既有结果，绝不重复执行业务回写
    if (flow) {
      for (let i = 0; i < 3; i++) {
        const existing = await prisma.approvalInstance
          .findUnique({ where: { bizType_bizId_flowCode: { bizType, bizId, flowCode: flow.def.flowCode } } })
          .catch(() => null);
        if (existing) {
          return _duplicateResult(existing);
        }
        if (i < 2) {
          await new Promise(resolve => setTimeout(resolve, 80));
        }
      }
    }
    logger.warn({ bizType, bizId, err: err.message }, '[approval] 自动判定失败，已降级人工');
    const instanceId = await _markError({
      bizType,
      bizId,
      flow: flow ? { flowCode: flow.def.flowCode, version: flow.version, definition: flow.definition } : null,
      facts: safeFacts,
      actor,
      traceId,
      error: err,
      evalResult
    });
    // 异常同样留痕（独立审计），便于按 APPROVAL_ERROR 检索降级单量
    try {
      await audit({
        ctx: _systemCtx(actor),
        module: 'approval',
        action: 'APPROVAL_ERROR',
        targetType: bizType,
        targetId: bizId,
        detail: {
          instanceId,
          flowCode: flow ? flow.def.flowCode : null,
          error: String(err.message || err).slice(0, 500)
        }
      });
    } catch (_auditErr) {
      logger.warn({ err: _auditErr.message }, '[approval] 异常审计写入失败');
    }
    return { instanceId, action: 'manual', auto: false, error: err.message, idempotencyKey: idemKey };
  }
}

/* ========================================================================== */
/* v2 节点式运行时                                                            */
/* ========================================================================== */

function _nodeMap(def) {
  const map = new Map();
  (def && Array.isArray(def.nodes) ? def.nodes : []).forEach(n => {
    if (n && typeof n.id === 'string') {
      map.set(n.id, n);
    }
  });
  return map;
}

function _parseJsonSafe(text) {
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/** 连线选择：string / {to,when} / [{to,when}]，条件不满足返回 null（视为流程结束） */
function _pickNext(node, facts) {
  if (!node) {
    return null;
  }
  const next = node.next;
  const evalWhen = when => {
    if (when === undefined || when === null) {
      return true;
    }
    return _evalNode(when, facts || {}, 0);
  };
  if (typeof next === 'string') {
    return next || null;
  }
  if (Array.isArray(next)) {
    for (const edge of next) {
      if (!edge) {
        continue;
      }
      const to = typeof edge === 'string' ? edge : edge.to;
      if (!to) {
        continue;
      }
      try {
        if (evalWhen(edge.when)) {
          return to;
        }
      } catch (_) {
        continue;
      }
    }
    return null;
  }
  if (next && typeof next === 'object') {
    if (!next.to) {
      return null;
    }
    return evalWhen(next.when) ? next.to : null;
  }
  return null;
}

/** 按账号 id 或用户名批量解析（排除已删除） */
async function _findAccountsByRefs(db, refs) {
  const list = [...new Set((refs || []).map(x => String(x || '').trim()).filter(Boolean))];
  if (!list.length) {
    return [];
  }
  const rows = await db.accountsV2.findMany({
    where: {
      OR: list.flatMap(ref => [{ id: ref }, { username: ref }]),
      status: { not: 'deleted' }
    },
    select: { id: true, username: true, realName: true, role: true, createdBy: true }
  });
  return rows;
}

async function _findAccountsByRole(db, role) {
  return db.accountsV2.findMany({
    where: { role: String(role), status: { not: 'deleted' } },
    select: { id: true, username: true, realName: true, role: true }
  });
}

/**
 * 审批人解析（运行时）
 * 支持 user / role / initiator / manager；manager=发起账号的创建人，缺失时回退 super_admin
 */
async function _resolveApprovers(db, node, instance, _facts) {
  const rules = node && node.approvers && Array.isArray(node.approvers.rules) ? node.approvers.rules : [];
  const out = [];
  const seen = new Set();
  const push = rows => {
    (rows || []).forEach(r => {
      if (!r || !r.id || seen.has(r.id)) {
        return;
      }
      seen.add(r.id);
      out.push({ id: r.id, name: r.realName || r.username || r.id, role: r.role || '' });
    });
  };

  for (const rule of rules) {
    if (!rule || !rule.type) {
      continue;
    }
    if (rule.type === 'role') {
      push(await _findAccountsByRole(db, rule.value));
    } else if (rule.type === 'user') {
      push(await _findAccountsByRefs(db, [rule.value]));
    } else if (rule.type === 'initiator') {
      push(await _findAccountsByRefs(db, [instance && instance.initiator]));
    } else if (rule.type === 'manager') {
      let manager = [];
      const creatorRows = await _findAccountsByRefs(db, [instance && instance.initiator]);
      const creatorId = creatorRows[0] && creatorRows[0].createdBy;
      if (creatorId) {
        manager = await _findAccountsByRefs(db, [creatorId]);
      }
      if (!manager.length) {
        manager = await _findAccountsByRole(db, 'super_admin');
      }
      push(manager);
    }
  }
  return out;
}

/** 目标账号是否具备转交权限（在允许角色内或超管） */
async function _transferAllowed(node, actor) {
  const account = await _accountOf(actor);
  if (account && account.role === 'super_admin') {
    return true;
  }
  const roles = node && node.transfer && Array.isArray(node.transfer.roles) ? node.transfer.roles : [];
  return !!(account && roles.includes(account.role));
}

async function _accountOf(actor) {
  if (!actor) {
    return null;
  }
  try {
    return await prisma.accountsV2.findFirst({
      where: { OR: [{ id: String(actor) }, { username: String(actor) }] },
      select: { id: true, username: true, realName: true, role: true }
    });
  } catch (_) {
    return null;
  }
}

async function _isSuperAdmin(actor) {
  const account = await _accountOf(actor);
  return !!(account && account.role === 'super_admin');
}

async function _assertAssignee(task, actor) {
  if (!task.assignee) {
    return true;
  }
  if (String(task.assignee) === String(actor)) {
    return true;
  }
  const account = await _accountOf(actor);
  if (account && account.id === task.assignee) {
    return true;
  }
  return !!(account && account.role === 'super_admin');
}

function _instanceFacts(instance) {
  return _parseJsonSafe(instance && instance.factsJson) || {};
}

function _instanceDef(instance) {
  const def = _parseJsonSafe(instance && instance.snapshotJson);
  return approvalConfig.isNodesFlow(def) ? def : null;
}

/** 写入节点条件判定留痕 */
async function _writeConditionLog(tx, instanceId, node, matched, note) {
  try {
    await tx.approvalRuleLog.create({
      data: {
        id: idByCtx('apprLog', 12, nanoid),
        instanceId,
        nodeKey: node.id,
        ruleId: `node:${node.id}:condition`,
        matched: !!matched,
        conditionJson: node.condition ? JSON.stringify(node.condition).slice(0, 4000) : null,
        factsJson: null,
        evalMs: 0,
        errorMsg: note || null,
        ts: BigInt(nowMs())
      }
    });
  } catch (err) {
    logger.warn({ err: err.message, nodeId: node.id }, '[approval] 节点条件日志写入失败');
  }
}

/**
 * 从指定节点推进流程：跳过条件不满足的节点，直到创建审批任务或到达结束节点
 * @returns {Promise<{done:boolean, node?:object, created?:Array}>}
 */
async function _processV2(tx, instance, def, fromNodeId, facts) {
  const map = _nodeMap(def);
  let currentId = fromNodeId;
  let guard = 0;
  const created = [];

  while (currentId) {
    if (++guard > (def.nodes ? def.nodes.length : 0) + 10) {
      throw new Error('流程推进超过最大步数，疑似死循环');
    }
    const node = map.get(currentId);
    if (!node) {
      throw new Error(`流程节点不存在：${currentId}`);
    }
    if (node.type === 'end') {
      return { done: true, created };
    }
    if (node.type === 'start') {
      currentId = _pickNext(node, facts);
      continue;
    }

    if (node.condition) {
      let matched;
      try {
        matched = _evalNode(node.condition, facts || {}, 0);
      } catch (err) {
        throw new Error(`节点 ${node.id} 条件求值失败：${err.message}`, { cause: err });
      }
      await _writeConditionLog(tx, instance.id, node, matched, null);
      if (!matched) {
        currentId = _pickNext(node, facts);
        continue;
      }
    } else {
      await _writeConditionLog(tx, instance.id, node, true, null);
    }

    const approvers = await _resolveApprovers(tx, node, instance, facts);
    if (!approvers.length) {
      throw new Error(`节点 ${node.id}（${node.name || ''}）未解析到审批人`);
    }

    const hours = node.timeout && Number(node.timeout.hours);
    const dueAt = hours ? new Date(Date.now() + hours * 3600 * 1000) : null;
    for (const approver of approvers) {
      const task = await tx.approvalTask.create({
        data: {
          id: idByCtx('apprTask', 12, nanoid),
          instanceId: instance.id,
          nodeKey: node.id,
          mode: 'manual',
          ruleId: null,
          decision: 'pending',
          actor: null,
          autoFlag: false,
          assignee: approver.id,
          assigneeName: approver.name,
          dueAt,
          timeoutAction: node.timeout ? node.timeout.action : null,
          comment: null,
          ts: BigInt(nowMs())
        }
      });
      created.push({ task, node, approver });
    }
    return { done: false, node, created };
  }
  return { done: true, created };
}

/** 场景消息接收对象解析 */
async function _resolveRecipientTokens(tokens, { instance, approvers, transferFrom, transferTo }) {
  const list = [];
  const seen = new Set();
  const push = (id, name) => {
    if (!id) {
      return;
    }
    const key = String(id);
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    list.push({ id: key, name: name || key });
  };
  for (const token of tokens) {
    if (token === 'initiator') {
      push(instance && instance.initiator, instance && instance.initiatorName);
    } else if (token === 'approver') {
      (approvers || []).forEach(a => push(a.id, a.name));
    } else if (token === 'transferFrom' && transferFrom) {
      push(transferFrom.id, transferFrom.name);
    } else if (token === 'transferTo' && transferTo) {
      push(transferTo.id, transferTo.name);
    } else {
      try {
        const rows = await _findAccountsByRole(prisma, token);
        rows.forEach(r => push(r.id, r.realName || r.username));
      } catch (_) {
        // 角色不存在时忽略
      }
    }
  }
  return list;
}

/** 发送审批场景消息（模板禁用则静默跳过） */
async function _notifyV2(scene, opts) {
  try {
    const notify = require('./notify');
    if (typeof notify.getTemplate !== 'function') {
      return [];
    }
    const tpl = await notify.getTemplate(scene);
    if (!tpl || tpl.enabled === false) {
      return [];
    }
    const tokensRaw = String(tpl.recipients || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const tokens = tokensRaw.length ? tokensRaw : approvalConfig.SCENE_DEFAULT_RECIPIENTS[scene] || ['initiator'];
    const recipients = await _resolveRecipientTokens(tokens, opts);
    const node = opts.node || null;
    const vars = Object.assign(
      {
        flowName: (opts.def && opts.def.name) || opts.instance.flowCode,
        flowCode: opts.instance.flowCode,
        bizType: opts.instance.bizType,
        bizId: opts.instance.bizId,
        instanceId: opts.instance.id,
        nodeId: node ? node.id : '',
        nodeName: node ? node.name || node.id : '',
        initiator: opts.instance.initiator || '',
        initiatorName: opts.instance.initiatorName || '',
        approver: (opts.approvers || []).map(a => a.name).join('、'),
        approverName: (opts.approvers || []).map(a => a.name).join('、'),
        link: '/admin/approval.html',
        createdAt: new Date().toISOString()
      },
      opts.vars || {}
    );
    const event = scene.replace('approval_', '');
    const results = [];
    for (const r of recipients) {
      const res = await notify.emit({
        code: scene,
        userType: 'admin',
        userId: r.id,
        vars,
        biz: { type: opts.instance.bizType, id: opts.instance.bizId },
        dedupeKey: approvalConfig.dedupeKeyOf({
          instanceId: opts.instance.id,
          nodeId: node ? node.id : 'flow',
          event,
          userId: r.id,
          bucket: opts.bucket || null
        }),
        category: 'approval'
      });
      results.push(res);
    }

    // 群 / 邮箱广播：每个事件只发一次（不按接收人重复），失败不影响站内信
    // 模板 channels 里没有 feishu / email 时 emitBroadcast 直接跳过
    try {
      if (typeof notify.emitBroadcast === 'function') {
        await notify.emitBroadcast({
          code: scene,
          vars,
          biz: { type: opts.instance.bizType, id: opts.instance.bizId },
          dedupeKey: approvalConfig.dedupeKeyOf({
            instanceId: opts.instance.id,
            nodeId: node ? node.id : 'flow',
            event,
            userId: '__broadcast__',
            bucket: opts.bucket || null
          })
        });
      }
    } catch (_bcErr) {
      logger.warn({ err: _bcErr && _bcErr.message, scene }, '[approval] 审批广播失败（已忽略）');
    }
    return results;
  } catch (err) {
    logger.warn({ err: err.message, scene }, '[approval] 审批消息发送失败');
    return [];
  }
}

/** v2 发起：建实例并推进到首个审批节点 */
async function _advanceV2({ bizType, bizId, _event, facts, actor, traceId, idemKey, flow }) {
  const def = flow.definition;
  const check = approvalConfig.validateFlow(def, { bizType, flowCode: flow.def.flowCode });
  if (!check.ok) {
    const first = check.errors[0];
    throw new Error(`流程定义校验失败：${first.path ? first.path + ' ' : ''}${first.message}`);
  }
  const initiator = (facts && (facts.initiatorId || facts.creatorId || facts.initiator)) || actor || null;

  const result = await prisma.$transaction(async tx => {
    const dup = await tx.approvalInstance.findUnique({
      where: { bizType_bizId_flowCode: { bizType, bizId, flowCode: flow.def.flowCode } }
    });
    if (dup) {
      return { duplicate: true, instance: dup };
    }

    const inst = await tx.approvalInstance.create({
      data: {
        id: idByCtx('apprInst', 12, nanoid),
        flowCode: flow.def.flowCode,
        flowVersion: flow.version || 0,
        bizType,
        bizId,
        status: 'running',
        currentNode: null,
        initiator: initiator ? String(initiator) : null,
        initiatorName: (facts && (facts.initiatorName || facts.creatorName)) || null,
        factsJson: JSON.stringify(facts || {}).slice(0, 20000),
        snapshotJson: JSON.stringify(def).slice(0, 20000),
        traceId: traceId || null,
        startedAt: new Date(),
        ts: BigInt(nowMs())
      }
    });

    const map = _nodeMap(def);
    const start = [...map.values()].find(n => n.type === 'start');
    if (!start) {
      throw new Error('流程缺少开始节点');
    }
    const out = await _processV2(tx, inst, def, _pickNext(start, facts), facts);
    const data = out.done
      ? { status: 'approved', currentNode: 'end', finishedAt: new Date(), ts: BigInt(nowMs()) }
      : { currentNode: out.node.id, ts: BigInt(nowMs()) };
    const updated = await tx.approvalInstance.update({ where: { id: inst.id }, data });
    return { duplicate: false, instance: updated, out };
  });

  if (result.duplicate) {
    return _duplicateResult(result.instance);
  }

  const instance = result.instance;
  await _notifyV2('approval_submitted', { instance, def, vars: {} });
  if (result.out && !result.out.done && result.out.created) {
    const approvers = result.out.created.map(c => c.approver);
    await _notifyV2('approval_pending', {
      instance,
      def,
      node: result.out.node,
      approvers,
      vars: { remainingHours: result.out.node.timeout ? result.out.node.timeout.hours : '' }
    });
  }
  if (result.out && result.out.done) {
    await _notifyV2('approval_approved', { instance, def, vars: { decision: 'approved' } });
  }

  await audit({
    ctx: _systemCtx(actor),
    module: 'approval',
    action: 'APPROVAL_FLOW_START',
    targetType: bizType,
    targetId: bizId,
    detail: {
      instanceId: instance.id,
      flowCode: flow.def.flowCode,
      flowVersion: flow.version || 0,
      status: instance.status
    }
  });

  return {
    instanceId: instance.id,
    action: instance.status === 'approved' ? 'approve' : 'manual',
    auto: false,
    mode: 'enforce',
    currentNode: instance.currentNode,
    status: instance.status,
    idempotencyKey: idemKey
  };
}

/**
 * 审批人处理任务（通过 / 驳回）
 * @param {{taskId:string, actor:string, decision?:'approve'|'reject', comment?:string, _system?:boolean}} input
 */
async function decideTask({ taskId, actor, decision, comment, _system }) {
  const decisionValue = decision === 'reject' ? 'reject' : 'approve';
  const task = await prisma.approvalTask.findUnique({ where: { id: String(taskId) } });
  if (!task) {
    return { ok: false, reason: 'task_not_found' };
  }
  const instance = await prisma.approvalInstance.findUnique({ where: { id: task.instanceId } });
  if (!instance) {
    return { ok: false, reason: 'instance_not_found' };
  }
  const def = _instanceDef(instance);
  if (!def) {
    return { ok: false, reason: 'flow_not_nodes' };
  }
  if (!_system && !(await _assertAssignee(task, actor))) {
    return { ok: false, reason: 'not_assignee' };
  }
  if (task.decision !== 'pending') {
    return { ok: true, duplicate: true, decision: task.decision, instanceId: instance.id };
  }
  if (instance.status !== 'running') {
    return { ok: false, reason: 'instance_not_running', status: instance.status };
  }
  const node = _nodeMap(def).get(task.nodeKey);
  if (!node || node.type !== 'approval') {
    return { ok: false, reason: 'node_not_found' };
  }
  const facts = _instanceFacts(instance);

  const result = await prisma.$transaction(async tx => {
    await tx.approvalTask.update({
      where: { id: task.id },
      data: {
        decision: decisionValue,
        actor: actor || 'system:approval',
        decidedAt: new Date(),
        comment: comment ? String(comment).slice(0, 500) : task.comment || null,
        ts: BigInt(nowMs())
      }
    });

    if (decisionValue === 'reject') {
      await tx.approvalTask.updateMany({
        where: { instanceId: instance.id, decision: 'pending', id: { not: task.id } },
        data: { decision: 'skipped', comment: '实例已被驳回', ts: BigInt(nowMs()) }
      });
      const updated = await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { status: 'rejected', currentNode: 'end', finishedAt: new Date(), ts: BigInt(nowMs()) }
      });
      return { rejected: true, done: true, instance: updated, created: [] };
    }

    if (node.approvers && node.approvers.mode === 'all') {
      const remain = await tx.approvalTask.count({
        where: { instanceId: instance.id, nodeKey: node.id, decision: 'pending' }
      });
      if (remain > 0) {
        return { waiting: true, done: false, instance, created: [] };
      }
    } else {
      // 或签：其余待办自动跳过
      await tx.approvalTask.updateMany({
        where: { instanceId: instance.id, nodeKey: node.id, decision: 'pending', id: { not: task.id } },
        data: { decision: 'skipped', comment: '或签：其他审批人已处理', ts: BigInt(nowMs()) }
      });
    }

    const nextId = _pickNext(node, facts);
    const out = await _processV2(tx, instance, def, nextId, facts);
    // 业务回写：节点式流程最终通过时与实例落库同事务执行，避免“实例 approved、业务未推进”
    // 业务对象已不在待审状态时，回写器返回 bizSkipped（而不是抛错），此处把实例收尾为 cancelled，
    // 防止「预约已取消 → 点通过报非法状态流转 → 事务回滚 → 待办永久滞留」。
    let bizSkipped = null;
    if (out.done) {
      const applier = appliers.get(instance.bizType);
      if (applier) {
        const applied = await applier(tx, {
          instanceId: instance.id,
          bizType: instance.bizType,
          bizId: instance.bizId,
          decision: 'approve',
          ruleId: null,
          actor: actor || 'system:approval',
          facts
        });
        if (applied && applied.bizSkipped) {
          bizSkipped = applied;
        }
      }
    }
    if (bizSkipped) {
      const closeComment = String(bizSkipped.reason || '业务对象状态已变更，审批自动终止').slice(0, 200);
      await tx.approvalTask.updateMany({
        where: { instanceId: instance.id, decision: 'pending' },
        data: { decision: 'skipped', comment: closeComment, ts: BigInt(nowMs()) }
      });
      // 本次点击的待办此前已置 approve，实例既已 cancelled，历史里留 approve 会误导排障
      await tx.approvalTask.update({
        where: { id: task.id },
        data: { decision: 'skipped', comment: closeComment, ts: BigInt(nowMs()) }
      });
      const closed = await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { status: 'cancelled', currentNode: 'cancelled', finishedAt: new Date(), ts: BigInt(nowMs()) }
      });
      return { bizSkipped, done: true, node: out.node, created: [], instance: closed };
    }
    const updated = await tx.approvalInstance.update({
      where: { id: instance.id },
      data: out.done
        ? { status: 'approved', currentNode: 'end', finishedAt: new Date(), ts: BigInt(nowMs()) }
        : { currentNode: out.node.id, ts: BigInt(nowMs()) }
    });
    return { done: out.done, node: out.node, created: out.created || [], instance: updated };
  });

  if (result.bizSkipped) {
    // 业务对象已终止：不发「已通过」通知（避免误导），只留审计并把原因回给前端
    await audit({
      ctx: _systemCtx(actor),
      module: 'approval',
      action: 'APPROVAL_BIZ_CLOSED',
      targetType: instance.bizType,
      targetId: instance.bizId,
      detail: {
        instanceId: instance.id,
        nodeId: node.id,
        bizStatus: result.bizSkipped.bizStatus || null,
        reason: result.bizSkipped.reason || null
      }
    });
    return {
      ok: true,
      decision: decisionValue,
      bizSkipped: true,
      bizStatus: result.bizSkipped.bizStatus || null,
      message: result.bizSkipped.reason || '业务对象状态已变更，审批自动终止',
      instanceId: instance.id,
      status: 'cancelled',
      currentNode: 'cancelled',
      waiting: false
    };
  }

  if (result.rejected) {
    await _notifyV2('approval_rejected', {
      instance: result.instance,
      def,
      node,
      vars: { decision: 'rejected', reason: comment || '', comment: comment || '' }
    });
  } else if (result.done) {
    await _notifyV2('approval_approved', {
      instance: result.instance,
      def,
      node,
      vars: { decision: 'approved', comment: comment || '' }
    });
  } else if (result.created && result.created.length) {
    await _notifyV2('approval_pending', {
      instance: result.instance,
      def,
      node: result.node,
      approvers: result.created.map(c => c.approver),
      vars: { remainingHours: result.node && result.node.timeout ? result.node.timeout.hours : '' }
    });
  }

  await audit({
    ctx: _systemCtx(actor),
    module: 'approval',
    action: decisionValue === 'reject' ? 'APPROVAL_REJECT' : 'APPROVAL_APPROVE',
    targetType: instance.bizType,
    targetId: instance.bizId,
    detail: { instanceId: instance.id, nodeId: node.id, decision: decisionValue, comment: comment || null }
  });

  return {
    ok: true,
    decision: decisionValue,
    instanceId: instance.id,
    status: result.instance.status,
    currentNode: result.instance.currentNode,
    waiting: !!result.waiting
  };
}

/**
 * 业务对象终止（取消 / 删除）时同步收尾其审批实例。
 * 不做这一步的后果：预约已取消，审批中心仍挂着待办，审批人点「通过」必然失败
 * （历史报错：「非法状态流转：cancelled → confirmed」），且实例永远停在 running。
 * @param {{tx?:object, bizType:string, bizId:string, reason?:string}} opts
 */
async function closeInstancesForBiz({ tx, bizType, bizId, reason }) {
  const client = tx || prisma;
  if (!bizType || !bizId) {
    return { closed: 0, skipped: 0 };
  }
  const rows = await client.approvalInstance.findMany({
    where: { bizType: String(bizType), bizId: String(bizId), status: { in: ['running', 'shadow'] } },
    select: { id: true, status: true }
  });
  const running = rows.filter(r => r.status === 'running');
  if (!running.length) {
    return { closed: 0, skipped: rows.length };
  }
  const comment = String(reason || '业务对象已终止，审批自动关闭').slice(0, 200);
  for (const inst of running) {
    await client.approvalTask.updateMany({
      where: { instanceId: inst.id, decision: 'pending' },
      data: { decision: 'skipped', comment, ts: BigInt(nowMs()) }
    });
    await client.approvalInstance.update({
      where: { id: inst.id },
      data: { status: 'cancelled', currentNode: 'cancelled', finishedAt: new Date(), ts: BigInt(nowMs()) }
    });
  }
  return { closed: running.length, skipped: rows.length - running.length };
}

/** 发起人撤回（允许窗口：always / first_approved） */
async function withdrawInstance({ instanceId, actor, comment }) {
  const instance = await prisma.approvalInstance.findUnique({ where: { id: String(instanceId) } });
  if (!instance) {
    return { ok: false, reason: 'instance_not_found' };
  }
  if (instance.status !== 'running') {
    return { ok: false, reason: 'instance_not_running', status: instance.status };
  }
  const def = _instanceDef(instance);
  if (!def) {
    return { ok: false, reason: 'flow_not_nodes' };
  }
  const isInitiator = String(instance.initiator || '') === String(actor || '') || (await _isSuperAdmin(actor));
  if (!isInitiator) {
    return { ok: false, reason: 'not_initiator' };
  }

  const pending = await prisma.approvalTask.findMany({
    where: { instanceId: instance.id, decision: 'pending' }
  });
  const map = _nodeMap(def);
  const nodes = pending.map(t => map.get(t.nodeKey)).filter(Boolean);
  const withdrawable = nodes.filter(n => n.withdraw && n.withdraw.enabled);
  if (!withdrawable.length) {
    return { ok: false, reason: 'withdraw_disabled' };
  }
  const approvedCount = await prisma.approvalTask.count({
    where: { instanceId: instance.id, decision: 'approve' }
  });
  const blocked = withdrawable.some(n => (n.withdraw.before || 'first_approved') === 'first_approved');
  if (blocked && approvedCount > 0) {
    return { ok: false, reason: 'withdraw_window_closed' };
  }

  const result = await prisma.$transaction(async tx => {
    await tx.approvalTask.updateMany({
      where: { instanceId: instance.id, decision: 'pending' },
      data: { decision: 'skipped', comment: '发起人撤回', ts: BigInt(nowMs()) }
    });
    const updated = await tx.approvalInstance.update({
      where: { id: instance.id },
      data: { status: 'withdrawn', currentNode: 'withdrawn', finishedAt: new Date(), ts: BigInt(nowMs()) }
    });
    return updated;
  });

  await _notifyV2('approval_withdrawn', {
    instance: result,
    def,
    node: nodes[0] || null,
    approvers: pending.map(t => ({ id: t.assignee, name: t.assigneeName || t.assignee })),
    vars: { decision: 'withdrawn', reason: comment || '发起人已撤回' }
  });

  await audit({
    ctx: _systemCtx(actor),
    module: 'approval',
    action: 'APPROVAL_WITHDRAW',
    targetType: instance.bizType,
    targetId: instance.bizId,
    detail: { instanceId: instance.id, comment: comment || null }
  });
  return { ok: true, instanceId: result.id, status: result.status };
}

/** 审批人转交 */
async function transferTask({ taskId, toUserId, actor, comment }) {
  const task = await prisma.approvalTask.findUnique({ where: { id: String(taskId) } });
  if (!task) {
    return { ok: false, reason: 'task_not_found' };
  }
  if (task.decision !== 'pending') {
    return { ok: false, reason: 'task_already_decided' };
  }
  const instance = await prisma.approvalInstance.findUnique({ where: { id: task.instanceId } });
  if (!instance || instance.status !== 'running') {
    return { ok: false, reason: 'instance_not_running' };
  }
  const def = _instanceDef(instance);
  if (!def) {
    return { ok: false, reason: 'flow_not_nodes' };
  }
  const node = _nodeMap(def).get(task.nodeKey);
  if (!node || !node.transfer || !node.transfer.enabled) {
    return { ok: false, reason: 'transfer_disabled' };
  }
  if (!(await _assertAssignee(task, actor))) {
    return { ok: false, reason: 'not_assignee' };
  }
  if (!(await _transferAllowed(node, actor))) {
    return { ok: false, reason: 'transfer_not_allowed' };
  }

  const targetRows = await _findAccountsByRefs(prisma, [toUserId]);
  const target = targetRows[0];
  if (!target) {
    return { ok: false, reason: 'target_not_found' };
  }
  if (String(target.id) === String(task.assignee)) {
    return { ok: false, reason: 'same_assignee' };
  }

  const from = { id: task.assignee, name: task.assigneeName || task.assignee };
  const updated = await prisma.approvalTask.update({
    where: { id: task.id },
    data: {
      assignee: target.id,
      assigneeName: target.realName || target.username,
      transferFrom: task.assignee,
      transferAt: new Date(),
      comment: comment ? String(comment).slice(0, 500) : task.comment || null,
      ts: BigInt(nowMs())
    }
  });

  await _notifyV2('approval_transferred', {
    instance,
    def,
    node,
    vars: {
      transferFrom: from.name,
      transferTo: target.realName || target.username,
      comment: comment || ''
    },
    transferFrom: from,
    transferTo: { id: target.id, name: target.realName || target.username }
  });
  await _notifyV2('approval_pending', {
    instance,
    def,
    node,
    approvers: [{ id: target.id, name: target.realName || target.username }],
    vars: { remainingHours: node.timeout ? node.timeout.hours : '' },
    bucket: 'transfer'
  });

  await audit({
    ctx: _systemCtx(actor),
    module: 'approval',
    action: 'APPROVAL_TRANSFER',
    targetType: instance.bizType,
    targetId: instance.bizId,
    detail: { instanceId: instance.id, taskId: task.id, from: from.id, to: target.id, comment: comment || null }
  });
  return { ok: true, taskId: updated.id, assignee: updated.assignee, assigneeName: updated.assigneeName };
}

/** 超时动作执行：remind / approve / reject / escalate */
async function _runTimeoutAction(task, instance, def, now) {
  const node = _nodeMap(def).get(task.nodeKey);
  if (!node) {
    return { skip: true, reason: 'node_not_found' };
  }
  const action = task.timeoutAction || (node.timeout && node.timeout.action);
  const facts = _instanceFacts(instance);

  if (action === 'remind') {
    const hours = node.timeout && Number(node.timeout.hours) ? Number(node.timeout.hours) : 24;
    await prisma.approvalTask.update({
      where: { id: task.id },
      data: {
        dueAt: new Date(now.getTime() + hours * 3600 * 1000),
        comment: '超时提醒已发送',
        ts: BigInt(nowMs())
      }
    });
    await _notifyV2('approval_pending', {
      instance,
      def,
      node,
      approvers: [{ id: task.assignee, name: task.assigneeName || task.assignee }],
      vars: { remainingHours: hours, decision: 'remind' },
      bucket: now.toISOString().slice(0, 10)
    });
    return { ok: true, action };
  }

  if (action === 'approve' || action === 'reject') {
    const res = await decideTask({
      taskId: task.id,
      actor: 'system:timeout',
      decision: action === 'approve' ? 'approve' : 'reject',
      comment: `节点超时自动${action === 'approve' ? '通过' : '驳回'}`,
      _system: true
    });
    return { ok: res.ok, action, result: res };
  }

  if (action === 'escalate') {
    const escalateTo = node.timeout && node.timeout.escalateTo;
    if (!escalateTo) {
      return { skip: true, reason: 'missing_escalate_target' };
    }
    const targets = await _resolveApprovers(
      prisma,
      { approvers: { mode: 'any', rules: [escalateTo] } },
      instance,
      facts
    );
    if (!targets.length) {
      return { skip: true, reason: 'no_escalate_target' };
    }
    const hours = node.timeout && Number(node.timeout.hours) ? Number(node.timeout.hours) : 24;
    await prisma.$transaction(async tx => {
      await tx.approvalTask.update({
        where: { id: task.id },
        data: {
          decision: 'skipped',
          comment: `超时升级至 ${targets.map(t => t.name).join('、')}`,
          decidedAt: new Date(),
          ts: BigInt(nowMs())
        }
      });
      for (const target of targets) {
        const exists = await tx.approvalTask.findFirst({
          where: {
            instanceId: instance.id,
            nodeKey: node.id,
            assignee: target.id,
            decision: 'pending'
          }
        });
        if (exists) {
          continue;
        }
        await tx.approvalTask.create({
          data: {
            id: idByCtx('apprTask', 12, nanoid),
            instanceId: instance.id,
            nodeKey: node.id,
            mode: 'manual',
            decision: 'pending',
            autoFlag: false,
            assignee: target.id,
            assigneeName: target.name,
            dueAt: new Date(now.getTime() + hours * 3600 * 1000),
            timeoutAction: 'escalate',
            comment: `由 ${task.assigneeName || task.assignee} 超时升级而来`,
            transferFrom: task.assignee,
            transferAt: new Date(),
            ts: BigInt(nowMs())
          }
        });
      }
    });
    await _notifyV2('approval_pending', {
      instance,
      def,
      node,
      approvers: targets,
      vars: { remainingHours: hours, decision: 'escalate' },
      bucket: 'escalate'
    });
    await audit({
      ctx: _systemCtx('system:timeout'),
      module: 'approval',
      action: 'APPROVAL_TIMEOUT_ESCALATE',
      targetType: instance.bizType,
      targetId: instance.bizId,
      detail: { instanceId: instance.id, nodeId: node.id, from: task.assignee, to: targets.map(t => t.id) }
    });
    return { ok: true, action, targets: targets.map(t => t.id) };
  }

  return { skip: true, reason: 'unknown_action' };
}

/** 超时扫描（供定时任务/单测调用） */
async function scanTimeouts({ now = new Date(), limit = 50 } = {}) {
  const rows = await prisma.approvalTask.findMany({
    where: {
      decision: 'pending',
      dueAt: { lte: now },
      timeoutAction: { not: null }
    },
    orderBy: { dueAt: 'asc' },
    take: Math.min(200, Math.max(1, Number(limit) || 50))
  });
  const summary = { scanned: rows.length, reminded: 0, approved: 0, rejected: 0, escalated: 0, failed: 0 };
  for (const task of rows) {
    try {
      const instance = await prisma.approvalInstance.findUnique({ where: { id: task.instanceId } });
      if (!instance || instance.status !== 'running') {
        continue;
      }
      const def = _instanceDef(instance);
      if (!def) {
        continue;
      }
      const res = await _runTimeoutAction(task, instance, def, now);
      if (res.action === 'remind') {
        summary.reminded += 1;
      } else if (res.action === 'approve') {
        summary.approved += 1;
      } else if (res.action === 'reject') {
        summary.rejected += 1;
      } else if (res.action === 'escalate') {
        summary.escalated += 1;
      }
    } catch (err) {
      summary.failed += 1;
      logger.warn({ err: err.message, taskId: task.id }, '[approval] 超时处理失败');
    }
  }
  return summary;
}

let timeoutTimer = null;

function startTimeoutWorker(intervalMs = 60 * 1000) {
  if (timeoutTimer) {
    return timeoutTimer;
  }
  timeoutTimer = setInterval(
    () => {
      scanTimeouts().catch(err => logger.warn({ err: err.message }, '[approval] 超时扫描任务异常'));
    },
    Math.max(10000, Number(intervalMs) || 60000)
  );
  if (timeoutTimer.unref) {
    timeoutTimer.unref();
  }
  return timeoutTimer;
}

function stopTimeoutWorker() {
  if (timeoutTimer) {
    clearInterval(timeoutTimer);
  }
  timeoutTimer = null;
}

module.exports = {
  evaluate,
  advance,
  registerApplier,
  validateDefinition,
  FACT_SCHEMAS,
  _evalNode,
  // v2 运行时
  decideTask,
  withdrawInstance,
  closeInstancesForBiz,
  transferTask,
  scanTimeouts,
  startTimeoutWorker,
  stopTimeoutWorker
};
