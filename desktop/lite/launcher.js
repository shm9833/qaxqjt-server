'use strict';

/**
 * desktop/lite/launcher.js —— 桌面版启动器
 *
 * 流程：装配环境 → 端口探测 → 防火墙例外 → (可选) 运行时自动修复 → 单实例检查 → 启动服务 → 健康检查 → 打开默认浏览器
 * 不 fork、不引入 PM2；直接 require 现有 server/src/server.js，业务逻辑完全复用。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const boot = require('./bootstrap');

// 尝试运行时自动修复（driver 可能不存在，静默降级）
let driver;
try { driver = require('../driver/runtime'); } catch (_) { driver = null; }

// 联网更新检查（旧安装包可能没有该模块，静默降级）
let updater;
try { updater = require('../driver/updater'); } catch (_) { updater = null; }

// 数据库结构迁移器（旧安装包可能没有该模块，静默降级）
let migrator;
try { migrator = require('./migrator'); } catch (_) { migrator = null; }

const args = process.argv.slice(2);
let ctx;
try {
  ctx = boot.prepare(args);
} catch (e) {
  console.error(`[launcher] 初始化失败：${e.message}`);
  process.exit(1);
}

// 0) 运行时自动修复（缺失 node.exe / server 文件时从官网下载覆盖）
if (driver) {
  driver.ensureRuntime({ dataDir: ctx.dataDir }).then(r => {
    if (r && r.ok && r.repaired) console.log('[launcher] 运行时自动修复完成');
  }).catch(() => { /* ignore, non-fatal */ });
}

// 控制台隐藏运行，日志统一落盘到 <data>/logs/app.log
const logFile = path.join(ctx.dirs.logs, 'app.log');
function rotateIfNeeded() {
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 5 * 1024 * 1024) {
      fs.renameSync(logFile, path.join(ctx.dirs.logs, `app-${Date.now()}.log`));
    }
  } catch (_) {
    /* 忽略 */
  }
}
rotateIfNeeded();
const logStream = fs.createWriteStream(logFile, { flags: 'a' });
function tee(chunk) {
  try {
    logStream.write(chunk);
  } catch (_) {
    /* 忽略 */
  }
}
process.stdout.write = (chunk, enc, cb) => {
  tee(chunk);
  if (typeof cb === 'function') cb();
  return true;
};
process.stderr.write = (chunk, enc, cb) => {
  tee(chunk);
  if (typeof cb === 'function') cb();
  return true;
};

function openBrowser(url) {
  try {
    execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true, detached: true }, () => {});
  } catch (_) {
    /* 忽略 */
  }
}

function showError(message) {
  const safe = String(message).replace(/'/g, "''");
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${safe}','秦剧团云端预约系统 · 启动失败','OK','Error') | Out-Null`],
    { windowsHide: true },
    () => {}
  );
}

async function waitHealthy(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const probe = await boot.probeHealth(port);
    if (probe.reachable) return true;
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}

async function main() {
  const probe = await boot.probeHealth(ctx.port);
  if (probe.reachable) {
    console.log(`[launcher] 服务已在运行（${ctx.url}），直接打开浏览器`);
    openBrowser(ctx.url);
    process.exit(0);
  }

  // 1) 端口冲突探测
  const portProbe = boot.probePort(ctx.port);
  if (portProbe.conflict) {
    showError(
      `端口 ${ctx.port} 被其他进程占用（PID=${portProbe.pid}）。\n\n` +
      `请在任务管理器中结束占用该端口的程序，或修改配置文件中的端口后重试。\n` +
      `配置文件位置：${path.join(ctx.dataDir, 'config.json')}`
    );
    process.exit(1);
  }

  // 2) 防火墙例外（非致命）
  boot.ensureFirewall(ctx.port);

  const lock = boot.acquireLock(ctx.lockFile);
  if (!lock.acquired) {
    console.log(`[launcher] 已有实例持有锁（pid=${lock.pid}），打开浏览器后退出`);
    openBrowser(ctx.url);
    process.exit(0);
  }

  process.chdir(ctx.appRoot);
  process.env.QAXQJT_LAUNCHER_PID = String(process.pid);
  console.log(`[launcher] ${new Date().toISOString()} 启动，dataDir=${ctx.dataDir} port=${ctx.port}`);

  // 3) 数据库结构升级：必须在 require(server) 之前完成；失败则阻止启动（绝不带病运行）
  if (migrator) {
    let migration;
    try {
      migration = migrator.ensureSchema({
        dbFile: ctx.dbFile,
        dataDir: ctx.dataDir,
        backupDir: ctx.dirs.backup,
        logsDir: ctx.dirs.logs,
        schemaDir: path.join(ctx.appRoot, 'resources', 'schema'),
        logger: (level, message, meta) => {
          console.log(`[migrator:${level}] ${message}${meta ? ` ${JSON.stringify(meta)}` : ''}`);
        }
      });
    } catch (err) {
      if (err.code === 'E_MANIFEST_MISSING') {
        // 安装包缺少结构清单时降级为旧行为，避免因打包遗漏导致无法启动
        console.warn('[launcher] 缺少 resources/schema/manifest.json，跳过数据库结构升级');
        migration = null;
      } else {
        console.error(`[launcher] 数据升级失败：${err.code || 'E_UNKNOWN'} ${err.message}`);
        showError(
          `本地数据升级失败（${err.code || 'E_UNKNOWN'}）。\n\n` +
          `已尝试恢复到升级前状态；如仍无法启动，请联系技术支持。\n` +
          (err.restored && err.restored.failedFile ? `失败现场：${err.restored.failedFile}\n` : '') +
          `日志：${logFile}`
        );
        boot.releaseLock(ctx.lockFile);
        process.exit(1);
      }
    }
    if (migration) {
      if (migration.created.tables || migration.created.columns || migration.created.indexes || migration.ran.length) {
        console.log(
          `[launcher] 数据库结构已升级：schema ${migration.fromSchemaVersion} → ${migration.toSchemaVersion}，` +
          `表 +${migration.created.tables}、列 +${migration.created.columns}、索引 +${migration.created.indexes}、` +
          `数据迁移 ${migration.ran.length}，耗时 ${migration.durationMs}ms`
        );
      } else {
        console.log(`[launcher] 数据库结构已是最新（schema ${migration.toSchemaVersion}）`);
      }
    }
  } else {
    console.warn('[launcher] 未找到数据库迁移器 lite/migrator.js，跳过结构检查');
  }

  // 运行时版本必须与安装包一致，避免后台“系统版本”仍显示内置旧值
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ctx.appRoot, 'version.json'), 'utf8'));
    const pkgVersion = String((pkg && pkg.version) || '').trim();
    if (/^\d+\.\d+\.\d+$/.test(pkgVersion)) process.env.APP_VERSION = `V${pkgVersion}`;
  } catch (_) {
    /* version.json 缺失时沿用服务端默认值 */
  }

  require(path.join(ctx.appRoot, 'server', 'src', 'server.js'));

  const ok = await waitHealthy(ctx.port, 60000);
  if (!ok) {
    console.error('[launcher] 健康检查超时，请查看 logs/app.log');
    showError(`服务启动超时。\n请查看日志：${logFile}`);
    boot.releaseLock(ctx.lockFile);
    process.exit(1);
  }
  console.log(`[launcher] 服务就绪，打开 ${ctx.url}`);
  openBrowser(ctx.url);

  // 后台检查更新：不阻塞页面打开，失败静默
  if (updater) {
    setTimeout(() => {
      updater.runUpdateCheck({ dataDir: ctx.dataDir }).catch(() => {});
    }, 1500);
  }
}

const cleanup = () => boot.releaseLock(ctx.lockFile);
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
process.on('uncaughtException', err => {
  console.error(`[launcher] uncaughtException: ${err && err.stack ? err.stack : err}`);
});

main().catch(err => {
  console.error(`[launcher] 启动失败：${err && err.stack ? err.stack : err}`);
  showError(`启动失败：${err.message}\n日志：${logFile}`);
  process.exit(1);
});
