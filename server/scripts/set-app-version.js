'use strict';

/**
 * server/scripts/set-app-version.js —— 更新某个平台的最新版本配置
 *
 * 用途：小程序/桌面端全量发布后，把 config/app-versions.json 的对应平台条目
 *       同步为已上线的版本与更新说明，使 GET /v1/app/version 返回正确内容。
 *
 * 注意：loadVersions() 每次请求直接读文件（无缓存），改完即生效，无需重启。
 *       请在「已全量发布」之后再执行，提前更新会让用户被提示升级到尚未上架的版本。
 *
 * 用法：
 *   node server/scripts/set-app-version.js --platform weapp --version 1.1.7 \
 *        --changelog-file changelog.txt [--released-at 2026-12-08T01:30:00Z] [--dry-run]
 *   node server/scripts/set-app-version.js --platform weapp --version 1.1.7 \
 *        --changelog "条目1" --changelog "条目2"
 */
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.resolve(__dirname, '..', 'config', 'app-versions.json');
const SUPPORTED_PLATFORMS = ['desktop', 'weapp', 'android', 'ios', 'h5', 'admin'];
const MAX_CHANGELOG_ITEMS = 20;
const MAX_CHANGELOG_LENGTH = 200;
const MAX_BACKUPS = 10;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : '';
}
function args(name) {
  const out = [];
  process.argv.forEach((v, i) => {
    if (v === '--' + name && process.argv[i + 1]) {
      out.push(process.argv[i + 1]);
    }
  });
  return out;
}
function hasFlag(name) {
  return process.argv.includes('--' + name);
}
function fail(msg) {
  console.error('[set-app-version] ' + msg);
  process.exit(1);
}

function readConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail('配置根节点必须是对象：' + CONFIG_PATH);
    }
    return parsed;
  } catch (e) {
    fail('读取配置失败：' + e.message);
  }
}

/** 原子写：先写临时文件再 rename，避免写入中断留下半截 JSON */
function writeAtomic(file, content) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function pruneBackups(dir) {
  const list = fs
    .readdirSync(dir)
    .filter(name => name.startsWith('app-versions.json.bak-'))
    .sort()
    .reverse();
  for (const extra of list.slice(MAX_BACKUPS)) {
    try {
      fs.unlinkSync(path.join(dir, extra));
    } catch (_) {
      /* 备份清理失败不影响主流程 */
    }
  }
}

function main() {
  const platform = String(arg('platform') || '')
    .trim()
    .toLowerCase();
  const version = String(arg('version') || '').trim();
  if (!SUPPORTED_PLATFORMS.includes(platform)) {
    fail('--platform 必须是 ' + SUPPORTED_PLATFORMS.join('|'));
  }
  if (!VERSION_RE.test(version)) {
    fail('--version 必须是 x.y.z');
  }

  let changelog = args('changelog');
  const changelogFile = arg('changelog-file');
  if (changelogFile) {
    if (!fs.existsSync(changelogFile)) {
      fail('更新说明文件不存在：' + changelogFile);
    }
    changelog = fs
      .readFileSync(changelogFile, 'utf8')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  }
  changelog = changelog.map(line => line.replace(/^\d+[.、)]\s*/, '').trim()).filter(Boolean);
  if (!changelog.length) {
    fail('请通过 --changelog 或 --changelog-file 提供更新说明');
  }
  if (changelog.length > MAX_CHANGELOG_ITEMS) {
    fail('更新说明最多 ' + MAX_CHANGELOG_ITEMS + ' 条');
  }
  const tooLong = changelog.find(line => line.length > MAX_CHANGELOG_LENGTH);
  if (tooLong) {
    fail('单条更新说明不得超过 ' + MAX_CHANGELOG_LENGTH + ' 字：' + tooLong);
  }

  const config = readConfig();
  const before = config[platform] || {};
  const releasedAt = arg('released-at') || new Date().toISOString();

  // 保留运营侧其它字段（minVersion / force / important / downloadUrl 等），仅覆盖版本与说明
  config[platform] = {
    ...before,
    latestVersion: version,
    releasedAt,
    changelog
  };

  const summary = {
    platform,
    before: {
      latestVersion: before.latestVersion || null,
      releasedAt: before.releasedAt || null,
      changelogCount: Array.isArray(before.changelog) ? before.changelog.length : 0
    },
    after: { latestVersion: version, releasedAt, changelog }
  };

  if (hasFlag('dry-run')) {
    console.log('[set-app-version] DRY-RUN，未写入文件');
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const dir = path.dirname(CONFIG_PATH);
  const backup = path.join(
    dir,
    'app-versions.json.bak-' +
      new Date()
        .toISOString()
        .replace(/[-:TZ.]/g, '')
        .slice(0, 14)
  );
  if (!fs.existsSync(backup)) {
    fs.copyFileSync(CONFIG_PATH, backup);
  }
  writeAtomic(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
  pruneBackups(dir);

  console.log(JSON.stringify({ ok: true, ...summary, backup: path.basename(backup), file: CONFIG_PATH }, null, 2));
}

main();
