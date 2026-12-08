'use strict';

/**
 * src/routes/v1/ticket.js —— 演出票务路由
 * 公开段：/v1/ticket/public/**（小程序端，无需登录）
 * 管理段：/v1/ticket/**（登录 + 角色校验）
 */
const { Joi, validate } = require('../../middleware/validate');
const { requireRole, requireCustomer } = require('../../middleware/auth');
const pub = require('../../controllers/ticket-public');
const admin = require('../../controllers/ticket-admin');
const messagesCtrl = require('../../controllers/messages');

const READ_ROLES = ['super_admin', 'ops', 'director', 'finance_admin', 'finance_view'];
const WRITE_ROLES = ['super_admin', 'ops', 'director'];
const CHECK_ROLES = ['super_admin', 'ops', 'director', 'staff'];
// 线下收款确认：售票/运营人员与财务均可确认到账
const PAY_CONFIRM_ROLES = ['super_admin', 'ops', 'director', 'finance_admin'];
// 退款冲正：仅超管与财务可操作（已核销不可退）
const REFUND_ROLES = ['super_admin', 'finance_admin'];
// 分账方案：超管编辑/发布，财务只读（READ_ROLES 已含 finance_admin）
const SPLIT_EDIT_ROLES = ['super_admin'];

const typeEnum = Joi.string().valid('temple_fair', 'commercial', 'public_welfare');

const idCard = Joi.string().trim().allow('').max(18).optional();

module.exports = v1 => {
  /* ==================== 公开接口 ==================== */
  v1.get(
    '/ticket/public/events',
    validate({
      query: Joi.object({
        type: typeEnum.optional(),
        keyword: Joi.string().allow('').max(60).optional()
      })
    }),
    pub.listEvents
  );
  v1.get('/ticket/public/events/:id', pub.eventDetail);
  v1.get('/ticket/public/sessions/:id', pub.sessionDetail);
  v1.get(
    '/ticket/public/sessions/:id/seats',
    validate({ query: Joi.object({ version: Joi.number().integer().min(0).optional() }) }),
    pub.seatMap
  );
  v1.post(
    '/ticket/public/sessions/:id/hold',
    validate({ body: Joi.object({ seatIds: Joi.array().items(Joi.string()).min(1).max(10).required() }) }),
    pub.holdSeats
  );
  v1.post(
    '/ticket/public/orders',
    validate({
      body: Joi.object({
        sessionId: Joi.string().required(),
        holdToken: Joi.string().required(),
        seatIds: Joi.array().items(Joi.string()).min(1).max(10).required(),
        customerName: Joi.string().trim().min(1).max(30).required(),
        phone: Joi.string()
          .pattern(/^1[3-9]\d{9}$/)
          .required(),
        idCard,
        openid: Joi.string().allow('').max(64).optional(),
        remark: Joi.string().allow('').max(200).optional()
      })
    }),
    pub.createOrder
  );
  // 注意：/orders/mine 必须早于 /orders/:orderNo 注册
  // 我的票夹：必须携带客户态 token，按微信身份（openid）取单；phone 仅作附加筛选
  v1.get(
    '/ticket/public/orders/mine',
    requireCustomer,
    validate({
      query: Joi.object({
        phone: Joi.string()
          .pattern(/^1[3-9]\d{9}$/)
          .optional()
      })
    }),
    pub.myOrders
  );
  v1.get(
    '/ticket/public/orders/:orderNo',
    validate({
      query: Joi.object({
        phone: Joi.string()
          .pattern(/^1[3-9]\d{9}$/)
          .optional()
      })
    }),
    pub.orderDetail
  );
  v1.post(
    '/ticket/public/orders/:orderNo/cancel',
    validate({
      body: Joi.object({
        phone: Joi.string()
          .pattern(/^1[3-9]\d{9}$/)
          .optional()
      })
    }),
    pub.cancelOrder
  );
  v1.post(
    '/ticket/public/orders/:orderNo/pay',
    validate({ body: Joi.object({ openid: Joi.string().allow('').max(64).optional() }) }),
    pub.payOrder
  );
  v1.post('/ticket/public/orders/:orderNo/mock-pay', pub.mockPay);
  v1.get('/ticket/public/venues/:id', pub.venueDetail);
  // 公众号 H5：取网页授权地址（无需登录，前端 location.href 跳转）
  v1.get(
    '/ticket/public/wx-oauth/url',
    validate({
      query: Joi.object({
        redirect: Joi.string().allow('').max(500).optional(),
        scope: Joi.string().valid('snsapi_base', 'snsapi_userinfo').optional()
      })
    }),
    pub.wxOAuthUrl
  );
  // 公众号 H5：微信授权回调，建会话后 302 回跳并携带 token
  v1.get(
    '/ticket/public/wx-oauth/callback',
    validate({
      query: Joi.object({
        code: Joi.string().allow('').max(300).optional(),
        state: Joi.string().allow('').max(2000).optional()
      })
    }),
    pub.wxOAuthCallback
  );
  v1.post(
    '/ticket/public/wx-session',
    validate({ body: Joi.object({ code: Joi.string().required() }) }),
    pub.wxSession
  );
  // 小程序登录：授权登录 + 落库 + 签发客户态 token（无需登录）
  v1.post(
    '/ticket/public/wx-login',
    validate({
      body: Joi.object({
        code: Joi.string().required(),
        nickname: Joi.string().allow('').max(60).optional(),
        avatarUrl: Joi.string().allow('').max(500).optional(),
        platform: Joi.string().valid('miniapp', 'h5', 'app').optional()
      })
    }),
    pub.wxLogin
  );
  // 绑定手机号：code / encryptedData+iv / 手动 phone 三选一
  v1.post(
    '/ticket/public/wx-bind-phone',
    requireCustomer,
    validate({
      body: Joi.object({
        code: Joi.string().allow('').max(200).optional(),
        encryptedData: Joi.string().allow('').max(2000).optional(),
        iv: Joi.string().allow('').max(200).optional(),
        phone: Joi.string().allow('').max(20).optional()
      })
    }),
    pub.wxBindPhone
  );
  // 当前登录用户（校验 token 与会话一致性）
  v1.get('/ticket/public/wx-me', requireCustomer, pub.wxMe);
  // 订阅消息：模板 ID（公开只读，小程序据此调用 requestSubscribeMessage）
  v1.get('/ticket/public/subscribe/templates', pub.subscribeTemplates);
  // 订阅消息：小程序授权回执落库（须携带客户态 token）
  v1.post(
    '/ticket/public/subscribe/authorize',
    requireCustomer,
    validate({
      body: Joi.object({
        scene: Joi.string().valid('order', 'payment', 'reminder').required(),
        orderNo: Joi.string().allow('').max(40).optional(),
        results: Joi.array()
          .items(
            Joi.object({
              templateId: Joi.string().required(),
              status: Joi.string().allow('').max(20).optional()
            })
          )
          .min(1)
          .max(5)
          .required()
      })
    }),
    pub.subscribeAuthorize
  );
  // 微信支付回调：保留原始报文验签，不接 validate
  v1.post('/ticket/public/wxpay/notify', pub.wxpayNotify);

  /* ==================== 小程序消息中心（客户态 token） ==================== */
  // 挂在同一 public 路由体系内复用 requireCustomer；不进入后台 requireAuth 段
  v1.get(
    '/messages',
    requireCustomer,
    validate({
      query: Joi.object({
        category: Joi.string().allow('').max(40).optional(),
        since: Joi.string().allow('').max(40).optional(),
        page: Joi.number().integer().min(1).optional(),
        pageSize: Joi.number().integer().min(1).max(100).optional()
      })
    }),
    messagesCtrl.list
  );
  v1.get('/messages/unread', requireCustomer, messagesCtrl.unread);
  // read-all 先于 :id/read 注册，避免被参数路由吞掉
  v1.post('/messages/read-all', requireCustomer, messagesCtrl.readAll);
  v1.post('/messages/:id/read', requireCustomer, messagesCtrl.readOne);

  /* ==================== 管理接口 ==================== */
  // 订阅消息：配置与最近记录（只读）
  v1.get('/ticket/subscribe/status', requireRole(READ_ROLES), admin.subscribeStatus);
  // 订阅消息：人工触发一条（排查用；不传 orderNo 时使用示例数据）
  v1.post(
    '/ticket/subscribe/test',
    validate({
      body: Joi.object({
        openid: Joi.string().trim().min(1).max(64).required(),
        scene: Joi.string().valid('order', 'payment', 'reminder').optional(),
        orderNo: Joi.string().allow('').max(40).optional()
      })
    }),
    requireRole(WRITE_ROLES),
    admin.subscribeTest
  );
  v1.get('/ticket/venues', requireRole(READ_ROLES), admin.listVenues);
  v1.post(
    '/ticket/venues',
    validate({
      body: Joi.object({
        id: Joi.string().optional(),
        venueNo: Joi.string().allow('').max(40).optional(),
        name: Joi.string().trim().min(1).max(60).required(),
        province: Joi.string().allow('').max(30).optional(),
        city: Joi.string().allow('').max(30).optional(),
        district: Joi.string().allow('').max(30).optional(),
        address: Joi.string().trim().min(1).max(120).required(),
        latitude: Joi.number().min(-90).max(90).optional(),
        longitude: Joi.number().min(-180).max(180).optional(),
        contactName: Joi.string().allow('').max(30).optional(),
        contactPhone: Joi.string().allow('').max(30).optional(),
        facilities: Joi.array()
          .items(Joi.object({ name: Joi.string().required(), desc: Joi.string().allow('').optional() }))
          .optional(),
        transport: Joi.array()
          .items(
            Joi.object({
              type: Joi.string().optional(),
              line: Joi.string().required(),
              tip: Joi.string().allow('').optional()
            })
          )
          .optional(),
        arrivalGuide: Joi.string().allow('').max(1000).optional(),
        capacity: Joi.number().integer().min(0).optional(),
        status: Joi.string().valid('active', 'inactive').optional(),
        remark: Joi.string().allow('').max(200).optional()
      })
    }),
    requireRole(WRITE_ROLES),
    admin.saveVenue
  );

  v1.get(
    '/ticket/events',
    validate({
      query: Joi.object({
        type: typeEnum.optional(),
        status: Joi.string().valid('draft', 'published', 'closed').optional()
      })
    }),
    requireRole(READ_ROLES),
    admin.listEvents
  );
  v1.post(
    '/ticket/events',
    validate({
      body: Joi.object({
        type: typeEnum.required(),
        title: Joi.string().trim().min(1).max(80).required(),
        subtitle: Joi.string().allow('').max(120).optional(),
        posterUrl: Joi.string().allow('').max(300).optional(),
        description: Joi.string().allow('').max(5000).optional(),
        organizer: Joi.string().allow('').max(80).optional(),
        contactPhone: Joi.string().allow('').max(30).optional(),
        freeFlag: Joi.boolean().optional(),
        identityRequired: Joi.boolean().optional(),
        feeRate: Joi.number().min(0).max(0.2).optional(),
        splitRate: Joi.number().min(0).max(1).optional(),
        status: Joi.string().valid('draft', 'published', 'closed').optional()
      })
    }),
    requireRole(WRITE_ROLES),
    admin.createEvent
  );
  v1.post(
    '/ticket/events/:id',
    validate({
      body: Joi.object({
        type: typeEnum.optional(),
        title: Joi.string().trim().min(1).max(80).optional(),
        subtitle: Joi.string().allow('').max(120).optional(),
        posterUrl: Joi.string().allow('').max(300).optional(),
        description: Joi.string().allow('').max(5000).optional(),
        organizer: Joi.string().allow('').max(80).optional(),
        contactPhone: Joi.string().allow('').max(30).optional(),
        freeFlag: Joi.boolean().optional(),
        identityRequired: Joi.boolean().optional(),
        feeRate: Joi.number().min(0).max(0.2).optional(),
        splitRate: Joi.number().min(0).max(1).optional(),
        status: Joi.string().valid('draft', 'published', 'closed').optional()
      })
    }),
    requireRole(WRITE_ROLES),
    admin.updateEvent
  );
  v1.post(
    '/ticket/events/:id/status',
    validate({ body: Joi.object({ status: Joi.string().valid('draft', 'published', 'closed').required() }) }),
    requireRole(WRITE_ROLES),
    admin.setEventStatus
  );

  v1.get(
    '/ticket/sessions',
    validate({ query: Joi.object({ eventId: Joi.string().optional() }) }),
    requireRole(READ_ROLES),
    admin.listSessions
  );
  v1.post(
    '/ticket/sessions',
    validate({
      body: Joi.object({
        eventId: Joi.string().required(),
        venueId: Joi.string().allow('').optional(),
        sessionNo: Joi.string().allow('').max(40).optional(),
        startAt: Joi.string().required(),
        endAt: Joi.string().required(),
        doorsOpenAt: Joi.string().allow('').optional(),
        salesStartAt: Joi.string().allow('').optional(),
        salesEndAt: Joi.string().allow('').optional(),
        status: Joi.string().valid('onsale', 'closed', 'cancelled', 'finished').optional(),
        remark: Joi.string().allow('').max(200).optional(),
        ticketTypes: Joi.array()
          .items(
            Joi.object({
              name: Joi.string().required(),
              price: Joi.number().min(0).required(),
              inventory: Joi.number().integer().min(0).required(),
              minPerOrder: Joi.number().integer().min(1).optional(),
              maxPerOrder: Joi.number().integer().min(1).max(20).optional(),
              description: Joi.string().allow('').max(200).optional(),
              saleStatus: Joi.string().valid('onsale', 'stopped').optional()
            })
          )
          .min(1)
          .required(),
        layout: Joi.object({
          stage: Joi.string().allow('').optional(),
          areas: Joi.array()
            .items(
              Joi.object({
                code: Joi.string().required(),
                name: Joi.string().required(),
                ticketTypeName: Joi.string().allow('').optional(),
                rows: Joi.array()
                  .items(
                    Joi.object({
                      label: Joi.string().required(),
                      count: Joi.number().integer().min(1).max(60).optional(),
                      seats: Joi.array().items(Joi.string()).optional()
                    })
                  )
                  .min(1)
                  .required()
              })
            )
            .min(1)
            .required()
        }).required()
      })
    }),
    requireRole(WRITE_ROLES),
    admin.createSession
  );
  v1.post(
    '/ticket/sessions/:id/pricing',
    validate({
      body: Joi.object({
        ticketTypes: Joi.array()
          .items(
            Joi.object({
              id: Joi.string().allow('').optional(),
              name: Joi.string().trim().min(1).max(40).required(),
              price: Joi.number().min(0).optional(),
              inventory: Joi.number().integer().min(0).optional(),
              minPerOrder: Joi.number().integer().min(1).optional(),
              maxPerOrder: Joi.number().integer().min(1).max(20).optional(),
              description: Joi.string().allow('').max(200).optional(),
              saleStatus: Joi.string().valid('onsale', 'stopped').optional()
            })
          )
          .optional(),
        areas: Joi.array()
          .items(
            Joi.object({
              areaCode: Joi.string().required(),
              ticketTypeId: Joi.string().allow('').optional(),
              ticketTypeName: Joi.string().allow('').optional()
            })
          )
          .optional()
      }).min(1)
    }),
    requireRole(WRITE_ROLES),
    admin.updateSessionPricing
  );
  v1.post(
    '/ticket/sessions/:id',
    validate({
      body: Joi.object({
        venueId: Joi.string().allow('').optional(),
        sessionNo: Joi.string().allow('').max(40).optional(),
        startAt: Joi.string().optional(),
        endAt: Joi.string().optional(),
        doorsOpenAt: Joi.string().allow('').optional(),
        salesStartAt: Joi.string().allow('').optional(),
        salesEndAt: Joi.string().allow('').optional(),
        status: Joi.string().valid('onsale', 'closed', 'cancelled', 'finished').optional(),
        remark: Joi.string().allow('').max(200).optional()
      })
    }),
    requireRole(WRITE_ROLES),
    admin.updateSession
  );
  v1.post(
    '/ticket/sessions/:id/status',
    validate({
      body: Joi.object({ status: Joi.string().valid('onsale', 'closed', 'cancelled', 'finished').required() })
    }),
    requireRole(WRITE_ROLES),
    admin.setSessionStatus
  );
  // 座位池：按场次/场馆布局生成或补齐（幂等，不覆盖已售/锁定座位）
  v1.post(
    '/ticket/sessions/:id/generate-seats',
    validate({
      body: Joi.object({
        layout: Joi.object().optional()
      })
    }),
    requireRole(WRITE_ROLES),
    admin.generateSeats
  );
  // 后台座位图：含购票客户详情（手机号脱敏）
  v1.get('/ticket/sessions/:id/seat-map', requireRole(READ_ROLES), admin.seatMap);

  v1.get(
    '/ticket/orders',
    validate({
      paginate: true,
      query: Joi.object({
        status: Joi.string().allow('').max(30).optional(),
        phone: Joi.string().allow('').max(20).optional(),
        eventId: Joi.string().allow('').optional(),
        sessionId: Joi.string().allow('').optional()
      })
    }),
    requireRole(READ_ROLES),
    admin.listOrders
  );
  // 线下收款确认（到账后出票；与微信支付回调共用同一结算逻辑，幂等）
  v1.post(
    '/ticket/orders/:orderNo/confirm-payment',
    validate({
      body: Joi.object({
        transactionId: Joi.string().allow('').max(64).optional()
      })
    }),
    requireRole(PAY_CONFIRM_ROLES),
    admin.confirmPayment
  );
  // 管理端取消待支付订单（释放座位）
  v1.post('/ticket/orders/:orderNo/cancel', requireRole(WRITE_ROLES), admin.cancelOrder);
  // 退款冲正（已核销不可退；未开演释放座位，已开演仅财务冲正）
  v1.post(
    '/ticket/orders/:orderNo/refund',
    validate({
      body: Joi.object({
        reason: Joi.string().trim().min(2).max(200).required(),
        channel: Joi.string().valid('offline', 'original').default('offline')
      })
    }),
    requireRole(REFUND_ROLES),
    admin.refundOrder
  );
  v1.get(
    '/ticket/refunds',
    validate({
      paginate: true,
      query: Joi.object({
        status: Joi.string().allow('').max(20).optional(),
        orderNo: Joi.string().allow('').max(40).optional()
      })
    }),
    requireRole(READ_ROLES),
    admin.listRefunds
  );
  v1.get('/ticket/refunds/:refundNo', requireRole(READ_ROLES), admin.getRefund);

  // 分账方案（剧院订座演出）：手续费 / 平台 / 剧院 三方合计 100%
  const splitRoleSchema = Joi.object({
    key: Joi.string().valid('fee', 'platform', 'theatre').required(),
    name: Joi.string().trim().min(1).max(40).required(),
    ratio: Joi.number().min(0).max(1).required()
  });
  v1.get('/ticket/split-schemes/active', requireRole(READ_ROLES), admin.activeSplitScheme);
  v1.get(
    '/ticket/split-schemes',
    validate({
      paginate: true,
      query: Joi.object({
        status: Joi.string().valid('draft', 'active', 'archived').optional()
      })
    }),
    requireRole(READ_ROLES),
    admin.listSplitSchemes
  );
  v1.get('/ticket/split-schemes/:id', requireRole(READ_ROLES), admin.getSplitScheme);
  v1.post(
    '/ticket/split-schemes',
    validate({
      body: Joi.object({
        name: Joi.string().trim().min(1).max(40).required(),
        roles: Joi.array().items(splitRoleSchema).length(3).required(),
        remark: Joi.string().allow('').max(200).optional()
      })
    }),
    requireRole(SPLIT_EDIT_ROLES),
    admin.createSplitScheme
  );
  v1.post(
    '/ticket/split-schemes/:id',
    validate({
      body: Joi.object({
        name: Joi.string().trim().min(1).max(40).optional(),
        roles: Joi.array().items(splitRoleSchema).length(3).optional(),
        remark: Joi.string().allow('').max(200).optional()
      })
    }),
    requireRole(SPLIT_EDIT_ROLES),
    admin.updateSplitScheme
  );
  v1.post('/ticket/split-schemes/:id/publish', requireRole(SPLIT_EDIT_ROLES), admin.publishSplitScheme);
  v1.post('/ticket/split-schemes/:id/archive', requireRole(SPLIT_EDIT_ROLES), admin.archiveSplitScheme);

  v1.post(
    '/ticket/check-in',
    validate({
      body: Joi.object({
        qrPayload: Joi.string().required(),
        gate: Joi.string().allow('').max(30).optional()
      })
    }),
    requireRole(CHECK_ROLES),
    admin.checkIn
  );
  v1.get(
    '/ticket/check-in/logs',
    validate({
      query: Joi.object({
        sessionId: Joi.string().allow('').optional(),
        result: Joi.string().valid('success', 'duplicate', 'invalid', 'revoked').allow('').optional()
      })
    }),
    requireRole(READ_ROLES),
    admin.checkInLogs
  );
  // 撤销核销（仅成功记录可撤销，追加 revoked 日志）
  v1.post(
    '/ticket/check-in/:id/revoke',
    validate({ body: Joi.object({ reason: Joi.string().allow('').max(200).optional() }) }),
    requireRole(WRITE_ROLES),
    admin.revokeCheckIn
  );

  v1.get(
    '/ticket/finance/summary',
    validate({
      query: Joi.object({
        period: Joi.string()
          .allow('')
          .pattern(/^\d{4}-\d{2}$/)
          .optional(),
        dimension: Joi.string().valid('day', 'week', 'month').optional(),
        date: Joi.string()
          .allow('')
          .pattern(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
      })
    }),
    requireRole(READ_ROLES),
    admin.financeSummary
  );
  v1.post(
    '/ticket/finance/reconcile',
    validate({
      body: Joi.object({
        period: Joi.string()
          .pattern(/^\d{4}-\d{2}$/)
          .required()
      })
    }),
    requireRole(['super_admin', 'ops', 'finance_admin']),
    admin.financeReconcile
  );
  v1.get('/ticket/finance/status', requireRole(READ_ROLES), admin.financeStatus);
};
