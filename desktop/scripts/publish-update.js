'use strict';

/**
 * desktop/scripts/publish-update.js —— 发布桌面版更新
 *
 * 用法：
 *   node desktop/scripts/publish-update.js --version 1.1.2 --notes "条目1" --notes "条目2"
 *   node desktop/scripts/publish-update.js --version 1.1.2 --notes-file changelog.txt
 *
 * 行为：
 *   1) 校验 desktop/dist/qaxqjt-setup-<version>.exe 存在
 *   2) 计算 SHA256 与字节大小
 *   3) 复制到 server/downloads/ 与 _deploy/downloads/
 *   4) 更新 server/config/app-versions.json 的 desktop 条目（先备份）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'desktop', 'dist');
const SERVER_DOWNLOADS = path.join(ROOT, 'server', 'downloads');
const DEPLOY_DOWNLOADS = path.join(ROOT, '_deploy', 'downloads');
const CONFIG_PATH = path.join(ROOT, 'server', 'config', 'app-versions.json');
const SCHEMA_MANIFEST = path.join(ROOT, 'desktop', 'resources', 'schema', 'manifest.json');

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : '';
}
function args(name) {
  const out = [];
  process.argv.forEach((v, i) => {
    if (v === '--' + name && process.argv[i + 1]) out.push(process.argv[i + 1]);
  });
  return out;
}
function fail(msg) {
  console.error('[publish-update] ' + msg);
  process.exit(1);
}
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', c => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}
function copyTo(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, path.basename(file));
  fs.copyFileSync(file, target);
  return target;
}

async function main() {
  const version = arg('version') || process.env.QAXQJT_VERSION || '';
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail('请通过 --version 指定 x.y.z 版本号');
  const exe = path.join(DIST, `qaxqjt-setup-${version}.exe`);
  if (!fs.existsSync(exe)) fail('安装包不存在：' + exe);

  // 结构版本随安装包透传，便于版本接口判断“升级后是否需要首次数据迁移”
  let schemaVersion = 0;
  try {
    schemaVersion = Number(JSON.parse(fs.readFileSync(SCHEMA_MANIFEST, 'utf8')).schemaVersion) || 0;
  } catch (_) {
    schemaVersion = 0;
  }
  if (!schemaVersion) {
    fail('缺少有效的 desktop/resources/schema/manifest.json，请先执行 node desktop/scripts/build-installer.js');
  }

  let notes = args('notes');
  const notesFile = arg('notes-file');
  if (!notes.length && notesFile && fs.existsSync(notesFile)) {
    notes = fs
      .readFileSync(notesFile, 'utf8')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);
  }
  if (!notes.length) fail('请通过 --notes 或 --notes-file 提供更新说明');

  const size = fs.statSync(exe).size;
  const sha256 = await sha256File(exe);
  const downloadUrl = `https://api.qaxqjt.cn/downloads/${path.basename(exe)}`;

  copyTo(exe, SERVER_DOWNLOADS);
  copyTo(exe, DEPLOY_DOWNLOADS);

  // runtime 清单与运行时包：桌面端 driver/ensureRuntime() 会请求
  //   /downloads/qaxqjt-desktop-manifest-<version>.json 做关键文件哈希校验，
  //   并在文件缺失/哈希异常时下载 /downloads/qaxqjt-desktop-runtime-<version>.zip 自愈。
  // 两者都随发布一起进 downloads，否则客户端只能降级为「官网不可达，跳过校验」。
  const runtimeZip = path.join(DIST, `qaxqjt-desktop-runtime-${version}.zip`);
  const runtimeManifest = path.join(DIST, `qaxqjt-desktop-manifest-${version}.json`);
  const runtimePublished = fs.existsSync(runtimeZip) && fs.existsSync(runtimeManifest);
  if (runtimePublished) {
    copyTo(runtimeZip, SERVER_DOWNLOADS);
    copyTo(runtimeZip, DEPLOY_DOWNLOADS);
    copyTo(runtimeManifest, SERVER_DOWNLOADS);
    copyTo(runtimeManifest, DEPLOY_DOWNLOADS);
  } else {
    console.warn(
      '[publish-update] 警告：未找到 runtime 清单或运行时包，桌面端自愈校验将跳过。请先执行：\n' +
        `  QAXQJT_VERSION=${version} node desktop/scripts/make-runtime-zip.js`
    );
  }

  const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const backup = CONFIG_PATH + '.bak-' + new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  if (!fs.existsSync(backup)) fs.copyFileSync(CONFIG_PATH, backup);
  const prev = config.desktop || {};
  config.desktop = {
    ...prev,
    latestVersion: version,
    schemaVersion,
    minVersion: prev.minVersion || '1.0.0',
    force: false,
    important: true,
    releasedAt: new Date().toISOString(),
    changelog: notes,
    downloadUrl,
    sha256,
    size
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n', 'utf8');

  console.log(
    JSON.stringify(
      {
        ok: true,
        version,
        schemaVersion,
        size,
        sha256,
        downloadUrl,
        exe,
        runtimePublished,
        configBackup: backup
      },
      null,
      2
    )
  );
}

main().catch(e => fail(e.message));
