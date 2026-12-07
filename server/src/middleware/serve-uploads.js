'use strict';

/**
 * src/middleware/serve-uploads.js —— 本地文件静态服务中间件
 * 挂载 /uploads/* → server/uploads/ 本地磁盘
 * 用于本地存储模式（无 COS/S3）
 *
 * 安全加固（2026-12-07）：
 *   - 用 path.relative 严格判定包含关系，替换原 startsWith（同级目录前缀可绕过，如 uploads_evil）
 *   - 反斜杠统一按分隔符处理，杜绝 Windows 上 ..\ 绕过（桌面安装版 QAXQJT_UPLOAD_ROOT）
 *   - decodeURIComponent 畸形转义捕获，避免抛 500
 *   - 拒绝 NUL 字节与绝对路径/盘符
 */
const path = require('path');
const fs = require('fs');

// 桌面安装版通过 QAXQJT_UPLOAD_ROOT 指向用户数据目录；云端保持原路径
const UPLOAD_ROOT = process.env.QAXQJT_UPLOAD_ROOT || path.join(__dirname, '..', '..', 'uploads');
const ALLOWED_EXT = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.pdf', '.doc', '.docx', '.xls', '.xlsx'];

// 扩展名 → MIME 映射（与 ALLOWED_EXT 对应，确保浏览器正确渲染）
const MIME_MAP = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

/**
 * 把 URL 相对片段安全解析为 root 内的绝对路径；不安全返回 null。
 * 独立导出便于单元测试覆盖各类穿越载荷。
 * @param {string} root 根目录（绝对路径或可 path.resolve 的路径）
 * @param {string} relInput URL path（未经 decodeURIComponent 的原始片段）
 * @returns {string|null}
 */
function resolveSafePath(root, relInput) {
  const rootAbs = path.resolve(root);
  let rel = String(relInput === undefined || relInput === null ? '' : relInput);

  // 1. URL 解码；畸形转义（如 %ZZ / 落单 %）直接拒绝，不让它抛异常冒泡成 500
  try {
    rel = decodeURIComponent(rel);
  } catch {
    return null;
  }

  // 2. NUL 字节截断攻击防护（fs 层对 \0 行为不一致）
  if (rel.includes('\0')) {
    return null;
  }

  // 3. 反斜杠一律按路径分隔符处理，避免 Windows 下 ..\ 绕过 POSIX 清洗
  rel = rel.replace(/\\/g, '/');

  // 4. 去掉前导分隔符（relInput 是 prefix 之后的片段，正常请求形如 /2026/12/x.jpg）
  //    注意：去掉后一切相对 root 解析，因此"/etc/passwd"实为 root 内的 etc/passwd，是合法的。
  rel = rel.replace(/^\/+/, '');

  // 5. 盘符（C:）等绝对路径一律拒绝
  if (/^[A-Za-z]:/.test(rel)) {
    return null;
  }

  // 6. 归一化后拼接，并用 path.relative 做严格包含判定
  const abs = path.resolve(rootAbs, rel);
  const relCheck = path.relative(rootAbs, abs);
  if (relCheck === '..' || relCheck.startsWith('..' + path.sep) || path.isAbsolute(relCheck)) {
    return null;
  }
  return abs;
}

module.exports = function serveUploads(opts) {
  opts = opts || {};
  const prefix = opts.prefix || '/uploads';

  return async (ctx, next) => {
    // 必须有分隔符边界：/uploads 与 /uploads/ 命中，/uploads-evil 不应命中
    if (ctx.path !== prefix && !ctx.path.startsWith(prefix + '/')) {
      return next();
    }

    const absPath = resolveSafePath(UPLOAD_ROOT, ctx.path.slice(prefix.length));
    if (!absPath) {
      ctx.status = 403;
      ctx.body = { ok: false, error: 'FORBIDDEN', message: '非法路径' };
      return;
    }
    if (!fs.existsSync(absPath)) {
      ctx.status = 404;
      ctx.body = { ok: false, error: 'NOT_FOUND', message: '文件不存在' };
      return;
    }
    const stat = fs.statSync(absPath);
    if (stat.isDirectory()) {
      ctx.status = 403;
      ctx.body = { ok: false, error: 'FORBIDDEN', message: '目录不可访问' };
      return;
    }
    const ext = path.extname(absPath).toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) {
      ctx.status = 403;
      ctx.body = { ok: false, error: 'FORBIDDEN', message: '不允许的文件类型' };
      return;
    }

    ctx.set('Content-Length', stat.size);
    ctx.set('Content-Type', MIME_MAP[ext] || 'application/octet-stream');
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.set('Cache-Control', 'public, max-age=86400');
    ctx.body = fs.createReadStream(absPath);
  };
};

// 导出内部函数与常量供测试
module.exports.resolveSafePath = resolveSafePath;
module.exports.UPLOAD_ROOT = UPLOAD_ROOT;
module.exports.ALLOWED_EXT = ALLOWED_EXT;
