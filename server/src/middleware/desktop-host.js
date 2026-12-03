'use strict';

/**
 * src/middleware/desktop-host.js —— 桌面安装版专用中间件（仅在 QAXQJT_DESKTOP=1 时挂载）
 *
 * 职责（顺序）：
 *   1) /desktop/license/*  授权状态查询与激活（无鉴权、无需登录）
 *   2) 授权拦截：未激活/被篡改 → 页面返回激活页、接口返回 403；已过期 → 只读
 *   3) 前端同源静态托管：QAXQJT_WEB_ROOT（多页 MPA，不做 SPA 回退）
 *
 * 云上部署不设置 QAXQJT_DESKTOP，本文件完全不参与，行为与改动前一致。
 */
const fs = require('fs');
const path = require('path');
// 桌面版布局：<APP_ROOT>/server/src/middleware → 上溯三级即应用根，授权模块在 <APP_ROOT>/license
const { LicenseStore, STATE } = require('../../../license/store');
const { formatForDisplay } = require('../../../license/machine-code');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

const READ_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const LICENSE_PREFIX = '/desktop/license/';
const CACHE_TTL_MS = 60 * 1000;

/* 品牌名运行时注入：以系统设置 troupeName 为准，替换页面里的默认品牌文案 */
const BRAND_SETTING_KEY = 'troupeName';
const BRAND_DEFAULT_FULL = '秦安县秦剧团文化演出有限公司';
const BRAND_DEFAULT_SHORT = '秦安县秦剧团';
const BRAND_CACHE_TTL_MS = 60 * 1000;
const BRAND_PAGE_PATH = path.join(__dirname, '..', '..', '..', 'host', 'brand.html');

/* 云端页面由 Nginx 直出、不带 CSP；本地由 Koa 托管时 helmet 会加上 script-src 'self'，
   导致既有页面的内联脚本与外部图片/CDN 被浏览器拒绝，行为与云端不一致。
   桌面版只服务本机可信静态文件，因此对 HTML 响应移除 CSP 以保持功能完全一致。 */
function relaxCsp(ctx) {
  ctx.remove('Content-Security-Policy');
}

function json(ctx, status, body) {
  ctx.status = status;
  ctx.type = 'application/json; charset=utf-8';
  ctx.body = body;
}

function createSnapshotAdapter() {
  const prisma = require('../utils/prisma');
  const KEY = 'license.snapshot';
  return {
    async read() {
      const row = await prisma.setting.findUnique({ where: { key: KEY } });
      return row ? row.value : null;
    },
    async write(value) {
      await prisma.setting.upsert({
        where: { key: KEY },
        create: {
          id: 'set_license_snapshot',
          key: KEY,
          value,
          group: 'license',
          description: '授权快照（自动生成）',
          isPublic: false,
          ts: BigInt(Date.now())
        },
        update: { value }
      });
    }
  };
}

function module_() {
  const state = {
    store: null,
    cached: null,
    cachedAt: 0,
    timer: null,
    brand: null,
    brandAt: 0
  };

  function ensureStore() {
    if (state.store) {
      return state.store;
    }
    const dataDir = process.env.QAXQJT_DATA_DIR;
    const installSalt = process.env.QAXQJT_INSTALL_SALT;
    if (!dataDir || !installSalt) {
      throw new Error('桌面模式缺少 QAXQJT_DATA_DIR / QAXQJT_INSTALL_SALT');
    }
    state.store = new LicenseStore({ dataDir, installSalt, snapshot: createSnapshotAdapter() });
    return state.store;
  }

  async function getStatus(force) {
    const now = Date.now();
    if (!force && state.cached && now - state.cachedAt < CACHE_TTL_MS) {
      return state.cached;
    }
    const result = await ensureStore().evaluate(now);
    const plain = {
      state: result.state,
      reason: result.reason || '',
      message: result.message || '',
      machineCode: result.machineCode,
      machineCodeDisplay: formatForDisplay(result.machineCode),
      customerId: result.record ? result.record.customerId : null,
      activatedAt: result.record ? result.record.activatedAt : '',
      expiryDate: result.payload ? require('../../../license/codec').formatDay(result.payload.expiryDay) : ''
    };
    state.cached = plain;
    state.cachedAt = now;
    return plain;
  }

  function invalidate() {
    state.cached = null;
    state.cachedAt = 0;
  }

  function activatePagePath() {
    return process.env.QAXQJT_ACTIVATE_PAGE || path.join(__dirname, '..', '..', '..', 'host', 'activate.html');
  }

  function serveActivatePage(ctx, status) {
    const file = activatePagePath();
    ctx.status = 200;
    ctx.type = 'text/html; charset=utf-8';
    ctx.set('Cache-Control', 'no-store');
    ctx.set('X-License-State', status.state);
    relaxCsp(ctx);
    ctx.body = fs.existsSync(file) ? fs.readFileSync(file) : '授权未激活，请运行安装目录下的激活程序。';
  }

  /* ---------- 品牌名（公司名称）运行时注入 ---------- */

  function deriveShortName(full) {
    const trimmed = String(full || '').trim();
    if (!trimmed) {
      return BRAND_DEFAULT_SHORT;
    }
    const short = trimmed.replace(/(文化演出)?(有限责任公司|有限公司)$/, '').trim();
    return short || trimmed;
  }

  async function getBrand() {
    const now = Date.now();
    if (state.brand && now - state.brandAt < BRAND_CACHE_TTL_MS) {
      return state.brand;
    }
    let full = BRAND_DEFAULT_FULL;
    try {
      const prisma = require('../utils/prisma');
      const row = await prisma.setting.findUnique({ where: { key: BRAND_SETTING_KEY } });
      const v = row && typeof row.value === 'string' ? row.value.trim() : '';
      if (v) {
        full = v;
      }
    } catch (_) {
      /* 读取失败时沿用默认品牌 */
    }
    state.brand = { full, short: deriveShortName(full) };
    state.brandAt = now;
    return state.brand;
  }

  function invalidateBrand() {
    state.brand = null;
    state.brandAt = 0;
  }

  function applyBrand(text, brand) {
    if (brand.full === BRAND_DEFAULT_FULL && brand.short === BRAND_DEFAULT_SHORT) {
      return text;
    }
    let out = text.split(BRAND_DEFAULT_FULL).join(brand.full);
    out = out.split(BRAND_DEFAULT_SHORT).join(brand.short);
    return out;
  }

  /**
   * 往 HTML 里注入桌面版标识与「公司名称设置」入口。
   * 只在桌面安装版生效，云上部署不会走到这里。
   */
  function injectDesktopUi(html, brand, isAdminPage) {
    const boot =
      `<script>window.__QAXQJT_DESKTOP__=true;window.__QAXQJT_BRAND__=${JSON.stringify(brand.full)};` +
      `window.__QAXQJT_BRAND_SHORT__=${JSON.stringify(brand.short)};</script>`;
    let out = html;
    if (out.includes('</head>')) {
      out = out.replace('</head>', `${boot}</head>`);
    } else {
      out = boot + out;
    }

    if (isAdminPage && out.includes('</body>') && !out.includes('qaxqjt-brand-entry')) {
      const entry =
        '<a id="qaxqjt-brand-entry" href="/desktop/brand" target="_blank" rel="noopener" ' +
        'style="position:fixed;right:18px;bottom:18px;z-index:2147483000;padding:8px 14px;border-radius:999px;' +
        'background:#1f6feb;color:#fff;font-size:13px;line-height:1;text-decoration:none;' +
        'box-shadow:0 6px 18px rgba(31,111,235,.35)">公司名称设置</a>';
      out = out.replace('</body>', `${entry}</body>`);
    }
    return out;
  }

  async function serveStatic(ctx, root) {
    if (!READ_METHODS.includes(ctx.method)) {
      return false;
    }
    let rel = decodeURIComponent(ctx.path);
    if (rel.includes('\0')) {
      json(ctx, 400, { ok: false, error: 'BAD_REQUEST', message: '非法路径' });
      return true;
    }
    if (rel === '/' || rel === '') {
      rel = '/index.html';
    } else if (rel === '/admin' || rel === '/admin/') {
      rel = '/admin/login.html';
    } else if (rel.endsWith('/')) {
      rel = `${rel}index.html`;
    }

    const candidates = [rel];
    if (!path.extname(rel)) {
      candidates.push(`${rel}.html`);
    }

    for (const candidate of candidates) {
      const abs = path.join(root, path.normalize(candidate).replace(/^(\.\.[/\\])+/, ''));
      const resolved = path.resolve(abs);
      if (!resolved.startsWith(path.resolve(root) + path.sep)) {
        continue;
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        continue;
      }

      const ext = path.extname(resolved).toLowerCase();
      ctx.status = 200;
      ctx.type = MIME[ext] || 'application/octet-stream';
      if (ext === '.html') {
        ctx.set('Cache-Control', 'no-cache');
      } else if (/\?v=/.test(ctx.querystring) && (ext === '.js' || ext === '.css')) {
        ctx.set('Cache-Control', 'public, max-age=604800');
      } else {
        ctx.set('Cache-Control', 'public, max-age=86400');
      }
      ctx.set('X-Content-Type-Options', 'nosniff');
      if (ext === '.html') {
        relaxCsp(ctx);
      }
      if (ext === '.html') {
        const brand = await getBrand();
        const isAdminPage = rel.startsWith('/admin/') && !rel.endsWith('/login.html');
        const raw = fs.readFileSync(resolved, 'utf8');
        ctx.body = injectDesktopUi(applyBrand(raw, brand), brand, isAdminPage);
      } else if (ext === '.js') {
        const brand = await getBrand();
        const raw = fs.readFileSync(resolved, 'utf8');
        ctx.body = applyBrand(raw, brand);
      } else {
        ctx.body = fs.createReadStream(resolved);
      }
      return true;
    }

    const notFound = path.join(root, '404.html');
    if (fs.existsSync(notFound) && path.extname(rel) === '.html') {
      ctx.status = 404;
      ctx.type = 'text/html; charset=utf-8';
      relaxCsp(ctx);
      ctx.body = fs.createReadStream(notFound);
      return true;
    }
    return false;
  }

  async function handleLicenseApi(ctx) {
    if (ctx.path === `${LICENSE_PREFIX}status` && ctx.method === 'GET') {
      const status = await getStatus(true);
      return json(ctx, 200, { ok: true, data: status });
    }
    if (ctx.path === `${LICENSE_PREFIX}activate` && ctx.method === 'POST') {
      const body = ctx.request.body || {};
      const code = String(body.code || '').trim();
      if (!code) {
        return json(ctx, 400, { ok: false, error: 'VALIDATION_ERROR', message: '请粘贴注册码' });
      }
      const result = await ensureStore().activate(code);
      invalidate();
      if (!result.ok) {
        return json(ctx, 400, { ok: false, error: result.reason, message: result.message });
      }
      const status = await getStatus(true);
      return json(ctx, 200, { ok: true, data: status });
    }
    return null;
  }

  return async function desktopHost(ctx, next) {
    if (ctx.path.startsWith(LICENSE_PREFIX)) {
      const handled = await handleLicenseApi(ctx);
      if (handled !== null) {
        return;
      }
      return json(ctx, 404, { ok: false, error: 'NOT_FOUND', message: '接口不存在' });
    }

    if (ctx.path === '/v1/healthz') {
      return next();
    }

    const status = await getStatus(false);
    const root = process.env.QAXQJT_WEB_ROOT;
    const isApi = ctx.path.startsWith('/v1/') || ctx.path.startsWith('/uploads/');

    if (status.state === STATE.NOT_ACTIVATED || status.state === STATE.TAMPERED) {
      if (isApi || !READ_METHODS.includes(ctx.method)) {
        return json(ctx, 403, {
          ok: false,
          error: 'LICENSE_REQUIRED',
          message: status.message || '系统未激活，请先输入注册码完成激活'
        });
      }
      return serveActivatePage(ctx, status);
    }

    if (status.state === STATE.EXPIRED && isApi && !READ_METHODS.includes(ctx.method)) {
      return json(ctx, 403, {
        ok: false,
        error: 'LICENSE_EXPIRED',
        message: status.message || '授权已过期，当前为只读模式'
      });
    }

    // 公司名称设置页（仅激活后可用）
    if (ctx.path === '/desktop/brand' && ctx.method === 'GET') {
      ctx.status = 200;
      ctx.type = 'text/html; charset=utf-8';
      ctx.set('Cache-Control', 'no-store');
      relaxCsp(ctx);
      const brand = await getBrand();
      ctx.body = fs.existsSync(BRAND_PAGE_PATH)
        ? applyBrand(fs.readFileSync(BRAND_PAGE_PATH, 'utf8'), brand)
        : '品牌设置页缺失，请重新安装。';
      return;
    }
    if (ctx.path === '/desktop/brand/refresh' && ctx.method === 'POST') {
      invalidateBrand();
      return json(ctx, 200, { ok: true });
    }

    if (!root) {
      return json(ctx, 500, { ok: false, error: 'CONFIG_ERROR', message: '缺少 QAXQJT_WEB_ROOT' });
    }
    if (isApi) {
      return next();
    }
    if (await serveStatic(ctx, root)) {
      return;
    }
    return next();
  };
}

module.exports = module_;
