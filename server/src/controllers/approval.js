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

const _ts = () => BigInt(nowMs());

function _checksum(text) {
    return crypto.createHash('sha256').update(String(text || '')).digest('hex');
}

function _parseJson(text) {
    if (!text) return null;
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
    const out = list
        .map(s => String(s).trim())
        .filter(s => allowed.includes(s));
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
            select: { version: true }
        });
        const activeDef = active ? _parseJson(active.definitionJson) : null;
        data.push({
            ...row,
            latestVersion: latest ? latest.version : 0,
            activeDefinition: activeDef,
            // 生效模式：shadow（影子，只记录） / enforce（正式，可自动通过）；未配置时为 null
            mode: activeDef ? (activeDef.mode === 'enforce' ? 'enforce' : 'shadow') : null
        });
    }
    return success(ctx, data);
};

const getFlow = async ctx => {
    const flowCode = String(ctx.params.flowCode || '');
    const def = await prisma.approvalFlowDef.findUnique({ where: { flowCode } });
    if (!def) throw new BusinessError('NOT_FOUND', '审批流程不存在');
    const versions = await prisma.approvalFlowVersion.findMany({
        where: { flowCode },
        orderBy: { version: 'desc' }
    });
    const active = def.activeVersion
        ? versions.find(v => v.version === def.activeVersion) || null
        : null;
    return success(ctx, {
        ...def,
        activeDefinition: active ? _parseJson(active.definitionJson) : null,
        versions: versions.map(v => ({
            id: v.id,
            version: v.version,
            checksum: v.checksum,
            publishedBy: v.publishedBy,
            publishedAt: v.publishedAt,
            definition: _parseJson(v.definitionJson)
        }))
    });
};

/**
 * 保存草稿：每次保存新增一个版本号（不改变 activeVersion，需显式 publish 才生效）
 * body: { name, bizType, status, definition }
 */
const saveFlow = async ctx => {
    const flowCode = String(ctx.params.flowCode || '').trim();
    const b = ctx.request.body || {};
    if (!flowCode) throw new BusinessError('VALIDATION_ERROR', 'flowCode 必填');
    if (!b.definition || typeof b.definition !== 'object') {
        throw new BusinessError('VALIDATION_ERROR', 'definition 必须是 JSON 对象');
    }
    const definitionJson = JSON.stringify(b.definition);
    if (definitionJson.length > 20000) throw new BusinessError('VALIDATION_ERROR', 'definition 过大（上限 20KB）');
    const bizType = String(b.bizType || flowCode.split('_')[0] || 'general');
    // 配置期校验：字段白名单、语法、优先级、数量/深度上限 —— 不合规直接拒绝保存
    const validation = approvalEngine.validateDefinition(b.definition, { bizType });
    if (!validation.ok) {
        const brief = validation.errors
            .slice(0, 5)
            .map(e => `${e.path || 'definition'} ${e.message}`)
            .join('；');
        throw new BusinessError('VALIDATION_ERROR', `规则校验未通过：${brief}`, { errors: validation.errors });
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
            bizType: b.bizType ? String(b.bizType) : (old ? old.bizType : bizType),
            name: b.name ? String(b.name) : (old ? old.name : flowCode),
            status: b.status ? (b.status === 'disabled' ? 'disabled' : 'active') : (old ? old.status : 'active'),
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
            publishedBy: null,
            publishedAt: new Date(),
            ts: _ts()
        }
    });

    await audit({
        ctx,
        module: 'approval',
        action: 'APPROVAL_FLOW_SAVE',
        targetType: 'approval_flow',
        targetId: flowCode,
        detail: { version: nextVersion, checksum: version.checksum }
    });
    return success(ctx, {
        flowCode,
        version: nextVersion,
        checksum: version.checksum,
        activeVersion: def.activeVersion
    });
};

/** 发布指定版本（缺省取最新草稿）；发布后新事件即按该版本判定 */
const publishFlow = async ctx => {
    const flowCode = String(ctx.params.flowCode || '').trim();
    const b = ctx.request.body || {};
    const def = await prisma.approvalFlowDef.findUnique({ where: { flowCode } });
    if (!def) throw new BusinessError('NOT_FOUND', '审批流程不存在');
    let target;
    if (b.version !== undefined && b.version !== null) {
        target = await prisma.approvalFlowVersion.findUnique({
            where: { flowCode_version: { flowCode, version: Number(b.version) } }
        });
    } else {
        target = await prisma.approvalFlowVersion.findFirst({
            where: { flowCode },
            orderBy: { version: 'desc' }
        });
    }
    if (!target) throw new BusinessError('NOT_FOUND', '待发布版本不存在');
    // 发布前再校验一次：防止历史草稿绕过保存期校验直接生效
    const publishDef = _parseJson(target.definitionJson);
    if (!publishDef) throw new BusinessError('VALIDATION_ERROR', '该版本 definition 不是合法 JSON，无法发布');
    const publishCheck = approvalEngine.validateDefinition(publishDef, { bizType: def.bizType });
    if (!publishCheck.ok) {
        const brief = publishCheck.errors
            .slice(0, 5)
            .map(e => `${e.path || 'definition'} ${e.message}`)
            .join('；');
        throw new BusinessError('VALIDATION_ERROR', `规则校验未通过，禁止发布：${brief}`, { errors: publishCheck.errors });
    }
    const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';

    const [row] = await prisma.$transaction([
        prisma.approvalFlowDef.update({
            where: { flowCode },
            data: { activeVersion: target.version, status: 'active', updatedBy: actor, ts: _ts() }
        }),
        prisma.approvalFlowVersion.update({
            where: { id: target.id },
            data: { publishedBy: actor, publishedAt: new Date(), ts: _ts() }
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
    if (ctx.query.status) where.status = String(ctx.query.status);
    if (ctx.query.bizType) where.bizType = String(ctx.query.bizType);
    if (ctx.query.bizId) where.bizId = String(ctx.query.bizId);
    if (ctx.query.flowCode) where.flowCode = String(ctx.query.flowCode);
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
    if (!row) throw new BusinessError('NOT_FOUND', '审批实例不存在');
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

const listTemplates = async ctx => {
    const rows = await prisma.messageTemplate.findMany({ orderBy: { code: 'asc' } });
    return success(ctx, rows);
};

/** 保存模板（不存在则创建）；渠道仅接受 inapp / wx */
const updateTemplate = async ctx => {
    const code = String(ctx.params.code || '').trim();
    const b = ctx.request.body || {};
    if (!code) throw new BusinessError('VALIDATION_ERROR', 'code 必填');
    const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
    const data = {
        category: b.category ? String(b.category) : 'system',
        titleTpl: b.titleTpl !== undefined ? String(b.titleTpl) : '',
        bodyTpl: b.bodyTpl !== undefined ? String(b.bodyTpl) : '',
        channels: _normalizeChannels(b.channels),
        pagePath: b.pagePath ? String(b.pagePath) : null,
        enabled: b.enabled === undefined ? true : !!b.enabled,
        updatedBy: actor,
        ts: _ts()
    };
    // PUT 语义为整条保存：标题模板必填，避免误清空
    if (!data.titleTpl) {
        throw new BusinessError('VALIDATION_ERROR', 'titleTpl 必填');
    }
    const row = await prisma.messageTemplate.upsert({
        where: { code },
        create: { id: idByCtx('msgTpl', 12, nanoid), code, ...data },
        update: data
    });
    await audit({
        ctx,
        module: 'message',
        action: 'MESSAGE_TEMPLATE_SAVE',
        targetType: 'message_template',
        targetId: code
    });
    return success(ctx, row);
};

/* ==================== 渠道投递记录 ==================== */

/**
 * 投递记录列表：按状态 / 渠道 / 时间筛选，返回重试次数与最后错误
 * GET /v1/message-deliveries?status=&channel=&from=&to=&page=&pageSize=
 */
const listDeliveries = async ctx => {
    const { page, pageSize, skip, take } = parsePage(ctx.query);
    const where = {};
    if (ctx.query.status) where.status = String(ctx.query.status);
    if (ctx.query.channel) where.channel = String(ctx.query.channel);
    const from = ctx.query.from ? new Date(String(ctx.query.from)) : null;
    const to = ctx.query.to ? new Date(String(ctx.query.to)) : null;
    if ((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime()))) {
        where.createdAt = {};
        if (from && !Number.isNaN(from.getTime())) where.createdAt.gte = from;
        if (to && !Number.isNaN(to.getTime())) where.createdAt.lte = to;
    }

    const [rows, total] = await Promise.all([
        prisma.messageDelivery.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
        prisma.messageDelivery.count({ where })
    ]);
    const ids = [...new Set(rows.map(r => r.messageId))];
    const messages = ids.length
        ? await prisma.message.findMany({
              where: { id: { in: ids } },
              select: { id: true, type: true, title: true, userType: true, userId: true, bizType: true, bizId: true, pagePath: true }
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
    if (!id) throw new BusinessError('VALIDATION_ERROR', 'id 必填');
    const actor = ctx.state.user?.realName || ctx.state.user?.sub || 'admin';
    const row = await prisma.messageDelivery.findUnique({ where: { id } });
    if (!row) throw new BusinessError('NOT_FOUND', '投递记录不存在');
    if (row.channel !== 'wx') throw new BusinessError('VALIDATION_ERROR', '仅微信渠道支持手工重投');
    if (row.status === 'sent') throw new BusinessError('VALIDATION_ERROR', '该记录已发送成功，无需重投');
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
    if (status === 'confirmed' || status === 'converted') return 'approve';
    if (status === 'rejected' || status === 'cancelled') return 'reject';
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
        if (from && !Number.isNaN(from.getTime())) where.startedAt.gte = from;
        if (to && !Number.isNaN(to.getTime())) where.startedAt.lte = to;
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
        if (!i.snapshotJson) return false;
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
            if (_GUARD_PATTERNS.cashAmount.test(errText)) guardType = 'cashAmount';
            else if (_GUARD_PATTERNS.makerChecker.test(errText)) guardType = 'makerChecker';
            else guardType = 'ruleError';
        }
        if (guardType) summary.guard[guardType] += 1;

        if (shadowAction === 'approve') summary.wouldApprove += 1;
        else summary.wouldManual += 1;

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
        if (disputeType === 'FP') summary.highRisk += 1;
        else summary.conservative += 1;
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

    const rules = [...ruleHits.entries()]
        .map(([ruleId, hits]) => ({ ruleId, hits }))
        .sort((a, b) => b.hits - a.hits);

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
    shadowStats
};
