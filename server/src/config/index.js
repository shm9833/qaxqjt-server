'use strict';

/**
 * src/config/index.js —— 运行时配置（单一可信来源，来自 .env）
 * 规则：所有环境相关配置都走这里；禁止业务代码直接读 process.env
 */
const joi = require('joi');
const path = require('path');

const CORS_ORIGINS_ARRAY = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

const schema = joi
  .object({
    NODE_ENV: joi.string().valid('development', 'test', 'staging', 'production').default('development'),
    APP_PORT: joi.number().integer().min(1).max(65535).default(3001),
    APP_NAME: joi.string().default('qaxqjt-cloud-booking'),
    APP_VERSION: joi.string().default('V2026.8.3'),
    APP_BASE_URL: joi.string().uri().optional(),

    DATABASE_URL: joi.string().required().description('Prisma DSN，MySQL 或 PostgreSQL'),

    REDIS_HOST: joi.string().optional(),
    REDIS_PORT: joi.number().integer().optional(),
    REDIS_PASSWORD: joi.string().optional(),

    JWT_ACCESS_SECRET: joi.string().min(16).required().description('生产至少 64 字节随机'),
    JWT_REFRESH_SECRET: joi.string().min(16).required().description('与 access 用两个不同密钥'),
    JWT_ACCESS_TTL_MIN: joi.number().integer().min(5).max(1440).default(30),
    JWT_REFRESH_TTL_DAY: joi.number().integer().min(1).max(90).default(7),
    JWT_ISSUER: joi.string().default('qaxqjt-cloud'),
    JWT_AUDIENCE: joi.string().default('qaxqjt-admin-front'),

    BCRYPT_ROUNDS: joi.number().integer().min(8).max(15).default(12),

    CORS_ORIGINS: joi.array().items(joi.string()).default([]),
    CORS_CREDENTIALS: joi.boolean().default(true),

    RATE_LIMIT_WINDOW_MS: joi.number().integer().default(60000),
    RATE_LIMIT_MAX: joi.number().integer().default(200),

    LOG_LEVEL: joi.string().valid('trace', 'debug', 'info', 'warn', 'error', 'fatal').default('info'),

    FIN_DOUBLE_CHECK_ABOVE: joi.number().precision(2).default(10000),

    /* ===== 软件购买客户：机器码邮件接收渠道（163 邮箱）===== */
    SOFTWARE_MAILBOX: joi.string().default('qaxqjt@163.com'),
    SOFTWARE_IMAP_HOST: joi.string().default('imap.163.com'),
    SOFTWARE_IMAP_PORT: joi.number().integer().default(993),
    SOFTWARE_IMAP_USER: joi.string().default('qaxqjt@163.com'),
    SOFTWARE_IMAP_PASSWORD: joi.string().allow('').optional().description('163 客户端授权码'),
    SOFTWARE_IMAP_SECURE: joi.boolean().default(true),
    SOFTWARE_IMAP_ACCOUNTS: joi.string().allow('').optional().description('多邮箱 JSON 数组，配置后覆盖单邮箱变量'),
    SOFTWARE_MAIL_POLL_ENABLED: joi.boolean().default(false),
    SOFTWARE_MAIL_POLL_INTERVAL_MS: joi.number().integer().min(30000).default(300000),
    SOFTWARE_MAIL_WEBHOOK_TOKEN: joi.string().allow('').optional(),

    /* ===== 客户自助下单：下单 → 微信支付 Native → 回调确认 → 自动发码 → 自动邮件 ===== */
    SOFTWARE_SELF_ORDER_ENABLED: joi.boolean().default(true).description('自助下单总开关'),
    SOFTWARE_SELF_ORDER_WORKER_ENABLED: joi.boolean().default(true).description('支付查单 / 发码发信重试后台任务开关'),
    SOFTWARE_SELF_ORDER_SCAN_INTERVAL_MS: joi
      .number()
      .integer()
      .min(10000)
      .default(30000)
      .description('后台扫描间隔（毫秒）'),
    SOFTWARE_SELF_ORDER_MAX_RETRY: joi
      .number()
      .integer()
      .min(1)
      .max(20)
      .default(5)
      .description('发码/发信最大重试次数'),
    SOFTWARE_SELF_ORDER_EXPIRE_MIN: joi
      .number()
      .integer()
      .min(5)
      .max(1440)
      .default(120)
      .description('待支付订单有效期（分钟）'),
    SOFTWARE_SELF_ORDER_QR_URL: joi
      .string()
      .allow('')
      .default('')
      .description('官方静态收款码图片地址（微信支付未启用时的回退展示）'),
    SOFTWARE_SELF_ORDER_PRICE_BASIC_FEN: joi.number().integer().min(1).default(198000).description('基础版价格（分）'),
    SOFTWARE_SELF_ORDER_PRICE_STANDARD_FEN: joi
      .number()
      .integer()
      .min(1)
      .default(298000)
      .description('标准版价格（分）'),
    SOFTWARE_SELF_ORDER_PRICE_FLAGSHIP_FEN: joi
      .number()
      .integer()
      .min(1)
      .default(498000)
      .description('旗舰版价格（分）'),
    SOFTWARE_SELF_ORDER_DEFAULT_DAYS: joi
      .number()
      .integer()
      .min(0)
      .max(36500)
      .default(365)
      .description('授权默认有效天数（0=永久）'),
    QAXQJT_SUPPLIER_PHONE: joi
      .string()
      .allow('')
      .default('0938-0000000')
      .description('供应商客服电话（邮件与页面展示）'),
    SOFTWARE_ALERT_WEBHOOK: joi.string().allow('').default('').description('失败告警 Webhook 地址（JSON POST）'),

    /* ===== 软件授权邮件发信（SMTP），缺省回退 SOFTWARE_IMAP_* / SOFTWARE_MAILBOX ===== */
    SOFTWARE_SMTP_HOST: joi.string().default('smtp.163.com'),
    SOFTWARE_SMTP_PORT: joi.number().integer().min(1).max(65535).default(465),
    SOFTWARE_SMTP_SECURE: joi.boolean().default(true),
    SOFTWARE_SMTP_USER: joi.string().allow('').default('').description('SMTP 登录账号（缺省回退 SOFTWARE_IMAP_USER）'),
    SOFTWARE_SMTP_PASSWORD: joi
      .string()
      .allow('')
      .default('')
      .description('SMTP 客户端授权码（缺省回退 SOFTWARE_IMAP_PASSWORD）'),
    SOFTWARE_SMTP_FROM: joi.string().allow('').default('').description('发件人（缺省回退 SOFTWARE_MAILBOX）'),

    /* ===== 微信支付 APIv3（Native 扫码）===== */
    WXPAY_ENABLED: joi.boolean().default(false),
    WXPAY_MCHID: joi.string().allow('').default(''),
    WXPAY_APPID: joi.string().allow('').default(''),
    WXPAY_SERIAL_NO: joi.string().allow('').default('').description('商户 API 证书序列号'),
    WXPAY_PRIVATE_KEY: joi.string().allow('').default('').description('商户 API 私钥 PEM 文本（优先）'),
    WXPAY_PRIVATE_KEY_PATH: joi.string().allow('').default('').description('商户 API 私钥文件路径（PEM 未配置时读取）'),
    WXPAY_APIV3_KEY: joi.string().allow('').default('').description('APIv3 密钥（32 字节）'),
    WXPAY_NOTIFY_URL: joi.string().allow('').default('').description('支付回调地址（https）'),
    WXPAY_APP_SECRET: joi.string().allow('').default('').description('小程序 AppSecret（code2session 获取 openid）'),
    WXPAY_API_BASE: joi.string().default('https://api.mch.weixin.qq.com'),

    /* ===== 演出票务 ===== */
    TICKET_PAY_MOCK: joi.boolean().default(false).description('票务支付模拟（仅非生产环境可启用）'),
    TICKET_HOLD_MINUTES: joi.number().integer().min(1).max(30).default(10).description('座位锁定时长（分钟）'),
    TICKET_QR_SECRET: joi.string().allow('').default('').description('电子票二维码签名密钥（缺省回退 JWT_SECRET）'),

    /* ===== 小程序订阅消息（模板 ID 走 registry 配置项，不在此处）===== */
    WX_SUBSCRIBE_API_BASE: joi
      .string()
      .default('https://api.weixin.qq.com')
      .description('订阅消息接口域名（本地联调可指向 mock）'),
    WX_SUBSCRIBE_REMINDER_LEAD_MIN: joi
      .number()
      .integer()
      .min(5)
      .max(1440)
      .default(120)
      .description('开演前多少分钟发送提醒'),

    /* ===== 通用入站消息 worker ===== */
    INBOUND_WORKER_ENABLED: joi.boolean().default(true).description('入站消息 worker 总开关'),
    INBOUND_WORKER_INTERVAL_MS: joi
      .number()
      .integer()
      .min(1000)
      .max(600000)
      .default(5000)
      .description('轮询间隔（毫秒）'),
    INBOUND_WORKER_CONCURRENCY: joi.number().integer().min(1).max(20).default(3).description('单批并发处理上限'),
    INBOUND_WORKER_BATCH_SIZE: joi.number().integer().min(1).max(50).default(10).description('单轮抢占条数'),
    INBOUND_STALE_MS: joi
      .number()
      .integer()
      .min(60000)
      .max(86400000)
      .default(300000)
      .description('processing 僵死回收阈值（毫秒）'),

    /* ===== 外部系统入站签名（HMAC-SHA256） ===== */
    INBOUND_HMAC_SECRET: joi.string().allow('').default('').description('外部入站共享密钥；留空则禁用签名入口'),
    INBOUND_HMAC_KEY_ID: joi.string().max(40).default('default').description('外部入站密钥标识'),
    INBOUND_HMAC_TOLERANCE_MS: joi
      .number()
      .integer()
      .min(1000)
      .max(3600000)
      .default(300000)
      .description('时间戳允许偏差（毫秒）')
  })
  .unknown()
  .required();

const { value: env, error } = schema.validate({ ...process.env, CORS_ORIGINS: CORS_ORIGINS_ARRAY });

if (error) {
  // 不抛 fatal 让 /healthz 仍可用，但必须打印红警

  console.error(
    '[CONFIG FATAL] .env 配置校验失败（按 .env.example 补齐必填）：\n' +
      error.details.map(d => `  · ${d.message}`).join('\n')
  );
}

/** 约定：1 = 毫秒时间戳，同步 MySQL _ts BIGINT 列 */
const nowMs = () => Date.now();

const idPrefixes = {
  account: 'acc',
  role: 'role',
  perm: 'perm',
  audit: 'aud',
  loginAttempt: 'lat',
  session: 'sess',
  customer: 'cus',
  appointment: 'apt',
  apptPlay: 'app',
  apptAudit: 'apa',
  order: 'ord',
  orderItem: 'oit',
  payment: 'pay',
  refund: 'rfd',
  schedule: 'sch',
  scheduleVenue: 'svn',
  castSheet: 'cas',
  castCrew: 'ccr',
  setting: 'set',
  backup: 'bak',
  migration: 'mig',
  performer: 'pf',
  play: 'pla',
  playCast: 'pc',
  invItem: 'inv',
  invRecord: 'ivr',
  content: 'ct',
  wageRule: 'wru',
  wageBatch: 'wba',
  wageItem: 'wit',
  ledger: 'led',
  invoice: 'fin',
  recon: 'rec',
  debt: 'dbt',
  attendance: 'att',
  punch: 'pch',
  leave: 'lea',
  overtime: 'ovt',
  roster: 'ros'
};

const idByCtx = (prefix, size = 8, nanoid) => {
  const p = idPrefixes[prefix] || prefix;
  const tail = (nanoid && typeof nanoid === 'function' ? nanoid(size) : randomAlpha(size)).replace(/-|_/g, '');
  return `${p}_${tail}`;
};

const randomAlpha = n => {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let out = '';
  for (let i = 0; i < n; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
};

module.exports = {
  env,
  isDev: env.NODE_ENV === 'development',
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  nowMs,
  idByCtx,
  idPrefixes,
  CORS_ORIGINS_ARRAY,
  ROOT_DIR: path.resolve(__dirname, '..', '..')
};
