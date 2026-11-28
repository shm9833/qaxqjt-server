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

const MAX_RULE_COUNT = 10;
const MAX_DEPTH = 5;
const OPS = ['=', '!=', '>', '>=', '<', '<=', 'in', 'notIn', 'exists'];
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
    if (!facts || typeof facts !== 'object') return undefined;
    if (Object.prototype.hasOwnProperty.call(facts, path)) return facts[path];
    const parts = String(path).split('.');
    let cur = facts;
    for (const part of parts) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
        cur = cur[part];
    }
    return cur;
}

/** 字段是否在事实白名单中（自身键或可下钻路径存在） */
function _hasFact(facts, path) {
    if (!facts || typeof facts !== 'object') return false;
    if (Object.prototype.hasOwnProperty.call(facts, path)) return true;
    const parts = String(path).split('.');
    let cur = facts;
    for (const part of parts) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return false;
        if (!Object.prototype.hasOwnProperty.call(cur, part)) return false;
        cur = cur[part];
    }
    return true;
}

function _num(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function _looseEqual(a, b) {
    if (a === b) return true;
    const na = _num(a);
    const nb = _num(b);
    if (na !== null && nb !== null) return na === nb;
    return String(a) === String(b);
}

function _inList(left, list) {
    if (!Array.isArray(list)) return false;
    return list.some(item => _looseEqual(item, left));
}

/** 单操作符求值 */
function _applyOp(op, left, right, present) {
    switch (op) {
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
            if (a === null || b === null) return false;
            if (op === '>') return a > b;
            if (op === '>=') return a >= b;
            if (op === '<') return a < b;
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
    if (depth > MAX_DEPTH) throw new Error(`规则嵌套深度超过上限 ${MAX_DEPTH}`);
    if (!node || typeof node !== 'object' || Array.isArray(node)) throw new Error('规则节点格式非法');
    if (node.all !== undefined) {
        if (!Array.isArray(node.all)) throw new Error('all 必须是数组');
        if (node.all.length > MAX_RULE_COUNT) throw new Error(`all 子规则数量超过上限 ${MAX_RULE_COUNT}`);
        return node.all.every(child => _evalNode(child, facts, depth + 1));
    }
    if (node.any !== undefined) {
        if (!Array.isArray(node.any)) throw new Error('any 必须是数组');
        if (node.any.length > MAX_RULE_COUNT) throw new Error(`any 子规则数量超过上限 ${MAX_RULE_COUNT}`);
        return node.any.some(child => _evalNode(child, facts, depth + 1));
    }
    if (node.not !== undefined) {
        return !_evalNode(node.not, facts, depth + 1);
    }
    if (typeof node.field !== 'string' || !node.field) throw new Error('规则缺少 field');
    if (!OPS.includes(node.op)) throw new Error(`不支持的操作符：${node.op}`);
    const present = _hasFact(facts, node.field);
    if (!present && node.op !== 'exists') throw new Error(`字段不在事实白名单：${node.field}`);
    const left = _getFact(facts, node.field);
    return _applyOp(node.op, left, node.value, present);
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
    if (!OPS.includes(node.op)) {
        add(`${path}.op`, 'invalid_op', `不支持的操作符：${node.op}`);
        return;
    }
    if ((node.op === 'in' || node.op === 'notIn') && !Array.isArray(node.value)) {
        add(`${path}.value`, 'invalid_value', `${node.op} 的 value 必须是数组`);
    }
    if (['>', '>=', '<', '<='].includes(node.op) && _num(node.value) === null) {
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
    if (!guard || typeof guard !== 'object') return null;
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
        const creator =
            _hasFact(facts, 'creatorId') ? _getFact(facts, 'creatorId') : _getFact(facts, 'appointment.creatorId');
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
        if (!definition || typeof definition !== 'object') throw new Error('流程定义为空或格式非法');
        const validation = validateDefinition(definition, { bizType: opts && opts.bizType });
        if (!validation.ok) {
            const first = validation.errors[0];
            throw new Error(`流程定义校验失败：${first.path ? first.path + ' ' : ''}${first.message}`);
        }
        // 保护项先于规则：命中即人工
        const guardHit = _evalGuard(definition, facts);
        if (guardHit) return manual(guardHit, null);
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
    if (!row) return { version: def.activeVersion, definition: null };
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
        if (!loaded.definition || !loaded.definition.match) continue;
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
    return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 32);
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
            inst = existing.status === 'running'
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
    let task = null;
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
        if (!flow) return { action: 'manual', auto: false, skipped: true, error: 'flow_not_found', idempotencyKey: idemKey };
        if (!flow.definition) {
            return { action: 'manual', auto: false, skipped: true, error: 'flow_not_published', idempotencyKey: idemKey };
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
            if (dup) return { instance: dup, duplicate: true };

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
                if (!applier) throw new Error(`未注册业务回写器：${bizType}`);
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

        if (result.duplicate) return _duplicateResult(result.instance);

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
                if (existing) return _duplicateResult(existing);
                if (i < 2) await new Promise(resolve => setTimeout(resolve, 80));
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

module.exports = {
    evaluate,
    advance,
    registerApplier,
    validateDefinition,
    FACT_SCHEMAS,
    _evalNode
};
