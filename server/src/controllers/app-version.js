'use strict';

/**
 * src/controllers/app-version.js —— 版本更新检测与发布配置
 *
 * 公开接口（无鉴权）：
 *   GET /v1/app/version?platform=desktop|weapp|android|ios|h5|admin
 *   - 读取 config/app-versions.json；文件缺失/解析失败时返回内置默认值，绝不抛 500
 *   - platform 缺省按 desktop（兼容旧客户端）
 *   - platform 显式传入但不在白名单时返回 400 UNSUPPORTED_PLATFORM，避免回落 desktop 造成误解
 *   - 配置中缺少该 platform 条目时降级为默认版本（1.0.0）
 *   - important=true 表示重要功能更新：客户端即使用户关闭自动检测或跳过该版本，
 *     仍应主动提示一次（由客户端实现），force=true / 低于 minVersion 时强制升级
 *
 * 管理接口（仅 super_admin）：
 *   GET /v1/admin/app-versions   读取全部平台配置（补默认值，便于前端直接渲染表单）
 *   PUT /v1/admin/app-versions   保存指定平台配置（字段校验 → 原子写 → 备份 → 审计 → 广播）
 */
const fs = require('fs');
const path = require('path');
const { success, fail } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const realtime = require('../services/realtime');

const CONFIG_DIR = path.resolve(__dirname, '../../config');
const CONFIG_PATH = path.join(CONFIG_DIR, 'app-versions.json');

/** 兜底版本：配置不可用时生效 */
const DEFAULT_VERSION = {
  latestVersion: '1.0.0',
  minVersion: '1.0.0',
  force: false,
  important: false,
  releasedAt: '2026-01-01T00:00:00Z',
  changelog: [],
  downloadUrl: '',
  sha256: '',
  size: 0
};

/** 当前支持的平台；其余显式取值一律 400，避免回落 desktop 造成"已是最新"的误解 */
const SUPPORTED_PLATFORMS = ['desktop', 'weapp', 'android', 'ios', 'h5', 'admin'];
const PLATFORM_LABELS = {
  desktop: '桌面安装版',
  weapp: '微信小程序',
  android: 'Android',
  ios: 'iOS',
  h5: 'H5 / 网页',
  admin: '后台管理系统'
};

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const MAX_CHANGELOG_ITEMS = 20;
const MAX_CHANGELOG_LENGTH = 200;
const MAX_BACKUPS = 10;

function normalizePlatform(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return 'desktop';
  }
  return String(raw).trim().toLowerCase();
}

function loadVersions() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function pickVersion(all, platform) {
  const entry = all[platform];
  if (!entry || typeof entry !== 'object') {
    return { ...DEFAULT_VERSION, changelog: [] };
  }
  return {
    ...DEFAULT_VERSION,
    ...entry,
    force: entry.force === true,
    important: entry.important === true,
    changelog: Array.isArray(entry.changelog) ? entry.changelog.filter(line => typeof line === 'string') : []
  };
}

/** GET /v1/app/version */
async function getVersion(ctx) {
  const platform = normalizePlatform(ctx.query && ctx.query.platform);
  if (!SUPPORTED_PLATFORMS.includes(platform)) {
    return fail(
      ctx,
      'UNSUPPORTED_PLATFORM',
      '不支持的平台：' + platform + '；当前支持 ' + SUPPORTED_PLATFORMS.join('、'),
      { supported: SUPPORTED_PLATFORMS },
      400
    );
  }
  const data = {
    platform,
    currentServerTime: new Date().toISOString(),
    ...pickVersion(loadVersions(), platform)
  };
  success(ctx, data);
}

/* ---------------- 管理端：读取 / 保存发布配置 ---------------- */

/** GET /v1/admin/app-versions */
async function adminGet(ctx) {
  const versions = loadVersions();
  success(ctx, {
    supported: SUPPORTED_PLATFORMS,
    labels: PLATFORM_LABELS,
    platforms: SUPPORTED_PLATFORMS.map(platform => ({
      platform,
      label: PLATFORM_LABELS[platform] || platform,
      ...pickVersion(versions, platform)
    })),
    serverTime: new Date().toISOString()
  });
}

/** 标准 x.y.z 数值比较：a>b 返回 1，a<b 返回 -1，相等/非法返回 0 */
function compareVersion(a, b) {
  const left = String(a || '')
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)$/i);
  const right = String(b || '')
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)$/i);
  if (!left || !right) {
    return 0;
  }
  for (let i = 1; i <= 3; i += 1) {
    const l = Number(left[i]);
    const r = Number(right[i]);
    if (l > r) {
      return 1;
    }
    if (l < r) {
      return -1;
    }
  }
  return 0;
}

function normalizeChangelog(raw) {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (typeof raw === 'string') {
    raw = raw.split(/\r?\n/);
  }
  if (!Array.isArray(raw)) {
    throw new BusinessError('VALIDATION_ERROR', 'changelog 必须是字符串数组或按行分隔的文本');
  }
  const list = raw
    .map(line => (typeof line === 'string' ? line.trim() : ''))
    .filter(Boolean)
    .slice(0, MAX_CHANGELOG_ITEMS)
    .map(line => line.slice(0, MAX_CHANGELOG_LENGTH));
  return list;
}

/** 校验并规范化单个平台条目，避免把非法版本/超长内容写进配置文件 */
function normalizeEntry(raw, current, platform) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BusinessError('VALIDATION_ERROR', `平台 ${platform} 的配置必须是对象`);
  }
  const base = { ...DEFAULT_VERSION, ...(current || {}) };

  const latestVersion = String(raw.latestVersion === undefined ? base.latestVersion : raw.latestVersion).trim();
  if (!VERSION_RE.test(latestVersion)) {
    throw new BusinessError('VALIDATION_ERROR', `平台 ${platform} 的 latestVersion 必须为 x.y.z 格式`);
  }
  const minVersion = String(raw.minVersion === undefined ? base.minVersion : raw.minVersion).trim();
  if (!VERSION_RE.test(minVersion)) {
    throw new BusinessError('VALIDATION_ERROR', `平台 ${platform} 的 minVersion 必须为 x.y.z 格式`);
  }
  if (compareVersion(minVersion, latestVersion) > 0) {
    throw new BusinessError('VALIDATION_ERROR', `平台 ${platform} 的 minVersion 不能高于 latestVersion`);
  }

  const downloadUrl = String(raw.downloadUrl === undefined ? base.downloadUrl : raw.downloadUrl).trim();
  if (downloadUrl && !/^(https?:\/\/|\/)/i.test(downloadUrl)) {
    throw new BusinessError('VALIDATION_ERROR', `平台 ${platform} 的 downloadUrl 必须以 http(s):// 或 / 开头`);
  }
  if (downloadUrl.length > 500) {
    throw new BusinessError('VALIDATION_ERROR', `平台 ${platform} 的 downloadUrl 过长（上限 500 字符）`);
  }

  const sha256 = String(raw.sha256 === undefined ? base.sha256 : raw.sha256).trim();
  if (sha256 && !SHA256_RE.test(sha256)) {
    throw new BusinessError('VALIDATION_ERROR', `平台 ${platform} 的 sha256 必须为 64 位十六进制`);
  }

  const sizeRaw = raw.size === undefined ? base.size : raw.size;
  const size = Number(sizeRaw);
  if (!Number.isFinite(size) || size < 0 || size > 1024 * 1024 * 1024) {
    throw new BusinessError('VALIDATION_ERROR', `平台 ${platform} 的 size 必须是 0 ~ 1GB 的字节数`);
  }

  let releasedAt = raw.releasedAt === undefined ? base.releasedAt : String(raw.releasedAt).trim();
  const parsedAt = new Date(releasedAt);
  if (!releasedAt || Number.isNaN(parsedAt.getTime())) {
    releasedAt = new Date().toISOString();
  } else {
    releasedAt = parsedAt.toISOString();
  }
  // 版本号发生变化但未显式传入发布时间时，自动刷新为当前时间，便于两端判断"有新版本"
  if (raw.releasedAt === undefined && latestVersion !== base.latestVersion) {
    releasedAt = new Date().toISOString();
  }

  return {
    ...base,
    platform,
    latestVersion,
    minVersion,
    force: raw.force === undefined ? base.force === true : raw.force === true,
    important: raw.important === undefined ? base.important === true : raw.important === true,
    releasedAt,
    changelog: normalizeChangelog(raw.changelog === undefined ? base.changelog : raw.changelog),
    downloadUrl,
    sha256: sha256.toLowerCase(),
    size: Math.floor(size)
  };
}

/** 备份当前配置文件，并只保留最近 MAX_BACKUPS 份，避免长期累积 */
function backupCurrent(tag) {
  if (!fs.existsSync(CONFIG_PATH)) {
    return;
  }
  fs.copyFileSync(CONFIG_PATH, `${CONFIG_PATH}.bak-${tag}`);
  try {
    const backups = fs
      .readdirSync(CONFIG_DIR)
      .filter(name => name.startsWith('app-versions.json.bak-'))
      .sort();
    backups.slice(0, Math.max(0, backups.length - MAX_BACKUPS)).forEach(name => {
      try {
        fs.unlinkSync(path.join(CONFIG_DIR, name));
      } catch (_) {}
    });
  } catch (_) {
    // 清理失败不影响本次保存
  }
}

/** 原子写：先写临时文件再 rename，避免进程中断留下半截 JSON */
function writeVersions(next) {
  const json = `${JSON.stringify(next, null, 2)}\n`;
  const tmp = `${CONFIG_PATH}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, json, 'utf8');
  const tag = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14);
  backupCurrent(tag);
  fs.renameSync(tmp, CONFIG_PATH);
}

/** PUT /v1/admin/app-versions —— body: { versions: { weapp: {...}, desktop: {...} } } */
async function adminSave(ctx) {
  const body = ctx.request.body || {};
  const input = body.versions && typeof body.versions === 'object' ? body.versions : body;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BusinessError('VALIDATION_ERROR', '请求体必须是 { versions: { 平台: 配置 } } 结构');
  }
  const platforms = Object.keys(input);
  if (!platforms.length) {
    throw new BusinessError('VALIDATION_ERROR', '没有需要保存的平台配置');
  }
  const unsupported = platforms.filter(platform => !SUPPORTED_PLATFORMS.includes(platform));
  if (unsupported.length) {
    throw new BusinessError(
      'UNSUPPORTED_PLATFORM',
      '不支持的平台：' + unsupported.join('、') + '；当前支持 ' + SUPPORTED_PLATFORMS.join('、')
    );
  }

  const current = loadVersions();
  const next = { ...current };
  const changes = [];
  platforms.forEach(platform => {
    const before = current[platform] ? JSON.stringify(current[platform]) : '';
    const entry = normalizeEntry(input[platform], current[platform], platform);
    if (JSON.stringify(entry) !== before) {
      next[platform] = entry;
      changes.push({
        platform,
        before: current[platform] ? pickVersion(current, platform) : null,
        after: entry
      });
    }
  });

  if (!changes.length) {
    return success(ctx, { changed: [], platforms: await adminPlatformList() });
  }

  writeVersions(next);
  // 配置域版本号前进：后台/小程序轮询或 WS 收到后立即重新拉取版本配置
  try {
    realtime.bump('config', { action: 'app_version_update', platforms: changes.map(c => c.platform) });
  } catch (_) {}
  try {
    await audit({
      ctx,
      module: 'app_version',
      action: 'APP_VERSION_UPDATE',
      targetType: 'app_versions',
      targetId: changes.map(c => c.platform).join(','),
      detail: { count: changes.length, changes }
    });
  } catch (_) {
    // 审计失败不影响发布
  }

  success(ctx, {
    changed: changes.map(c => c.platform),
    platforms: await adminPlatformList(),
    updatedAt: new Date().toISOString()
  });
}

async function adminPlatformList() {
  const versions = loadVersions();
  return SUPPORTED_PLATFORMS.map(platform => ({
    platform,
    label: PLATFORM_LABELS[platform] || platform,
    ...pickVersion(versions, platform)
  }));
}

/* ---------------- 管理端：备份列表 / 一键回滚 ---------------- */

const BACKUP_PREFIX = 'app-versions.json.bak-';

/** 列出配置备份：按修改时间倒序，附带各平台 latestVersion 摘要 */
function listBackups() {
  let names = [];
  try {
    names = fs.readdirSync(CONFIG_DIR).filter(name => name.startsWith(BACKUP_PREFIX));
  } catch (_) {
    return [];
  }
  return names
    .map(name => {
      const full = path.join(CONFIG_DIR, name);
      let size = 0;
      let mtime = '';
      try {
        const st = fs.statSync(full);
        size = st.size;
        mtime = st.mtime.toISOString();
      } catch (_) {}
      let versions = null;
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          versions = {};
          SUPPORTED_PLATFORMS.forEach(p => {
            if (parsed[p] && typeof parsed[p] === 'object') {
              versions[p] = String(parsed[p].latestVersion || '');
            }
          });
        }
      } catch (_) {}
      return { name, tag: name.slice(BACKUP_PREFIX.length), size, mtime, versions };
    })
    .sort((a, b) => {
      const ta = a.mtime ? Date.parse(a.mtime) : 0;
      const tb = b.mtime ? Date.parse(b.mtime) : 0;
      return tb - ta;
    });
}

/** GET /v1/admin/app-versions/backups */
async function adminBackups(ctx) {
  success(ctx, { backups: listBackups(), max: MAX_BACKUPS });
}

/** POST /v1/admin/app-versions/rollback —— body: { backup: 'app-versions.json.bak-<tag>' } */
async function adminRollback(ctx) {
  const body = ctx.request.body || {};
  const name = String(body.backup || '').trim();
  if (!name) {
    throw new BusinessError('VALIDATION_ERROR', '缺少 backup 参数（备份文件名）');
  }
  // 仅允许本目录下的备份文件，防路径穿越
  if (path.basename(name) !== name || !name.startsWith(BACKUP_PREFIX)) {
    throw new BusinessError('VALIDATION_ERROR', '非法的备份文件名');
  }
  const full = path.join(CONFIG_DIR, name);
  if (!fs.existsSync(full)) {
    throw new BusinessError('NOT_FOUND', '备份不存在：' + name);
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (_) {
    throw new BusinessError('VALIDATION_ERROR', '备份文件不是合法 JSON，无法恢复');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BusinessError('VALIDATION_ERROR', '备份文件内容不是对象，无法恢复');
  }

  writeVersions(parsed); // 原子写，并自动备份回滚前状态
  try {
    realtime.bump('config', { action: 'app_version_rollback', backup: name });
  } catch (_) {}
  try {
    await audit({
      ctx,
      module: 'app_version',
      action: 'APP_VERSION_ROLLBACK',
      targetType: 'app_versions',
      targetId: name,
      detail: { backup: name, restoredPlatforms: Object.keys(parsed) }
    });
  } catch (_) {}

  success(ctx, { restored: name, platforms: await adminPlatformList() });
}

module.exports = { getVersion, adminGet, adminSave, adminBackups, adminRollback, compareVersion };
