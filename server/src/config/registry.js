'use strict';

/**
 * src/config/registry.js —— 后台可视化配置项注册表（唯一清单）
 *
 * 约定：
 *   1) key 与 .env 变量名保持一致；数据库 settings 表按 key 存储覆盖值，
 *      未配置时自动回落到 .env（保持零迁移风险）。
 *   2) 启动依赖项（DATABASE_URL / APP_PORT / JWT_* / SMTP 主机可选等）
 *      **不在此表内**，它们必须在数据库可用之前就存在，只能留在 .env。
 *   3) secret=true 的项加密入库、页面只显示脱敏值；保存时留空表示“不修改”。
 *   4) type 决定前端控件：boolean/number/money/string/url/password/textarea/select。
 */

const GROUPS = [
  { key: 'business', label: '业务基础', desc: '全局业务参数与对外联系方式' },
  { key: 'software', label: '软件授权 / 自助发码', desc: '价格、授权有效期、发码与重试策略' },
  { key: 'payment_wechat', label: '微信支付', desc: '微信支付 APIv3（Native 扫码）商户参数' },
  {
    key: 'wechat_h5',
    label: '公众号 / H5 登录',
    desc: '公众号网页授权（H5 微信内一键登录）——当前公众号为个人主体订阅号，无网页授权权限，配置保留备用，配齐后也不可用（需企业认证服务号）'
  },
  { key: 'payment_alipay', label: '支付宝收款', desc: '支付宝收款账户与应用密钥（当前用于展示收款信息）' },
  { key: 'payment_bank', label: '银行转账收款', desc: '对公/对私银行账户信息，供客户线下转账' },
  { key: 'mail', label: '邮件通知', desc: '注册码发信的 SMTP 参数' },
  { key: 'notify', label: '告警与通知', desc: '异常告警推送地址' },
  {
    key: 'wechat_mp',
    label: '小程序订阅消息',
    desc: '预约成功 / 支付成功 / 开演提醒 的模板 ID（微信公众平台 → 功能 → 订阅消息 → 我的模板）'
  },
  {
    key: 'data_retention',
    label: '数据归档与清理',
    desc: '取消/驳回数据的归档与过期物理删除（保留期、扫描间隔、开关）'
  },
  {
    key: 'finance',
    label: '财务账务',
    desc: '账务定时巡检、报表生成与推送、告警收件人、税率与结算配置'
  },
  {
    key: 'lottery',
    label: '抽奖活动',
    desc: '抽奖项目开放控制：手动开关（优先级最高）与自动开放日判定'
  }
];

const ITEMS = [
  /* ============ 业务基础 ============ */
  {
    key: 'QAXQJT_SUPPLIER_PHONE',
    group: 'business',
    label: '客服电话',
    type: 'string',
    placeholder: '0938-0000000',
    desc: '展示在自助下单页、注册码邮件与支付页面'
  },
  {
    key: 'FIN_DOUBLE_CHECK_ABOVE',
    group: 'business',
    label: '财务双人复核阈值（元）',
    type: 'number',
    min: 0,
    desc: '单笔金额超过该值时进入双人复核流程'
  },

  /* ============ 软件授权 / 自助发码 ============ */
  {
    key: 'SOFTWARE_SELF_ORDER_ENABLED',
    group: 'software',
    label: '自助下单总开关',
    type: 'boolean',
    desc: '关闭后客户自助下单接口直接拒绝（不影响后台人工发码）'
  },
  {
    key: 'SOFTWARE_SELF_ORDER_WORKER_ENABLED',
    group: 'software',
    label: '后台任务开关',
    type: 'boolean',
    desc: '支付查单、发码、发信重试、超时关单等后台任务总开关'
  },
  {
    key: 'SOFTWARE_SELF_ORDER_SCAN_INTERVAL_MS',
    group: 'software',
    label: '后台扫描间隔（毫秒）',
    type: 'number',
    min: 10000,
    max: 600000,
    desc: '轮询待支付订单与重试任务的间隔，最小 10000'
  },
  {
    key: 'SOFTWARE_SELF_ORDER_MAX_RETRY',
    group: 'software',
    label: '最大重试次数',
    type: 'number',
    min: 1,
    max: 20,
    desc: '发码 / 发信失败后的最大重试次数（退避 60s/5m/15m/1h/3h）'
  },
  {
    key: 'SOFTWARE_SELF_ORDER_EXPIRE_MIN',
    group: 'software',
    label: '待支付有效期（分钟）',
    type: 'number',
    min: 5,
    max: 1440,
    desc: '超过该时长未支付则自动关单'
  },
  {
    key: 'SOFTWARE_SELF_ORDER_DEFAULT_DAYS',
    group: 'software',
    label: '授权有效天数',
    type: 'number',
    min: 0,
    max: 36500,
    desc: '注册码默认授权时长，0 表示永久'
  },
  {
    key: 'SOFTWARE_SELF_ORDER_QR_URL',
    group: 'software',
    label: '官方收款码图片地址',
    type: 'url',
    placeholder: 'https://api.qaxqjt.cn/uploads/payment-qr.png',
    desc: '微信支付未启用时，下单页展示的静态收款码'
  },
  {
    key: 'SOFTWARE_SELF_ORDER_PRICE_BASIC_FEN',
    group: 'software',
    label: '基础版价格（元）',
    type: 'money',
    min: 1,
    desc: '以元为单位填写，保存时自动换算为分'
  },
  {
    key: 'SOFTWARE_SELF_ORDER_PRICE_STANDARD_FEN',
    group: 'software',
    label: '标准版价格（元）',
    type: 'money',
    min: 1,
    desc: '以元为单位填写，保存时自动换算为分'
  },
  {
    key: 'SOFTWARE_SELF_ORDER_PRICE_FLAGSHIP_FEN',
    group: 'software',
    label: '旗舰版价格（元）',
    type: 'money',
    min: 1,
    desc: '以元为单位填写，保存时自动换算为分'
  },

  /* ============ 微信支付 APIv3 ============ */
  {
    key: 'WXPAY_ENABLED',
    group: 'payment_wechat',
    label: '启用微信支付',
    type: 'boolean',
    desc: '开启并填全下列参数后，下单页自动切换为微信原生扫码支付'
  },
  {
    key: 'WXPAY_MCHID',
    group: 'payment_wechat',
    label: '商户号 MCHID',
    type: 'string',
    placeholder: '1900000001',
    desc: '微信支付商户平台 → 账户中心 → 商户信息'
  },
  {
    key: 'WXPAY_APPID',
    group: 'payment_wechat',
    label: 'APPID',
    type: 'string',
    placeholder: 'wx0000000000000000',
    desc: '必须是与该商户号完成绑定关系的应用 APPID'
  },
  {
    key: 'WXPAY_SERIAL_NO',
    group: 'payment_wechat',
    label: '商户证书序列号',
    type: 'string',
    placeholder: '40 位十六进制大写',
    desc: '商户平台 → 账户中心 → API 安全 → API 证书'
  },
  {
    key: 'WXPAY_APIV3_KEY',
    group: 'payment_wechat',
    label: 'APIv3 密钥',
    type: 'password',
    secret: true,
    desc: '32 位字符；用于回调报文与平台证书解密'
  },
  {
    key: 'WXPAY_PRIVATE_KEY',
    group: 'payment_wechat',
    label: '商户 API 私钥（PEM）',
    type: 'textarea',
    secret: true,
    placeholder: '-----BEGIN PRIVATE KEY----- ...',
    desc: 'apiclient_key.pem 的完整内容；留空表示不修改已保存的值'
  },
  {
    key: 'WXPAY_PRIVATE_KEY_PATH',
    group: 'payment_wechat',
    label: '商户私钥文件路径',
    type: 'string',
    placeholder: 'C:\\qaxqjt-server\\certs\\apiclient_key.pem',
    desc: '上面的 PEM 未填写时，从服务器该路径读取'
  },
  {
    key: 'WXPAY_NOTIFY_URL',
    group: 'payment_wechat',
    label: '支付回调地址',
    type: 'url',
    placeholder: 'https://api.qaxqjt.cn/v1/public/self-order/wxpay/notify',
    desc: '必须是公网可访问的 https 地址，且在商户平台配置一致'
  },
  {
    key: 'WXPAY_APP_SECRET',
    group: 'payment_wechat',
    label: '小程序 AppSecret',
    type: 'password',
    secret: true,
    desc: '小程序登录 code2session 获取 openid 用；JSAPI 支付必需'
  },
  {
    key: 'TICKET_PAY_MOCK',
    group: 'payment_wechat',
    label: '票务支付模拟',
    type: 'boolean',
    fallback: false,
    desc: '仅开发/测试环境使用：跳过微信支付直接出票；生产环境强制关闭'
  },

  /* ============ 公众号 / H5 网页授权 ============ */
  {
    key: 'WX_MP_APPID',
    group: 'wechat_h5',
    label: '公众号 AppID',
    type: 'string',
    placeholder: 'wx0000000000000000',
    desc: '公众号后台 → 设置与开发 → 基本配置；须与小程序在同一开放平台账号下才能拿到 unionid'
  },
  {
    key: 'WX_MP_APP_SECRET',
    group: 'wechat_h5',
    label: '公众号 AppSecret',
    type: 'password',
    secret: true,
    desc: '网页授权 code 换 openid 用；泄露需立即在公众号后台重置'
  },
  {
    key: 'WX_OAUTH_CALLBACK_URL',
    group: 'wechat_h5',
    label: '授权回调地址',
    type: 'url',
    placeholder: 'https://api.qaxqjt.cn/v1/ticket/public/wx-oauth/callback',
    desc: '须在公众号「网页授权域名」中配置对应域名（api.qaxqjt.cn）'
  },
  {
    key: 'WX_H5_REDIRECT',
    group: 'wechat_h5',
    label: '默认回跳页面',
    type: 'url',
    placeholder: 'https://www.qaxqjt.cn/booking.html',
    desc: '未显式传 redirect 时使用；登录完成后 token 以 #wx_token= 形式带回'
  },
  {
    key: 'WX_H5_ORIGINS',
    group: 'wechat_h5',
    label: '回跳域名白名单',
    type: 'string',
    placeholder: 'https://www.qaxqjt.cn,https://qaxqjt.cn',
    desc: '逗号分隔的 origin，防开放重定向；留空则用默认官网域名'
  },

  /* ============ 支付宝收款 ============ */
  {
    key: 'ALIPAY_ENABLED',
    group: 'payment_alipay',
    label: '启用支付宝收款',
    type: 'boolean',
    fallback: false,
    desc: '开启后下单页展示支付宝收款信息；当前为信息展示模式，不自动确认到账'
  },
  {
    key: 'ALIPAY_RECEIVER_NAME',
    group: 'payment_alipay',
    label: '收款账户名称',
    type: 'string',
    placeholder: '秦安县秦剧团文化演出有限公司',
    desc: '展示给客户的收款方名称'
  },
  {
    key: 'ALIPAY_ACCOUNT',
    group: 'payment_alipay',
    label: '支付宝账号',
    type: 'string',
    placeholder: '手机号 / 邮箱 / 支付宝账号',
    desc: '客户转账目标账号'
  },
  {
    key: 'ALIPAY_MCHID',
    group: 'payment_alipay',
    label: '商户号 PID',
    type: 'string',
    placeholder: '2088xxxxxxxxxxxx',
    desc: '支付宝开放平台商户 UID'
  },
  {
    key: 'ALIPAY_APPID',
    group: 'payment_alipay',
    label: '应用 APPID',
    type: 'string',
    placeholder: '2021xxxxxxxxxxxx',
    desc: '支付宝开放平台应用 APPID'
  },
  {
    key: 'ALIPAY_APP_PRIVATE_KEY',
    group: 'payment_alipay',
    label: '应用私钥',
    type: 'textarea',
    secret: true,
    desc: '应用私钥（RSA2）；留空表示不修改已保存的值'
  },
  {
    key: 'ALIPAY_PUBLIC_KEY',
    group: 'payment_alipay',
    label: '支付宝公钥',
    type: 'textarea',
    secret: true,
    desc: '支付宝公钥，用于验签；留空表示不修改已保存的值'
  },
  {
    key: 'ALIPAY_QR_URL',
    group: 'payment_alipay',
    label: '支付宝收款码图片地址',
    type: 'url',
    placeholder: 'https://api.qaxqjt.cn/uploads/alipay-qr.png',
    desc: '客户扫码付款用的静态收款码'
  },
  {
    key: 'ALIPAY_NOTIFY_URL',
    group: 'payment_alipay',
    label: '异步通知地址（预留）',
    type: 'url',
    placeholder: 'https://api.qaxqjt.cn/v1/public/self-order/alipay/notify',
    desc: '后续接入支付宝自动确认到账时使用'
  },

  /* ============ 银行转账收款 ============ */
  {
    key: 'BANK_ENABLED',
    group: 'payment_bank',
    label: '启用银行转账',
    type: 'boolean',
    fallback: false,
    desc: '开启后下单页展示银行账户信息'
  },
  {
    key: 'BANK_ACCOUNT_NAME',
    group: 'payment_bank',
    label: '账户名称',
    type: 'string',
    placeholder: '秦安县秦剧团文化演出有限公司',
    desc: '开户名称（收款单位/个人）'
  },
  {
    key: 'BANK_ACCOUNT_NO',
    group: 'payment_bank',
    label: '银行账号',
    type: 'string',
    secret: true,
    desc: '加密存储，页面仅显示尾号；留空表示不修改已保存的值'
  },
  {
    key: 'BANK_NAME',
    group: 'payment_bank',
    label: '开户银行',
    type: 'string',
    placeholder: '中国农业银行',
    desc: '开户行名称'
  },
  {
    key: 'BANK_BRANCH',
    group: 'payment_bank',
    label: '开户支行',
    type: 'string',
    placeholder: '秦安县支行',
    desc: '开户支行全称，便于客户准确转账'
  },
  {
    key: 'BANK_QR_URL',
    group: 'payment_bank',
    label: '银行收款码图片地址',
    type: 'url',
    desc: '如银行提供聚合收款码，可在此配置图片地址'
  },
  {
    key: 'BANK_REMARK',
    group: 'payment_bank',
    label: '转账备注要求',
    type: 'string',
    placeholder: '请在附言中填写订单号',
    desc: '提示客户转账时必须填写的内容，便于对账'
  },

  /* ============ 邮件通知 ============ */
  {
    key: 'SOFTWARE_SMTP_HOST',
    group: 'mail',
    label: 'SMTP 服务器',
    type: 'string',
    placeholder: 'smtp.163.com',
    desc: '发信服务器地址'
  },
  {
    key: 'SOFTWARE_SMTP_PORT',
    group: 'mail',
    label: 'SMTP 端口',
    type: 'number',
    min: 1,
    max: 65535,
    desc: 'SSL 通常为 465，STARTTLS 通常为 587'
  },
  {
    key: 'SOFTWARE_SMTP_SECURE',
    group: 'mail',
    label: '使用 SSL',
    type: 'boolean',
    fallback: true,
    desc: '端口 465 建议开启'
  },
  {
    key: 'SOFTWARE_SMTP_USER',
    group: 'mail',
    label: 'SMTP 账号',
    type: 'string',
    placeholder: 'qaxqjt@163.com',
    desc: '留空则回落到系统 IMAP 账号'
  },
  {
    key: 'SOFTWARE_SMTP_PASSWORD',
    group: 'mail',
    label: 'SMTP 授权码',
    type: 'password',
    secret: true,
    desc: '163/126 等邮箱的客户端授权码；留空表示不修改'
  },
  {
    key: 'SOFTWARE_SMTP_FROM',
    group: 'mail',
    label: '发件人显示地址',
    type: 'string',
    placeholder: 'qaxqjt@163.com',
    desc: '留空则回落到 SMTP 账号'
  },

  /* ============ 告警与通知 ============ */
  {
    key: 'SOFTWARE_ALERT_WEBHOOK',
    group: 'notify',
    label: '告警 Webhook 地址',
    type: 'url',
    placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
    desc: '发码/发信连续失败时向该地址 POST JSON 告警（企业微信/钉钉机器人）'
  },

  /* ============ 小程序订阅消息 ============ */
  {
    key: 'WX_SUBSCRIBE_TMPL_ORDER',
    group: 'wechat_mp',
    label: '预约提交成功模板 ID',
    type: 'string',
    placeholder: 'toQhZ46eAYDKDvcpA4-TZZBPgn4Fg7srzFvEIcPnVB4',
    desc: '对应「下单成功提醒」：thing1 项目名称 / thing2 场次名称 / thing3 座位 / amount4 订单金额 / thing5 备注'
  },
  {
    key: 'WX_SUBSCRIBE_TMPL_PAYMENT',
    group: 'wechat_mp',
    label: '支付成功模板 ID',
    type: 'string',
    placeholder: '1bUuYbhDblUsQX4PtND_j3qNmTCRJQG0IJ54uLjOdvY',
    desc: '对应「购买成功通知」：thing1 商品名称 / amount2 支付金额 / time3 使用时间 / thing4 使用地点 / character_string5 订单编号'
  },
  {
    key: 'WX_SUBSCRIBE_TMPL_REMINDER',
    group: 'wechat_mp',
    label: '开演前提醒模板 ID',
    type: 'string',
    placeholder: 'AJUJrD6rMRUtV-DpIcdST0FmchgjgKdgJ5gJlZHe2ng',
    desc: '对应「演出开演提醒」：thing1 项目名称 / date2 演出时间 / thing3 演出地点 / thing4 订单详情 / thing5 座位'
  },
  {
    key: 'RETENTION_ENABLED',
    group: 'data_retention',
    label: '启用归档清理任务',
    type: 'boolean',
    fallback: true,
    desc: '开启后：取消/驳回的预约与订单立即归档（后台默认视图隐藏），到期后由定时任务物理删除'
  },
  {
    key: 'RETENTION_DAYS',
    group: 'data_retention',
    label: '归档保留天数',
    type: 'number',
    min: 1,
    max: 3650,
    fallback: 7,
    desc: '取消/驳回后保留多少天再物理删除；期间后台可通过「显示归档」查看'
  },
  {
    key: 'RETENTION_SCAN_INTERVAL_MIN',
    group: 'data_retention',
    label: '清理扫描间隔（分钟）',
    type: 'number',
    min: 1,
    max: 1440,
    fallback: 60,
    desc: '后台清理任务多久扫描一次到期数据；保存后即时生效，无需重启'
  },

  /* ============ 财务账务（补建 G2：原 FINANCE_* 键未注册，只能改库） ============ */
  {
    key: 'FINANCE_WORKER_ENABLED',
    group: 'finance',
    label: '财务调度器总开关',
    type: 'boolean',
    fallback: 1,
    desc: '关闭后不再执行账实巡检、报表生成与推送重试（总开关）'
  },
  {
    key: 'FINANCE_AUDIT_INTERVAL_MIN',
    group: 'finance',
    label: '巡检间隔（分钟）',
    type: 'number',
    min: 5,
    max: 1440,
    fallback: 30,
    desc: '账实差异巡检与推送重试的执行间隔（最低 5 分钟）'
  },
  {
    key: 'FINANCE_REPORT_DAY',
    group: 'finance',
    label: '月报生成日',
    type: 'number',
    min: 1,
    max: 28,
    fallback: 1,
    desc: '每月几号生成上月财务报表（避免 29–31 月短月问题，上限 28）'
  },
  {
    key: 'FINANCE_REPORT_PUSH_HOUR',
    group: 'finance',
    label: '月报推送时刻（时）',
    type: 'number',
    min: 0,
    max: 23,
    fallback: 1,
    desc: '生成日当天的几点后推送月报（0–23）。默认 1 点避开整点高峰：飞书等机器人平台在整点/半点限流更严，超限消息直接丢弃'
  },
  {
    key: 'FINANCE_REPORT_PUSH_MINUTE',
    group: 'finance',
    label: '月报推送时刻（分）',
    type: 'number',
    min: 0,
    max: 59,
    fallback: 17,
    desc: '生成日当天的几分推送月报（0–59）。默认 17 分刻意避开 00/30 整点与半点，进一步降低平台限流概率'
  },
  {
    key: 'FINANCE_REPORT_PUSH',
    group: 'finance',
    label: '月报自动推送',
    type: 'boolean',
    fallback: 0,
    desc: '开启后，月报生成即按订阅推送（需先配置订阅者与推送渠道）'
  },
  {
    key: 'FINANCE_REPORT_EMAIL_ENABLED',
    group: 'finance',
    label: '报表邮件推送',
    type: 'boolean',
    fallback: 1,
    desc: '允许通过邮件渠道推送报表订阅'
  },
  {
    key: 'FINANCE_REPORT_WECOM_ENABLED',
    group: 'finance',
    label: '报表企微推送',
    type: 'boolean',
    fallback: 1,
    desc: '允许通过企业微信机器人渠道推送报表订阅'
  },
  {
    key: 'FINANCE_REPORT_FEISHU_ENABLED',
    group: 'finance',
    label: '报表飞书推送',
    type: 'boolean',
    fallback: 1,
    desc: '允许通过飞书自定义机器人渠道推送报表订阅'
  },
  {
    key: 'FINANCE_ALERT_EMAILS',
    group: 'finance',
    label: '告警收件人',
    type: 'string',
    placeholder: 'finance@example.com, boss@example.com',
    desc: '账务告警邮件收件人，多个用逗号分隔；建议至少 2 人，避免休假期间告警无人处理'
  },
  {
    key: 'APPROVAL_NOTIFY_EMAILS',
    group: 'notify',
    label: '审批通知收件人',
    type: 'string',
    placeholder: 'ops@example.com, boss@example.com',
    desc: '审批待办/通过/驳回的邮件广播收件人，多个用逗号分隔；留空则回落到财务告警收件人'
  },
  {
    key: 'FINANCE_ALERT_WECOM_WEBHOOK',
    group: 'finance',
    label: '账务企微机器人 Webhook',
    type: 'string',
    secret: true,
    placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
    desc: '账务告警专用企微群机器人地址（留空则回落通用 SOFTWARE_ALERT_WEBHOOK）'
  },
  {
    key: 'FINANCE_FEISHU_WEBHOOK',
    group: 'finance',
    label: '通用飞书机器人 Webhook',
    type: 'string',
    secret: true,
    placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
    desc: '通用飞书自定义机器人地址；账务专用项 FINANCE_ALERT_FEISHU_WEBHOOK 留空时回落至此。与企微的 SOFTWARE_ALERT_WEBHOOK 通用项对称'
  },
  {
    key: 'FINANCE_ALERT_FEISHU_WEBHOOK',
    group: 'finance',
    label: '账务飞书机器人 Webhook',
    type: 'string',
    secret: true,
    placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
    desc: '账务告警专用飞书自定义机器人地址（留空则回落通用 FINANCE_FEISHU_WEBHOOK）；建议在机器人安全设置中开启 IP 白名单'
  },
  {
    key: 'FINANCE_FEISHU_SECRET',
    group: 'finance',
    label: '通用飞书签名密钥',
    type: 'string',
    secret: true,
    placeholder: '机器人安全设置中的签名密钥 secret',
    desc: '通用飞书机器人「签名校验」的密钥；账务专用项 FINANCE_ALERT_FEISHU_SECRET 留空时回落至此。机器人未开启签名校验时留空即可'
  },
  {
    key: 'FINANCE_ALERT_FEISHU_SECRET',
    group: 'finance',
    label: '账务飞书签名密钥',
    type: 'string',
    secret: true,
    placeholder: '机器人安全设置中的签名密钥 secret',
    desc: '账务告警专用飞书机器人「签名校验」密钥（留空则回落通用 FINANCE_FEISHU_SECRET）；仅在机器人安全设置开启「签名校验」时需要填写'
  },
  {
    key: 'FINANCE_ALERT_LEVEL',
    group: 'finance',
    label: '告警最低推送级别',
    type: 'string',
    fallback: 'warning',
    desc: '低于该级别不推送（info 仅后台可见 / warning 汇总 / critical 立即推送）'
  },
  {
    key: 'FINANCE_PUSH_RETRY_MAX',
    group: 'finance',
    label: '推送重试次数',
    type: 'number',
    min: 0,
    max: 10,
    fallback: 3,
    desc: '推送失败后的重试上限（退避 1 分钟 / 5 分钟 / 30 分钟），耗尽后产生严重告警'
  },
  {
    key: 'FINANCE_VAT_OUTPUT_RATE',
    group: 'finance',
    label: '销项税率',
    type: 'number',
    min: 0,
    max: 1,
    fallback: 0,
    desc: '须由财务书面确认后填写；0 表示计提功能关闭，系统不会自动推断税率'
  },

  /* ============ 抽奖活动 ============ */
  {
    key: 'LOTTERY_MANUAL_CONTROL_ENABLED',
    group: 'lottery',
    label: '手动控制开关',
    type: 'boolean',
    fallback: false,
    desc: '启用后抽奖开放状态完全由下方「手动开放」决定，优先级高于一切自动规则；关闭则按每日零点自动判定（固定开放日 + 自由开放）'
  },
  {
    key: 'LOTTERY_MANUAL_OPEN',
    group: 'lottery',
    label: '手动开放',
    type: 'boolean',
    fallback: true,
    desc: '手动控制模式下的抽奖开放/关闭状态（仅在「手动控制开关」启用时生效）'
  }
];

const ITEM_MAP = new Map(ITEMS.map(item => [item.key, item]));

function getItem(key) {
  return ITEM_MAP.get(String(key || '')) || null;
}

function itemsOfGroup(group) {
  return ITEMS.filter(item => item.group === group);
}

module.exports = { GROUPS, ITEMS, ITEM_MAP, getItem, itemsOfGroup, keys: ITEMS.map(i => i.key) };
