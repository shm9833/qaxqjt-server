'use strict';

/**
 * desktop/lite/migrate-cli.js —— 迁移器命令行入口（运维/测试用）
 *
 * 用法：
 *   node desktop/lite/migrate-cli.js --data-dir <目录> [--dry-run] [--json]
 *   node desktop/lite/migrate-cli.js --db <qaxqjt.db> [--dry-run]
 *
 * 说明：与桌面启动走同一套 ensureSchema，不额外引入逻辑。
 */
const os = require('os');
const path = require('path');
const { ensureSchema } = require('./migrator');

function defaultDataDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'QAXQJT');
}

function parseArgs(argv) {
  const out = { dryRun: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--data-dir') out.dataDir = argv[(i += 1)];
    else if (a === '--db') out.dbFile = argv[(i += 1)];
    else if (a === '--schema') out.schemaDir = argv[(i += 1)];
    else if (a === '--template') out.templateFile = argv[(i += 1)];
    else if (a === '--backup') out.backupDir = argv[(i += 1)];
    else if (a === '--logs') out.logsDir = argv[(i += 1)];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function printHelp() {
  console.log(
    [
      '用法：node desktop/lite/migrate-cli.js [选项]',
      '',
      '  --data-dir <dir>    用户数据目录（默认 %LOCALAPPDATA%\\QAXQJT）',
      '  --db <file>         直接指定数据库文件（优先于 --data-dir）',
      '  --schema <dir>      结构清单目录（默认 resources/schema）',
      '  --template <file>   模板库（默认 resources/sqlite-template.db）',
      '  --backup <dir>      备份目录（默认 <data>/backup）',
      '  --logs <dir>        日志目录（默认 <data>/logs）',
      '  --dry-run           只输出差异，不修改数据库',
      '  --json              以 JSON 输出结果',
      '  --help              显示帮助'
    ].join('\n')
  );
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return 0;
  }
  const dataDir = path.resolve(args.dataDir || defaultDataDir());
  const dbFile = path.resolve(args.dbFile || path.join(dataDir, 'db', 'qaxqjt.db'));
  const result = ensureSchema({
    dbFile,
    dataDir,
    schemaDir: args.schemaDir,
    templateFile: args.templateFile,
    backupDir: args.backupDir,
    logsDir: args.logsDir,
    dryRun: args.dryRun,
    logger: (level, message) => {
      if (!args.json) console.log(`[migrator:${level}] ${message}`);
    }
  });

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.dryRun) {
    console.log(
      `[dry-run] schema ${result.fromSchemaVersion} → ${result.toSchemaVersion}，` +
        `缺表 ${result.created.tables}、缺列 ${result.created.columns}、缺索引 ${result.created.indexes}` +
        `，待执行数据迁移 ${Array.isArray(result.pending) ? result.pending.length : 0}`
    );
  } else {
    console.log(
      `[migrator] 完成：schema ${result.fromSchemaVersion} → ${result.toSchemaVersion}，` +
        `新建表 ${result.created.tables}、列 ${result.created.columns}、索引 ${result.created.indexes}` +
        `，数据迁移 ${result.ran.length}，耗时 ${result.durationMs}ms`
    );
    if (result.backupFile) console.log(`[migrator] 备份：${result.backupFile}`);
    console.log(`[migrator] 日志：${result.logFile}`);
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(`[migrator] 失败（${err.code || 'E_UNKNOWN'}）：${err.message}`);
    if (err.restored && err.restored.failedFile) {
      console.error(`[migrator] 已恢复到迁移前状态，失败现场：${err.restored.failedFile}`);
    }
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, main, defaultDataDir };
