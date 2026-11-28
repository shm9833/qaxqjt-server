'use strict';

/**
 * src/controllers/app-version.js —— 版本更新检测（公开，无鉴权）
 *
 * GET /v1/app/version?platform=desktop|weapp|android|ios|h5
 * - 读取 config/app-versions.json；文件缺失/解析失败时返回内置默认值，绝不抛 500
 * - platform 缺省按 desktop（兼容旧客户端）
 * - platform 显式传入但不在白名单时返回 400 UNSUPPORTED_PLATFORM，避免回落 desktop 造成误解
 * - 配置中缺少该 platform 条目时降级为默认版本（1.0.0）
 */
const fs = require('fs');
const path = require('path');
const { success, fail } = require('../utils/response');

const CONFIG_PATH = path.resolve(__dirname, '../../config/app-versions.json');

/** 兜底版本：配置不可用时生效 */
const DEFAULT_VERSION = {
  latestVersion: '1.0.0',
  minVersion: '1.0.0',
  force: false,
  releasedAt: '2026-01-01T00:00:00Z',
  changelog: [],
  downloadUrl: '',
  sha256: '',
  size: 0
};

/** 当前支持的平台；其余显式取值一律 400，避免回落 desktop 造成"已是最新"的误解 */
const SUPPORTED_PLATFORMS = ['desktop', 'weapp', 'android', 'ios', 'h5'];

function normalizePlatform(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return 'desktop';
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
  if (!entry || typeof entry !== 'object') return { ...DEFAULT_VERSION, changelog: [] };
  return {
    ...DEFAULT_VERSION,
    ...entry,
    changelog: Array.isArray(entry.changelog) ? entry.changelog : []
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

module.exports = { getVersion };
