'use strict';

/**
 * src/controllers/approval.js —— 审批流 / 消息模板 / 退款申请（后台运维侧）
 * 路径：
 *   /v1/approval/flows         流程定义与版本（草稿保存 / 发布）
 *   /v1/approval/instances     审批实例（只读）
 *   /v1/message-templates      消息模板
 *    */
const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { success, parsePage, pagedSuccess } = require('../utils/response');
const { idByCtx, nowMs } = require('../config');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const notify = require('../services/notify');
const approvalEngine = require('../services/approval-engine');
const approvalConfig = require('../services/approval-config');

const _ts = () => BigInt(nowMs());

function _checksum(text) {
  return crypto
    .createHash('sha256')
    .update(String(text || ''))
    .digest('hex');
}

function _parseJson(text) {
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/** 微信公众号/小程序模板渠道归一：只保留 inapp / wx */
function _normalizeChannels(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(',');
  const allowed = ['inapp', 'wx'];
  const out = list.map(s => String(s).trim()).filter(s => allowed.includes(s));
  return [...new Set(out)].join(',') || 'inapp';
}

/* ==================== 审批流程定义 ==================== */

const listFlows = async ctx => {
  const rows = await prisma.approvalFlowDef.findMany({ orderBy: { updatedAt: 'desc' } });
  const data = [];
  for (const row of rows) {
    const active = row.activeVersion
      ? await prisma.approvalFlowVersion.findUnique({
          where: { flowCode_version: { flowCode: row.flowCode, version: row.activeVersion } }
        })
      : null;
    const latest = await prisma.approvalFlowVersion.findFirst({
      where: { flowCode: row.flowCode },
      orderBy: { version: 'desc' },
      select: { version: true, schemaVersion: true }
    });
    const activeParsed = active ? approvalConfig.parseDefinition(active.definitionJson) : null;
    const activeDef = activeParsed && activeParsed.ok ? activeParsed.definition : null;
    const flowType = activeParsed ? (activeParsed.legacy ? 'legacy' : 'nodes') : null;
    data.push({
      ...row,
      latestVersion: latest ? latest.version : 0,
      latestSchemaVersion: latest ? latest.schemaVersion : 0,
      activeDefinition: activeDef,
      flowType,
      // 生效模式：shadow（影子，只记录） / enforce（正式，可自动通过）；节点式为 enforce
      mode: activeDef ? (flowType === 'nodes' || activeDef.mode === 'enforce' ? 'enforce' : 'shadow') : null
    });
  }
  return success(ctx, data);
};

const getFlow = async ctx => {
  const flowCode = String(ctx.params.flowCode || '');
  const def = await prisma.approvalFlowDef.findUnique({ where: { flowCode } });
  if (!def) {
    throw new BusinessError('NOT_FOUND', '审批流程不存在');
  }
  const versions = await prisma.approvalFlowVersion.findMany({
    where: { flowCode },
    orderBy: { version: 'desc' }
  });
  const active = def.activeVersion ? versions.find(v => v.version === def.activeVersion) || null : null;
  const activeParsed = active ? approvalConfig.parseDefinition(active.definitionJson) : null;
  return success(ctx, {
    ...def,
    activeDefinition: activeParsed && activeParsed.ok ? activeParsed.definition : null,
    flowType: activeParsed ? (activeParsed.legacy ? 'legacy' : 'nodes') : null,
    versions: versions.map(v => {
      const parsed = approvalConfig.parseDefinition(v.definitionJson);
      return {
        id: v.id,
        version: v.version,
        checksum: v.checksum,
        schemaVersion: v.schemaVersion,
        status: v.status,
        changeNote: v.changeNote,
        createdBy: v.createdBy,
        publishedBy: v.publishedBy,
        publishedAt: v.publishedAt,
        definition: parsed.ok ? parsed.definition : _parseJson(v.definitionJson),
        legacy: parsed.legacy,
        nodesFlow: parsed.ok ? approvalConfig.isNodesFlow(parsed.definition) : false
      };
    })
  });
};

/**
 * 保存草稿：每次保存新增一个版本号（不改变 activeVersion，需显式 publish 才生效）
 * body: { name, bizType, status, definition }
 */
const saveFlow = async ctx => {
  const flowCode = String(ctx.params.flowCode || '').trim();
  const b = ctx.request.body || {};
  if (!flowCode) {
    throw new BusinessError('VALIDATION_ERROR', 'flowCode 必填');
  }
  if (!b.definition || typeof b.definition !== 'object') {
    throw new BusinessError('VALIDATION_ERROR', 'definition 必须是 JSON 对象');
  }
  const bizType = String(b.bizType || flowCode.split('_')[0] || 'general');
  const parsed = approvalConfig.parseDefinition(b.definition);
  if (!parsed.ok) {
    throw new BusinessError('VALIDATION_ERROR', '流程定义 JSON 无法解析', { errors: parsed.errors });
  }
  // 统一校验：v1 走规则校验；v2 走结构/审批人/条件/超时/撤回/转交校验
  const validation = approvalConfig.validateFlow(parsed.definition, { bizType, flowCode });
  if (!validation.ok) {
    const brief = validation.errors
      .slice(0, 5)
      .map(e => `${e.path || 'definition'} ${e.message}`)
      .join('；');
    throw new BusinessError('VALIDATION_ERROR', `配置校验未通过：${brief}`, { errors: validation.errors });
  }
  const definitionJson = JSON.stringify(parsed.definition);
  if (definitionJson.length > 20000) {
    throw new BusinessError('VALIDATION_ERROR', 'definition 过大（上限 20KB）');
  }

  const old = await prisma.approvalFlowDef.findUnique({ where: { flowCode } });
  const latest = await prisma.approvalFlowVersion.findFirst({
    where: { flowCode },
    orderBy: { version: 'desc' },
    select: { version: true }
  });
  const nextVersion = (latest ? latest.version : 0) + 1;
  const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';

  const def = await prisma.approvalFlowDef.upsert({
    where: { flowCode },
    create: {
      id: idByCtx('apprFlow', 12, nanoid),
      flowCode,
      bizType: String(b.bizType || flowCode.split('_')[0] || 'general'),
      name: String(b.name || flowCode),
      status: b.status === 'disabled' ? 'disabled' : 'active',
      activeVersion: 0,
      updatedBy: actor,
      ts: _ts()
    },
    update: {
      // 首次保存时 old 为 null：回退到本次提交值，避免 update 分支提前求值报错
      bizType: b.bizType ? String(b.bizType) : old ? old.bizType : bizType,
      name: b.name ? String(b.name) : old ? old.name : flowCode,
      status: b.status ? (b.status === 'disabled' ? 'disabled' : 'active') : old ? old.status : 'active',
      updatedBy: actor,
      ts: _ts()
    }
  });

  const version = await prisma.approvalFlowVersion.create({
    data: {
      id: idByCtx('apprVer', 12, nanoid),
      flowCode,
      version: nextVersion,
      definitionJson,
      checksum: _checksum(definitionJson),
      schemaVersion: parsed.legacy ? 1 : approvalConfig.SCHEMA_VERSION,
      status: 'draft',
      changeNote: b.changeNote ? String(b.changeNote).slice(0, 200) : null,
      createdBy: actor,
      publishedBy: null,
      // 不显式写 publishedAt：该列 NOT NULL 且 @default(now())，显式传 null 会被 Prisma 拒绝
      // （会把「保存草稿」变成 500）。是否已发布只看 status（draft / published）。
      ts: _ts()
    }
  });

  await audit({
    ctx,
    module: 'approval',
    action: 'APPROVAL_FLOW_SAVE',
    targetType: 'approval_flow',
    targetId: flowCode,
    detail: { version: nextVersion, checksum: version.checksum, schemaVersion: version.schemaVersion }
  });
  return success(ctx, {
    flowCode,
    version: nextVersion,
    checksum: version.checksum,
    schemaVersion: version.schemaVersion,
    legacy: parsed.legacy,
    activeVersion: def.activeVersion,
    warnings: validation.warnings
  });
};

/** 发布指定版本（缺省取最新草稿）；发布后新事件即按该版本判定 */
const publishFlow = async ctx => {
  const flowCode = String(ctx.params.flowCode || '').trim();
  const b = ctx.request.body || {};
  const def = await prisma.approvalFlowDef.findUnique({ where: { flowCode } });
  if (!def) {
    throw new BusinessError('NOT_FOUND', '审批流程不存在');
  }
  let target;
  if (b.version !== undefined && b.version !== null) {
    target = await prisma.approvalFlowVersion.findUnique({
      where: { flowCode_version: { flowCode, version: Number(b.version) } }
    });
  } else {
    // 缺省只认「草稿」。历史上各版本都被标成 published（保存时误写 publishedAt），
    // 若仍用 orderBy version desc 取最新，会把最新一版悄悄顶回生效位；
    // 而最新一版常常是 legacy 迁移产物（flowType=legacy）→ 流程退回影子模式空跑。
    target = await prisma.approvalFlowVersion.findFirst({
      where: { flowCode, status: 'draft' },
      orderBy: { version: 'desc' }
    });
    if (!target) {
      throw new BusinessError(
        'VALIDATION_ERROR',
        '没有待发布的草稿版本。请先在「可视化配置」里保存草稿，或在版本历史中显式指定要发布的版本号。'
      );
    }
  }
  if (!target) {
    throw new BusinessError('NOT_FOUND', '待发布版本不存在');
  }
  // 未显式指定版本时，若「最新草稿」比当前生效版还旧，发布等于回退流程
  // （历史遗留：v1–v14 都还是 draft 状态，直接调 API 会把它们顶到生效位）
  if ((b.version === undefined || b.version === null) && Number(target.version) <= Number(def.activeVersion || 0)) {
    throw new BusinessError(
      'VALIDATION_ERROR',
      `库中最新草稿是 v${target.version}，并不比当前生效版 v${def.activeVersion || 0} 新，发布它会让流程回退。` +
        '请先在「可视化配置」里保存一次草稿，或显式指定要发布的版本号。'
    );
  }
  // 发布前再校验一次：防止历史草稿绕过保存期校验直接生效
  const publishParsed = approvalConfig.parseDefinition(target.definitionJson);
  if (!publishParsed.ok) {
    throw new BusinessError('VALIDATION_ERROR', '该版本 definition 不是合法 JSON，无法发布');
  }
  const publishCheck = approvalConfig.validateFlow(publishParsed.definition, {
    bizType: def.bizType,
    flowCode
  });
  if (!publishCheck.ok) {
    const brief = publishCheck.errors
      .slice(0, 5)
      .map(e => `${e.path || 'definition'} ${e.message}`)
      .join('；');
    throw new BusinessError('VALIDATION_ERROR', `配置校验未通过，禁止发布：${brief}`, { errors: publishCheck.errors });
  }
  const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';

  const [row] = await prisma.$transaction([
    prisma.approvalFlowDef.update({
      where: { flowCode },
      data: { activeVersion: target.version, status: 'active', updatedBy: actor, ts: _ts() }
    }),
    prisma.approvalFlowVersion.update({
      where: { id: target.id },
      data: { status: 'published', publishedBy: actor, publishedAt: new Date(), ts: _ts() }
    })
  ]);

  await audit({
    ctx,
    module: 'approval',
    action: 'APPROVAL_FLOW_PUBLISH',
    targetType: 'approval_flow',
    targetId: flowCode,
    detail: { version: target.version, checksum: target.checksum }
  });
  return success(ctx, { flowCode, activeVersion: row.activeVersion });
};

/* ==================== 审批实例 ==================== */

const listInstances = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = {};
  if (ctx.query.status) {
    where.status = String(ctx.query.status);
  }
  if (ctx.query.bizType) {
    where.bizType = String(ctx.query.bizType);
  }
  if (ctx.query.bizId) {
    where.bizId = String(ctx.query.bizId);
  }
  if (ctx.query.flowCode) {
    where.flowCode = String(ctx.query.flowCode);
  }
  const [rows, total] = await Promise.all([
    prisma.approvalInstance.findMany({ where, skip, take, orderBy: { startedAt: 'desc' } }),
    prisma.approvalInstance.count({ where })
  ]);
  return pagedSuccess(
    ctx,
    rows.map(r => ({ ...r, facts: _parseJson(r.factsJson) })),
    total,
    page,
    pageSize
  );
};

const getInstance = async ctx => {
  const row = await prisma.approvalInstance.findUnique({ where: { id: String(ctx.params.id) } });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '审批实例不存在');
  }
  const [tasks, ruleLogs] = await Promise.all([
    prisma.approvalTask.findMany({ where: { instanceId: row.id }, orderBy: { ts: 'asc' } }),
    prisma.approvalRuleLog.findMany({ where: { instanceId: row.id }, orderBy: { ts: 'asc' } })
  ]);
  return success(ctx, {
    ...row,
    facts: _parseJson(row.factsJson),
    snapshot: _parseJson(row.snapshotJson),
    tasks,
    ruleLogs
  });
};

/* ==================== 消息模板 ==================== */

const _normalizeRecipients = input => {
  const list = Array.isArray(input) ? input : String(input || '').split(',');
  return [...new Set(list.map(s => String(s).trim()).filter(Boolean))].join(',');
};

/** 模板历史快照 */
async function _appendTemplateVersion(code, snapshot, actor, changeNote) {
  const latest = await prisma.messageTemplateVersion.findFirst({
    where: { code },
    orderBy: { version: 'desc' },
    select: { version: true }
  });
  const nextVersion = (latest ? latest.version : 0) + 1;
  return prisma.messageTemplateVersion.create({
    data: {
      id: idByCtx('msgTplVer', 12, nanoid),
      code,
      version: nextVersion,
      category: snapshot.category || 'system',
      titleTpl: snapshot.titleTpl,
      bodyTpl: snapshot.bodyTpl || '',
      channels: snapshot.channels || 'inapp',
      recipients: snapshot.recipients || '',
      pagePath: snapshot.pagePath || null,
      enabled: snapshot.enabled === undefined ? true : !!snapshot.enabled,
      changeNote: changeNote || null,
      createdBy: actor || null,
      ts: _ts()
    }
  });
}

const listTemplates = async ctx => {
  const rows = await prisma.messageTemplate.findMany({ orderBy: { code: 'asc' } });
  const codes = rows.map(r => r.code);
  const latest = codes.length
    ? await prisma.messageTemplateVersion.findMany({
        where: { code: { in: codes } },
        orderBy: { version: 'desc' },
        select: { code: true, version: true }
      })
    : [];
  const latestMap = new Map();
  latest.forEach(v => {
    if (!latestMap.has(v.code)) {
      latestMap.set(v.code, v.version);
    }
  });
  return success(
    ctx,
    rows.map(r => ({ ...r, latestVersion: latestMap.get(r.code) || 0 }))
  );
};

/** 保存模板（不存在则创建），同时追加版本快照；渠道仅接受 inapp / wx */
const updateTemplate = async ctx => {
  const code = String(ctx.params.code || '').trim();
  const b = ctx.request.body || {};
  if (!code) {
    throw new BusinessError('VALIDATION_ERROR', 'code 必填');
  }
  const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
  const data = {
    category: b.category ? String(b.category) : 'system',
    titleTpl: b.titleTpl !== undefined ? String(b.titleTpl) : '',
    bodyTpl: b.bodyTpl !== undefined ? String(b.bodyTpl) : '',
    channels: _normalizeChannels(b.channels),
    recipients: _normalizeRecipients(b.recipients),
    pagePath: b.pagePath ? String(b.pagePath) : null,
    enabled: b.enabled === undefined ? true : !!b.enabled,
    updatedBy: actor,
    ts: _ts()
  };
  const check = approvalConfig.validateTemplate(Object.assign({ code }, data));
  if (!check.ok) {
    const brief = check.errors
      .slice(0, 5)
      .map(e => `${e.path} ${e.message}`)
      .join('；');
    throw new BusinessError('VALIDATION_ERROR', `模板校验未通过：${brief}`, { errors: check.errors });
  }
  const row = await prisma.messageTemplate.upsert({
    where: { code },
    create: { id: idByCtx('msgTpl', 12, nanoid), code, ...data },
    update: data
  });
  const version = await _appendTemplateVersion(
    code,
    data,
    actor,
    b.changeNote ? String(b.changeNote).slice(0, 200) : null
  );
  await audit({
    ctx,
    module: 'message',
    action: 'MESSAGE_TEMPLATE_SAVE',
    targetType: 'message_template',
    targetId: code,
    detail: { version: version.version, channels: data.channels, recipients: data.recipients }
  });
  return success(ctx, Object.assign(row, { version: version.version, warnings: check.warnings }));
};

/** 模板版本历史 */
const listTemplateVersions = async ctx => {
  const code = String(ctx.params.code || '').trim();
  const rows = await prisma.messageTemplateVersion.findMany({
    where: { code },
    orderBy: { version: 'desc' }
  });
  return success(ctx, rows);
};

/** 模板实时预览：body 可传 titleTpl/bodyTpl/vars，或仅传 vars 预览已保存模板 */
const previewTemplateConfig = async ctx => {
  const code = String(ctx.params.code || '').trim();
  const b = ctx.request.body || {};
  let base;
  if (b.titleTpl !== undefined || b.bodyTpl !== undefined) {
    base = { titleTpl: b.titleTpl || '', bodyTpl: b.bodyTpl || '' };
  } else {
    const tpl = await notify.getTemplate(code);
    if (!tpl) {
      throw new BusinessError('NOT_FOUND', '模板不存在');
    }
    base = { titleTpl: tpl.titleTpl, bodyTpl: tpl.bodyTpl };
  }
  const defaultVars = {
    flowName: '退款审批',
    flowCode: 'refund_approval',
    bizType: 'refund',
    bizId: 'RF20261202001',
    instanceId: 'apprInst_demo',
    nodeId: 'n1',
    nodeName: '部门负责人审批',
    initiator: 'u_001',
    initiatorName: '张三',
    approver: '李四',
    approverName: '李四',
    decision: 'approved',
    reason: '金额超出权限',
    comment: '同意',
    transferFrom: '李四',
    transferTo: '王五',
    remainingHours: 24,
    createdAt: new Date().toISOString(),
    link: '/admin/approval.html'
  };
  const vars = Object.assign({}, defaultVars, b.vars && typeof b.vars === 'object' ? b.vars : {});
  const preview = approvalConfig.previewTemplate(base, vars);
  return success(ctx, Object.assign({ code, vars }, preview));
};

/** 一键启用/停用模板（写版本快照便于追溯） */
const setTemplateEnabled = async ctx => {
  const code = String(ctx.params.code || '').trim();
  const b = ctx.request.body || {};
  if (typeof b.enabled !== 'boolean') {
    throw new BusinessError('VALIDATION_ERROR', 'enabled 必须是布尔值');
  }
  const row = await prisma.messageTemplate.findUnique({ where: { code } });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '模板不存在');
  }
  const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
  const updated = await prisma.messageTemplate.update({
    where: { code },
    data: { enabled: b.enabled, updatedBy: actor, ts: _ts() }
  });
  await _appendTemplateVersion(code, updated, actor, b.enabled ? '启用模板' : '停用模板');
  await audit({
    ctx,
    module: 'message',
    action: b.enabled ? 'MESSAGE_TEMPLATE_ENABLE' : 'MESSAGE_TEMPLATE_DISABLE',
    targetType: 'message_template',
    targetId: code
  });
  return success(ctx, updated);
};

/** 启用历史模板版本（内容回滚，并追加一条新版本记录） */
const activateTemplateVersion = async ctx => {
  const code = String(ctx.params.code || '').trim();
  const version = Number(ctx.params.version);
  if (!Number.isInteger(version) || version < 1) {
    throw new BusinessError('VALIDATION_ERROR', 'version 非法');
  }
  const target = await prisma.messageTemplateVersion.findUnique({
    where: { code_version: { code, version } }
  });
  if (!target) {
    throw new BusinessError('NOT_FOUND', '模板版本不存在');
  }
  const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
  const data = {
    category: target.category,
    titleTpl: target.titleTpl,
    bodyTpl: target.bodyTpl,
    channels: target.channels,
    recipients: target.recipients,
    pagePath: target.pagePath,
    enabled: target.enabled,
    updatedBy: actor,
    ts: _ts()
  };
  const row = await prisma.messageTemplate.update({ where: { code }, data });
  const snap = await _appendTemplateVersion(code, data, actor, `回滚到 v${version}`);
  await audit({
    ctx,
    module: 'message',
    action: 'MESSAGE_TEMPLATE_ACTIVATE_VERSION',
    targetType: 'message_template',
    targetId: code,
    detail: { activatedVersion: version, newVersion: snap.version }
  });
  return success(ctx, Object.assign(row, { activatedVersion: version, version: snap.version }));
};

/* ==================== 渠道投递记录 ==================== */

/**
 * 投递记录列表：按状态 / 渠道 / 时间筛选，返回重试次数与最后错误
 * GET /v1/message-deliveries?status=&channel=&from=&to=&page=&pageSize=
 */
const listDeliveries = async ctx => {
  const { page, pageSize, skip, take } = parsePage(ctx.query);
  const where = {};
  if (ctx.query.status) {
    where.status = String(ctx.query.status);
  }
  if (ctx.query.channel) {
    where.channel = String(ctx.query.channel);
  }
  const from = ctx.query.from ? new Date(String(ctx.query.from)) : null;
  const to = ctx.query.to ? new Date(String(ctx.query.to)) : null;
  if ((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime()))) {
    where.createdAt = {};
    if (from && !Number.isNaN(from.getTime())) {
      where.createdAt.gte = from;
    }
    if (to && !Number.isNaN(to.getTime())) {
      where.createdAt.lte = to;
    }
  }

  const [rows, total] = await Promise.all([
    prisma.messageDelivery.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.messageDelivery.count({ where })
  ]);
  const ids = [...new Set(rows.map(r => r.messageId))];
  const messages = ids.length
    ? await prisma.message.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          type: true,
          title: true,
          userType: true,
          userId: true,
          bizType: true,
          bizId: true,
          pagePath: true
        }
      })
    : [];
  const msgMap = new Map(messages.map(m => [m.id, m]));
  const items = rows.map(r => ({
    id: r.id,
    messageId: r.messageId,
    channel: r.channel,
    status: r.status,
    attempts: r.attempts,
    lastError: r.lastError,
    openid: r.openid,
    scene: r.scene,
    templateId: r.templateId,
    retriedBy: r.retriedBy,
    lastRetryAt: r.lastRetryAt,
    sentAt: r.sentAt,
    nextRetryAt: r.nextRetryAt,
    createdAt: r.createdAt,
    message: msgMap.get(r.messageId) || null
  }));
  return pagedSuccess(ctx, items, total, page, pageSize);
};

/**
 * 手工重投：仅 wx 渠道、非已发送记录；立即执行一次并返回最新状态
 * POST /v1/message-deliveries/:id/retry
 */
const retryDelivery = async ctx => {
  const id = String(ctx.params.id || '').trim();
  if (!id) {
    throw new BusinessError('VALIDATION_ERROR', 'id 必填');
  }
  const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
  const row = await prisma.messageDelivery.findUnique({ where: { id } });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '投递记录不存在');
  }
  if (!['wx', 'feishu', 'email'].includes(String(row.channel || ''))) {
    throw new BusinessError('VALIDATION_ERROR', '该渠道不支持手工重投（支持 wx / feishu / email）');
  }
  if (row.status === 'sent') {
    throw new BusinessError('VALIDATION_ERROR', '该记录已发送成功，无需重投');
  }
  const result = await notify.retryDelivery(id, actor);
  await audit({
    ctx,
    module: 'message',
    action: 'MESSAGE_DELIVERY_RETRY',
    targetType: 'message_delivery',
    targetId: id,
    detail: { messageId: row.messageId, result: result.ok ? 'sent' : result.reason, error: result.error || null }
  });
  return success(ctx, {
    ok: result.ok,
    reason: result.reason || null,
    error: result.error || null,
    delivery: result.delivery
      ? {
          id: result.delivery.id,
          status: result.delivery.status,
          attempts: result.delivery.attempts,
          lastError: result.delivery.lastError,
          sentAt: result.delivery.sentAt,
          nextRetryAt: result.delivery.nextRetryAt
        }
      : null
  });
};

/* ==================== 影子对比统计（只读） ==================== */

// 保护项识别（与 approval-engine 的 guard 文案保持一致，避免改动引擎）
const _GUARD_PATTERNS = {
  cashAmount: /现金\/流水金额/,
  makerChecker: /maker\/checker 未分离/
};

/** 人工最终结果归一：confirmed/converted=通过；rejected/cancelled=驳回；其余=未决 */
function _humanDecision(status) {
  if (status === 'confirmed' || status === 'converted') {
    return 'approve';
  }
  if (status === 'rejected' || status === 'cancelled') {
    return 'reject';
  }
  return 'undecided';
}

/**
 * 影子对比统计（只读，不改任何业务状态）
 * GET /v1/approval/shadow-stats?flowCode=&from=&to=&page=&pageSize=
 *
 * 口径：
 *  - 样本：该 flowCode 下 snapshot 的 mode=shadow 的实例（bizId 去重即实例数）
 *  - 会通过：样本对应任务 decision=approve；其余记「会转人工」
 *  - 命中规则：approval_rule_logs.matched=true 按 rule_id 计数
 *  - 保护项：任务 error_msg 命中金额阈值 / maker-checker / 其它规则异常
 *  - 一致率：(影子通过∩人工通过 + 影子转人工∩人工驳回) ÷ 已决样本
 *  - 分歧：FP=影子会通过但人工驳回（高危）；FN=影子转人工但人工通过（保守）
 */
const shadowStats = async ctx => {
  const flowCode = String(ctx.query.flowCode || 'appointment_created').trim();
  const { page, pageSize, skip, take } = parsePage(ctx.query);
  const from = ctx.query.from ? new Date(String(ctx.query.from)) : null;
  const to = ctx.query.to ? new Date(String(ctx.query.to)) : null;

  const where = { flowCode };
  if ((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime()))) {
    where.startedAt = {};
    if (from && !Number.isNaN(from.getTime())) {
      where.startedAt.gte = from;
    }
    if (to && !Number.isNaN(to.getTime())) {
      where.startedAt.lte = to;
    }
  }

  const insts = await prisma.approvalInstance.findMany({
    where,
    select: {
      id: true,
      bizType: true,
      bizId: true,
      flowVersion: true,
      status: true,
      snapshotJson: true,
      startedAt: true
    }
  });
  // 仅统计 shadow 版本产生的实例；定义缺失时按默认 shadow 处理（与引擎默认一致）
  const shadowInsts = insts.filter(i => {
    if (!i.snapshotJson) {
      return false;
    }
    try {
      const def = JSON.parse(i.snapshotJson);
      return def && typeof def === 'object' ? (def.mode || 'shadow') === 'shadow' : false;
    } catch (_e) {
      return false;
    }
  });

  const ids = shadowInsts.map(i => i.id);
  const tasks = ids.length
    ? await prisma.approvalTask.findMany({
        where: { instanceId: { in: ids } },
        orderBy: { ts: 'asc' },
        select: { instanceId: true, decision: true, ruleId: true, errorMsg: true }
      })
    : [];
  const taskMap = new Map();
  tasks.forEach(t => taskMap.set(t.instanceId, t)); // 后写覆盖 → 取最后一条

  const matchedLogs = ids.length
    ? await prisma.approvalRuleLog.findMany({
        where: { instanceId: { in: ids }, matched: true },
        select: { instanceId: true, ruleId: true }
      })
    : [];
  const ruleHits = new Map();
  matchedLogs.forEach(l => {
    const key = l.ruleId || '(defaultAction)';
    ruleHits.set(key, (ruleHits.get(key) || 0) + 1);
  });

  const apptIds = shadowInsts.filter(i => i.bizType === 'appointment').map(i => i.bizId);
  const appts = apptIds.length
    ? await prisma.appointment.findMany({
        where: { id: { in: apptIds } },
        select: { id: true, appointmentNo: true, status: true, rejectReason: true }
      })
    : [];
  const apptMap = new Map(appts.map(a => [a.id, a]));

  const summary = {
    samples: shadowInsts.length,
    wouldApprove: 0,
    wouldManual: 0,
    decided: 0,
    undecided: 0,
    agree: 0,
    disagree: 0,
    agreeRate: null,
    highRisk: 0,
    conservative: 0,
    guard: { cashAmount: 0, makerChecker: 0, ruleError: 0 }
  };
  const disputes = [];

  for (const inst of shadowInsts) {
    const t = taskMap.get(inst.id) || {};
    const shadowAction = t.decision === 'approve' ? 'approve' : 'manual';
    const errText = t.errorMsg || '';
    let guardType = null;
    if (errText) {
      if (_GUARD_PATTERNS.cashAmount.test(errText)) {
        guardType = 'cashAmount';
      } else if (_GUARD_PATTERNS.makerChecker.test(errText)) {
        guardType = 'makerChecker';
      } else {
        guardType = 'ruleError';
      }
    }
    if (guardType) {
      summary.guard[guardType] += 1;
    }

    if (shadowAction === 'approve') {
      summary.wouldApprove += 1;
    } else {
      summary.wouldManual += 1;
    }

    const appt = inst.bizType === 'appointment' ? apptMap.get(inst.bizId) : null;
    const human = appt ? _humanDecision(appt.status) : 'undecided';
    if (human === 'undecided') {
      summary.undecided += 1;
      continue;
    }
    summary.decided += 1;
    const humanAction = human === 'approve' ? 'approve' : 'manual';
    if (shadowAction === humanAction) {
      summary.agree += 1;
      continue;
    }
    summary.disagree += 1;
    const disputeType = shadowAction === 'approve' ? 'FP' : 'FN';
    if (disputeType === 'FP') {
      summary.highRisk += 1;
    } else {
      summary.conservative += 1;
    }
    disputes.push({
      instanceId: inst.id,
      bizId: inst.bizId,
      appointmentNo: appt ? appt.appointmentNo : null,
      appointmentStatus: appt ? appt.status : null,
      rejectReason: appt ? appt.rejectReason || '' : '',
      shadowAction,
      ruleId: t.ruleId || null,
      guardType,
      humanDecision: human,
      disputeType,
      startedAt: inst.startedAt
    });
  }
  summary.agreeRate = summary.decided ? Math.round((summary.agree / summary.decided) * 1000) / 10 : null;

  disputes.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  const total = disputes.length;
  const items = disputes.slice(skip, skip + take);

  const rules = [...ruleHits.entries()].map(([ruleId, hits]) => ({ ruleId, hits })).sort((a, b) => b.hits - a.hits);

  return success(ctx, {
    flowCode,
    mode: 'shadow',
    range: {
      from: from && !Number.isNaN(from.getTime()) ? from.toISOString() : null,
      to: to && !Number.isNaN(to.getTime()) ? to.toISOString() : null
    },
    summary,
    rules,
    disputes: items,
    meta: {
      page,
      pageSize,
      total,
      pageCount: Math.ceil(total / pageSize) || 0
    }
  });
};

/* ==================== 流程版本 / 启停 / 校验 / 导入导出 ==================== */

const listFlowVersions = async ctx => {
  const flowCode = String(ctx.params.flowCode || '').trim();
  const rows = await prisma.approvalFlowVersion.findMany({
    where: { flowCode },
    orderBy: { version: 'desc' }
  });
  return success(
    ctx,
    rows.map(v => {
      const parsed = approvalConfig.parseDefinition(v.definitionJson);
      return {
        id: v.id,
        version: v.version,
        checksum: v.checksum,
        schemaVersion: v.schemaVersion,
        status: v.status,
        changeNote: v.changeNote,
        createdBy: v.createdBy,
        publishedBy: v.publishedBy,
        publishedAt: v.publishedAt,
        legacy: parsed.legacy,
        // 是否节点式（v2 真流程）：legacy 迁移产物虽然有 nodes，但引擎仍按规则式走影子
        nodesFlow: parsed.ok ? approvalConfig.isNodesFlow(parsed.definition) : false,
        definition: parsed.ok ? parsed.definition : null
      };
    })
  );
};

const getFlowVersion = async ctx => {
  const flowCode = String(ctx.params.flowCode || '').trim();
  const version = Number(ctx.params.version);
  const row = await prisma.approvalFlowVersion.findUnique({
    where: { flowCode_version: { flowCode, version } }
  });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '流程版本不存在');
  }
  const parsed = approvalConfig.parseDefinition(row.definitionJson);
  return success(
    ctx,
    Object.assign({}, row, {
      legacy: parsed.legacy,
      definition: parsed.ok ? parsed.definition : _parseJson(row.definitionJson)
    })
  );
};

/** 一键启用历史版本（等同于发布该版本） */
const activateFlowVersion = async ctx => {
  const flowCode = String(ctx.params.flowCode || '').trim();
  const version = Number(ctx.params.version);
  if (!Number.isInteger(version) || version < 1) {
    throw new BusinessError('VALIDATION_ERROR', 'version 非法');
  }
  const target = await prisma.approvalFlowVersion.findUnique({
    where: { flowCode_version: { flowCode, version } }
  });
  if (!target) {
    throw new BusinessError('NOT_FOUND', '流程版本不存在');
  }
  const def = await prisma.approvalFlowDef.findUnique({ where: { flowCode } });
  if (!def) {
    throw new BusinessError('NOT_FOUND', '审批流程不存在');
  }
  const parsed = approvalConfig.parseDefinition(target.definitionJson);
  if (!parsed.ok) {
    throw new BusinessError('VALIDATION_ERROR', '该版本定义无法解析');
  }
  const check = approvalConfig.validateFlow(parsed.definition, { bizType: def.bizType, flowCode });
  if (!check.ok) {
    throw new BusinessError('VALIDATION_ERROR', '该版本未通过配置校验，禁止启用', { errors: check.errors });
  }
  const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
  const [row] = await prisma.$transaction([
    prisma.approvalFlowDef.update({
      where: { flowCode },
      data: { activeVersion: version, status: 'active', updatedBy: actor, ts: _ts() }
    }),
    prisma.approvalFlowVersion.update({
      where: { id: target.id },
      data: { status: 'published', publishedBy: actor, publishedAt: new Date(), ts: _ts() }
    })
  ]);
  await audit({
    ctx,
    module: 'approval',
    action: 'APPROVAL_FLOW_ACTIVATE_VERSION',
    targetType: 'approval_flow',
    targetId: flowCode,
    detail: { version }
  });
  return success(ctx, { flowCode, activeVersion: row.activeVersion });
};

/** 保存/发布前预检（不落库） */
const validateFlowConfig = async ctx => {
  const flowCode = String(ctx.params.flowCode || '').trim();
  const b = ctx.request.body || {};
  const def = b.definition || b;
  const result = approvalConfig.validateFlow(def, { bizType: b.bizType, flowCode });
  return success(ctx, result);
};

/** 一键启用/停用整个流程 */
const setFlowStatus = async ctx => {
  const flowCode = String(ctx.params.flowCode || '').trim();
  const b = ctx.request.body || {};
  const status = b.status;
  if (!['active', 'disabled'].includes(status)) {
    throw new BusinessError('VALIDATION_ERROR', 'status 只能是 active / disabled');
  }
  const row = await prisma.approvalFlowDef.findUnique({ where: { flowCode } });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '审批流程不存在');
  }
  const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
  const updated = await prisma.approvalFlowDef.update({
    where: { flowCode },
    data: { status, updatedBy: actor, ts: _ts() }
  });
  await audit({
    ctx,
    module: 'approval',
    action: status === 'active' ? 'APPROVAL_FLOW_ENABLE' : 'APPROVAL_FLOW_DISABLE',
    targetType: 'approval_flow',
    targetId: flowCode
  });
  return success(ctx, updated);
};

/** 导出全部流程与模板配置（带 schemaVersion / exportedAt / checksum） */
const exportConfig = async ctx => {
  const defs = await prisma.approvalFlowDef.findMany({ orderBy: { flowCode: 'asc' } });
  const flows = [];
  for (const def of defs) {
    let versionRow = null;
    if (def.activeVersion) {
      versionRow = await prisma.approvalFlowVersion.findUnique({
        where: { flowCode_version: { flowCode: def.flowCode, version: def.activeVersion } }
      });
    }
    if (!versionRow) {
      versionRow = await prisma.approvalFlowVersion.findFirst({
        where: { flowCode: def.flowCode },
        orderBy: { version: 'desc' }
      });
    }
    if (!versionRow) {
      continue;
    }
    flows.push({
      flowCode: def.flowCode,
      bizType: def.bizType,
      name: def.name,
      status: def.status,
      version: versionRow.version,
      definition: _parseJson(versionRow.definitionJson)
    });
  }
  const templates = await prisma.messageTemplate.findMany({ orderBy: { code: 'asc' } });
  const pkg = approvalConfig.buildExportPackage({ flows, templates });
  return success(ctx, pkg);
};

/**
 * 导入配置：默认 dry-run；正式导入支持 skip / overwrite / rename 冲突策略
 * body: { package:{schemaVersion,flows,templates,checksum}, dryRun?:boolean, conflict?:string }
 */
const importConfig = async ctx => {
  const b = ctx.request.body || {};
  const pkg = b.package || b.data || b;
  const dryRun = b.dryRun !== false;
  const conflict = ['skip', 'overwrite', 'rename'].includes(b.conflict) ? b.conflict : 'skip';
  const verified = approvalConfig.verifyImportPackage(pkg);
  const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';

  if (dryRun) {
    return success(ctx, {
      dryRun: true,
      ok: verified.ok,
      checksumMatched: verified.checksumMatched,
      errors: verified.errors,
      summary: {
        flows: verified.flows.length,
        templates: verified.templates.length
      }
    });
  }
  if (!verified.ok) {
    throw new BusinessError('VALIDATION_ERROR', '导入包校验未通过，未做任何改动', { errors: verified.errors });
  }

  const report = {
    flows: { created: 0, updated: 0, skipped: 0, renamed: 0 },
    templates: { created: 0, updated: 0, skipped: 0, renamed: 0 },
    items: []
  };
  for (const flow of verified.flows) {
    let code = String(flow.flowCode || '').trim();
    if (!code) {
      continue;
    }
    const exists = await prisma.approvalFlowDef.findUnique({ where: { flowCode: code } });
    if (exists && conflict === 'skip') {
      report.flows.skipped += 1;
      report.items.push({ type: 'flow', code, action: 'skipped' });
      continue;
    }
    if (exists && conflict === 'rename') {
      const renamed = `${code}_imp${Date.now().toString().slice(-5)}`;
      report.flows.renamed += 1;
      report.items.push({ type: 'flow', code, action: 'renamed', to: renamed });
      code = renamed;
    }
    const definitionJson = JSON.stringify(flow.definition);
    const latest = await prisma.approvalFlowVersion.findFirst({
      where: { flowCode: code },
      orderBy: { version: 'desc' },
      select: { version: true }
    });
    const nextVersion = (latest ? latest.version : 0) + 1;
    await prisma.approvalFlowDef.upsert({
      where: { flowCode: code },
      create: {
        id: idByCtx('apprFlow', 12, nanoid),
        flowCode: code,
        bizType: flow.bizType || code.split('_')[0] || 'general',
        name: flow.name || code,
        status: flow.status === 'disabled' ? 'disabled' : 'active',
        activeVersion: nextVersion,
        updatedBy: actor,
        ts: _ts()
      },
      update: {
        bizType: flow.bizType || undefined,
        name: flow.name || undefined,
        status: flow.status === 'disabled' ? 'disabled' : 'active',
        activeVersion: nextVersion,
        updatedBy: actor,
        ts: _ts()
      }
    });
    await prisma.approvalFlowVersion.create({
      data: {
        id: idByCtx('apprVer', 12, nanoid),
        flowCode: code,
        version: nextVersion,
        definitionJson,
        checksum: _checksum(definitionJson),
        schemaVersion: flow.definition && flow.definition.flowType === 'legacy' ? 1 : approvalConfig.SCHEMA_VERSION,
        status: 'published',
        changeNote: '配置导入',
        createdBy: actor,
        publishedBy: actor,
        publishedAt: new Date(),
        ts: _ts()
      }
    });
    if (exists) {
      report.flows.updated += 1;
    } else {
      report.flows.created += 1;
    }
    report.items.push({ type: 'flow', code, action: exists ? 'updated' : 'created', version: nextVersion });
  }

  for (const tpl of verified.templates) {
    let code = String(tpl.code || '').trim();
    if (!code) {
      continue;
    }
    const exists = await prisma.messageTemplate.findUnique({ where: { code } });
    if (exists && conflict === 'skip') {
      report.templates.skipped += 1;
      report.items.push({ type: 'template', code, action: 'skipped' });
      continue;
    }
    if (exists && conflict === 'rename') {
      const renamed = `${code}_imp${Date.now().toString().slice(-5)}`;
      report.templates.renamed += 1;
      report.items.push({ type: 'template', code, action: 'renamed', to: renamed });
      code = renamed;
    }
    const data = {
      category: tpl.category || 'system',
      titleTpl: tpl.titleTpl,
      bodyTpl: tpl.bodyTpl || '',
      channels: tpl.channels || 'inapp',
      recipients: tpl.recipients || '',
      pagePath: tpl.pagePath || null,
      enabled: tpl.enabled !== false,
      updatedBy: actor,
      ts: _ts()
    };
    await prisma.messageTemplate.upsert({
      where: { code },
      create: { id: idByCtx('msgTpl', 12, nanoid), code, ...data },
      update: data
    });
    await _appendTemplateVersion(code, data, actor, '配置导入');
    if (exists) {
      report.templates.updated += 1;
    } else {
      report.templates.created += 1;
    }
    report.items.push({ type: 'template', code, action: exists ? 'updated' : 'created' });
  }

  await audit({
    ctx,
    module: 'approval',
    action: 'APPROVAL_CONFIG_IMPORT',
    targetType: 'approval_config',
    targetId: 'import',
    detail: { conflict, report }
  });
  return success(ctx, { dryRun: false, ok: true, conflict, report });
};

/* ==================== 审批待办与动作 ==================== */

const _actorOf = ctx => ({
  id: ctx.state.user?.sub || ctx.state.user?.username || null,
  name: ctx.state.user?.realName || ctx.state.user?.username || null
});

const _engineError = result => {
  const reason = result && result.reason;
  if (reason === 'task_not_found' || reason === 'instance_not_found') {
    return new BusinessError('NOT_FOUND', '审批任务或实例不存在');
  }
  if (reason === 'not_assignee' || reason === 'not_initiator' || reason === 'transfer_not_allowed') {
    return new BusinessError('FORBIDDEN', '无权执行该操作');
  }
  const messages = {
    instance_not_running: '实例已结束，无法继续操作',
    task_already_decided: '该任务已处理，请刷新后查看',
    flow_not_nodes: '该流程不是节点式流程，不支持此操作',
    node_not_found: '审批节点不存在',
    transfer_disabled: '该节点未开启转交',
    target_not_found: '目标账号不存在或已停用',
    same_assignee: '不能转交给当前处理人',
    withdraw_disabled: '该流程未开启撤回',
    withdraw_window_closed: '已有审批通过，撤回窗口已关闭'
  };
  return new BusinessError('VALIDATION_ERROR', messages[reason] || `操作失败：${reason || '未知原因'}`);
};

/** 我的/指定处理人的待办 */
const listTasks = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const user = ctx.state.user || {};
  const where = {};
  const assignee = String(ctx.query.assignee || 'me');
  if (assignee === 'me') {
    const ids = [user.sub, user.username].filter(Boolean).map(String);
    where.assignee = ids.length ? { in: ids } : '__none__';
  } else if (assignee !== 'all') {
    where.assignee = assignee;
  }
  if (ctx.query.instanceId) {
    where.instanceId = String(ctx.query.instanceId);
  }
  if (ctx.query.status === 'done') {
    where.decision = { in: ['approve', 'reject'] };
  } else if (ctx.query.status === 'pending') {
    where.decision = 'pending';
  }
  const [rows, total] = await Promise.all([
    prisma.approvalTask.findMany({ where, orderBy: { ts: 'desc' }, skip, take }),
    prisma.approvalTask.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

const approveTask = async ctx => {
  const b = ctx.request.body || {};
  const actor = _actorOf(ctx);
  const result = await approvalEngine.decideTask({
    taskId: String(ctx.params.id || ''),
    actor: actor.id,
    decision: 'approve',
    comment: b.comment
  });
  if (!result.ok) {
    throw _engineError(result);
  }
  return success(ctx, result);
};

const rejectTask = async ctx => {
  const b = ctx.request.body || {};
  const actor = _actorOf(ctx);
  const result = await approvalEngine.decideTask({
    taskId: String(ctx.params.id || ''),
    actor: actor.id,
    decision: 'reject',
    comment: b.comment || b.reason
  });
  if (!result.ok) {
    throw _engineError(result);
  }
  return success(ctx, result);
};

const transferTask = async ctx => {
  const b = ctx.request.body || {};
  if (!b.toUserId) {
    throw new BusinessError('VALIDATION_ERROR', 'toUserId 必填');
  }
  const actor = _actorOf(ctx);
  const result = await approvalEngine.transferTask({
    taskId: String(ctx.params.id || ''),
    toUserId: String(b.toUserId),
    actor: actor.id,
    comment: b.comment
  });
  if (!result.ok) {
    throw _engineError(result);
  }
  return success(ctx, result);
};

const withdrawInstance = async ctx => {
  const b = ctx.request.body || {};
  const actor = _actorOf(ctx);
  const result = await approvalEngine.withdrawInstance({
    instanceId: String(ctx.params.id || ''),
    actor: actor.id,
    comment: b.comment || b.reason
  });
  if (!result.ok) {
    throw _engineError(result);
  }
  return success(ctx, result);
};

module.exports = {
  listFlows,
  getFlow,
  saveFlow,
  publishFlow,
  listInstances,
  getInstance,
  listTemplates,
  updateTemplate,
  listDeliveries,
  retryDelivery,
  shadowStats,
  // 流程版本 / 启停 / 校验 / 导入导出
  listFlowVersions,
  getFlowVersion,
  activateFlowVersion,
  validateFlowConfig,
  setFlowStatus,
  exportConfig,
  importConfig,
  // 模板版本 / 预览 / 启停
  listTemplateVersions,
  previewTemplateConfig,
  setTemplateEnabled,
  activateTemplateVersion,
  // 审批待办与动作
  listTasks,
  approveTask,
  rejectTask,
  transferTask,
  withdrawInstance
};
