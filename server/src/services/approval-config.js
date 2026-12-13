'use strict';

/**
 * src/services/approval-config.js —— 审批流程 v2 配置解析、迁移、校验与配置包导入导出
 *
 * 设计要点：
 *   1) 纯函数为主（不访问数据库），便于单测与在保存/发布/导入三个入口复用；
 *   2) v1（rules 规则式）定义保持原语义，读取时补齐 schemaVersion=2 与默认节点结构，
 *      但标记 flowType='legacy'，引擎仍走原规则判定，历史实例不受影响；
 *   3) v2（nodes 节点式）定义做结构、审批人、条件、超时、撤回、转交全量校验；
 *   4) 错误统一为 { path, code, message, nodeId? }，前端可定位到节点/字段。
 */
const crypto = require('crypto');

const SCHEMA_VERSION = 2;

const NODE_TYPES = ['start', 'approval', 'end'];
const APPROVER_TYPES = ['user', 'role', 'initiator', 'manager'];
const APPROVER_MODES = ['any', 'all'];
const TIMEOUT_ACTIONS = ['remind', 'approve', 'reject', 'escalate'];
const WITHDRAW_BEFORE = ['first_approved', 'always'];
const FLOW_STATUS = ['active', 'disabled'];
/** 消息投递渠道：inapp/wx 按接收人投递；feishu/email 为事件级广播（群 / 邮箱） */
const CHANNELS = ['inapp', 'wx', 'feishu', 'email'];

const ROLES = [
  'super_admin',
  'admin',
  'ops',
  'director',
  'finance_admin',
  'finance_maker',
  'finance_checker',
  'finance_cashier',
  'finance_view',
  'staff'
];

/** 审批 5 类场景（与消息模板 code 一致） */
const TEMPLATE_SCENES = [
  'approval_submitted',
  'approval_pending',
  'approval_approved',
  'approval_rejected',
  'approval_transferred'
];

/** 审批消息允许的模板变量白名单 */
const APPROVAL_TEMPLATE_VARS = new Set([
  'flowName',
  'flowCode',
  'bizType',
  'bizId',
  'instanceId',
  'nodeId',
  'nodeName',
  'initiator',
  'initiatorName',
  'actor',
  'approver',
  'approverName',
  'decision',
  'reason',
  'comment',
  'link',
  'createdAt',
  'remainingHours',
  'transferFrom',
  'transferTo'
]);

/** 场景默认接收对象（模板未配置 recipients 时使用） */
const SCENE_DEFAULT_RECIPIENTS = {
  approval_submitted: ['initiator'],
  approval_pending: ['approver'],
  approval_approved: ['initiator'],
  approval_rejected: ['initiator'],
  approval_transferred: ['transferFrom', 'transferTo']
};

const MAX_NODES = 30;
const MAX_APPROVER_RULES = 10;
const MAX_CONDITION_CHILDREN = 10;
const MAX_CONDITION_DEPTH = 5;
const OPS = ['=', '!=', '>', '>=', '<', '<=', 'in', 'notIn', 'exists'];
const OP_ALIASES = { eq: '=', ne: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=', nin: 'notIn' };
const normalizeOp = op => OP_ALIASES[String(op)] || String(op);

/* ========================================================================== */
/* 基础工具                                                                   */
/* ========================================================================== */

function _isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function _num(v) {
  if (v === null || v === undefined || v === '') {
    return null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 稳定序列化：对象键排序，保证同一配置导出校验和一致 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(stableStringify).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

function checksumOf(value) {
  return crypto.createHash('sha256').update(stableStringify(value)).digest('hex');
}

/** 提取模板中的 {{var}} 变量名（去重） */
function extractVars(text) {
  const out = [];
  const re = /\{\{\s*([\w.]+)\s*\}\}/g;
  let m;
  const seen = new Set();
  const src = String(text === undefined || text === null ? '' : text);
  while ((m = re.exec(src))) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      out.push(m[1]);
    }
  }
  return out;
}

/** 渲染 {{var}}：缺失变量替换为空串（与 notify.render 口径一致） */
function renderTemplate(text, vars) {
  const data = _isObj(vars) ? vars : {};
  return String(text === undefined || text === null ? '' : text).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) =>
    data[key] === undefined || data[key] === null ? '' : String(data[key])
  );
}

/** 模板预览：返回渲染结果与缺失变量 */
function previewTemplate(tpl, vars) {
  const title = renderTemplate(tpl && tpl.titleTpl, vars);
  const body = renderTemplate(tpl && tpl.bodyTpl, vars);
  const used = [...new Set([...extractVars(tpl && tpl.titleTpl), ...extractVars(tpl && tpl.bodyTpl)])];
  const data = _isObj(vars) ? vars : {};
  const missing = used.filter(k => data[k] === undefined || data[k] === null || data[k] === '');
  return { title, body, used, missing };
}

function dedupeKeyOf({ instanceId, nodeId, event, userId, bucket } = {}) {
  const parts = ['approval', instanceId, nodeId || 'flow', event, userId];
  if (bucket) {
    parts.push(bucket);
  }
  return parts
    .map(x => String(x === undefined || x === null ? '' : x))
    .join(':')
    .slice(0, 200);
}

/* ========================================================================== */
/* 解析与 v1 → v2 迁移                                                        */
/* ========================================================================== */

/**
 * 解析流程定义（对象或 JSON 字符串）
 * @returns {{ok:boolean, definition:object|null, legacy:boolean, schemaVersion:number, errors:Array}}
 */
function parseDefinition(raw) {
  let def = raw;
  if (typeof raw === 'string') {
    try {
      def = JSON.parse(raw);
    } catch (err) {
      return {
        ok: false,
        definition: null,
        legacy: false,
        schemaVersion: 0,
        errors: [{ path: '', code: 'invalid_json', message: `流程定义不是合法 JSON：${err.message}` }]
      };
    }
  }
  if (!_isObj(def)) {
    return {
      ok: false,
      definition: null,
      legacy: false,
      schemaVersion: 0,
      errors: [{ path: '', code: 'invalid_definition', message: '流程定义必须是对象' }]
    };
  }
  const migrated = migrateV1(def);
  return {
    ok: true,
    definition: migrated.definition,
    legacy: migrated.legacy,
    schemaVersion: migrated.schemaVersion,
    errors: []
  };
}

/**
 * v1 → v2 兼容迁移：
 *  - v2 原样返回
 *  - v1 补齐 schemaVersion=2 与 start/n1/end 默认节点结构，并标记 flowType='legacy'
 *    （引擎对 legacy 仍按 rules 判定，保证历史行为不变）
 */
function migrateV1(def) {
  if (!_isObj(def)) {
    return { definition: def, legacy: true, schemaVersion: 0 };
  }
  if (Number(def.schemaVersion) === SCHEMA_VERSION) {
    return { definition: def, legacy: def.flowType === 'legacy', schemaVersion: SCHEMA_VERSION };
  }
  const migrated = Object.assign({}, def, {
    schemaVersion: SCHEMA_VERSION,
    flowType: 'legacy',
    // 默认节点结构仅用于可视化展示与编辑起点，不代表已切换到节点式判定
    nodes:
      Array.isArray(def.nodes) && def.nodes.length
        ? def.nodes
        : [
            { id: 'start', type: 'start', next: 'n1' },
            {
              id: 'n1',
              type: 'approval',
              name: def.name || '人工审批',
              approvers: { mode: 'any', rules: [{ type: 'role', value: 'super_admin' }] },
              next: 'end'
            },
            { id: 'end', type: 'end' }
          ]
  });
  return { definition: migrated, legacy: true, schemaVersion: SCHEMA_VERSION };
}

/** 是否为节点式 v2 流程（legacy 迁移结果不算） */
function isNodesFlow(def) {
  return _isObj(def) && def.flowType !== 'legacy' && Array.isArray(def.nodes) && def.nodes.length > 0;
}

/* ========================================================================== */
/* v2 校验                                                                    */
/* ========================================================================== */

function _factSchema(bizType) {
  if (!bizType) {
    return null;
  }
  try {
    // 延迟 require，避免与 approval-engine 形成模块初始化环
    const engine = require('./approval-engine');
    return engine.FACT_SCHEMAS[bizType] || null;
  } catch (_) {
    return null;
  }
}

function _validateCondition(node, schema, path, depth, add) {
  if (depth > MAX_CONDITION_DEPTH) {
    add(path, 'condition_too_deep', `条件嵌套深度超过上限 ${MAX_CONDITION_DEPTH}`);
    return;
  }
  if (!_isObj(node)) {
    add(path, 'invalid_condition', '条件必须是对象');
    return;
  }
  const groupKey = node.all !== undefined ? 'all' : node.any !== undefined ? 'any' : null;
  if (groupKey) {
    const arr = node[groupKey];
    if (!Array.isArray(arr) || arr.length === 0) {
      add(`${path}.${groupKey}`, 'invalid_condition_group', `${groupKey} 必须是非空数组`);
      return;
    }
    if (arr.length > MAX_CONDITION_CHILDREN) {
      add(`${path}.${groupKey}`, 'too_many_conditions', `子条件数量超过上限 ${MAX_CONDITION_CHILDREN}`);
    }
    arr.forEach((child, i) => _validateCondition(child, schema, `${path}.${groupKey}[${i}]`, depth + 1, add));
    return;
  }
  if (node.not !== undefined) {
    _validateCondition(node.not, schema, `${path}.not`, depth + 1, add);
    return;
  }
  if (typeof node.field !== 'string' || !node.field.trim()) {
    add(`${path}.field`, 'missing_field', '条件缺少 field');
  } else if (schema && !schema.has(node.field)) {
    add(`${path}.field`, 'unknown_field', `字段不在白名单：${node.field}`);
  }
  const op = normalizeOp(node.op);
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

function _validateApproverRule(rule, path, add) {
  if (!_isObj(rule)) {
    add(path, 'invalid_approver', '审批人规则必须是对象');
    return;
  }
  if (!APPROVER_TYPES.includes(rule.type)) {
    add(`${path}.type`, 'invalid_approver_type', `审批人类型只能是 ${APPROVER_TYPES.join(' / ')}`);
    return;
  }
  if (rule.type === 'user' || rule.type === 'role') {
    if (typeof rule.value !== 'string' || !rule.value.trim()) {
      add(`${path}.value`, 'missing_approver_value', `${rule.type} 审批人必须填写 value`);
    } else if (rule.type === 'role' && !ROLES.includes(rule.value.trim())) {
      add(`${path}.value`, 'unknown_role', `未知角色：${rule.value}`);
    }
  }
}

function _validateApprovers(approvers, path, add) {
  if (!_isObj(approvers)) {
    add(path, 'missing_approvers', '审批节点必须配置 approvers');
    return;
  }
  const mode = approvers.mode === undefined ? 'any' : approvers.mode;
  if (!APPROVER_MODES.includes(mode)) {
    add(`${path}.mode`, 'invalid_approver_mode', 'mode 只能是 any（或签）/ all（会签）');
  }
  const rules = approvers.rules;
  if (!Array.isArray(rules) || rules.length === 0) {
    add(`${path}.rules`, 'empty_approvers', '审批人规则不能为空');
    return;
  }
  if (rules.length > MAX_APPROVER_RULES) {
    add(`${path}.rules`, 'too_many_approvers', `审批人规则数量超过上限 ${MAX_APPROVER_RULES}`);
  }
  rules.forEach((r, i) => _validateApproverRule(r, `${path}.rules[${i}]`, add));
}

/** 归一化 next：字符串 / {to, when} / [{to, when}]，返回全部候选目标 */
function _nextTargets(next) {
  if (typeof next === 'string') {
    return next ? [next] : [];
  }
  if (Array.isArray(next)) {
    return next.map(e => (typeof e === 'string' ? e : e && e.to)).filter(Boolean);
  }
  if (_isObj(next) && typeof next.to === 'string') {
    return [next.to];
  }
  return [];
}

function _validateNext(next, path, add, schema) {
  if (typeof next === 'string') {
    if (!next.trim()) {
      add(path, 'missing_next', 'next 不能为空');
    }
    return;
  }
  if (Array.isArray(next)) {
    if (!next.length) {
      add(path, 'invalid_next', 'next 数组不能为空');
    }
    if (next.length > 5) {
      add(path, 'too_many_edges', '同一节点最多配置 5 条连线');
    }
    next.forEach((edge, i) => _validateNext(edge, `${path}[${i}]`, add, schema));
    return;
  }
  if (_isObj(next)) {
    if (typeof next.to !== 'string' || !next.to.trim()) {
      add(`${path}.to`, 'missing_next', '连线 next.to 不能为空');
    }
    if (next.when !== undefined) {
      _validateCondition(next.when, schema, `${path}.when`, 0, add);
    }
    return;
  }
  add(path, 'invalid_next', 'next 必须是节点 id、{to, when} 或连线数组');
}

function _validateTimeout(timeout, path, add) {
  if (timeout === undefined || timeout === null) {
    return;
  }
  if (!_isObj(timeout)) {
    add(path, 'invalid_timeout', 'timeout 必须是对象');
    return;
  }
  const hours = Number(timeout.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
    add(`${path}.hours`, 'invalid_timeout_hours', '超时时间必须是 1–720 之间的整数小时');
  }
  if (!TIMEOUT_ACTIONS.includes(timeout.action)) {
    add(`${path}.action`, 'invalid_timeout_action', `超时动作只能是 ${TIMEOUT_ACTIONS.join(' / ')}`);
    return;
  }
  if (timeout.action === 'escalate') {
    if (!_isObj(timeout.escalateTo)) {
      add(`${path}.escalateTo`, 'missing_escalate_target', '升级动作必须配置 escalateTo');
    } else {
      _validateApproverRule(timeout.escalateTo, `${path}.escalateTo`, add);
    }
  }
}

function _validateWithdraw(withdraw, path, add) {
  if (withdraw === undefined || withdraw === null) {
    return;
  }
  if (!_isObj(withdraw)) {
    add(path, 'invalid_withdraw', 'withdraw 必须是对象');
    return;
  }
  if (withdraw.enabled !== undefined && typeof withdraw.enabled !== 'boolean') {
    add(`${path}.enabled`, 'invalid_withdraw', 'withdraw.enabled 必须是布尔值');
  }
  if (withdraw.before !== undefined && !WITHDRAW_BEFORE.includes(withdraw.before)) {
    add(`${path}.before`, 'invalid_withdraw_before', `before 只能是 ${WITHDRAW_BEFORE.join(' / ')}`);
  }
}

function _validateTransfer(transfer, path, add) {
  if (transfer === undefined || transfer === null) {
    return;
  }
  if (!_isObj(transfer)) {
    add(path, 'invalid_transfer', 'transfer 必须是对象');
    return;
  }
  if (transfer.enabled !== undefined && typeof transfer.enabled !== 'boolean') {
    add(`${path}.enabled`, 'invalid_transfer', 'transfer.enabled 必须是布尔值');
  }
  if (transfer.enabled) {
    const roles = transfer.roles;
    if (!Array.isArray(roles) || roles.length === 0) {
      add(`${path}.roles`, 'empty_transfer_roles', '开启转交时必须配置至少一个允许角色');
    } else {
      roles.forEach((r, i) => {
        if (!ROLES.includes(r)) {
          add(`${path}.roles[${i}]`, 'unknown_role', `未知角色：${r}`);
        }
      });
    }
  }
}

/**
 * 统一流程校验（保存 / 发布 / 导入共用）
 * @param {object|string} definition
 * @param {{bizType?:string, flowCode?:string}} [opts]
 * @returns {{ok:boolean, schemaVersion:number, legacy:boolean, errors:Array, warnings:Array}}
 */
function validateFlow(definition, opts) {
  const options = opts || {};
  const errors = [];
  const warnings = [];
  const add = (path, code, message, nodeId) => {
    const item = { path: path || '', code, message };
    if (nodeId) {
      item.nodeId = nodeId;
    }
    errors.push(item);
  };

  const parsed = parseDefinition(definition);
  if (!parsed.ok) {
    return { ok: false, schemaVersion: 0, legacy: false, errors: parsed.errors, warnings };
  }
  const def = parsed.definition;

  // legacy：沿用引擎 v1 规则校验，保持历史语义
  if (parsed.legacy) {
    try {
      const engine = require('./approval-engine');
      const r = engine.validateDefinition(def, { bizType: options.bizType });
      r.errors.forEach(e => add(e.path, e.code, e.message));
    } catch (err) {
      add('', 'validator_unavailable', `规则校验器不可用：${err.message}`);
    }
    if (!Array.isArray(def.rules) || def.rules.length === 0) {
      warnings.push({ path: 'rules', code: 'empty_rules', message: '规则为空：所有事件将按 defaultAction 处理' });
    }
    return { ok: errors.length === 0, schemaVersion: SCHEMA_VERSION, legacy: true, errors, warnings };
  }

  if (!isNodesFlow(def)) {
    add('nodes', 'missing_nodes', '节点式流程必须提供 nodes 数组');
    return { ok: false, schemaVersion: SCHEMA_VERSION, legacy: false, errors, warnings };
  }
  if (def.schemaVersion !== SCHEMA_VERSION) {
    add('schemaVersion', 'invalid_schema_version', `schemaVersion 必须为 ${SCHEMA_VERSION}`);
  }
  const flowCode = def.flowCode || options.flowCode;
  if (flowCode !== undefined && (typeof flowCode !== 'string' || !flowCode.trim())) {
    add('flowCode', 'invalid_flow_code', 'flowCode 必须是非空字符串');
  }
  const nodes = def.nodes;
  if (!Array.isArray(nodes) || nodes.length > MAX_NODES) {
    add('nodes', 'too_many_nodes', `节点数量不能超过 ${MAX_NODES}`);
  }
  const schema = _factSchema(options.bizType || def.bizType);
  const byId = new Map();
  let startCount = 0;
  let endCount = 0;
  let approvalCount = 0;

  nodes.forEach((node, i) => {
    const p = `nodes[${i}]`;
    if (!_isObj(node)) {
      add(p, 'invalid_node', '节点必须是对象');
      return;
    }
    const nodeId = typeof node.id === 'string' ? node.id.trim() : '';
    if (!nodeId) {
      add(`${p}.id`, 'missing_node_id', '节点 id 必填');
    } else if (byId.has(nodeId)) {
      add(`${p}.id`, 'duplicate_node_id', `节点 id 重复：${nodeId}`, nodeId);
    } else {
      byId.set(nodeId, node);
    }
    if (!NODE_TYPES.includes(node.type)) {
      add(`${p}.type`, 'invalid_node_type', `节点类型只能是 ${NODE_TYPES.join(' / ')}`, nodeId || undefined);
      return;
    }
    if (node.type === 'start') {
      startCount += 1;
      if (startCount > 1) {
        add(`${p}.type`, 'duplicate_start', '只能有一个开始节点', nodeId || undefined);
      }
      if (node.next === undefined) {
        add(`${p}.next`, 'missing_next', '开始节点必须配置 next', nodeId || undefined);
      } else {
        _validateNext(node.next, `${p}.next`, add, schema);
      }
    } else if (node.type === 'end') {
      endCount += 1;
      if (endCount > 1) {
        add(`${p}.type`, 'duplicate_end', '只能有一个结束节点', nodeId || undefined);
      }
      if (node.next !== undefined && node.next !== null && node.next !== '') {
        add(`${p}.next`, 'end_has_next', '结束节点不能配置 next', nodeId || undefined);
      }
    } else {
      approvalCount += 1;
      if (typeof node.name !== 'string' || !node.name.trim()) {
        add(`${p}.name`, 'missing_node_name', '审批节点名称必填', nodeId || undefined);
      }
      _validateApprovers(node.approvers, `${p}.approvers`, add);
      if (node.condition !== undefined) {
        _validateCondition(node.condition, schema, `${p}.condition`, 0, add);
      }
      _validateTimeout(node.timeout, `${p}.timeout`, add);
      _validateWithdraw(node.withdraw, `${p}.withdraw`, add);
      _validateTransfer(node.transfer, `${p}.transfer`, add);
      if (node.next === undefined) {
        add(`${p}.next`, 'missing_next', '审批节点必须配置 next', nodeId || undefined);
      } else {
        _validateNext(node.next, `${p}.next`, add, schema);
      }
    }
  });

  if (startCount !== 1) {
    add('nodes', 'missing_start', `必须且只能有 1 个开始节点（当前 ${startCount}）`);
  }
  if (endCount !== 1) {
    add('nodes', 'missing_end', `必须且只能有 1 个结束节点（当前 ${endCount}）`);
  }
  if (approvalCount === 0) {
    add('nodes', 'missing_approval', '至少需要 1 个审批节点');
  }

  // 引用存在性
  byId.forEach((node, id) => {
    _nextTargets(node.next).forEach(target => {
      if (!byId.has(target)) {
        add(`nodes[${id}].next`, 'unknown_next', `next 指向不存在的节点：${target}`, id);
      }
    });
  });

  // 可达性 + 环检测（从唯一 start 出发）
  const start = [...byId.values()].find(n => n.type === 'start');
  if (start) {
    const WHITE = 0;
    const GRAY = 1;
    const BLACK = 2;
    const color = new Map();
    byId.forEach((_, id) => color.set(id, WHITE));
    const stack = [];
    let cycleNode = null;
    const visit = id => {
      color.set(id, GRAY);
      stack.push(id);
      const node = byId.get(id);
      _nextTargets(node.next).forEach(target => {
        if (!byId.has(target)) {
          return;
        }
        if (color.get(target) === GRAY) {
          cycleNode = target;
        } else if (color.get(target) === WHITE) {
          visit(target);
        }
      });
      stack.pop();
      color.set(id, BLACK);
    };
    visit(start.id);
    if (cycleNode) {
      add('nodes', 'cycle_detected', `流程存在环：节点 ${cycleNode} 形成循环`, cycleNode);
    }
    byId.forEach((node, id) => {
      if (color.get(id) === WHITE) {
        add(`nodes[${id}]`, 'unreachable_node', `节点不可达：${id}`, id);
      }
    });
  }

  if (def.match !== undefined) {
    _validateCondition(def.match, schema, 'match', 0, add);
  }

  return { ok: errors.length === 0, schemaVersion: SCHEMA_VERSION, legacy: false, errors, warnings };
}

/* ========================================================================== */
/* 模板校验                                                                   */
/* ========================================================================== */

function normalizeChannels(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(',');
  const out = list.map(s => String(s).trim()).filter(s => CHANNELS.includes(s));
  return [...new Set(out)].join(',') || 'inapp';
}

/**
 * 消息模板校验
 * @param {{code:string, category?:string, titleTpl:string, bodyTpl?:string,
 *          channels?:string|string[], recipients?:string|string[], enabled?:boolean}} tpl
 * @param {{strictVars?:boolean}} [opts]
 * @returns {{ok:boolean, errors:Array, warnings:Array, channels:string, recipients:string[]}}
 */
function validateTemplate(tpl, opts) {
  const options = opts || {};
  const errors = [];
  const warnings = [];
  const add = (path, code, message) => errors.push({ path, code, message });

  if (!_isObj(tpl)) {
    add('', 'invalid_template', '模板必须是对象');
    return { ok: false, errors, warnings, channels: 'inapp', recipients: [] };
  }
  const code = String(tpl.code || '').trim();
  if (!code) {
    add('code', 'missing_code', '模板编码 code 必填');
  }
  if (typeof tpl.titleTpl !== 'string' || !tpl.titleTpl.trim()) {
    add('titleTpl', 'missing_title', '标题模板 titleTpl 必填');
  } else if (tpl.titleTpl.length > 200) {
    add('titleTpl', 'title_too_long', '标题模板长度不能超过 200');
  }
  if (tpl.bodyTpl !== undefined && typeof tpl.bodyTpl !== 'string') {
    add('bodyTpl', 'invalid_body', '正文模板必须是字符串');
  } else if (String(tpl.bodyTpl || '').length > 2000) {
    add('bodyTpl', 'body_too_long', '正文模板长度不能超过 2000');
  }

  const rawChannels = Array.isArray(tpl.channels) ? tpl.channels : String(tpl.channels || 'inapp').split(',');
  rawChannels
    .map(s => String(s).trim())
    .filter(Boolean)
    .forEach(c => {
      if (!CHANNELS.includes(c)) {
        add('channels', 'invalid_channel', `不支持的渠道：${c}（支持 ${CHANNELS.join(' / ')}）`);
      }
    });
  const channels = normalizeChannels(tpl.channels);

  const recipients = (Array.isArray(tpl.recipients) ? tpl.recipients : String(tpl.recipients || '').split(','))
    .map(s => String(s).trim())
    .filter(Boolean);
  const allowedRecipients = new Set(['initiator', 'approver', 'transferFrom', 'transferTo', ...ROLES]);
  recipients.forEach(r => {
    if (!allowedRecipients.has(r)) {
      add('recipients', 'invalid_recipient', `不支持的接收对象：${r}`);
    }
  });

  const strict = options.strictVars !== undefined ? !!options.strictVars : TEMPLATE_SCENES.includes(code);
  const used = [...new Set([...extractVars(tpl.titleTpl), ...extractVars(tpl.bodyTpl)])];
  used.forEach(v => {
    if (strict) {
      if (!APPROVAL_TEMPLATE_VARS.has(v)) {
        add('titleTpl/bodyTpl', 'unknown_variable', `模板变量不在白名单：${v}`);
      }
    } else if (!APPROVAL_TEMPLATE_VARS.has(v) && !/^[A-Za-z_][\w.]*$/.test(v)) {
      warnings.push({ path: 'bodyTpl', code: 'unknown_variable', message: `模板变量格式可疑：${v}` });
    }
  });

  return { ok: errors.length === 0, errors, warnings, channels, recipients };
}

/* ========================================================================== */
/* 配置导出 / 导入                                                            */
/* ========================================================================== */

/**
 * 生成配置导出包
 * @param {{flows?:Array, templates?:Array, appVersion?:string}} input
 */
function buildExportPackage(input) {
  const data = input || {};
  const flows = (Array.isArray(data.flows) ? data.flows : []).map(f => {
    const parsed = parseDefinition(f.definition !== undefined ? f.definition : f.definitionJson);
    return {
      flowCode: f.flowCode,
      bizType: f.bizType || '',
      name: f.name || f.flowCode,
      status: f.status === 'disabled' ? 'disabled' : 'active',
      version: Number(f.version) || 0,
      definition: parsed.definition
    };
  });
  const templates = (Array.isArray(data.templates) ? data.templates : []).map(t => ({
    code: t.code,
    category: t.category || 'system',
    titleTpl: t.titleTpl,
    bodyTpl: t.bodyTpl,
    channels: normalizeChannels(t.channels),
    recipients: String(t.recipients || ''),
    pagePath: t.pagePath || '',
    enabled: t.enabled === undefined ? true : !!t.enabled
  }));
  const pkg = {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: data.appVersion || null,
    flows,
    templates
  };
  pkg.checksum = checksumOf({ flows, templates });
  return pkg;
}

/**
 * 校验导入包（不落库）
 * @returns {{ok:boolean, errors:Array, flows:Array, templates:Array, checksumMatched:boolean}}
 */
function verifyImportPackage(pkg) {
  const errors = [];
  const add = (path, code, message) => errors.push({ path, code, message });
  if (!_isObj(pkg)) {
    return {
      ok: false,
      errors: [{ path: '', code: 'invalid_package', message: '导入包必须是 JSON 对象' }],
      flows: [],
      templates: [],
      checksumMatched: false
    };
  }
  if (Number(pkg.schemaVersion) !== SCHEMA_VERSION) {
    add('schemaVersion', 'unsupported_schema', `不支持的导入包版本：${pkg.schemaVersion}（需要 ${SCHEMA_VERSION}）`);
  }
  const flows = Array.isArray(pkg.flows) ? pkg.flows : [];
  const templates = Array.isArray(pkg.templates) ? pkg.templates : [];
  if (!flows.length && !templates.length) {
    add('', 'empty_package', '导入包不包含任何流程或模板');
  }
  let checksumMatched = false;
  if (typeof pkg.checksum === 'string' && pkg.checksum) {
    checksumMatched = pkg.checksum === checksumOf({ flows, templates });
    if (!checksumMatched) {
      add('checksum', 'checksum_mismatch', '配置包校验和不匹配，文件可能被修改');
    }
  }

  const seenFlows = new Set();
  flows.forEach((f, i) => {
    const p = `flows[${i}]`;
    if (!_isObj(f)) {
      add(p, 'invalid_flow', '流程项必须是对象');
      return;
    }
    const code = String(f.flowCode || '').trim();
    if (!code) {
      add(`${p}.flowCode`, 'missing_flow_code', 'flowCode 必填');
    } else if (seenFlows.has(code)) {
      add(`${p}.flowCode`, 'duplicate_flow_code', `导入包内 flowCode 重复：${code}`);
    } else {
      seenFlows.add(code);
    }
    const check = validateFlow(f.definition, { bizType: f.bizType, flowCode: code });
    check.errors.forEach(e => add(`${p}.definition.${e.path}`.replace(/\.$/, ''), e.code, e.message, e.nodeId));
  });

  const seenTpl = new Set();
  templates.forEach((t, i) => {
    const p = `templates[${i}]`;
    if (!_isObj(t)) {
      add(p, 'invalid_template', '模板项必须是对象');
      return;
    }
    const code = String(t.code || '').trim();
    if (!code) {
      add(`${p}.code`, 'missing_code', '模板编码必填');
    } else if (seenTpl.has(code)) {
      add(`${p}.code`, 'duplicate_code', `导入包内模板编码重复：${code}`);
    } else {
      seenTpl.add(code);
    }
    const check = validateTemplate(t);
    check.errors.forEach(e => add(`${p}.${e.path}`, e.code, e.message));
  });

  return {
    ok: errors.length === 0,
    errors,
    flows: flows.map(f => ({
      flowCode: f.flowCode,
      bizType: f.bizType || '',
      name: f.name || f.flowCode,
      status: f.status === 'disabled' ? 'disabled' : 'active',
      version: Number(f.version) || 0,
      definition: f.definition
    })),
    templates: templates.map(t => ({
      code: t.code,
      category: t.category || 'system',
      titleTpl: t.titleTpl,
      bodyTpl: t.bodyTpl || '',
      channels: normalizeChannels(t.channels),
      recipients: Array.isArray(t.recipients) ? t.recipients.join(',') : String(t.recipients || ''),
      pagePath: t.pagePath || '',
      enabled: t.enabled === undefined ? true : !!t.enabled
    })),
    checksumMatched
  };
}

module.exports = {
  SCHEMA_VERSION,
  NODE_TYPES,
  APPROVER_TYPES,
  APPROVER_MODES,
  TIMEOUT_ACTIONS,
  WITHDRAW_BEFORE,
  FLOW_STATUS,
  CHANNELS,
  ROLES,
  TEMPLATE_SCENES,
  APPROVAL_TEMPLATE_VARS,
  SCENE_DEFAULT_RECIPIENTS,
  MAX_NODES,
  MAX_APPROVER_RULES,
  MAX_CONDITION_DEPTH,
  OPS,
  OP_ALIASES,
  normalizeOp,
  stableStringify,
  checksumOf,
  extractVars,
  renderTemplate,
  previewTemplate,
  dedupeKeyOf,
  parseDefinition,
  migrateV1,
  isNodesFlow,
  validateFlow,
  normalizeChannels,
  validateTemplate,
  buildExportPackage,
  verifyImportPackage
};
