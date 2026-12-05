'use strict';

/**
 * src/middleware/serve-downloads.js —— 桌面版安装包下载
 * 挂载 /downloads/* → server/downloads/
 * 仅允许 qaxqjt- 前缀的安全文件名，公开只读，长缓存。
 */
const path = require('path');
const fs = require('fs');

const DOWNLOAD_ROOT = process.env.QAXQJT_DOWNLOAD_ROOT || path.join(__dirname, '..', '..', 'downloads');
const NAME_RE = /^qaxqjt-[A-Za-z0-9._-]+$/;

module.exports = function serveDownloads(opts) {
  opts = opts || {};
  const prefix = opts.prefix || '/downloads';

  return async (ctx, next) => {
    if (!ctx.path.startsWith(prefix + '/')) {
      return next();
    }

    const name = decodeURIComponent(ctx.path.slice(prefix.length + 1));
    if (!NAME_RE.test(name)) {
      ctx.status = 404;
      ctx.body = { ok: false, error: 'NOT_FOUND', message: '文件不存在' };
      return;
    }

    const absPath = path.join(DOWNLOAD_ROOT, name);
    if (!absPath.startsWith(path.resolve(DOWNLOAD_ROOT)) || !fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      ctx.status = 404;
      ctx.body = { ok: false, error: 'NOT_FOUND', message: '文件不存在' };
      return;
    }

    const stat = fs.statSync(absPath);
    ctx.set('Content-Type', 'application/octet-stream');
    ctx.set('Content-Length', String(stat.size));
    ctx.set('Content-Disposition', `attachment; filename="${name}"`);
    ctx.set('Cache-Control', 'public, max-age=31536000, immutable');
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.body = fs.createReadStream(absPath);
  };
};
