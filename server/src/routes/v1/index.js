'use strict';

/**
 * src/routes/v1/index.js —— 聚合 v1 路由
 * 契约：E-5 后端接口对接方案 · 7 大模块 RESTful CRUD
 */
const Router = require('@koa/router');
const { Joi, validate } = require('../../middleware/validate');
const { requireRole, requireAuth } = require('../../middleware/auth');
const authCtrl = require('../../controllers/auth');
const forgotCtrl = require('../../controllers/forgot');
const accountsCtrl = require('../../controllers/accounts');
const rolesCtrl = require('../../controllers/roles');
const auditCtrl = require('../../controllers/audit');
const customersCtrl = require('../../controllers/customers');
const softwareCustomersCtrl = require('../../controllers/software-customers');
const appointmentsCtrl = require('../../controllers/appointments');
const appVersionCtrl = require('../../controllers/app-version');
const realtimeCtrl = require('../../controllers/realtime');
const wxUsersCtrl = require('../../controllers/wx-users');
const approvalCtrl = require('../../controllers/approval');
const adminMessagesCtrl = require('../../controllers/admin-messages');

/* ====== 演职人员 performers 路由注册（v1）====== */
const performersCtrl = require('../../controllers/performers');

const v1 = new Router({ prefix: '/v1' });

// ========== 健康检查（无鉴权，Docker HEALTHCHECK 使用）==========
v1.get('/healthz', async ctx => {
  ctx.status = 200;
  ctx.body = {
    ok: true,
    service: 'qaxqjt-api',
    version: process.env.APP_VERSION || 'V2026.8.3',
    env: process.env.NODE_ENV,
    ts: Date.now()
  };
});

// ========== 版本更新检测（公开，无鉴权，小程序/桌面端启动时调用）==========
v1.get('/app/version', appVersionCtrl.getVersion);
// ========== 版本发布配置（仅超级管理员；保存即生效并广播 config 域）==========
v1.get('/admin/app-versions', requireRole('super_admin'), appVersionCtrl.adminGet);
v1.put('/admin/app-versions', requireRole('super_admin'), appVersionCtrl.adminSave);
// 备份列表 + 一键回滚（仅超级管理员；恢复前自动备份当前配置）
v1.get('/admin/app-versions/backups', requireRole('super_admin'), appVersionCtrl.adminBackups);
v1.post('/admin/app-versions/rollback', requireRole('super_admin'), appVersionCtrl.adminRollback);

// ========== auth ==========
v1.post(
  '/auth/login',
  validate({
    body: Joi.object({
      username: Joi.string().trim().min(3).max(64).required(),
      password: Joi.string().min(6).max(128).required(),
      captcha: Joi.string().allow('').optional(),
      captchaId: Joi.string().allow('').max(64).optional()
    })
  }),
  authCtrl.login
);
// 图形验证码 challenge（无鉴权；开关启用时登录强制校验，见 security-config）
v1.get('/auth/captcha', authCtrl.issueCaptcha);
v1.post('/auth/refresh', validate({ body: Joi.object({ refreshToken: Joi.string().required() }) }), authCtrl.refresh);
v1.post(
  '/auth/logout',
  validate({ body: Joi.object({ refreshToken: Joi.string().max(2048).optional() }) }),
  authCtrl.logout
);
v1.get('/auth/me', authCtrl.me);

// ========== 找回密码（邮箱验证码，无鉴权）==========
v1.post('/admin/forgot/send-email', forgotCtrl.sendEmail);
v1.post('/admin/forgot/username', forgotCtrl.sendUsername);
v1.post('/admin/forgot/reset', forgotCtrl.reset);

// ========== 后台消息提醒（运营信箱；头部角标 + 消息面板）==========
const adminMsgGuard = requireRole(['super_admin', 'ops', 'director']);
v1.get('/admin/messages/unread', adminMsgGuard, adminMessagesCtrl.unread);
v1.get('/admin/messages', adminMsgGuard, adminMessagesCtrl.list);
v1.post('/admin/messages/read-all', adminMsgGuard, adminMessagesCtrl.readAll);
v1.post('/admin/messages/:id/read', adminMsgGuard, adminMessagesCtrl.readOne);

// ========== 扫码登录 ==========
v1.post('/auth/qrcode/create', authCtrl.qrcodeCreate);
v1.get('/auth/qrcode/status/:token', authCtrl.qrcodeStatus);
v1.post(
  '/auth/qrcode/confirm',
  validate({
    body: Joi.object({
      token: Joi.string().required(),
      username: Joi.string().trim().min(3).max(64).required(),
      password: Joi.string().min(6).max(128).required()
    })
  }),
  authCtrl.qrcodeConfirm
);

// ========== 前台公开只读接口（无鉴权，必须在各自的 /:id 路由之前注册）==========
const publicCtrl = require('../../controllers/public');
v1.get(
  '/plays/public',
  validate({
    query: Joi.object({
      genre: Joi.string().allow('').optional(),
      keyword: Joi.string().allow('').optional(),
      pageSize: Joi.number().integer().min(1).max(200).optional()
    })
  }),
  publicCtrl.plays
);
v1.get('/play-categories/public', publicCtrl.playCategories);
v1.get(
  '/performers/public',
  validate({
    query: Joi.object({
      primaryRole: Joi.string().allow('').optional(),
      rankGrade: Joi.string().allow('').optional(),
      pageSize: Joi.number().integer().min(1).max(300).optional()
    })
  }),
  publicCtrl.performers
);
v1.get('/schedules/public', publicCtrl.schedules);
v1.get('/stats/public', publicCtrl.stats);
v1.get(
  '/cast-sheets/public',
  validate({
    query: Joi.object({
      play: Joi.string().allow('').optional(),
      pageSize: Joi.number().integer().min(1).max(50).optional()
    })
  }),
  publicCtrl.castSheets
);
v1.get('/cast-sheets/public/:id', publicCtrl.castSheetDetail);

// ========== 客户自助下单（公开；注册码明文只通过邮件发送，任何公开接口不回传）==========
const selfOrderCtrl = require('../../controllers/self-order');
const selfOrderCreateBody = Joi.object({
  machineCode: Joi.string().trim().min(1).max(64).required(),
  contactEmail: Joi.string().trim().max(120).required(),
  contactName: Joi.string().allow('').max(100).optional(),
  contactPhone: Joi.string().allow('').max(30).optional(),
  edition: Joi.number().integer().valid(1, 2, 3).optional()
});
v1.get('/public/self-order/config', selfOrderCtrl.config);
// 微信支付回调：不走 validate（需保留原始报文给验签），必须注册在 :orderNo 之前
v1.post('/public/self-order/wxpay/notify', selfOrderCtrl.wxpayNotify);
v1.post('/public/self-order', validate({ body: selfOrderCreateBody }), selfOrderCtrl.create);
v1.get(
  '/public/self-order/:orderNo',
  validate({ query: Joi.object({ token: Joi.string().allow('').max(128).optional() }) }),
  selfOrderCtrl.detail
);
v1.post(
  '/public/self-order/:orderNo/claim',
  validate({ body: Joi.object({ payerNote: Joi.string().allow('').max(200).optional() }) }),
  selfOrderCtrl.claim
);

// ========== 明白账软件端公开接口（设备试用登记 / 状态校验 / 授权码激活）==========
// 全部在 /v1/public/ 下，auth.js 的 publicUrls 已放行，无需后台登录。
const mbzPublicCtrl = require('../../controllers/mbz-public');
const mbzDeviceBody = Joi.object({
  deviceId: Joi.string()
    .pattern(/^[A-Za-z0-9_-]{16,64}$/)
    .required(),
  appVersion: Joi.string().allow('').max(80).optional()
});
v1.post('/public/mbz/device', validate({ body: mbzDeviceBody }), mbzPublicCtrl.register);
v1.get(
  '/public/mbz/status',
  validate({
    query: Joi.object({
      deviceId: Joi.string()
        .pattern(/^[A-Za-z0-9_-]{16,64}$/)
        .required(),
      appVersion: Joi.string().allow('').max(80).optional()
    })
  }),
  mbzPublicCtrl.status
);
v1.post(
  '/public/mbz/activate',
  validate({
    body: Joi.object({
      deviceId: Joi.string()
        .pattern(/^[A-Za-z0-9_-]{16,64}$/)
        .required(),
      code: Joi.string().trim().max(64).required(),
      appVersion: Joi.string().allow('').max(80).optional()
    })
  }),
  mbzPublicCtrl.activate
);
v1.post(
  '/public/mbz/order',
  validate({
    body: Joi.object({
      plan: Joi.string().valid('STD', 'SME').required(),
      validity: Joi.string().valid('PERM', 'YEAR').default('PERM'),
      customerName: Joi.string().allow('').max(100).optional(),
      contactType: Joi.string().valid('wechat', 'qq', 'email', 'phone').required(),
      contact: Joi.string().trim().min(4).max(120).required(),
      note: Joi.string().allow('').max(500).optional(),
      source: Joi.string().allow('').max(40).optional()
    })
  }),
  mbzPublicCtrl.submitOrder
);

// ========== 演出票务（庙会 / 商业 / 公益性演出）==========
// 公开段：/v1/ticket/public/**（小程序无需登录）；管理段：/v1/ticket/**（登录 + 角色）
require('./ticket')(v1);
require('./inbound')(v1);

// ========== 实时同步（公开）==========
// 版本轮询兜底 + 全量版本快照；WebSocket 推送由独立网关承担
require('./realtime')(v1);

// 后台实时发布管理：查看各域版本 / 手动重播（super_admin）
v1.get('/admin/realtime/status', requireRole(['super_admin', 'ops', 'director']), realtimeCtrl.status);
v1.post('/admin/realtime/rebroadcast', requireRole('super_admin'), realtimeCtrl.rebroadcast);

// ========== 审批流 / 消息模板 / 退款申请（运营后台）==========
// 配置类（流程定义 / 发布 / 版本 / 模板 / 导入导出）仅管理员
const approvalAdmin = requireRole(['super_admin', 'admin', 'ops']);
// 操作类（待办 / 同意 / 驳回 / 转交 / 撤回 / 实例进度）额外放行团长
const approvalOperator = requireRole(['super_admin', 'admin', 'ops', 'director']);

v1.get('/approval/flows', approvalAdmin, approvalCtrl.listFlows);
v1.get('/approval/flows/:flowCode', approvalAdmin, approvalCtrl.getFlow);
v1.put(
  '/approval/flows/:flowCode',
  validate(
    {
      body: Joi.object({
        name: Joi.string().allow('').max(100).optional(),
        bizType: Joi.string().allow('').max(40).optional(),
        status: Joi.string().valid('active', 'disabled').optional(),
        // 流程定义为自由结构 JSON（引擎侧校验规则语法），保留内部字段不被 strip
        definition: Joi.object().required()
      })
    },
    { stripUnknown: false }
  ),
  approvalAdmin,
  approvalCtrl.saveFlow
);
v1.post(
  '/approval/flows/:flowCode/publish',
  validate({ body: Joi.object({ version: Joi.number().integer().min(1).optional() }) }),
  approvalAdmin,
  approvalCtrl.publishFlow
);
v1.get(
  '/approval/instances',
  validate({
    paginate: true,
    query: Joi.object({
      status: Joi.string().allow('').max(20).optional(),
      bizType: Joi.string().allow('').max(40).optional(),
      bizId: Joi.string().allow('').max(60).optional(),
      flowCode: Joi.string().allow('').max(60).optional()
    })
  }),
  approvalOperator,
  approvalCtrl.listInstances
);
v1.get('/approval/instances/:id', approvalOperator, approvalCtrl.getInstance);
v1.get(
  '/approval/shadow-stats',
  validate({
    query: Joi.object({
      flowCode: Joi.string().allow('').max(60).optional(),
      from: Joi.string().allow('').max(40).optional(),
      to: Joi.string().allow('').max(40).optional(),
      page: Joi.number().integer().min(1).default(1),
      pageSize: Joi.number().integer().min(1).max(100).default(20)
    })
  }),
  approvalAdmin,
  approvalCtrl.shadowStats
);

v1.get(
  '/message-deliveries',
  validate({
    query: Joi.object({
      page: Joi.number().integer().min(1).default(1),
      pageSize: Joi.number().integer().min(1).max(100).default(20),
      status: Joi.string().valid('pending', 'sent', 'failed', 'dead', 'skipped').allow('').optional(),
      channel: Joi.string().valid('inapp', 'wx').allow('').optional(),
      from: Joi.string().allow('').max(40).optional(),
      to: Joi.string().allow('').max(40).optional()
    })
  }),
  approvalAdmin,
  approvalCtrl.listDeliveries
);
v1.post('/message-deliveries/:id/retry', approvalAdmin, approvalCtrl.retryDelivery);

// ---- 流程版本 / 预检 / 启停 / 配置导入导出 ----
v1.get('/approval/flows/:flowCode/versions', approvalAdmin, approvalCtrl.listFlowVersions);
v1.get('/approval/flows/:flowCode/versions/:version', approvalAdmin, approvalCtrl.getFlowVersion);
v1.post('/approval/flows/:flowCode/versions/:version/activate', approvalAdmin, approvalCtrl.activateFlowVersion);
v1.post(
  '/approval/flows/:flowCode/validate',
  validate({
    body: Joi.object({
      definition: Joi.object().optional(),
      bizType: Joi.string().allow('').max(40).optional()
    }).unknown(true),
    stripUnknown: false
  }),
  approvalAdmin,
  approvalCtrl.validateFlowConfig
);
v1.post(
  '/approval/flows/:flowCode/status',
  validate({ body: Joi.object({ status: Joi.string().valid('active', 'disabled').required() }) }),
  approvalAdmin,
  approvalCtrl.setFlowStatus
);
v1.get('/approval/config/export', approvalAdmin, approvalCtrl.exportConfig);
v1.post(
  '/approval/config/import',
  validate({
    body: Joi.object({
      dryRun: Joi.boolean().optional(),
      conflict: Joi.string().valid('skip', 'overwrite', 'rename').optional(),
      package: Joi.object().optional()
    }).unknown(true),
    stripUnknown: false
  }),
  approvalAdmin,
  approvalCtrl.importConfig
);

// ---- 审批待办与动作（通过 / 驳回 / 转交 / 撤回）----
v1.get(
  '/approval/tasks',
  validate({
    paginate: true,
    query: Joi.object({
      assignee: Joi.string().allow('').max(60).optional(),
      instanceId: Joi.string().allow('').max(60).optional(),
      status: Joi.string().valid('pending', 'done').optional()
    })
  }),
  approvalOperator,
  approvalCtrl.listTasks
);
v1.post(
  '/approval/tasks/:id/approve',
  validate({ body: Joi.object({ comment: Joi.string().allow('').max(500).optional() }) }),
  approvalOperator,
  approvalCtrl.approveTask
);
v1.post(
  '/approval/tasks/:id/reject',
  validate({
    body: Joi.object({
      comment: Joi.string().allow('').max(500).optional(),
      reason: Joi.string().allow('').max(500).optional()
    })
  }),
  approvalOperator,
  approvalCtrl.rejectTask
);
v1.post(
  '/approval/tasks/:id/transfer',
  validate({
    body: Joi.object({ toUserId: Joi.string().max(60).required(), comment: Joi.string().allow('').max(500).optional() })
  }),
  approvalOperator,
  approvalCtrl.transferTask
);
v1.post(
  '/approval/instances/:id/withdraw',
  validate({
    body: Joi.object({
      comment: Joi.string().allow('').max(500).optional(),
      reason: Joi.string().allow('').max(500).optional()
    })
  }),
  approvalOperator,
  approvalCtrl.withdrawInstance
);

v1.get('/message-templates', approvalAdmin, approvalCtrl.listTemplates);
v1.get('/message-templates/:code/versions', approvalAdmin, approvalCtrl.listTemplateVersions);
v1.post('/message-templates/:code/versions/:version/activate', approvalAdmin, approvalCtrl.activateTemplateVersion);
v1.post(
  '/message-templates/:code/preview',
  validate({
    body: Joi.object({
      titleTpl: Joi.string().allow('').max(200).optional(),
      bodyTpl: Joi.string().allow('').max(2000).optional(),
      vars: Joi.object().optional()
    }).unknown(true),
    stripUnknown: false
  }),
  approvalAdmin,
  approvalCtrl.previewTemplateConfig
);
v1.post(
  '/message-templates/:code/status',
  validate({ body: Joi.object({ enabled: Joi.boolean().required() }) }),
  approvalAdmin,
  approvalCtrl.setTemplateEnabled
);
v1.put(
  '/message-templates/:code',
  validate({
    body: Joi.object({
      category: Joi.string().allow('').max(40).optional(),
      titleTpl: Joi.string().max(200).required(),
      bodyTpl: Joi.string().allow('').max(2000).optional(),
      channels: Joi.alternatives()
        .try(Joi.array().items(Joi.string().valid('inapp', 'wx')), Joi.string().allow('').max(40))
        .optional(),
      recipients: Joi.alternatives()
        .try(Joi.array().items(Joi.string().max(40)), Joi.string().allow('').max(500))
        .optional(),
      changeNote: Joi.string().allow('').max(200).optional(),
      pagePath: Joi.string().allow('').max(200).optional(),
      enabled: Joi.boolean().optional()
    })
  }),
  approvalAdmin,
  approvalCtrl.updateTemplate
);

// ========== accounts（IAM）==========
v1.get(
  '/accounts',
  validate({ paginate: true, query: Joi.object({ role: Joi.string().optional(), status: Joi.string().optional() }) }),
  requireRole(['super_admin', 'admin', 'ops', 'director']),
  accountsCtrl.list
);
v1.post(
  '/accounts',
  validate({
    body: Joi.object({
      username: Joi.string().min(3).max(64).required(),
      password: Joi.string().min(8).max(128).required(),
      realName: Joi.string().min(2).max(50).required(),
      role: Joi.string()
        .valid(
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
        )
        .default('staff'),
      phone: Joi.string().allow('').optional(),
      email: Joi.string().email().allow('').optional(),
      status: Joi.string().default('active'),
      forcePwdChange: Joi.boolean().default(true)
    })
  }),
  requireRole('super_admin'),
  accountsCtrl.create
);
// 当前账号自助资料（任意后台角色可用）
v1.get('/accounts/me/profile', requireAuth(), accountsCtrl.myProfile);
v1.patch(
  '/accounts/me/profile',
  requireAuth(),
  validate({
    body: Joi.object({
      realName: Joi.string().min(2).max(50).allow('').optional(),
      phone: Joi.string().allow('').max(20).optional(),
      email: Joi.string().email().allow('').optional(),
      avatarUrl: Joi.string().allow('').max(500).optional()
    }).min(1)
  }),
  accountsCtrl.updateMyProfile
);
v1.get('/accounts/:id', requireRole(['super_admin', 'ops', 'director']), accountsCtrl.detail);
v1.patch(
  '/accounts/:id',
  validate({
    body: Joi.object({
      realName: Joi.string().optional(),
      role: Joi.string()
        .valid(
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
        )
        .optional(),
      phone: Joi.string().allow('').optional(),
      email: Joi.string().email().allow('').optional(),
      password: Joi.string().min(8).max(128).optional(),
      status: Joi.string().optional(),
      forcePwdChange: Joi.boolean().optional()
    }).min(1)
  }),
  requireRole('super_admin'),
  accountsCtrl.update
);
v1.delete('/accounts/:id', requireRole('super_admin'), accountsCtrl.remove);
v1.post('/accounts/:id/reset-password', requireRole('super_admin'), accountsCtrl.resetPwd);
v1.patch(
  '/accounts/me/password',
  requireAuth(),
  validate({
    body: Joi.object({
      oldPassword: Joi.string().min(6).max(128).required(),
      newPassword: Joi.string().min(8).max(128).required()
    })
  }),
  accountsCtrl.changeMyPwd
);

// ========== roles ==========
v1.get('/roles', validate({ paginate: true }), requireRole(['super_admin', 'director']), rolesCtrl.listRoles);
v1.post(
  '/roles',
  validate({
    body: Joi.object({
      name: Joi.string().min(2).max(64).required(),
      description: Joi.string().allow('').optional(),
      level: Joi.number().integer().default(100),
      status: Joi.string().default('active')
    })
  }),
  requireRole('super_admin'),
  rolesCtrl.createRole
);
v1.patch(
  '/roles/:id',
  validate({
    body: Joi.object({
      name: Joi.string().optional(),
      description: Joi.string().allow('').optional(),
      level: Joi.number().integer().optional(),
      status: Joi.string().optional()
    }).min(1)
  }),
  requireRole('super_admin'),
  rolesCtrl.updateRole
);
v1.delete('/roles/:id', requireRole('super_admin'), rolesCtrl.removeRole);
v1.put(
  '/roles/:id/permissions',
  validate({ body: Joi.object({ permissionIds: Joi.array().items(Joi.string()).default([]) }) }),
  requireRole('super_admin'),
  rolesCtrl.assignPermissions
);

v1.get(
  '/permissions',
  validate({ paginate: true, query: Joi.object({ module: Joi.string().optional() }) }),
  requireRole(['super_admin', 'director']),
  rolesCtrl.listPermissions
);

// ========== audit logs ==========
v1.get(
  '/audit-logs',
  validate({
    paginate: true,
    query: Joi.object({
      module: Joi.string().optional(),
      action: Joi.string().optional(),
      accountId: Joi.string().optional(),
      username: Joi.string().optional(),
      from: Joi.string().optional(),
      to: Joi.string().optional()
    })
  }),
  requireRole(['super_admin', 'director']),
  auditCtrl.listAuditLogs
);

// ========== reports（真实统计与报表：员工日薪实时统计，口径与工资核算 daily_pure 一致） ==========
const wageReportCtrl = require('../../controllers/wage-report');
v1.get(
  '/reports/daily-wage',
  validate({
    query: Joi.object({
      month: Joi.string()
        .pattern(/^\d{4}-\d{2}$/)
        .required(),
      groupBy: Joi.string().valid('date', 'performer', 'empType', 'rank').optional(),
      empType: Joi.string().max(32).allow('').optional(),
      rank: Joi.string().max(16).allow('').optional(),
      keyword: Joi.string().max(64).allow('').optional(),
      day: Joi.string()
        .pattern(/^\d{2}$/)
        .allow('')
        .optional()
    })
  }),
  requireRole(['super_admin', 'admin', 'ops', 'director', 'finance_view']),
  wageReportCtrl.dailyWage
);

// ========== v20261030c 工资报表中心（批次口径：月度对比/年度汇总 + 银行代发表）==========
v1.get(
  '/reports/wage-monthly',
  validate({
    query: Joi.object({
      year: Joi.string()
        .pattern(/^\d{4}$/)
        .required()
    })
  }),
  requireRole(['super_admin', 'admin', 'ops', 'director', 'finance_view']),
  wageReportCtrl.wageMonthly
);
v1.get(
  '/reports/wage-bank-transfer',
  validate({
    query: Joi.object({
      month: Joi.string()
        .pattern(/^\d{4}-\d{2}$/)
        .required()
    })
  }),
  requireRole(['super_admin', 'admin', 'ops', 'director', 'finance_view']),
  wageReportCtrl.bankTransfer
);

// ========== customers ==========
v1.get(
  '/customers',
  validate({
    paginate: true,
    query: Joi.object({
      customerType: Joi.string().optional(),
      level: Joi.string().optional(),
      status: Joi.string().optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  customersCtrl.list
);
v1.post(
  '/customers',
  validate({
    body: Joi.object({
      customerType: Joi.string().valid('personal', 'organization').default('personal'),
      customerName: Joi.string().min(2).max(100).required(),
      organization: Joi.string().allow('').optional(),
      contactPerson: Joi.string().optional(),
      phone: Joi.string().min(7).max(20).required(),
      backupPhone: Joi.string().allow('').optional(),
      email: Joi.string().email().allow('').optional(),
      region: Joi.string().allow('').optional(),
      address: Joi.string().allow('').optional(),
      sourceChannel: Joi.string().optional(),
      level: Joi.string().optional(),
      creditLevel: Joi.string().optional(),
      remark: Joi.string().allow('').optional(),
      tags: Joi.array().items(Joi.string()).optional(),
      contacts: Joi.array()
        .items(
          Joi.object({
            name: Joi.string().required(),
            phone: Joi.string().required(),
            position: Joi.string().optional(),
            isPrimary: Joi.boolean().optional()
          })
        )
        .optional(),
      firstContactDate: Joi.string().optional(),
      status: Joi.string().default('active')
    })
  }),
  requireRole(['super_admin', 'ops']),
  customersCtrl.create
);
v1.get('/customers/:id', requireRole(['super_admin', 'ops', 'director', 'finance_view']), customersCtrl.detail);
v1.patch(
  '/customers/:id',
  validate({
    body: Joi.object({
      customerType: Joi.string().optional(),
      customerName: Joi.string().optional(),
      organization: Joi.string().allow('').optional(),
      contactPerson: Joi.string().optional(),
      phone: Joi.string().optional(),
      backupPhone: Joi.string().allow('').optional(),
      email: Joi.string().email().allow('').optional(),
      region: Joi.string().allow('').optional(),
      address: Joi.string().allow('').optional(),
      sourceChannel: Joi.string().optional(),
      level: Joi.string().optional(),
      creditLevel: Joi.string().optional(),
      remark: Joi.string().allow('').optional(),
      status: Joi.string().optional(),
      firstContactDate: Joi.string().optional()
    }).min(1)
  }),
  requireRole(['super_admin', 'ops']),
  customersCtrl.update
);
v1.delete('/customers/:id', requireRole('super_admin'), customersCtrl.remove);

// ========== appointments（公开页可匿名创建，其余操作需要权限）==========
v1.get(
  '/appointments',
  validate({
    paginate: true,
    query: Joi.object({
      status: Joi.string().optional(),
      packageType: Joi.string().optional(),
      source: Joi.string().optional(),
      customerId: Joi.string().optional(),
      callbackStatus: Joi.string().valid('pending', 'overdue', 'done').optional(),
      fromDate: Joi.string().optional(),
      toDate: Joi.string().optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  appointmentsCtrl.list
);
// 待回访 / 已超时视图（必须注册在 /appointments/:id 之前）
v1.get(
  '/appointments/callbacks',
  validate({
    paginate: true,
    query: Joi.object({
      status: Joi.string().valid('pending', 'overdue', 'done', 'all').optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  appointmentsCtrl.listCallbacks
);
v1.get('/appointments/stats', requireRole(['super_admin', 'ops', 'director', 'finance_view']), appointmentsCtrl.stats);
v1.post(
  '/appointments',
  validate({
    body: Joi.object({
      customerName: Joi.string().min(2).max(100).required(),
      customerType: Joi.string().optional(),
      organization: Joi.string().allow('').optional(),
      contactPerson: Joi.string().optional(),
      phone: Joi.string().min(7).max(20).required(),
      backupPhone: Joi.string().allow('').optional(),
      email: Joi.string().email().allow('').optional(),
      region: Joi.string().allow('').optional(),
      address: Joi.string().allow('').optional(),
      sourceChannel: Joi.string().optional(),
      preferredStartDate: Joi.string().required(),
      preferredEndDate: Joi.string().allow('').optional(),
      performanceCount: Joi.number().integer().min(1).max(180).required(),
      scheduleId: Joi.string().allow('', null).optional(),
      ticketCount: Joi.number().integer().min(1).max(999).optional(),
      packageType: Joi.string().valid('temple_fair', 'cultural_tourism', 'campus_tour', 'custom').optional(),
      venueProvince: Joi.string().allow('').optional(),
      venueCity: Joi.string().allow('').optional(),
      venueDistrict: Joi.string().allow('').optional(),
      venueAddress: Joi.string().allow('').optional(),
      estimatedBudget: Joi.number().precision(2).optional(),
      totalPerformanceFee: Joi.number().precision(2).optional(),
      depositAmount: Joi.number().precision(2).optional(),
      paymentTerms: Joi.string().allow('').optional(),
      specialRequirements: Joi.string().allow('').optional(),
      remarkInternal: Joi.string().allow('').optional(),
      smsVerifiedFlag: Joi.boolean().default(false),
      // 幂等键：客户端为每次提交生成唯一值，超时重试/重复点击复用同一值
      requestId: Joi.string().trim().max(64).optional(),
      idempotencyKey: Joi.string().trim().max(64).optional(),
      plays: Joi.array()
        .items(
          Joi.object({
            playId: Joi.string().required(),
            sortOrder: Joi.number().integer().optional(),
            performanceDate: Joi.string().optional(),
            performanceTime: Joi.string().optional(),
            note: Joi.string().allow('').optional()
          })
        )
        .optional()
    })
  }),
  appointmentsCtrl.create
);
// 档期实时校验与智能推荐（公开，无需登录；必须注册在 /appointments/public/:no 之前）
v1.get(
  '/appointments/public/slot-check',
  validate({
    query: Joi.object({
      start: Joi.string()
        .pattern(/^\d{4}-\d{2}-\d{2}$/)
        .required(),
      end: Joi.string()
        .pattern(/^\d{4}-\d{2}-\d{2}$/)
        .allow('')
        .optional(),
      days: Joi.number().integer().min(1).max(180).optional()
    })
  }),
  appointmentsCtrl.slotCheck
);
v1.get(
  '/appointments/public/slot-suggest',
  validate({
    query: Joi.object({
      start: Joi.string()
        .pattern(/^\d{4}-\d{2}-\d{2}$/)
        .required(),
      end: Joi.string()
        .pattern(/^\d{4}-\d{2}-\d{2}$/)
        .allow('')
        .optional(),
      days: Joi.number().integer().min(1).max(180).optional()
    })
  }),
  appointmentsCtrl.slotSuggest
);
// 农历 → 公历转换（跨年档期按公历参与冲突检测）
v1.get(
  '/appointments/public/lunar-convert',
  validate({
    query: Joi.object({
      text: Joi.string().max(30).allow('').optional(),
      y: Joi.number().integer().min(1900).max(2100).optional(),
      m: Joi.number().integer().min(1).max(12).optional(),
      d: Joi.number().integer().min(1).max(30).optional(),
      leap: Joi.number().valid(0, 1).optional()
    })
      .or('text', 'y')
      .unknown(false)
  }),
  appointmentsCtrl.lunarConvert
);
// 小程序匿名自助：按手机号查询本人预约状态 / 取消预约（释放票池）
v1.get(
  '/appointments/public/mine',
  validate({
    query: Joi.object({
      phone: Joi.string().min(7).max(20).required()
    })
  }),
  appointmentsCtrl.publicMine
);
v1.post(
  '/appointments/public/:no/cancel',
  validate({
    body: Joi.object({
      phone: Joi.string().min(7).max(20).required()
    })
  }),
  appointmentsCtrl.publicCancel
);
// 预约状态查询（预约编号 + 手机号双重校验）
v1.get(
  '/appointments/public/:no',
  validate({
    query: Joi.object({
      phone: Joi.string().min(7).max(20).required()
    })
  }),
  appointmentsCtrl.publicDetail
);
v1.get('/appointments/:id', requireRole(['super_admin', 'ops', 'director', 'finance_view']), appointmentsCtrl.detail);
v1.patch(
  '/appointments/:id',
  validate({
    body: Joi.object({
      customerName: Joi.string().optional(),
      organization: Joi.string().allow('').optional(),
      phone: Joi.string().optional(),
      contactPerson: Joi.string().optional(),
      preferredStartDate: Joi.string().optional(),
      preferredEndDate: Joi.string().allow('').optional(),
      performanceCount: Joi.number().integer().optional(),
      packageType: Joi.string().valid('temple_fair', 'cultural_tourism', 'campus_tour', 'custom').optional(),
      venueProvince: Joi.string().optional(),
      venueCity: Joi.string().optional(),
      venueDistrict: Joi.string().optional(),
      venueAddress: Joi.string().optional(),
      estimatedBudget: Joi.number().precision(2).allow(null).optional(),
      totalPerformanceFee: Joi.number().precision(2).allow(null).optional(),
      depositAmount: Joi.number().precision(2).allow(null).optional(),
      paymentTerms: Joi.string().optional(),
      specialRequirements: Joi.string().allow('').optional(),
      remarkInternal: Joi.string().allow('').optional(),
      assignedAccountId: Joi.string().allow('').optional(),
      smsVerifiedFlag: Joi.boolean().optional(),
      sourceChannel: Joi.string().optional(),
      status: Joi.string().valid('pending', 'confirmed', 'rejected', 'cancelled', 'converted').optional(),
      rejectReason: Joi.string().allow('').optional(),
      rejectCategory: Joi.string()
        .valid('档期冲突', '人数超限', '预算不符', '资质缺失', '重复提交', '支付异常', '其他')
        .allow('')
        .optional(),
      convertedOrderId: Joi.string().allow('').optional(),
      plays: Joi.array()
        .items(
          Joi.object({
            playId: Joi.string().required(),
            sortOrder: Joi.number().integer().optional(),
            performanceDate: Joi.string().optional(),
            performanceTime: Joi.string().optional(),
            note: Joi.string().allow('').optional()
          })
        )
        .optional()
    }).min(1)
  }),
  requireRole(['super_admin', 'ops', 'director']),
  appointmentsCtrl.update
);
v1.delete('/appointments/:id', requireRole(['super_admin', 'ops']), appointmentsCtrl.remove);
v1.post(
  '/appointments/:id/transition',
  validate({
    body: Joi.object({
      to: Joi.string().valid('confirmed', 'rejected', 'cancelled', 'converted', 'pending').required(),
      reason: Joi.string().allow('').optional(),
      rejectCategory: Joi.string()
        .valid('档期冲突', '人数超限', '预算不符', '资质缺失', '重复提交', '支付异常', '其他')
        .allow('')
        .optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  appointmentsCtrl.transition
);
v1.post(
  '/appointments/:id/callback',
  validate({
    body: Joi.object({
      result: Joi.string().valid('已确认', '改期', '取消', '无法联系').required(),
      confirmedPlay: Joi.string().allow('').max(200).optional(),
      confirmedDate: Joi.string().allow('').optional(),
      confirmedSession: Joi.string().allow('').max(100).optional(),
      confirmedVenue: Joi.string().allow('').max(300).optional(),
      remark: Joi.string().allow('').max(1000).optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  appointmentsCtrl.submitCallback
);
v1.post(
  '/appointments/:id/callback/remind',
  requireRole(['super_admin', 'ops', 'director']),
  appointmentsCtrl.remindCallback
);
v1.get('/appointments/:id/audit-logs', requireRole(['super_admin', 'ops', 'director']), appointmentsCtrl.listAudits);
v1.get(
  '/appointments/:id/plays',
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  appointmentsCtrl.listPlays
);
v1.put('/appointments/:id/plays', requireRole(['super_admin', 'ops']), appointmentsCtrl.setPlays);

// ========== performers（演职人员花名册）==========
v1.get(
  '/performers',
  validate(
    {
      paginate: true,
      query: Joi.object({
        keyword: Joi.string().allow('').max(100).optional(),
        status: Joi.string().max(32).optional(),
        gender: Joi.string().max(16).optional(),
        primaryRole: Joi.string().max(64).optional(),
        rankGrade: Joi.string().max(64).optional(),
        employmentType: Joi.string().max(32).optional(),
        department: Joi.string().max(32).optional(),
        dept: Joi.string().max(32).optional(),
        role: Joi.string().max(64).optional(),
        scope: Joi.string().max(16).optional()
      })
    },
    { stripUnknown: false }
  ),
  requireRole(['super_admin', 'ops', 'director']),
  performersCtrl.list
);
v1.post(
  '/performers',
  validate({
    body: Joi.object({
      staffNo: Joi.string().trim().max(32).optional(),
      name: Joi.string().trim().min(2).max(50).required(),
      gender: Joi.string().valid('男', '女', 'other').allow('').optional(),
      birthDate: Joi.string().allow('').optional(),
      phone: Joi.string().allow('').optional(),
      idCardNo: Joi.string().allow('').optional(),
      rankGrade: Joi.string().allow('').optional(),
      primaryRole: Joi.string().allow('').optional(),
      hireDate: Joi.string().allow('').optional(),
      employmentType: Joi.string().allow('').optional(),
      bankAccount: Joi.string().allow('').optional(),
      bankName: Joi.string().allow('').optional(),
      socialSecurityNo: Joi.string().allow('').optional(),
      status: Joi.string().default('active'),
      remark: Joi.string().allow('').optional(),
      avatarUrl: Joi.string().allow('').optional(),
      agreedSalary: Joi.string().allow('').max(100).optional(),
      dailyRate: Joi.number().min(0).max(100000).allow('').optional(),
      transportType: Joi.string().valid('单趟', '双趟').allow('').optional(),
      travelFeeAmount: Joi.number().min(0).max(100000).allow('').optional()
    })
  }),
  requireRole(['super_admin', 'ops']),
  performersCtrl.create
);
v1.get('/performers/stats', requireRole(['super_admin', 'ops', 'director', 'finance_view']), performersCtrl.stats);
// 自助登记二维码有效性查询（公开接口，必须在 /performers/:id 之前注册）
v1.get('/performers/self-register/qr/:token', performersCtrl.selfRegisterQrInfo);
// 自助登记审核结果查询（公开接口，必须在 /performers/:id 之前注册，否则被 :id 吞掉 404）
v1.get(
  '/performers/self-register/status',
  validate({
    query: Joi.object({
      phone: Joi.string().allow('').max(20).optional(),
      idCardNo: Joi.string().allow('').max(18).optional()
    })
  }),
  performersCtrl.selfRegisterStatus
);
// v20261013：演出入职登记开放时限查询（公开，必须在 /performers/:id 之前注册）
const perfWindowCtrl = require('../../controllers/perf-ops-window');
v1.get('/performers/self-register/window', perfWindowCtrl.publicWindow);
// v20261028 员工编辑弹窗工资预览：当月演出天数 + 未关联订单收入（如未挂场次的路费），须在 /performers/:id 之前注册
v1.get(
  '/performers/:id/salary-preview',
  validate({
    query: Joi.object({
      month: Joi.string()
        .pattern(/^\d{4}-\d{2}$/)
        .optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  performersCtrl.salaryPreview
);
v1.get('/performers/:id', requireRole(['super_admin', 'ops', 'director']), performersCtrl.detail);
v1.patch(
  '/performers/:id',
  validate({
    body: Joi.object({
      staffNo: Joi.string().trim().max(32).optional(),
      name: Joi.string().trim().min(2).max(50).optional(),
      gender: Joi.string().valid('男', '女', 'other').allow('').optional(),
      birthDate: Joi.string().allow('').optional(),
      phone: Joi.string().allow('').optional(),
      idCardNo: Joi.string().allow('').optional(),
      rankGrade: Joi.string().allow('').optional(),
      primaryRole: Joi.string().allow('').optional(),
      hireDate: Joi.string().allow('').optional(),
      employmentType: Joi.string().allow('').optional(),
      // 兼容历史前端提交别名 department（与 employmentType 同义，服务端归一化后写入 employment_type）
      department: Joi.string().allow('').optional(),
      bankAccount: Joi.string().allow('').optional(),
      bankName: Joi.string().allow('').optional(),
      socialSecurityNo: Joi.string().allow('').optional(),
      status: Joi.string().optional(),
      remark: Joi.string().allow('').optional(),
      avatarUrl: Joi.string().allow('').optional(),
      agreedSalary: Joi.string().allow('').max(100).optional(),
      dailyRate: Joi.number().min(0).max(100000).allow('').optional(),
      transportType: Joi.string().valid('单趟', '双趟').allow('').optional(),
      travelFeeAmount: Joi.number().min(0).max(100000).allow('').optional()
    }).min(1)
  }),
  requireRole(['super_admin', 'ops']),
  performersCtrl.update
);
v1.delete('/performers/:id', requireRole('super_admin'), performersCtrl.remove);
// 禁用/启用（禁用是删除前置条件；ops 及以上可操作）
v1.post('/performers/:id/disable', requireRole(['super_admin', 'ops']), performersCtrl.disable);
v1.post('/performers/:id/enable', requireRole(['super_admin', 'ops']), performersCtrl.enable);
// 清理已禁用人员（仅超管；支持 body.ids 指定或分页批量，pageSize 上限 200）
v1.post(
  '/performers/cleanup-disabled',
  validate({
    body: Joi.object({
      ids: Joi.array().items(Joi.string().max(40)).max(200).optional(),
      pageSize: Joi.number().integer().min(1).max(200).optional()
    }).optional()
  }),
  requireRole('super_admin'),
  performersCtrl.cleanupDisabled
);
// 演员自助入职登记（公开接口，扫码访问）
v1.post(
  '/performers/self-register',
  validate({
    body: Joi.object({
      name: Joi.string().trim().min(2).max(50).required(),
      idCardNo: Joi.string()
        .trim()
        .pattern(/^\d{17}[\dXx]$/)
        .required(),
      gender: Joi.string().valid('男', '女', 'other').allow('').optional(),
      phone: Joi.string().allow('').max(20).optional(),
      primaryRole: Joi.string().allow('').max(64).optional(),
      agreedSalary: Joi.string().allow('').max(100).optional(),
      dailyRate: Joi.number().min(0).max(100000).allow('').optional(),
      // v20261013：路费必填（controller 校验中文提示）；允许自定义说明文本，不再限定 单趟/双趟
      transportType: Joi.string().trim().max(30).allow('').optional(),
      remark: Joi.string().allow('').optional(),
      qrToken: Joi.string().max(40).allow('').optional(),
      regulationsConfirmed: Joi.boolean().required()
    })
  }),
  performersCtrl.selfRegister
);
// 管理员审核（通过/退回）
v1.patch('/performers/:id/review', requireRole(['super_admin', 'ops', 'director']), performersCtrl.review);
/* ====== END 演职人员路由 ====== */

/* ====== 订单 orders 路由注册（v1）====== */
const ordersCtrl = require('../../controllers/orders');

v1.get(
  '/orders',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().allow('').max(100).optional(),
      status: Joi.string().max(32).optional(),
      orderType: Joi.string().max(32).optional(),
      customerId: Joi.string().max(64).optional(),
      fromDate: Joi.string().optional(),
      toDate: Joi.string().optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  ordersCtrl.list
);
v1.get('/orders/stats', requireRole(['super_admin', 'ops', 'director', 'finance_view']), ordersCtrl.stats);
v1.post(
  '/orders',
  validate({
    body: Joi.object({
      customerName: Joi.string().min(2).max(100).required(),
      phone: Joi.string().min(7).max(20).required(),
      organization: Joi.string().allow('').optional(),
      orderType: Joi.string().max(32).optional(),
      appointmentId: Joi.string().max(64).allow('').optional(),
      orderDate: Joi.string().optional(),
      totalAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      discountAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      finalAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      depositAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      paidAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      invoiceTitle: Joi.string().allow('').optional(),
      taxNo: Joi.string().allow('').optional(),
      contractNo: Joi.string().allow('').optional(),
      contractUrl: Joi.string().allow('').optional(),
      salesmanName: Joi.string().allow('').optional(),
      performanceStartDate: Joi.string().allow('').optional(),
      performanceEndDate: Joi.string().allow('').optional(),
      performanceCount: Joi.number().integer().min(0).max(365).optional(),
      venueFullAddress: Joi.string().allow('').optional(),
      specialRequirements: Joi.string().allow('').optional(),
      internalRemark: Joi.string().allow('').optional(),
      items: Joi.array()
        .items(
          Joi.object({
            itemType: Joi.string().max(32).optional(),
            playId: Joi.string().allow('').optional(),
            itemName: Joi.string().max(100).optional(),
            quantity: Joi.number().integer().min(1).optional(),
            unitPrice: Joi.number().precision(2).min(0).max(100000000).optional(),
            subtotal: Joi.number().precision(2).min(0).max(100000000).optional(),
            performanceDate: Joi.string().optional(),
            remark: Joi.string().allow('').optional()
          })
        )
        .optional()
    })
  }),
  requireRole(['super_admin', 'ops']),
  ordersCtrl.create
);
v1.get('/orders/:id', requireRole(['super_admin', 'ops', 'director', 'finance_view']), ordersCtrl.detail);
v1.patch(
  '/orders/:id',
  validate({
    body: Joi.object({
      customerName: Joi.string().min(2).max(100).optional(),
      phone: Joi.string().min(7).max(20).optional(),
      organization: Joi.string().allow('').optional(),
      orderType: Joi.string().max(32).optional(),
      orderDate: Joi.string().optional(),
      totalAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      discountAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      finalAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      depositAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      paidAmount: Joi.number().precision(2).min(0).max(100000000).optional(),
      invoiceTitle: Joi.string().allow('').optional(),
      taxNo: Joi.string().allow('').optional(),
      contractNo: Joi.string().allow('').optional(),
      contractUrl: Joi.string().allow('').optional(),
      salesmanName: Joi.string().allow('').optional(),
      performanceStartDate: Joi.string().allow('').optional(),
      performanceEndDate: Joi.string().allow('').optional(),
      performanceCount: Joi.number().integer().min(0).max(365).optional(),
      venueFullAddress: Joi.string().allow('').optional(),
      specialRequirements: Joi.string().allow('').optional(),
      internalRemark: Joi.string().allow('').optional(),
      cancellationReason: Joi.string().allow('').optional(),
      status: Joi.string()
        .valid('draft', 'confirmed', 'partial_paid', 'paid', 'performance', 'completed', 'cancelled', 'refunded')
        .optional(),
      items: Joi.array()
        .items(
          Joi.object({
            itemType: Joi.string().max(32).optional(),
            playId: Joi.string().allow('').optional(),
            itemName: Joi.string().max(100).optional(),
            quantity: Joi.number().integer().min(1).optional(),
            unitPrice: Joi.number().precision(2).min(0).max(100000000).optional(),
            subtotal: Joi.number().precision(2).min(0).max(100000000).optional(),
            performanceDate: Joi.string().optional(),
            remark: Joi.string().allow('').optional()
          })
        )
        .optional()
    }).min(1)
  }),
  requireRole(['super_admin', 'ops', 'director']),
  ordersCtrl.update
);
// v20261003 P3-8：收款独立登记（流水+台账凭证同事务，状态机自动推进）
v1.post(
  '/orders/:id/payments',
  validate({
    body: Joi.object({
      amount: Joi.number().precision(2).positive().max(100000000).required(),
      payChannel: Joi.string().valid('cash', 'transfer', 'wechat', 'alipay', 'cheque').optional(),
      payDate: Joi.string().optional(),
      remark: Joi.string().allow('').max(300).optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_cashier', 'finance_checker']),
  ordersCtrl.registerPayment
);
v1.delete('/orders/:id', requireRole('super_admin'), ordersCtrl.remove);
v1.post(
  '/orders/:id/transition',
  validate({
    body: Joi.object({
      to: Joi.string()
        .valid('draft', 'confirmed', 'partial_paid', 'paid', 'performance', 'completed', 'cancelled', 'refunded')
        .required(),
      reason: Joi.string().allow('').optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  ordersCtrl.transition
);
/* ====== 洛门演出订单花名册 order-roster 路由（v20261008）====== */
const rosterCtrl = require('../../controllers/order-roster');
const ROSTER_READ_ROLES = ['super_admin', 'ops', 'director', 'finance_view'];
const ROSTER_WRITE_ROLES = ['super_admin', 'ops', 'director'];

v1.get('/order-roster/roles', requireRole(ROSTER_READ_ROLES), rosterCtrl.rolesList);
v1.post(
  '/order-roster/roles',
  validate({ body: Joi.object({ name: Joi.string().trim().min(1).max(30).required() }) }),
  requireRole(ROSTER_WRITE_ROLES),
  rosterCtrl.rolesAdd
);
v1.get(
  '/order-roster/stats',
  validate({ query: Joi.object({ orderId: Joi.string().max(64).required() }) }),
  requireRole(ROSTER_READ_ROLES),
  rosterCtrl.stats
);
v1.get(
  '/order-roster',
  validate({
    paginate: true,
    query: Joi.object({
      orderId: Joi.string().max(64).required(),
      keyword: Joi.string().allow('').max(100).optional(),
      performStatus: Joi.string().valid('unconfirmed', 'confirmed', 'cancelled', 'completed').optional(),
      attendanceStatus: Joi.string().allow('').max(16).optional()
    })
  }),
  requireRole(ROSTER_READ_ROLES),
  rosterCtrl.list
);
v1.post(
  '/order-roster',
  validate({
    body: Joi.object({
      orderId: Joi.string().max(64).required(),
      scheduleId: Joi.string().allow('').max(64).optional(),
      performerId: Joi.string().allow('').max(64).optional(),
      name: Joi.string().required(),
      idCardNo: Joi.string().required(),
      phone: Joi.string().required(),
      roleName: Joi.string().required(),
      performStatus: Joi.string().valid('unconfirmed', 'confirmed', 'cancelled', 'completed').optional(),
      attendanceStatus: Joi.string()
        .valid('present', 'absent', 'late', 'early', 'leave', 'rest')
        .allow(null, '')
        .optional(),
      attendanceDate: Joi.string().allow('').optional(),
      attendanceRemark: Joi.string().allow('').max(200).optional(),
      sortOrder: Joi.number().integer().min(0).optional(),
      remark: Joi.string().allow('').max(300).optional()
    })
  }),
  requireRole(ROSTER_WRITE_ROLES),
  rosterCtrl.create
);
// 批量导入（Excel/CSV 前端解析为 JSON；API 对接同契约，≤500 条/批）
v1.post(
  '/order-roster/import',
  validate({
    body: Joi.object({
      orderId: Joi.string().max(64).required(),
      items: Joi.array().min(1).max(500).required()
    })
  }),
  requireRole(ROSTER_WRITE_ROLES),
  rosterCtrl.importRoster
);
// 批量考勤（勾选 ids 或整单 orderId；事务更新）
v1.post(
  '/order-roster/batch-attendance',
  validate({
    body: Joi.object({
      orderId: Joi.string().allow('').max(64).optional(),
      ids: Joi.array().items(Joi.string().max(64)).max(500).optional(),
      attendanceStatus: Joi.string().valid('present', 'absent', 'late', 'early', 'leave', 'rest').required(),
      attendanceDate: Joi.string().allow('').optional(),
      remark: Joi.string().allow('').max(200).optional(),
      performStatusIn: Joi.array()
        .items(Joi.string().valid('unconfirmed', 'confirmed', 'cancelled', 'completed'))
        .optional()
    })
  }),
  requireRole(ROSTER_WRITE_ROLES),
  rosterCtrl.batchAttendance
);
v1.get('/order-roster/:id', requireRole(ROSTER_READ_ROLES), rosterCtrl.detail);
v1.patch(
  '/order-roster/:id',
  validate({
    body: Joi.object({
      scheduleId: Joi.string().allow('').max(64).optional(),
      name: Joi.string().optional(),
      idCardNo: Joi.string().optional(),
      phone: Joi.string().optional(),
      roleName: Joi.string().optional(),
      performStatus: Joi.string().valid('unconfirmed', 'confirmed', 'cancelled', 'completed').optional(),
      attendanceStatus: Joi.string()
        .valid('present', 'absent', 'late', 'early', 'leave', 'rest')
        .allow(null, '')
        .optional(),
      attendanceDate: Joi.string().allow(null, '').optional(),
      attendanceRemark: Joi.string().allow('').max(200).optional(),
      sortOrder: Joi.number().integer().min(0).optional(),
      remark: Joi.string().allow('').max(300).optional()
    }).min(1)
  }),
  requireRole(ROSTER_WRITE_ROLES),
  rosterCtrl.update
);
v1.delete('/order-roster/:id', requireRole('super_admin'), rosterCtrl.remove);
/* ====== END 订单花名册路由 ====== */

/* ====== END 订单路由 ====== */

/* ====== 财务台账 fin 路由注册（v1）====== */
const financeCtrl = require('../../controllers/finance');

const FIN_READ_ROLES = [
  'super_admin',
  'director',
  'finance_view',
  'finance_admin',
  'finance_checker',
  'finance_maker',
  'finance_cashier'
];
const FIN_WRITE_ROLES = ['super_admin', 'finance_admin', 'finance_maker'];

v1.get(
  '/fin/ledger',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().allow('').max(100).optional(),
      voucherType: Joi.string().max(32).optional(),
      voucherCategory: Joi.string().max(32).optional(),
      status: Joi.string().max(32).optional(),
      orderId: Joi.string().max(64).optional(),
      fromDate: Joi.string().optional(),
      toDate: Joi.string().optional()
    })
  }),
  requireRole(FIN_READ_ROLES),
  financeCtrl.list
);
v1.get('/fin/summary', requireRole(FIN_READ_ROLES), financeCtrl.summary);
v1.get('/fin/receivables', requireRole(FIN_READ_ROLES), financeCtrl.receivables);
/* 草稿凭证超期未复核：告警 stale_draft 的处置入口（必须在 /fin/ledger/:id 之前注册） */
v1.get('/fin/ledger/stale-drafts', requireRole(FIN_READ_ROLES), financeCtrl.staleDrafts);
v1.post('/fin/ledger/check-batch', requireRole(['super_admin', 'finance_admin']), financeCtrl.checkBatch);
v1.post(
  '/fin/ledger',
  validate({
    body: Joi.object({
      voucherNo: Joi.string().max(64).allow('').optional(),
      voucherDate: Joi.string().optional(),
      voucherType: Joi.string().valid('receipt', 'payment', 'transfer', 'adjustment').optional(),
      voucherCategory: Joi.string().max(32).allow('').optional(),
      summary: Joi.string().min(2).max(200).required(),
      orderId: Joi.string().max(64).allow('').optional(),
      relatedBatchId: Joi.string().max(64).allow('').optional(),
      debitAmount: Joi.number().precision(2).min(0).optional(),
      creditAmount: Joi.number().precision(2).min(0).optional(),
      balanceAmount: Joi.number().precision(2).optional(),
      offsetAccount: Joi.string().max(100).allow('').optional(),
      cashFlowType: Joi.string().max(32).allow('').optional(),
      cashFlowAmount: Joi.number().precision(2).optional(),
      status: Joi.string().max(32).optional(),
      doubleCheckRequired: Joi.boolean().optional(),
      remark: Joi.string().allow('').optional()
    })
  }),
  requireRole(FIN_WRITE_ROLES),
  financeCtrl.create
);
v1.get('/fin/ledger/:id', requireRole(FIN_READ_ROLES), financeCtrl.detail);
v1.patch(
  '/fin/ledger/:id',
  validate({
    body: Joi.object({
      voucherDate: Joi.string().optional(),
      voucherType: Joi.string().valid('receipt', 'payment', 'transfer', 'adjustment').optional(),
      voucherCategory: Joi.string().max(32).allow('').optional(),
      summary: Joi.string().min(2).max(200).optional(),
      orderId: Joi.string().max(64).allow('').optional(),
      debitAmount: Joi.number().precision(2).min(0).optional(),
      creditAmount: Joi.number().precision(2).min(0).optional(),
      balanceAmount: Joi.number().precision(2).optional(),
      offsetAccount: Joi.string().max(100).allow('').optional(),
      cashFlowType: Joi.string().max(32).allow('').optional(),
      cashFlowAmount: Joi.number().precision(2).optional(),
      status: Joi.string().max(32).optional(),
      remark: Joi.string().allow('').optional()
    }).min(1)
  }),
  // finance_checker 仅为提交复核而放行；控制器内限制其只能 PATCH status=checked
  requireRole(['super_admin', 'finance_admin', 'finance_maker', 'finance_checker']),
  financeCtrl.update
);
v1.patch(
  '/fin/ledger/:id/void',
  validate({
    body: Joi.object({
      reason: Joi.string().trim().min(2).max(200).required() // 作废原因（审计痕迹，必填）
    })
  }),
  // 作废=破坏性终态操作，与删除同级权限（super_admin/finance_admin）
  requireRole(['super_admin', 'finance_admin']),
  financeCtrl.voidVoucher
);
v1.delete('/fin/ledger/:id', requireRole(['super_admin', 'finance_admin']), financeCtrl.remove);

/* ====== P0-2 科目体系 / 复式分录 + P0-3 税费计提 ====== */
const finAccCtrl = require('../../controllers/finance-accounting');
v1.get('/fin/accounts', requireRole(FIN_READ_ROLES), finAccCtrl.accounts);
v1.get('/fin/journals', requireRole(FIN_READ_ROLES), finAccCtrl.journals);
v1.get('/fin/journals/trial-balance', requireRole(FIN_READ_ROLES), finAccCtrl.trialBalance);
v1.get('/fin/journals/balances', requireRole(FIN_READ_ROLES), finAccCtrl.balances);
v1.get('/fin/tax/config', requireRole(FIN_READ_ROLES), finAccCtrl.taxConfig);
v1.patch('/fin/tax/config', requireRole(['super_admin', 'finance_admin']), finAccCtrl.updateTaxConfig);
v1.get('/fin/tax/profiles', requireRole(FIN_READ_ROLES), finAccCtrl.taxProfiles);
v1.post('/fin/tax/profile', requireRole(['super_admin', 'finance_admin']), finAccCtrl.applyTaxProfile);
v1.post('/fin/tax/accrue', requireRole(['super_admin', 'finance_admin']), finAccCtrl.accrue);
v1.get('/fin/tax/accruals', requireRole(FIN_READ_ROLES), finAccCtrl.accruals);
v1.get('/fin/tax/accrue-candidates', requireRole(FIN_READ_ROLES), finAccCtrl.accrueCandidates);

/* ====== 业务单据 ↔ 财务凭证关联（0024） ====== */
v1.get('/fin/doc-links', requireRole(FIN_READ_ROLES), finAccCtrl.docLinks);
v1.post('/fin/doc-links', requireRole(['super_admin', 'finance_admin']), finAccCtrl.docLinkCreate);
v1.delete('/fin/doc-links/:id', requireRole(['super_admin', 'finance_admin']), finAccCtrl.docLinkRemove);
v1.post('/fin/doc-links/backfill', requireRole(['super_admin', 'finance_admin']), finAccCtrl.docLinkBackfill);
v1.get('/fin/doc-links/coverage', requireRole(FIN_READ_ROLES), finAccCtrl.docLinkCoverage);

/* ====== I-03 银行对账 / I-04 告警闭环 / I-06 分账结算 / I-07 报表 / I-10 分类字典 ====== */
const finOpsCtrl = require('../../controllers/finance-ops');
const FIN_ADMIN_ROLES = ['super_admin', 'finance_admin'];

// —— 告警闭环（I-04）——
v1.get('/fin/alerts', requireRole(FIN_READ_ROLES), finOpsCtrl.alertList);
v1.get('/fin/alerts/stats', requireRole(FIN_READ_ROLES), finOpsCtrl.alertStats);
v1.post('/fin/alerts/:id/ack', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.alertAck);
v1.post('/fin/alerts/:id/resolve', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.alertResolve);
v1.post('/fin/alerts/:id/ignore', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.alertIgnore);
// —— 巡检与规则库 ——
v1.post('/fin/audit/run', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.auditRun);
v1.get('/fin/audit/rules', requireRole(FIN_READ_ROLES), finOpsCtrl.auditRules);
// —— 受控分类字典（I-10）——
v1.get('/fin/categories', requireRole(FIN_READ_ROLES), finOpsCtrl.categories);
// —— 银行对账（I-03）——
v1.get('/fin/recons', requireRole(FIN_READ_ROLES), finOpsCtrl.reconList);
v1.post('/fin/recons/import', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.reconImport);
v1.post('/fin/recons/match', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.reconMatch);
v1.post('/fin/recons/generate', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.reconGenerate);
// —— 分账结算（I-06）——
v1.get('/fin/settlements', requireRole(FIN_READ_ROLES), finOpsCtrl.settlementList);
v1.get('/fin/settlements/pending', requireRole(FIN_READ_ROLES), finOpsCtrl.settlementPending);
v1.post('/fin/settlements/generate', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.settlementGenerate);
v1.post('/fin/settlements/:id/confirm', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.settlementConfirm);
v1.post('/fin/settlements/:id/pay', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.settlementPay);
// —— 报表（I-07）——
v1.get('/fin/reports', requireRole(FIN_READ_ROLES), finOpsCtrl.reportList);
v1.get('/fin/reports/subscriptions', requireRole(FIN_READ_ROLES), finOpsCtrl.subscriptionList);
v1.post('/fin/reports/subscriptions', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.subscriptionUpsert);
v1.post('/fin/reports/snapshot/:id/push', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.reportPush);
v1.post('/fin/reports/:key/generate', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.reportGenerate);
v1.get('/fin/reports/:key/export', requireRole(FIN_READ_ROLES), finOpsCtrl.reportExport);
// 报表导出文件下载（仅 exports/finance 下受控文件名；必须早于 :key 通配的确定性注册）
v1.get('/fin/reports/export-file/:fileName', requireRole(FIN_READ_ROLES), finOpsCtrl.reportExportFile);
// —— 定时任务状态 ——
v1.get('/fin/worker/status', requireRole(FIN_READ_ROLES), finOpsCtrl.workerStatus);

// ── 财务配置与推送日志（补建 G2 / G3）──
v1.get('/fin/config', requireRole(FIN_READ_ROLES), finOpsCtrl.configGet);
v1.put('/fin/config', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.configSave);
v1.post('/fin/config/test-push', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.configTestPush);
v1.get('/fin/push-logs', requireRole(FIN_READ_ROLES), finOpsCtrl.pushLogList);
v1.get('/fin/config/mail-diagnose', requireRole(FIN_READ_ROLES), finOpsCtrl.mailDiagnose);
v1.post('/fin/push-logs/:id/retry', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.pushLogRetry);
// —— 退款审批工作流（I-09）——
v1.get('/fin/refunds/pending', requireRole(FIN_READ_ROLES), finOpsCtrl.refundPending);
v1.post('/fin/refunds/apply', requireRole(FIN_WRITE_ROLES), finOpsCtrl.refundApply);
v1.post('/fin/refunds/:id/approve', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.refundApprove);
v1.post('/fin/refunds/:id/reject', requireRole(FIN_ADMIN_ROLES), finOpsCtrl.refundReject);
/* ====== END 财务路由 ====== */

/* ====== 库存 inventory 路由注册（v1）====== */
const inventoryCtrl = require('../../controllers/inventory');

v1.get(
  '/inventory/items',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().allow('').max(100).optional(),
      category: Joi.string().max(32).optional(),
      status: Joi.string().max(32).optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  inventoryCtrl.listItems
);
v1.post(
  '/inventory/items',
  validate({
    body: Joi.object({
      sku: Joi.string().max(64).allow('').optional(),
      name: Joi.string().min(1).max(100).required(),
      category: Joi.string().max(32).allow('').optional(),
      specModel: Joi.string().max(100).allow('').optional(),
      quantity: Joi.number().integer().min(0).optional(),
      safetyStock: Joi.number().integer().min(0).optional(),
      unit: Joi.string().max(32).allow('').optional(),
      unitPrice: Joi.number().precision(2).min(0).optional(),
      location: Joi.string().max(100).allow('').optional(),
      status: Joi.string().max(32).optional(),
      borrower: Joi.string().max(64).allow('').optional(),
      expectedReturnDate: Joi.string().allow('').optional(),
      lastCheckDate: Joi.string().allow('').optional(),
      imageUrl: Joi.string().allow('').optional(),
      remark: Joi.string().allow('').optional()
    })
  }),
  requireRole(['super_admin', 'ops']),
  inventoryCtrl.createItem
);
v1.get('/inventory/items/:id', requireRole(['super_admin', 'ops', 'director']), inventoryCtrl.detailItem);
v1.patch(
  '/inventory/items/:id',
  validate({
    body: Joi.object({
      sku: Joi.string().max(64).allow('').optional(),
      name: Joi.string().min(1).max(100).optional(),
      category: Joi.string().max(32).allow('').optional(),
      specModel: Joi.string().max(100).allow('').optional(),
      quantity: Joi.number().integer().min(0).optional(),
      safetyStock: Joi.number().integer().min(0).optional(),
      unit: Joi.string().max(32).allow('').optional(),
      unitPrice: Joi.number().precision(2).min(0).optional(),
      location: Joi.string().max(100).allow('').optional(),
      status: Joi.string().max(32).optional(),
      borrower: Joi.string().max(64).allow('').optional(),
      expectedReturnDate: Joi.string().allow('').optional(),
      lastCheckDate: Joi.string().allow('').optional(),
      imageUrl: Joi.string().allow('').optional(),
      adjustReason: Joi.string().max(200).allow('').optional(),
      remark: Joi.string().allow('').optional()
    }).min(1)
  }),
  requireRole(['super_admin', 'ops']),
  inventoryCtrl.updateItem
);
v1.delete('/inventory/items/:id', requireRole('super_admin'), inventoryCtrl.removeItem);
v1.get(
  '/inventory/records',
  validate({
    paginate: true,
    query: Joi.object({
      itemId: Joi.string().max(64).optional(),
      opType: Joi.string().max(32).optional(),
      fromDate: Joi.string().optional(),
      toDate: Joi.string().optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  inventoryCtrl.listRecords
);
v1.post(
  '/inventory/records',
  validate({
    body: Joi.object({
      itemId: Joi.string().max(64).required(),
      opType: Joi.string().valid('in', 'out', 'borrow', 'return', 'loss').required(),
      quantity: Joi.number().integer().min(1).required(),
      opDate: Joi.string().optional(),
      relatedScheduleId: Joi.string().max(64).allow('').optional(),
      operator: Joi.string().max(64).allow('').optional(),
      borrower: Joi.string().max(64).allow('').optional(),
      expectedReturnDate: Joi.string().allow('').optional(),
      playTitle: Joi.string().max(100).allow('').optional(),
      usage: Joi.string().max(200).allow('').optional(),
      remark: Joi.string().max(200).allow('').optional()
    })
  }),
  requireRole(['super_admin', 'ops']),
  inventoryCtrl.createRecord
);
/* ====== END 库存路由 ====== */

/* ====== 剧目 plays 路由注册（v1）====== */
const playsCtrl = require('../../controllers/plays');
v1.get(
  '/plays',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().optional(),
      genre: Joi.string().optional(),
      status: Joi.string().optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  playsCtrl.list
);
v1.post(
  '/plays',
  validate({
    body: Joi.object({
      title: Joi.string().min(1).max(200).required(),
      playCode: Joi.string().allow('').optional(),
      subtitle: Joi.string().allow('').optional(),
      genre: Joi.string().allow('').optional(),
      durationMinutes: Joi.number().integer().optional(),
      author: Joi.string().allow('').optional(),
      posterUrl: Joi.string().allow('').optional(),
      synopsis: Joi.string().allow('').optional(),
      castSummary: Joi.string().allow('').optional(),
      difficultyLevel: Joi.string().allow('').optional(),
      status: Joi.string().default('active')
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  playsCtrl.create
);
v1.get('/plays/:id', requireRole(['super_admin', 'ops', 'director', 'finance_view']), playsCtrl.detail);
v1.patch('/plays/:id', requireRole(['super_admin', 'ops', 'director']), playsCtrl.update);
v1.delete('/plays/:id', requireRole(['super_admin']), playsCtrl.remove);

/* ====== 剧目分类 play-categories 路由注册（v20260919 移植）====== */
const playCatCtrl = require('../../controllers/play-categories');
v1.get('/play-categories', requireRole(['super_admin', 'ops', 'director', 'finance_view']), playCatCtrl.list);
v1.post(
  '/play-categories',
  validate({
    body: Joi.object({
      name: Joi.string().min(1).max(30).required(),
      sortOrder: Joi.number().integer().positive().optional(),
      status: Joi.string().valid('active', 'disabled').optional(),
      note: Joi.string().allow('').max(200).optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  playCatCtrl.create
);
v1.patch(
  '/play-categories/:id',
  validate({
    body: Joi.object({
      name: Joi.string().min(1).max(30).optional(),
      sortOrder: Joi.number().integer().positive().optional(),
      status: Joi.string().valid('active', 'disabled').optional(),
      note: Joi.string().allow('').max(200).optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  playCatCtrl.update
);
v1.delete('/play-categories/:id', requireRole(['super_admin']), playCatCtrl.remove);

/* ====== 内容管理 content 路由注册（v1）====== */
const contentCtrl = require('../../controllers/content');

// 公开路由（无鉴权）：仅供前台 news.html 等公开页拉取已发布内容，强制 publishStatus=published
v1.get(
  '/contents/public',
  validate({ paginate: true, query: Joi.object({ keyword: Joi.string().optional(), type: Joi.string().optional() }) }),
  contentCtrl.publicList
);
v1.get(
  '/contents',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().optional(),
      type: Joi.string().optional(),
      publishStatus: Joi.string().optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  contentCtrl.list
);
v1.post(
  '/contents',
  validate({
    body: Joi.object({
      type: Joi.string().valid('news', 'article', 'notice', 'gallery', 'video', 'banner').required(),
      title: Joi.string().min(1).max(200).required(),
      subtitle: Joi.string().allow('').optional(),
      coverImage: Joi.string().allow('').optional(),
      contentBody: Joi.string().allow('').optional(),
      summary: Joi.string().allow('').optional(),
      publishStatus: Joi.string().default('draft'),
      publishDate: Joi.string().optional(),
      authorName: Joi.string().allow('').optional(),
      sortWeight: Joi.number().integer().optional(),
      tagsJson: Joi.string().allow('').optional(),
      extraJson: Joi.string().allow('').optional()
    })
  }),
  requireRole(['super_admin', 'ops']),
  contentCtrl.create
);
v1.get('/contents/:id', requireRole(['super_admin', 'ops', 'director', 'finance_view']), contentCtrl.detail);
v1.patch('/contents/:id', requireRole(['super_admin', 'ops']), contentCtrl.update);
v1.delete('/contents/:id', requireRole('super_admin'), contentCtrl.remove);

/* ====== 文件上传 upload 路由注册（v20261004 补注册：控制器/存储层早已存在，仅缺路由挂载）====== */
const uploadCtrl = require('../../controllers/upload');
v1.post('/upload', requireRole(['super_admin', 'ops', 'director']), uploadCtrl.upload);
v1.post('/upload/multi', requireRole(['super_admin', 'ops', 'director']), uploadCtrl.uploadMulti);
v1.delete('/upload', requireRole(['super_admin', 'ops']), uploadCtrl.remove);

/* ====== 排期 schedules 路由注册（v1）====== */
const schedCtrl = require('../../controllers/schedules');
v1.get(
  '/schedules',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().optional(),
      status: Joi.string().optional(),
      year: Joi.number().integer().optional(),
      month: Joi.number().integer().optional(),
      dateFrom: Joi.string().optional(),
      dateTo: Joi.string().optional()
    }).unknown(true)
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  schedCtrl.list
);
v1.post('/schedules', requireRole(['super_admin', 'ops', 'director']), schedCtrl.create);
v1.get('/schedules/stats', requireRole(['super_admin', 'ops', 'director', 'finance_view']), schedCtrl.stats);
// 日历视图（月历/周视图专用，轻量返回）—— 必须在 /schedules/:id 之前注册
v1.get('/schedules/availability', requireRole(['super_admin', 'ops', 'director']), schedCtrl.availability);
v1.get(
  '/schedules/calendar',
  validate({
    query: Joi.object({
      year: Joi.number().integer().optional(),
      month: Joi.number().integer().min(1).max(12).optional(),
      status: Joi.string().optional()
    })
  }),
  requireRole(['super_admin', 'admin', 'ops', 'director', 'finance_view', 'staff']),
  schedCtrl.calendar
);
// 档期冲突检测（后端计算，前端不再全量扫描）
v1.get(
  '/schedules/conflicts',
  validate({ query: Joi.object({ dateFrom: Joi.string().optional(), dateTo: Joi.string().optional() }) }),
  requireRole(['super_admin', 'admin', 'ops', 'director']),
  schedCtrl.conflicts
);
v1.get('/schedules/:id', requireRole(['super_admin', 'ops', 'director', 'finance_view']), schedCtrl.detail);
v1.patch('/schedules/:id', requireRole(['super_admin', 'ops', 'director']), schedCtrl.update);
v1.delete('/schedules/:id', requireRole('super_admin'), schedCtrl.remove);

/* ====== 考勤 attendance 路由注册（v1）====== */
const attCtrl = require('../../controllers/attendance');
v1.get(
  '/attendance',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().optional(),
      staffId: Joi.string().optional(),
      month: Joi.string().optional(),
      type: Joi.string().optional()
    }).unknown(true)
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  attCtrl.list
);
v1.get('/attendance/stats', requireRole(['super_admin', 'ops', 'director', 'finance_view']), attCtrl.stats);
// 请假申请（v20260919：必须在 /attendance/:id 之前注册，否则 leaves 被 :id 参数路由吞掉返回 404）
v1.get(
  '/attendance/leaves',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().optional(),
      staffId: Joi.string().optional(),
      status: Joi.string().optional()
    }).unknown(true)
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  attCtrl.leaveList
);
v1.post('/attendance/leaves', requireRole(['super_admin', 'ops', 'director']), attCtrl.leaveCreate);
v1.patch('/attendance/leaves/:id/approve', requireRole(['super_admin', 'ops', 'director']), attCtrl.leaveApprove);
// v20261029h 编辑请假单（类型/日期/天数/事由；已批准单编辑后重置待审批并清考勤同步行）；必须在 /attendance/:id 之前注册
v1.put(
  '/attendance/leaves/:id',
  validate({
    body: Joi.object({
      leaveType: Joi.string().optional(),
      dateFrom: Joi.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      dateTo: Joi.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      totalDays: Joi.number().min(0.5).max(31).optional(),
      reason: Joi.string().allow('').optional()
    }).unknown(false)
  }),
  requireRole(['super_admin', 'ops', 'director']),
  attCtrl.leaveUpdate
);
// v20261017g：删除请假单（仅 rejected/cancelled，供 E2E 自动清理）；必须在 /attendance/:id 之前注册
v1.delete('/attendance/leaves/:id', requireRole(['super_admin', 'ops', 'director']), attCtrl.leaveRemove);
// v20261028b 补假：已批准请假单安排补假日期（自动生成 full 出勤考勤）；必须在 /attendance/:id 之前注册
v1.post(
  '/attendance/leaves/:id/makeup',
  validate({
    body: Joi.object({
      makeupDate: Joi.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .required()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  attCtrl.leaveMakeup
);
v1.delete('/attendance/leaves/:id/makeup', requireRole(['super_admin', 'ops', 'director']), attCtrl.leaveMakeupCancel);
// v20261012 打卡新规参数（日/晚场窗口基准、迟到罚款、事故分级、装台卸台）：必须在 /attendance/:id 之前注册
v1.get(
  '/attendance/punch-params',
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  attCtrl.getPunchParamsCtrl
);
v1.put('/attendance/punch-params', requireRole(['super_admin', 'ops', 'director']), attCtrl.savePunchParamsCtrl);
// v20261017 全团打卡总控（休假/暂停/恢复）：必须在 /attendance/:id 之前注册
const punchControlCtrl = require('../../controllers/punch-control');
v1.get(
  '/attendance/punch-control',
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  punchControlCtrl.getCtrl
);
v1.post(
  '/attendance/punch-control/start',
  validate({
    body: Joi.object({
      kind: Joi.string().valid('vacation', 'pause').required(),
      reason: Joi.string().allow('').max(100).optional()
    })
  }),
  requireRole(['super_admin', 'ops']),
  punchControlCtrl.startCtrl
);
v1.post('/attendance/punch-control/stop', requireRole(['super_admin', 'ops']), punchControlCtrl.stopCtrl);
// v20261030d 深夜打卡人工复核（上班卡北京时间≥复核阈值转 pending_review，管理端作废/记正常/确认迟到）：必须在 /attendance/:id 之前注册
const punchReviewCtrl = require('../../controllers/punch-review');
v1.get(
  '/attendance/punch-review',
  validate({
    query: Joi.object({
      month: Joi.string()
        .pattern(/^\d{4}-\d{2}$/)
        .allow('')
        .optional()
    })
  }),
  requireRole(['super_admin', 'admin', 'ops', 'director', 'finance_view']),
  punchReviewCtrl.list
);
v1.post(
  '/attendance/punch-review/:id',
  validate({
    body: Joi.object({
      action: Joi.string().valid('voided', 'normal', 'late').required(),
      note: Joi.string().allow('').max(200).optional()
    })
  }),
  requireRole(['super_admin', 'admin', 'ops']),
  punchReviewCtrl.review
);
// v20261013：演出入职/演职操作开放时限参数（前10天开放登记·演出开始开放操作·结束后24小时关闭）
v1.get('/system/perf-ops-window', requireRole(['super_admin', 'ops', 'director']), perfWindowCtrl.getParamsCtrl);
v1.put('/system/perf-ops-window', requireRole(['super_admin', 'ops']), perfWindowCtrl.saveParamsCtrl);
v1.get('/attendance/:id', requireRole(['super_admin', 'ops', 'director', 'finance_view']), attCtrl.detail);
v1.post('/attendance', requireRole(['super_admin', 'ops', 'director']), attCtrl.create);
// v20261004a：批量导入（≤500条/次；同人同日已存在→跳过不覆盖），鉴权与写接口一致
v1.post('/attendance/import', requireRole(['super_admin', 'ops', 'director']), attCtrl.importRecords);
// 管理员批量补打卡（≤200人/次；自动补 in+out，无 GPS，状态按时间判定）
v1.post('/attendance/batch-punch', requireRole(['super_admin', 'ops', 'director']), attCtrl.batchPunch);
// v20261025 按结算区间多员工批量手工考勤（≤500条/次；同人同日已有→跳过；PL 超限→failed）
v1.post('/attendance/batch-entry', requireRole(['super_admin', 'ops', 'director']), attCtrl.batchEntry);
v1.patch('/attendance/:id', requireRole(['super_admin', 'ops', 'director']), attCtrl.update);
v1.delete('/attendance/:id', requireRole(['super_admin']), attCtrl.remove);

/* ====== 工资 wages 路由注册（v20260908h：无底薪工资条）====== */
const wagesCtrl = require('../../controllers/wages');
v1.get(
  '/wages',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().optional(),
      month: Joi.string().optional(),
      batchId: Joi.string().optional(),
      performerId: Joi.string().optional(),
      staffNo: Joi.string().optional()
    }).unknown(true)
  }),
  requireRole([
    'super_admin',
    'ops',
    'director',
    'finance_view',
    'finance_admin',
    'finance_maker',
    'finance_checker',
    'finance_cashier'
  ]),
  wagesCtrl.list
);
v1.get(
  '/wages/:id',
  requireRole([
    'super_admin',
    'ops',
    'director',
    'finance_view',
    'finance_admin',
    'finance_maker',
    'finance_checker',
    'finance_cashier'
  ]),
  wagesCtrl.detail
);
v1.post('/wages', requireRole(['super_admin', 'ops', 'director']), wagesCtrl.create);
v1.post('/wages/generate', requireRole(['super_admin', 'ops', 'director']), wagesCtrl.generate);
v1.patch('/wages/:id', requireRole(['super_admin', 'ops', 'director']), wagesCtrl.update);
v1.post('/wages/:id/review', requireRole(['super_admin', 'ops', 'director']), wagesCtrl.review);
v1.delete('/wages/:id', requireRole('super_admin'), wagesCtrl.remove);
v1.get(
  '/wage-batches',
  requireRole([
    'super_admin',
    'ops',
    'director',
    'finance_view',
    'finance_admin',
    'finance_maker',
    'finance_checker',
    'finance_cashier'
  ]),
  wagesCtrl.batchList
);
v1.post('/wage-batches', requireRole(['super_admin', 'ops', 'director']), wagesCtrl.batchCreate);
v1.post('/wage-batches/:id/confirm', requireRole(['super_admin', 'ops', 'director']), wagesCtrl.batchConfirm);
v1.post('/wage-batches/:id/post', requireRole(['super_admin', 'ops', 'director']), wagesCtrl.batchPost);
// v20261029i 批次撤回（发放错误修正：撤回 → 修正 → 审核 → 重新发放；posted 撤回同步删 draft 台账分录）
v1.post('/wage-batches/:id/unpost', requireRole(['super_admin', 'ops', 'director']), wagesCtrl.batchUnpost);
v1.get('/wage-rules', requireRole(['super_admin', 'ops', 'director', 'finance_view']), wagesCtrl.rulesList);
v1.get(
  '/wage-rules/:rankGrade',
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  wagesCtrl.rulesDetail
);

/* ====== 差旅路费 travel-expenses 路由注册（v20261015）====== */
const travelExpCtrl = require('../../controllers/travel-expenses');
v1.get(
  '/travel-expenses',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().allow('').optional(),
      performerId: Joi.string().optional(),
      scheduleId: Joi.string().optional(),
      month: Joi.string().optional(),
      status: Joi.string().valid('active', 'cancelled', 'pending', 'rejected').optional()
    }).unknown(true)
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  travelExpCtrl.list
);
// 自助报销（v20261024）：天工资人员提交/查询自己的路费报销，须注册在 /:id 之前防遮蔽
v1.get('/travel-expenses/mine', travelExpCtrl.myList);
v1.post(
  '/travel-expenses/mine',
  validate({
    body: Joi.object({
      expenseDate: Joi.string().allow('').optional(),
      amount: Joi.number().precision(2).positive().required(),
      transportType: Joi.string().allow('').max(20).optional(),
      scheduleId: Joi.string().allow('', null).optional(),
      remark: Joi.string().allow('').max(300).optional(),
      description: Joi.string().allow('').max(300).optional()
    })
  }),
  travelExpCtrl.myCreate
);
v1.get('/travel-expenses/:id', requireRole(['super_admin', 'ops', 'director', 'finance_view']), travelExpCtrl.detail);
v1.post(
  '/travel-expenses',
  validate({
    body: Joi.object({
      performerId: Joi.string().required(),
      scheduleId: Joi.string().allow('', null).optional(),
      orderId: Joi.string().allow('', null).optional(),
      expenseDate: Joi.string().allow('').optional(),
      amount: Joi.number().precision(2).positive().required(),
      transportType: Joi.string().allow('').max(20).optional(),
      description: Joi.string().allow('').max(300).optional(),
      remark: Joi.string().allow('').max(300).optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  travelExpCtrl.create
);
v1.patch(
  '/travel-expenses/:id',
  validate({
    body: Joi.object({
      performerId: Joi.string().optional(),
      scheduleId: Joi.string().allow('', null).optional(),
      orderId: Joi.string().allow('', null).optional(),
      expenseDate: Joi.string().allow('').optional(),
      amount: Joi.number().precision(2).positive().optional(),
      transportType: Joi.string().allow('').max(20).optional(),
      description: Joi.string().allow('').max(300).optional(),
      status: Joi.string().valid('active', 'cancelled', 'pending', 'rejected').optional(),
      remark: Joi.string().allow('').max(300).optional()
    }).min(1)
  }),
  requireRole(['super_admin', 'ops', 'director']),
  travelExpCtrl.update
);
v1.delete('/travel-expenses/:id', requireRole(['super_admin']), travelExpCtrl.remove);
v1.get(
  '/travel-expenses/summary/:performerId/:month',
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  travelExpCtrl.summaryByPerformerMonth
);

/* ====== 员工借款 employee-loans 路由注册（v20261017）====== */
const loanCtrl = require('../../controllers/employee-loans');
v1.get('/employee-loans', requireRole(['super_admin', 'ops', 'director', 'finance_view']), loanCtrl.list);
// 员工自助：身份只认 performer token；匿名 401，跨用户 403
v1.get('/employee-loans/mine', requireRole('performer'), loanCtrl.myLoans);
v1.post(
  '/employee-loans',
  requireRole('performer'),
  validate({
    body: Joi.object({
      // performerId 可选：仅用于与 token 身份比对，不匹配直接 403；实际借款人始终取 token
      performerId: Joi.string().optional(),
      amount: Joi.number().positive().required(),
      loanDate: Joi.string().optional(),
      reason: Joi.string().allow('').optional(),
      remark: Joi.string().allow('').optional(),
      requestId: Joi.string().trim().max(64).optional(),
      idempotencyKey: Joi.string().trim().max(64).optional()
    }).unknown(true)
  }),
  loanCtrl.create
);
v1.post('/employee-loans/:id/approve', requireRole(['super_admin', 'ops', 'director']), loanCtrl.approve);
v1.post('/employee-loans/:id/reject', requireRole(['super_admin', 'ops', 'director']), loanCtrl.reject);
v1.post('/employee-loans/:id/repay', requireRole(['super_admin', 'ops', 'director', 'finance_admin']), loanCtrl.repay);
v1.delete('/employee-loans/:id', requireRole(['super_admin']), loanCtrl.remove);
v1.get(
  '/employee-loans/summary/:performerId/:month',
  requireRole(['super_admin', 'ops', 'director', 'finance_view']),
  loanCtrl.summary
);

/* ====== 装卸车登记 load-unload-records 路由注册（v20261028f）====== */
const luCtrl = require('../../controllers/load-unload-records');
v1.get('/load-unload-records', requireRole(['super_admin', 'ops', 'director', 'finance_view']), luCtrl.list);
v1.get('/load-unload-records/:id', requireRole(['super_admin', 'ops', 'director', 'finance_view']), luCtrl.detail);
v1.post(
  '/load-unload-records',
  requireRole(['super_admin', 'ops', 'director']),
  validate({
    body: Joi.object({
      performerId: Joi.string().required(),
      recordDate: Joi.string().optional(),
      recordType: Joi.string().valid('load', 'unload').required(),
      attend: Joi.boolean().optional(),
      remark: Joi.string().allow('').optional()
    }).unknown(true)
  }),
  luCtrl.create
);
v1.patch(
  '/load-unload-records/:id',
  requireRole(['super_admin', 'ops', 'director']),
  validate({
    body: Joi.object({
      recordDate: Joi.string().optional(),
      recordType: Joi.string().valid('load', 'unload').optional(),
      attend: Joi.boolean().optional(),
      remark: Joi.string().allow('').optional()
    }).unknown(true)
  }),
  luCtrl.update
);
v1.delete('/load-unload-records/:id', requireRole(['super_admin', 'ops', 'director']), luCtrl.remove);

/* ====== 演员表 cast-sheets 路由注册（v1）====== */
// 权限：白名单放开到 创建者/管理员 场景，最终「仅创建者或管理员」判定在控制器内 _assertCanOperate
const CAST_SHEET_ROLES = ['super_admin', 'admin', 'ops', 'director'];
const castSheetsCtrl = require('../../controllers/cast-sheets');
v1.get(
  '/cast-sheets',
  validate({
    paginate: true,
    query: Joi.object({
      scheduleId: Joi.string().optional(),
      playId: Joi.string().optional(),
      status: Joi.string().optional()
    }).unknown(true)
  }),
  requireRole(CAST_SHEET_ROLES),
  castSheetsCtrl.list
);
// 历史花名册（只读）：角色对照派单复用历史已登记人员，必须放在 /:id 之前
v1.get('/cast-sheets/historical-roster', requireRole(CAST_SHEET_ROLES), castSheetsCtrl.historicalRoster);
// 注意：/cast-sheets/public 已在公开路由区注册，此处 /:id 系列不与其冲突
v1.get('/cast-sheets/:id/versions', requireRole(CAST_SHEET_ROLES), castSheetsCtrl.listVersions);
v1.get('/cast-sheets/:id/versions/:vid', requireRole(CAST_SHEET_ROLES), castSheetsCtrl.getVersion);
v1.post('/cast-sheets/:id/versions/:vid/rollback', requireRole(CAST_SHEET_ROLES), castSheetsCtrl.rollback);
v1.post('/cast-sheets/:id/visibility', requireRole(CAST_SHEET_ROLES), castSheetsCtrl.setVisibility);
v1.get('/cast-sheets/:id', requireRole(CAST_SHEET_ROLES), castSheetsCtrl.detail);
v1.post('/cast-sheets', requireRole(CAST_SHEET_ROLES), castSheetsCtrl.create);
v1.patch('/cast-sheets/:id', requireRole(CAST_SHEET_ROLES), castSheetsCtrl.update);
v1.delete('/cast-sheets/:id', requireRole(CAST_SHEET_ROLES), castSheetsCtrl.remove);

/* ====== 系统设置 system-settings 路由注册（v1）====== */
const settCtrl = require('../../controllers/system-settings');
v1.get(
  '/system/settings',
  validate({
    paginate: true,
    query: Joi.object({ keyword: Joi.string().optional(), group: Joi.string().optional() }).unknown(true)
  }),
  requireRole(['super_admin', 'ops']),
  settCtrl.list
);
v1.get('/system/info', requireRole(['super_admin', 'ops']), settCtrl.systemInfo);
v1.get('/system/settings/key/:key', requireRole(['super_admin', 'ops', 'director', 'finance_view']), settCtrl.getByKey);
v1.get('/system/settings/:id', requireRole(['super_admin', 'ops']), settCtrl.detail);
v1.post('/system/settings', requireRole(['super_admin']), settCtrl.create);
v1.patch('/system/settings/:id', requireRole(['super_admin']), settCtrl.update);
v1.post('/system/settings/batch', requireRole(['super_admin']), settCtrl.batchUpdate);
v1.delete('/system/settings/:id', requireRole('super_admin'), settCtrl.remove);

/* ====== 配置中心 admin-config 路由注册（仅系统管理员，保存即热生效）====== */
const adminConfigCtrl = require('../../controllers/admin-config');
v1.get('/admin/config', requireRole('super_admin'), adminConfigCtrl.schema);
v1.put('/admin/config', requireRole('super_admin'), adminConfigCtrl.save);
v1.get('/admin/config/logs', validate({ paginate: true }), requireRole('super_admin'), adminConfigCtrl.logs);

/* ====== 小程序 URL Link 公开接口（v20261127）：微信内置浏览器点击直达小程序 ====== */
const miniprogramLinkCtrl = require('../../controllers/miniprogram-link');
v1.get('/public/miniprogram-link', miniprogramLinkCtrl.getLink);

/* ====== 站点图片位投放 site-assets 路由注册（v20260930 补注册）====== */
const siteAssetsCtrl = require('../../controllers/site-assets');
// 公开映射（无鉴权，前台各页面 js/site-assets.js 调用，仅返回已投放非空值）
v1.get('/site-assets/public', siteAssetsCtrl.publicMap);
// 管理端列表/投放（assets.html）
v1.get('/site-assets', requireRole(['super_admin', 'ops', 'director']), siteAssetsCtrl.list);
v1.put(
  '/site-assets/:key',
  validate({
    params: Joi.object({ key: Joi.string().max(100).required() }),
    body: Joi.object({
      value: Joi.string().allow('').max(10000).required(),
      description: Joi.string().allow('').max(200).optional()
    })
  }),
  requireRole(['super_admin', 'ops']),
  siteAssetsCtrl.upsert
);

/* ====== 组团配置云端共享 troupe-config 路由注册（v20260930 补注册）====== */
const troupeConfigCtrl = require('../../controllers/troupe-config');
v1.get('/troupe-config', requireRole(['super_admin', 'ops', 'director', 'finance_view']), troupeConfigCtrl.getAll);
v1.put(
  '/troupe-config/wage-grades',
  validate({ body: Joi.object({ grades: Joi.object().required() }) }),
  requireRole(['super_admin', 'ops', 'director']),
  troupeConfigCtrl.putGrades
);
v1.put(
  '/troupe-config/templates',
  validate({ body: Joi.object({ templates: Joi.array().required() }) }),
  requireRole(['super_admin', 'ops', 'director']),
  troupeConfigCtrl.putTemplates
);

/* ====== 系统初始化 system-init 路由（v20261008，仅 super_admin）====== */
const sysInitCtrl = require('../../controllers/system-init');
v1.get('/system/init/status', requireRole('super_admin'), sysInitCtrl.status);
v1.post(
  '/system/init/run',
  validate({
    body: Joi.object({
      confirm: Joi.boolean().valid(true).required(),
      runSchema: Joi.boolean().optional(),
      runSeed: Joi.boolean().optional()
    })
  }),
  requireRole('super_admin'),
  sysInitCtrl.run
);
v1.get('/system/init/log', requireRole('super_admin'), sysInitCtrl.log);

/* ====== 员工自助服务 self-service 路由（v20261008，performer 角色）====== */
const selfServiceCtrl = require('../../controllers/self-service');

// 员工登录（无鉴权，身份证+手机号后6位）
v1.post(
  '/self-service/login',
  validate({
    body: Joi.object({
      idCardNo: Joi.string().trim().length(18).required(),
      phoneSuffix: Joi.string().trim().length(6).required(),
      captcha: Joi.string().allow('').optional(),
      captchaId: Joi.string().allow('').max(64).optional()
    })
  }),
  selfServiceCtrl.login
);

// 以下接口均需 performer 角色 JWT
v1.get('/self-service/profile', selfServiceCtrl.profile);
v1.post(
  '/self-service/punch',
  validate({
    body: Joi.object({
      punchType: Joi.string().valid('in', 'out').required(),
      gpsLatitude: Joi.number().optional(),
      gpsLongitude: Joi.number().optional(),
      gpsAddress: Joi.string().max(200).optional()
    })
  }),
  selfServiceCtrl.punch
);
v1.get('/self-service/punch/today', selfServiceCtrl.todayPunchStatus);
// v20261013：演职操作开放时限状态（门户打卡按钮启用依据）
v1.get('/self-service/ops-window', perfWindowCtrl.opsWindow);
v1.get(
  '/self-service/punch/list',
  validate({ paginate: true, query: Joi.object({ month: Joi.string().optional() }) }),
  selfServiceCtrl.punchList
);
// v20261012：员工查看本人考勤记录（含装台/卸台/事故分级等管理侧登记）
v1.get(
  '/self-service/attendance/list',
  validate({ paginate: true, query: Joi.object({ month: Joi.string().optional() }) }),
  selfServiceCtrl.attListSelf
);
v1.get(
  '/self-service/wage/list',
  validate({ paginate: true, query: Joi.object({ month: Joi.string().optional() }) }),
  selfServiceCtrl.wageList
);
// v20261018：天工资标准商议凭证（关联花名册+商议工资数据，仅本人可查，身份证脱敏）
v1.get('/self-service/wage-agreement', selfServiceCtrl.wageAgreement);
v1.post(
  '/self-service/wage/confirm',
  validate({
    body: Joi.object({
      wageItemId: Joi.string().required(),
      confirmType: Joi.string().valid('receipt', 'check').required(),
      confirmStatus: Joi.string().valid('confirmed', 'rejected').required(),
      signature: Joi.string().allow('').optional(),
      remark: Joi.string().allow('').max(500).optional()
    })
  }),
  selfServiceCtrl.wageConfirm
);

// v20261017e：员工端请假（本人提交 → 管理侧考勤审批流；限本人数据）
v1.get('/self-service/leaves', validate({ paginate: true }), selfServiceCtrl.myLeaves);
v1.post(
  '/self-service/leaves',
  validate({
    body: Joi.object({
      leaveType: Joi.string().valid('PL', 'SL', 'ML', 'BL', 'AL').required(),
      dateFrom: Joi.string().allow('').optional(),
      dateTo: Joi.string().allow('').optional(),
      totalDays: Joi.number().positive().max(366).optional(),
      reason: Joi.string().required().min(2).max(300)
    })
  }),
  selfServiceCtrl.leaveCreateSelf
);
// v20261017f：员工端编辑/撤回待审批请假单（控制器内强制本人+pending 校验）
v1.patch(
  '/self-service/leaves/:id',
  validate({
    body: Joi.object({
      leaveType: Joi.string().valid('PL', 'SL', 'ML', 'BL', 'AL').required(),
      dateFrom: Joi.string().allow('').optional(),
      dateTo: Joi.string().allow('').optional(),
      totalDays: Joi.number().positive().max(366).optional(),
      reason: Joi.string().required().min(2).max(300)
    })
  }),
  selfServiceCtrl.leaveUpdateSelf
);
v1.post('/self-service/leaves/:id/cancel', selfServiceCtrl.leaveCancelSelf);

/* ====== 入职二维码管理 qrcode-invites 路由（v20261008，管理员）====== */
const qrcodeManageCtrl = require('../../controllers/qrcode-manage');
v1.get(
  '/qrcode-invites',
  validate({ paginate: true, query: Joi.object({ status: Joi.string().optional() }) }),
  requireRole(['super_admin', 'ops', 'director']),
  qrcodeManageCtrl.listQr
);
v1.post(
  '/qrcode-invites',
  validate({
    body: Joi.object({
      title: Joi.string().trim().min(2).max(80).required(),
      maxUses: Joi.number().integer().min(1).max(100000).optional(),
      expiresAt: Joi.string().allow('').optional()
    })
  }),
  requireRole(['super_admin', 'ops', 'director']),
  qrcodeManageCtrl.createQr
);
v1.get('/qrcode-invites/:id', requireRole(['super_admin', 'ops', 'director']), qrcodeManageCtrl.detailQr);
v1.post('/qrcode-invites/:id/disable', requireRole(['super_admin', 'ops', 'director']), qrcodeManageCtrl.disableQr);
v1.delete('/qrcode-invites/:id', requireRole(['super_admin', 'ops', 'director']), qrcodeManageCtrl.deleteQr);
v1.post('/qrcode-invites/cleanup-expired', requireRole(['super_admin']), qrcodeManageCtrl.cleanupExpired);

// ========== 小程序用户管理（后台只读为主，写操作限超管/运营）==========
const WX_USER_READ_ROLES = ['super_admin', 'ops', 'director'];
const WX_USER_WRITE_ROLES = ['super_admin', 'ops'];
const wxUserQuery = Joi.object({
  keyword: Joi.string().allow('').max(80).optional(),
  status: Joi.string().valid('active', 'disabled', 'all').allow('').optional(),
  platform: Joi.string().valid('miniapp', 'h5', 'app').allow('').optional(),
  tag: Joi.string().allow('').max(20).optional(),
  group: Joi.string().allow('').max(40).optional(),
  fromDate: Joi.string().allow('').max(30).optional(),
  toDate: Joi.string().allow('').max(30).optional()
});

v1.get(
  '/wx-users',
  validate({ paginate: true, query: wxUserQuery }),
  requireRole(WX_USER_READ_ROLES),
  wxUsersCtrl.list
);
// 静态路径必须先于 /:id 注册，避免被动态路由吞掉
v1.get('/wx-users/export', validate({ query: wxUserQuery }), requireRole(WX_USER_WRITE_ROLES), wxUsersCtrl.exportCsv);
v1.get(
  '/wx-users/export-data',
  validate({ query: wxUserQuery }),
  requireRole(WX_USER_WRITE_ROLES),
  wxUsersCtrl.exportData
);
v1.get('/wx-users/sync/metrics', requireRole(WX_USER_READ_ROLES), wxUsersCtrl.syncMetrics);
v1.get(
  '/wx-users/sync/changes',
  validate({ paginate: true }),
  requireRole(WX_USER_READ_ROLES),
  wxUsersCtrl.syncChanges
);
v1.get('/wx-users/sync/changes-since', requireRole(WX_USER_READ_ROLES), wxUsersCtrl.syncChangesSince);
v1.get(
  '/wx-users/sync/conflicts',
  validate({ paginate: true }),
  requireRole(WX_USER_READ_ROLES),
  wxUsersCtrl.syncConflicts
);
v1.post('/wx-users/sync/retry', requireRole(WX_USER_WRITE_ROLES), wxUsersCtrl.syncRetry);
v1.post('/wx-users/sync/full', requireRole(WX_USER_WRITE_ROLES), wxUsersCtrl.syncFull);
v1.get('/wx-users/:id', requireRole(WX_USER_READ_ROLES), wxUsersCtrl.detail);
v1.patch(
  '/wx-users/:id',
  validate({
    body: Joi.object({
      status: Joi.string().valid('active', 'disabled').optional(),
      remark: Joi.string().allow('').max(200).optional(),
      nickname: Joi.string().allow('').max(64).optional(),
      phone: Joi.string().allow('').max(20).optional(),
      idCard: Joi.string().allow('').max(20).optional(),
      tags: Joi.array().items(Joi.string().max(20)).max(10).optional(),
      groupName: Joi.string().allow('').max(40).optional()
    }).min(1)
  }),
  requireRole(WX_USER_WRITE_ROLES),
  wxUsersCtrl.update
);

/* ====== 前端埋点统计 analytics 路由（无鉴权，仅收集数据）====== */
v1.post('/analytics/events', async ctx => {
  try {
    const { events, deviceId } = ctx.request.body || {};
    if (!Array.isArray(events) || events.length === 0) {
      ctx.status = 400;
      ctx.body = { ok: false, error: { code: 'BAD_REQUEST', message: 'events must be a non-empty array' } };
      return;
    }

    // 记录到日志（生产环境可替换为数据库存储或第三方服务）
    const timestamp = new Date().toISOString();
    events.forEach(evt => {
      require('../../utils/logger').info(`[Analytics] ${timestamp} device=${deviceId} event=${evt.event}`, {
        properties: evt.properties,
        env: evt.env,
        timestamp: evt.timestamp
      });
    });

    ctx.status = 200;
    ctx.body = { ok: true, received: events.length };
  } catch (err) {
    ctx.status = 500;
    ctx.body = { ok: false, error: { code: 'INTERNAL', message: err.message } };
  }
});

// ========== software-customers（软件购买客户，与演出客户 customers 完全独立）==========
// 权限：读 = 超管/运营/团长/财务查看/财务管理员/财务出纳；写 = 超管/运营；删除 = 超管
const swRead = requireRole(softwareCustomersCtrl.READ_ROLES);
const swWrite = requireRole(softwareCustomersCtrl.WRITE_ROLES);
const swFinance = requireRole(softwareCustomersCtrl.FINANCE_ROLES);

const swListQuery = Joi.object({
  keyword: Joi.string().allow('').optional(),
  status: Joi.string().valid('active', 'archived', 'deleted', 'all').optional(),
  paymentStatus: Joi.string().valid('unpaid', 'submitted', 'confirmed').optional(),
  machineCodeStatus: Joi.string().valid('pending', 'received', 'linked', 'mismatch').optional(),
  deliveryStatus: Joi.string().valid('pending', 'delivered').optional(),
  currentStep: Joi.string().optional(),
  customerType: Joi.string().valid('organization', 'personal').optional(),
  dateFrom: Joi.string().optional(),
  dateTo: Joi.string().optional()
});

const swCreateBody = Joi.object({
  customerType: Joi.string().valid('organization', 'personal').default('organization'),
  customerName: Joi.string().min(2).max(100).required(),
  contactPerson: Joi.string().allow('').max(50).optional(),
  phone: Joi.string().min(7).max(20).required(),
  email: Joi.string().email().allow('').max(120).optional(),
  region: Joi.string().allow('').max(100).optional(),
  address: Joi.string().allow('').max(200).optional(),
  licenseEdition: Joi.string().valid('basic', 'standard', 'flagship').allow('').optional(),
  licenseYears: Joi.number().integer().min(1).max(50).optional(),
  orderAmount: Joi.number().min(0).precision(2).optional(),
  receiptAccount: Joi.string().min(2).max(100).required(),
  receiptQrUrl: Joi.string().min(1).max(500).required(),
  payerUnit: Joi.string().min(2).max(100).required(),
  receiptNo: Joi.string().min(2).max(60).required(),
  serialNo: Joi.string().min(2).max(60).required(),
  remark: Joi.string().allow('').max(500).optional()
});

const swUpdateBody = Joi.object({
  customerType: Joi.string().valid('organization', 'personal').optional(),
  customerName: Joi.string().min(2).max(100).optional(),
  contactPerson: Joi.string().allow('').max(50).optional(),
  phone: Joi.string().min(7).max(20).optional(),
  email: Joi.string().email().allow('').max(120).optional(),
  region: Joi.string().allow('').max(100).optional(),
  address: Joi.string().allow('').max(200).optional(),
  licenseEdition: Joi.string().valid('basic', 'standard', 'flagship').allow('').optional(),
  licenseYears: Joi.number().integer().min(1).max(50).optional(),
  orderAmount: Joi.number().min(0).precision(2).optional(),
  receiptAccount: Joi.string().min(2).max(100).optional(),
  receiptQrUrl: Joi.string().min(1).max(500).optional(),
  payerUnit: Joi.string().min(2).max(100).optional(),
  receiptNo: Joi.string().min(2).max(60).optional(),
  serialNo: Joi.string().min(2).max(60).optional(),
  remark: Joi.string().allow('').max(500).optional()
}).min(1);

v1.get('/software-customers', validate({ paginate: true, query: swListQuery }), swRead, softwareCustomersCtrl.list);
v1.get('/software-customers/stats', swRead, softwareCustomersCtrl.stats);
v1.get(
  '/software-customers/reminders',
  validate({ query: Joi.object({ level: Joi.string().valid('info', 'warning', 'danger', 'success').optional() }) }),
  swRead,
  softwareCustomersCtrl.reminders
);
v1.get('/software-customers/flow-nodes', swRead, softwareCustomersCtrl.flowNodes);
v1.get('/software-customers/export', validate({ query: swListQuery }), swRead, softwareCustomersCtrl.exportCsv);

// 邮箱账号清单（多邮箱）：不返回明文授权码
v1.get('/software-customers/machine-code/mailboxes', swRead, softwareCustomersCtrl.mailboxes);

// 机器码收件箱：查看自动接收/解析结果
v1.get(
  '/software-customers/machine-code/inbox',
  validate({
    paginate: true,
    query: Joi.object({
      parseStatus: Joi.string()
        .valid('pending', 'parsed', 'linked', 'unmatched', 'duplicate', 'mismatch', 'failed', 'ignored')
        .optional(),
      keyword: Joi.string().allow('').optional(),
      mailbox: Joi.string().allow('').optional(),
      account: Joi.string().allow('').optional()
    })
  }),
  swRead,
  softwareCustomersCtrl.machineCodeInbox
);
// 邮件入库（邮件转发/机器人推送）：X-Mail-Token 或超级管理员
v1.post(
  '/software-customers/machine-code/inbound',
  validate({
    body: Joi.object({
      raw: Joi.string().allow('').optional(),
      messageId: Joi.string().allow('').optional(),
      from: Joi.string().allow('').optional(),
      to: Joi.string().allow('').optional(),
      subject: Joi.string().allow('').optional(),
      text: Joi.string().allow('').optional(),
      date: Joi.string().allow('').optional(),
      source: Joi.string().valid('imap', 'webhook', 'manual').default('webhook')
    })
  }),
  softwareCustomersCtrl.machineCodeInbound
);
// 主动拉取：不带 account 时轮询全部已配置邮箱
v1.post(
  '/software-customers/machine-code/poll',
  validate({
    query: Joi.object({
      limit: Joi.number().integer().min(1).max(100).optional(),
      account: Joi.string().allow('').optional()
    })
  }),
  swWrite,
  softwareCustomersCtrl.machineCodePoll
);

v1.post('/software-customers', validate({ body: swCreateBody }), swWrite, softwareCustomersCtrl.create);
v1.get('/software-customers/:id', swRead, softwareCustomersCtrl.detail);
v1.patch('/software-customers/:id', validate({ body: swUpdateBody }), swWrite, softwareCustomersCtrl.update);
v1.delete('/software-customers/:id', requireRole('super_admin'), softwareCustomersCtrl.remove);
v1.post(
  '/software-customers/:id/machine-code',
  validate({
    body: Joi.object({
      machineCode: Joi.string().min(8).max(64).required(),
      note: Joi.string().allow('').max(500).optional()
    })
  }),
  swWrite,
  softwareCustomersCtrl.manualMachineCode
);
v1.post(
  '/software-customers/:id/payment',
  validate({
    body: Joi.object({
      action: Joi.string().valid('submit', 'confirm', 'reject').default('submit'),
      receiptAccount: Joi.string().allow('').max(100).optional(),
      receiptQrUrl: Joi.string().allow('').max(500).optional(),
      payerUnit: Joi.string().allow('').max(100).optional(),
      receiptNo: Joi.string().allow('').max(60).optional(),
      serialNo: Joi.string().allow('').max(60).optional(),
      orderAmount: Joi.number().min(0).precision(2).optional(),
      remark: Joi.string().allow('').max(500).optional()
    })
  }),
  swFinance,
  softwareCustomersCtrl.payment
);
v1.post(
  '/software-customers/:id/deliver',
  validate({ body: Joi.object({ deliveryNote: Joi.string().allow('').max(500).optional() }) }),
  swWrite,
  softwareCustomersCtrl.deliver
);

// ========== license-codes（注册码手动生成与发放，供应商侧）==========
// 权限：读 = 超管/运营/团长/财务查看/财务管理员/财务出纳；写 = 超管/运营
const licenseCodesCtrl = require('../../controllers/license-codes');
const lcRead = requireRole(licenseCodesCtrl.READ_ROLES);
const lcWrite = requireRole(licenseCodesCtrl.WRITE_ROLES);

const lcListQuery = Joi.object({
  keyword: Joi.string().allow('').max(120).optional(),
  status: Joi.string().valid('issued', 'sent', 'activated', 'void').optional(),
  edition: Joi.number().integer().valid(1, 2, 3).optional(),
  customerId: Joi.string().allow('').max(64).optional(),
  dateFrom: Joi.string().allow('').max(10).optional(),
  dateTo: Joi.string().allow('').max(10).optional()
});

const lcCreateBody = Joi.object({
  customerId: Joi.string().allow('').max(64).optional(), // 关联软件客户（可选；提供后自动带出机器码/客户名）
  machineCode: Joi.string().allow('').max(64).optional(), // 绑定机器码（32 位，可带 4 位分组）
  customerName: Joi.string().allow('').max(100).optional(),
  licenseCustomerId: Joi.number().integer().min(1).max(4294967295).optional(), // 写入注册码的数字客户编号（缺省自动递增）
  edition: Joi.number().integer().valid(1, 2, 3).required(),
  days: Joi.number().integer().min(0).max(36500).optional(), // 有效天数，0=永久
  expiryDate: Joi.string().allow('').max(10).optional(), // 或指定到期日 YYYY-MM-DD（优先于 days）
  remark: Joi.string().allow('').max(500).optional()
});

v1.get('/license-codes/config', lcRead, licenseCodesCtrl.config);
v1.get('/license-codes', validate({ paginate: true, query: lcListQuery }), lcRead, licenseCodesCtrl.list);
v1.post('/license-codes', validate({ body: lcCreateBody }), lcWrite, licenseCodesCtrl.create);
v1.get('/license-codes/:id', lcRead, licenseCodesCtrl.detail);
v1.post(
  '/license-codes/:id/send',
  validate({
    body: Joi.object({
      channel: Joi.string().valid('email', 'wechat', 'qq', 'copy').required(),
      target: Joi.string().allow('').max(120).optional() // 接收方（邮箱/QQ号/微信号），缺省取客户资料
    })
  }),
  lcWrite,
  licenseCodesCtrl.send
);
v1.post('/license-codes/:id/mark-activated', lcWrite, licenseCodesCtrl.markActivated);
v1.post(
  '/license-codes/:id/void',
  validate({ body: Joi.object({ reason: Joi.string().allow('').max(200).optional() }) }),
  lcWrite,
  licenseCodesCtrl.void
);

// ========== mbz-licenses（明白账授权后台：生成 / 发放 / 停用 / 设备台账）==========
const mbzLicensesCtrl = require('../../controllers/mbz-licenses');
const mbzRead = requireRole(mbzLicensesCtrl.READ_ROLES);
const mbzWrite = requireRole(mbzLicensesCtrl.WRITE_ROLES);

const mbzListQuery = Joi.object({
  keyword: Joi.string().allow('').max(120).optional(),
  status: Joi.string().valid('issued', 'sent', 'activated', 'revoked', 'void').optional(),
  plan: Joi.string().valid('STD', 'SME').optional(),
  dateFrom: Joi.string().allow('').max(10).optional(),
  dateTo: Joi.string().allow('').max(10).optional()
});
const mbzCreateBody = Joi.object({
  plan: Joi.string().valid('STD', 'SME').required(),
  validity: Joi.string().valid('PERM', 'YEAR').optional(),
  days: Joi.number().integer().min(0).max(36500).optional(),
  expiryDate: Joi.string().allow('').max(10).optional(),
  customerName: Joi.string().allow('').max(100).optional(),
  contactEmail: Joi.string().allow('').max(120).optional(),
  remark: Joi.string().allow('').max(500).optional()
});

v1.get('/mbz-licenses/config', mbzRead, mbzLicensesCtrl.config);
v1.get('/mbz-licenses', validate({ paginate: true, query: mbzListQuery }), mbzRead, mbzLicensesCtrl.list);
v1.post('/mbz-licenses', validate({ body: mbzCreateBody }), mbzWrite, mbzLicensesCtrl.create);
v1.get('/mbz-licenses/:id', mbzRead, mbzLicensesCtrl.detail);
v1.get(
  '/mbz-devices',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().allow('').max(80).optional(),
      status: Joi.string().valid('trial', 'active', 'blocked').optional()
    })
  }),
  mbzRead,
  mbzLicensesCtrl.devices
);
v1.post(
  '/mbz-licenses/:id/send',
  validate({
    body: Joi.object({
      channel: Joi.string().valid('email', 'wechat', 'qq', 'copy').required(),
      target: Joi.string().allow('').max(120).optional()
    })
  }),
  mbzWrite,
  mbzLicensesCtrl.send
);
v1.post(
  '/mbz-licenses/:id/revoke',
  validate({ body: Joi.object({ reason: Joi.string().allow('').max(200).optional() }) }),
  mbzWrite,
  mbzLicensesCtrl.revoke
);
v1.post(
  '/mbz-licenses/:id/void',
  validate({ body: Joi.object({ reason: Joi.string().allow('').max(200).optional() }) }),
  mbzWrite,
  mbzLicensesCtrl.void
);
v1.post('/mbz-devices/:deviceId/reset-trial', mbzWrite, mbzLicensesCtrl.resetTrial);

// ========== mbz-orders（明白账官网购买申请：确认收款 → 自动发码）==========
v1.get(
  '/mbz-orders',
  validate({
    paginate: true,
    query: Joi.object({
      keyword: Joi.string().allow('').max(120).optional(),
      status: Joi.string().valid('pending', 'paid', 'issued', 'canceled').optional(),
      plan: Joi.string().valid('STD', 'SME').optional()
    })
  }),
  mbzRead,
  mbzLicensesCtrl.orders
);
v1.post('/mbz-orders/:id/paid', mbzWrite, mbzLicensesCtrl.orderPaid);
v1.post(
  '/mbz-orders/:id/cancel',
  validate({ body: Joi.object({ reason: Joi.string().allow('').max(200).optional() }) }),
  mbzWrite,
  mbzLicensesCtrl.orderCancel
);

// ========== self-orders（客户自助下单后台运维）==========
// 权限：读 = 超管/运营/团长/财务查看/财务管理员/财务出纳；写 = 超管/运营；确认收款 = 财务/管理员
const selfOrdersCtrl = selfOrderCtrl;
const soRead = requireRole(selfOrdersCtrl.READ_ROLES);
const soWrite = requireRole(selfOrdersCtrl.WRITE_ROLES);
const soFinance = requireRole(selfOrdersCtrl.FINANCE_ROLES);

const soListQuery = Joi.object({
  payStatus: Joi.string().valid('pending', 'paid', 'closed').optional(),
  issueStatus: Joi.string().valid('pending', 'issued', 'failed').optional(),
  mailStatus: Joi.string().valid('pending', 'sent', 'failed', 'skipped').optional(),
  alertStatus: Joi.string().valid('none', 'raised', 'acknowledged').optional(),
  dateFrom: Joi.string().allow('').max(10).optional(),
  dateTo: Joi.string().allow('').max(10).optional()
});

v1.get('/self-orders', validate({ paginate: true, query: soListQuery }), soRead, selfOrdersCtrl.list);
// 注意：/self-orders/:id/logs 必须注册在 /self-orders/:id 之前
v1.get('/self-orders/:id/logs', soRead, selfOrdersCtrl.logs);
v1.get('/self-orders/:id', soRead, selfOrdersCtrl.orderDetail);
v1.post(
  '/self-orders/:id/confirm-paid',
  validate({ body: Joi.object({ payRef: Joi.string().allow('').max(128).optional() }) }),
  soFinance,
  selfOrdersCtrl.confirmPaid
);
v1.post('/self-orders/:id/retry', soWrite, selfOrdersCtrl.retry);
v1.post('/self-orders/:id/ack-alert', soWrite, selfOrdersCtrl.ackAlert);
v1.post('/self-orders/:id/close', soWrite, selfOrdersCtrl.close);

/* ====== 后台全局搜索（跨模块）====== */
const globalSearchCtrl = require('../../controllers/global-search');
v1.get(
  '/admin/search',
  validate({
    query: Joi.object({
      q: Joi.string().trim().min(1).max(120).required(),
      mode: Joi.string().valid('keyword', 'regex', 'fuzzy').default('keyword'),
      scope: Joi.string().allow('').max(200).optional(),
      limit: Joi.number().integer().min(1).max(20).default(6)
    })
  }),
  requireRole(['super_admin', 'ops', 'director', 'finance_admin', 'finance_view']),
  globalSearchCtrl.search
);

/* ====== 智能客服 kefu 路由注册（v1，前台匿名可写）====== */
const kefuCtrl = require('../../controllers/kefu');
v1.post('/kefu/ask', kefuCtrl.ask);
v1.post('/kefu/unanswered', kefuCtrl.unanswered);
// 访客自助清空本次会话聊天记录（按回传 id 精确删除，不按 IP 批删）
v1.post('/kefu/session/clear', kefuCtrl.clearSession);
// 管理员清空全部聊天记录（后台数据清理）
v1.post('/kefu/clear-all', requireRole(['super_admin', 'ops']), kefuCtrl.clearAll);
v1.get('/kefu/unanswered', requireRole(['super_admin', 'ops', 'director']), kefuCtrl.list);
v1.get('/kefu/pending', requireRole(['super_admin', 'ops', 'director']), kefuCtrl.pending);
v1.patch('/kefu/unanswered/:id', requireRole(['super_admin', 'ops']), kefuCtrl.mark);

/* ====== 智能客服待办闭环（0024）====== */
v1.get('/kefu/todos', requireRole(['super_admin', 'ops', 'director']), kefuCtrl.todos);
v1.get('/kefu/summary', requireRole(['super_admin', 'ops', 'director']), kefuCtrl.summary);
v1.get('/kefu/todos/:id/suggestion', requireRole(['super_admin', 'ops', 'director']), kefuCtrl.suggestTodo);
v1.post('/kefu/todos/sweep', requireRole(['super_admin', 'ops']), kefuCtrl.sweepTodos);
v1.post('/kefu/todos/:id/assign', requireRole(['super_admin', 'ops', 'director']), kefuCtrl.assignTodo);
v1.post('/kefu/todos/:id/close', requireRole(['super_admin', 'ops', 'director']), kefuCtrl.closeTodo);
v1.post('/kefu/todos/:id/ignore', requireRole(['super_admin', 'ops']), kefuCtrl.ignoreTodo);

/* ====== 飞书消息中心（0024）====== */
const feishuCtrl = require('../../controllers/feishu');
const FEISHU_READ = ['super_admin', 'ops', 'director', 'finance_view', 'finance_admin'];
const FEISHU_ADMIN = ['super_admin', 'ops', 'finance_admin'];
v1.get('/feishu/config', requireRole(FEISHU_READ), feishuCtrl.configGet);
v1.put('/feishu/config', requireRole(FEISHU_ADMIN), feishuCtrl.configSave);
v1.put('/feishu/targets', requireRole(FEISHU_ADMIN), feishuCtrl.targetsSave);
v1.post('/feishu/test', requireRole(FEISHU_ADMIN), feishuCtrl.testSend);
v1.get('/feishu/templates', requireRole(FEISHU_READ), feishuCtrl.templates);
v1.post('/feishu/messages', requireRole(FEISHU_ADMIN), feishuCtrl.sendMessage);
v1.get('/feishu/messages', requireRole(FEISHU_READ), feishuCtrl.listMessages);
v1.get('/feishu/messages/stats', requireRole(FEISHU_READ), feishuCtrl.stats);
v1.post('/feishu/messages/:id/retry', requireRole(FEISHU_ADMIN), feishuCtrl.retryMessage);

/* ====== 签约抽奖激励 lottery（庙会演出预约·奖金池/抽奖/分阶段发放）====== */
require('./lottery')(v1);
require('./security')(v1);

module.exports = v1;
