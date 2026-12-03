'use strict';

/**
 * src/controllers/admin-config.js —— 后台可视化配置中心（仅系统管理员）
 *
 * GET  /v1/admin/config       读取配置注册表全部配置项（敏感项脱敏）
 * PUT  /v1/admin/config       批量保存（保存即热加载，无需重启）
 * GET  /v1/admin/config/logs  配置修改日志（来自 audit_logs，module=config）
 */
const prisma = require('../utils/prisma');
const { success, pagedSuccess, parsePage } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const runtimeConfig = require('../services/runtime-config');
const { audit } = require('../services/audit-service');

/** GET /v1/admin/config */
async function schema(ctx) {
  success(ctx, runtimeConfig.describe());
}

/** PUT /v1/admin/config —— body: { items: [{ key, value, clear? }] } */
async function save(ctx) {
  const body = ctx.request.body || {};
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) {
    throw new BusinessError('VALIDATION_ERROR', '没有需要保存的配置项');
  }

  const user = ctx.state.user || {};
  const operator = user.username || user.sub || 'unknown';
  const changes = await runtimeConfig.saveBatch(items, operator);

  if (changes.length) {
    await audit({
      ctx,
      module: 'config',
      action: 'CONFIG_UPDATE',
      targetType: 'runtime_config',
      targetId: changes
        .map(c => c.key)
        .join(',')
        .slice(0, 200),
      detail: { count: changes.length, changes }
    });
  }

  success(ctx, {
    changed: changes.length,
    changes,
    config: runtimeConfig.describe()
  });
}

/** GET /v1/admin/config/logs?page=1&pageSize=20 */
async function logs(ctx) {
  const { page, pageSize, skip, take } = parsePage(ctx.query);
  const where = { module: 'config', action: 'CONFIG_UPDATE' };
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: { actionTs: 'desc' }, skip, take })
  ]);
  pagedSuccess(
    ctx,
    rows.map(row => {
      let changes = [];
      try {
        const detail = row.detailJson ? JSON.parse(row.detailJson) : null;
        changes = detail && Array.isArray(detail.changes) ? detail.changes : [];
      } catch (_) {
        changes = [];
      }
      return {
        id: row.id,
        username: row.username || '',
        ipAddress: row.ipAddress || '',
        userAgent: row.userAgent || '',
        actionTs: row.actionTs,
        count: changes.length,
        changes
      };
    }),
    total,
    page,
    pageSize
  );
}

module.exports = { schema, save, logs };
