'use strict';

/**
 * src/middleware/auth.js —— JWT 鉴权 + 角色/权限守卫
 * 可选跳过：publicUrls（登录/健康检查/预约提交）
 * ctx.state.user = { sub, username, role, realName }
 */
const koaJwt = require('koa-jwt');
const { env, CORS_ORIGINS_ARRAY } = require('../config');
const { BusinessError } = require('./error-handler');
const prisma = require('../utils/prisma');

const publicUrls = [
  /^\/v1\/healthz$/,
  /^\/v1\/auth\/(login|refresh)$/,
  // 版本检测与实时版本轮询：小程序/桌面端未登录时也要可用
  /^\/v1\/app\/version$/,
  /^\/v1\/realtime\/(version|snapshot)$/,
  /^\/v1\/public\//,
  // 各业务族的 /public 公开只读接口（剧目/排期/演员/内容/票务等）
  /^\/v1\/(plays|play-categories|performers|schedules|stats|cast-sheets|contents|site-assets|ticket)\/public(\/.*)?$/,
  // 预约对外自助段：仅 /appointments/public/*（按手机号查询/取消）
  /^\/v1\/appointments\/public(\/.*)?$/,
  // 外部系统入站：HMAC 签名鉴权，不走后台 JWT
  /^\/v1\/inbound\/events$/
];

// 预约提交仅 POST /v1/appointments 匿名；GET 列表、流转、回调等仍必须登录
const publicMethods = [{ re: /^\/v1\/appointments$/, methods: ['POST'] }];

const isPublic = (path, method) =>
  publicUrls.some(re => re.test(path)) ||
  publicMethods.some(r => r.re.test(path) && r.methods.includes((method || '').toUpperCase()));

// 鉴权中间件：publicUrl 跳过，其余必填
const jwtAuth = () =>
  koaJwt({
    secret: env.JWT_ACCESS_SECRET,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    key: 'jwtPayload',
    passthrough: true, // 失败不直接 401，交给下面的 guard 决定
    getToken: ctx => {
      const h = ctx.get('authorization') || '';
      if (h.startsWith('Bearer ')) {
        return h.slice(7);
      }
      const q = ctx.query.access_token;
      if (q) {
        return String(q);
      }
      // 兼容 cookie
      const c = ctx.cookies.get('x_a_t');
      return c || null;
    }
  });

// 真正的 guard：决定是否允许匿名
const requireAuth = opts => async (ctx, next) => {
  const payload = ctx.state.jwtPayload;
  if (!payload) {
    if (opts?.allowAnonymous || isPublic(ctx.path, ctx.method)) {
      ctx.state.user = null;
      return next();
    }
    throw new BusinessError('UNAUTHORIZED', '请先登录');
  }
  ctx.state.user = {
    sub: payload.sub,
    username: payload.username,
    role: payload.role,
    realName: payload.realName,
    roles: payload.roles || []
  };
  return next();
};

/**
 * 角色等级（仅保留作参考/导出兼容，鉴权不再使用数值继承）
 *
 * 安全说明：早期实现用 level 数值"高等级自动放行低等级接口"，但各业务族
 * （运营/导演/财务制单/复核/出纳/只读）并非同一条权限链——例如
 * finance_view(只读) 数值高于 finance_admin，会导致只读账号能删除财务凭证、
 * 复核人能当制单人，破坏 maker/checker 分离。故 requireRole 改为与路由
 * 显式名单精确匹配（super_admin 已在各路由名单中显式列出）。
 */
const ROLE_LEVEL = {
  super_admin: 999,
  ops: 800,
  director: 700,
  finance_checker: 600,
  finance_maker: 550,
  finance_admin: 500,
  finance_cashier: 520,
  finance_view: 510,
  staff: 100
};

const requireRole = roles => async (ctx, next) => {
  const user = ctx.state.user;
  if (!user) {
    throw new BusinessError('UNAUTHORIZED', '请先登录');
  }
  const allowed = Array.isArray(roles) ? roles : [roles];
  // 精确名单匹配，禁止跨业务族的等级继承
  if (!allowed.includes(user.role)) {
    throw new BusinessError('FORBIDDEN', `需要角色 ${allowed.join('/')}，当前 ${user.role}`);
  }
  return next();
};

/**
 * 客户态守卫（小程序/公众号/App）
 * 只接受 role=customer 的 token；注入 ctx.state.customer = { id, openid, unionid }。
 * 与后台 requireRole 的显式角色名单天然隔离，客户 token 无法访问后台接口。
 * 同时校验账号状态：被后台禁用的用户，即使持有未过期旧 token 也立即失效。
 */
const requireCustomer = async (ctx, next) => {
  const payload = ctx.state.jwtPayload;
  if (!payload || payload.role !== 'customer') {
    throw new BusinessError('UNAUTHORIZED', '请先登录');
  }
  const user = await prisma.ticketWxUserV1.findUnique({
    where: { id: payload.sub },
    select: { status: true }
  });
  if (!user) {
    throw new BusinessError('UNAUTHORIZED', '登录会话不存在，请重新登录');
  }
  if (user.status === 'disabled') {
    throw new BusinessError('WX_USER_DISABLED', '账号已被禁用，如有疑问请联系剧团客服');
  }
  ctx.state.customer = {
    id: payload.sub,
    openid: payload.openid || '',
    unionid: payload.unionid || ''
  };
  return next();
};

/**
 * CORS 动态白名单（与 .env CORS_ORIGINS 保持单一来源）
 * 安全规则：
 *  - 仅当 Origin 命中显式白名单时才回显该 Origin（配合 credentials=true）
 *  - 支持子域后缀通配：`*.example.com` 匹配 example.com 及其任意子域（如 a.b.example.com）
 *  - 白名单为空：开发环境放行便于本地联调；生产环境一律拒绝，防止漏配变成"全放行"
 *  - 生产环境 credentials=true 时不接受 '*' 通配（带凭证的通配响应会被浏览器拦截且等价于全放行）
 */
const matchWildcardOrigin = origin => {
  let hostname = '';
  try {
    hostname = new URL(origin).hostname.toLowerCase();
  } catch {
    return false; // 非法 Origin 不参与通配
  }
  if (!hostname) {
    return false;
  }
  return CORS_ORIGINS_ARRAY.some(pattern => {
    const p = String(pattern).trim().toLowerCase();
    if (!p.startsWith('*.')) {
      return false;
    }
    const suffix = p.slice(2);
    if (!suffix) {
      return false;
    }
    // 必须落在域名标签边界上，避免 evilvolceapi.com 命中 *.volceapi.com
    return hostname === suffix || hostname.endsWith('.' + suffix);
  });
};

const corsOrigin = ctx => {
  const origin = ctx.get('origin');
  if (!origin) {
    return '*';
  } // 无 Origin（同源/非浏览器）不构成跨域
  // 明白账单文件离线版从 file:// 打开时 Origin 为 null；只对软件端公开接口放行，
  // 后台管理接口仍走原有白名单，避免扩大跨域面。
  if (origin === 'null' && ctx.path.startsWith('/v1/public/mbz/')) {
    return 'null';
  }
  const allowCreds = env.CORS_CREDENTIALS !== false;
  if (CORS_ORIGINS_ARRAY.length === 0) {
    return env.NODE_ENV === 'production' ? '' : origin;
  }
  if (CORS_ORIGINS_ARRAY.includes(origin)) {
    return origin;
  }
  if (matchWildcardOrigin(origin)) {
    return origin;
  }
  if (CORS_ORIGINS_ARRAY.includes('*') && !(env.NODE_ENV === 'production' && allowCreds)) {
    return origin;
  }
  return ''; // 不匹配则拒绝
};

module.exports = { jwtAuth, requireAuth, requireRole, requireCustomer, ROLE_LEVEL, corsOrigin, isPublic };
