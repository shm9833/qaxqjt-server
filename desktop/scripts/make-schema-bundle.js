'use strict';

/**
 * desktop/scripts/make-schema-bundle.js —— 构建期生成数据库结构清单（P0）
 *
 * 真源：desktop/resources/sqlite-template.db（由 make-template-db.js 用当前 schema.prisma 生成）
 * 产物：desktop/resources/schema/
 *         schema-version.json        人工维护的结构版本（结构变化时 +1）
 *         manifest.json              表/列/索引的原始 DDL 与定义
 *         data-migrations/index.json 数据回填脚本清单（含 sha256）
 *
 * 断言：
 *   - manifest 表数 === schema.prisma model 数
 *   - schema.prisma 中每个 @@map 表名都存在于模板库，且模板库没有多余业务表
 *   - 结构指纹变化时 schemaVersion 必须递增，防止“改了 schema 忘 bump”
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { readDbSchema } = require('../lite/schema-diff');

const APP_ROOT = path.resolve(__dirname, '..');
const DEFAULTS = {
  templateFile: path.join(APP_ROOT, 'resources', 'sqlite-template.db'),
  schemaFile: path.resolve(APP_ROOT, '..', 'server', 'prisma', 'schema.prisma'),
  outDir: path.join(APP_ROOT, 'resources', 'schema'),
  dataMigrationsDir: '',
  schemaVersion: 0
};
const DEFAULT_SCHEMA_VERSION = 8;

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(file) {
  return sha256Buffer(fs.readFileSync(file));
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** 解析 schema.prisma 的 model → 实际表名（@@map 优先，缺省用 model 名） */
function loadPrismaModels(schemaFile) {
  const text = fs.readFileSync(schemaFile, 'utf8');
  const models = [];
  const re = /(^|\n)\s*model\s+(\w+)\s*\{([\s\S]*?)\n\}/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[2];
    const body = m[3];
    const mapped = body.match(/@@map\("([^"]+)"\)/);
    models.push({ model: name, table: mapped ? mapped[1] : name });
  }
  return models;
}

/** 结构指纹：只取结构字段，忽略 generatedAt / appVersion 等易变信息 */
function structureHash(tables) {
  const canonical = Object.keys(tables)
    .sort()
    .map(name => [
      name,
      tables[name].columns.map(c => [c.name, String(c.type || ''), Number(c.notnull || 0), c.dflt == null ? null : String(c.dflt), Number(c.pk || 0)]),
      tables[name].indexes.map(i => [i.name, Number(i.unique || 0)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    ]);
  return sha256Buffer(Buffer.from(JSON.stringify(canonical), 'utf8'));
}

function readSchemaVersion(outDir) {
  const file = path.join(outDir, 'schema-version.json');
  const json = readJson(file);
  if (json && Number.isInteger(Number(json.schemaVersion)) && Number(json.schemaVersion) > 0) {
    return Number(json.schemaVersion);
  }
  return DEFAULT_SCHEMA_VERSION;
}

/** 数据回填脚本清单；文件按名称排序，id 取文件名去扩展名 */
function buildDataMigrationIndex(dir, schemaVersion) {
  fs.mkdirSync(dir, { recursive: true });
  const entries = fs
    .readdirSync(dir)
    .filter(name => /\.(sql|js)$/i.test(name))
    .sort((a, b) => a.localeCompare(b))
    .map(name => ({
      id: name.replace(/\.(sql|js)$/i, ''),
      file: name,
      sha256: sha256File(path.join(dir, name)),
      batch: schemaVersion
    }));
  writeJson(path.join(dir, 'index.json'), { generatedAt: new Date().toISOString(), entries });
  return entries;
}

/**
 * 生成 manifest
 * @param {object} options
 * @param {string} [options.templateFile]
 * @param {string} [options.schemaFile]
 * @param {string} [options.outDir]
 * @param {string} [options.dataMigrationsDir]
 * @param {number} [options.schemaVersion] 显式指定并写回 schema-version.json
 * @param {boolean} [options.quiet]
 */
function buildManifest(options) {
  const opts = Object.assign({}, DEFAULTS, options || {});
  const templateFile = path.resolve(opts.templateFile);
  const schemaFile = path.resolve(opts.schemaFile);
  const outDir = path.resolve(opts.outDir);
  const dataMigrationsDir = path.resolve(opts.dataMigrationsDir || path.join(outDir, 'data-migrations'));

  if (!fs.existsSync(templateFile)) throw new Error(`模板库不存在：${templateFile}`);
  if (!fs.existsSync(schemaFile)) throw new Error(`schema.prisma 不存在：${schemaFile}`);

  const versionFile = path.join(outDir, 'schema-version.json');
  const schemaVersion = Number(opts.schemaVersion) > 0 ? Number(opts.schemaVersion) : readSchemaVersion(outDir);

  // 模板库可能处于 WAL 模式；只读打开失败时回退为普通打开（仅读取，不改数据）
  let db;
  try {
    db = new DatabaseSync(templateFile, { readOnly: true });
  } catch (_) {
    db = new DatabaseSync(templateFile);
  }
  let snapshot;
  try {
    snapshot = readDbSchema(db);
  } finally {
    try {
      db.close();
    } catch (_) {
      /* ignore */
    }
  }

  const models = loadPrismaModels(schemaFile);
  const tableNames = Object.keys(snapshot.tables);
  const modelTables = models.map(m => m.table);
  const missingInTemplate = modelTables.filter(t => !snapshot.tables[t]);
  const extraInTemplate = tableNames.filter(t => !modelTables.includes(t));
  if (missingInTemplate.length || extraInTemplate.length) {
    const detail = [
      missingInTemplate.length ? `模板库缺少模型表：${missingInTemplate.slice(0, 10).join(', ')}` : '',
      extraInTemplate.length ? `模板库存在未映射表：${extraInTemplate.slice(0, 10).join(', ')}` : ''
    ]
      .filter(Boolean)
      .join('；');
    throw new Error(`schema.prisma 与模板库不一致（${detail}）`);
  }

  const hash = structureHash(snapshot.tables);
  const previous = readJson(path.join(outDir, 'manifest.json'));
  if (previous && previous.source && previous.source.structureHash && previous.source.structureHash !== hash) {
    if (Number(previous.schemaVersion) === schemaVersion) {
      throw new Error(
        `结构已变化但 schemaVersion 未递增（仍为 ${schemaVersion}）。` +
          `请修改 ${versionFile} 或传入 --schema-version 后重试。`
      );
    }
  }

  const appVersionFile = path.join(APP_ROOT, 'version.json');
  const appVersion = (readJson(appVersionFile) || {}).version || '';

  const manifest = {
    manifestVersion: 1,
    schemaVersion,
    generatedAt: new Date().toISOString(),
    source: {
      templateSha256: sha256File(templateFile),
      prismaSchemaSha256: sha256File(schemaFile),
      tableCount: tableNames.length,
      modelCount: models.length,
      appVersion,
      structureHash: hash
    },
    tables: snapshot.tables,
    triggers: snapshot.triggers,
    views: snapshot.views
  };

  fs.mkdirSync(outDir, { recursive: true });
  writeJson(versionFile, { schemaVersion, updatedAt: new Date().toISOString() });
  writeJson(path.join(outDir, 'manifest.json'), manifest);
  const entries = buildDataMigrationIndex(dataMigrationsDir, schemaVersion);

  const result = {
    manifestFile: path.join(outDir, 'manifest.json'),
    versionFile,
    dataMigrationsDir,
    schemaVersion,
    structureHash: hash,
    tableCount: tableNames.length,
    modelCount: models.length,
    columnCount: tableNames.reduce((n, t) => n + snapshot.tables[t].columns.length, 0),
    indexCount: tableNames.reduce((n, t) => n + snapshot.tables[t].indexes.length, 0),
    dataMigrations: entries.length
  };
  if (!opts.quiet) {
    console.log(`[schema-bundle] schemaVersion=${result.schemaVersion} 表=${result.tableCount} 模型=${result.modelCount}`);
    console.log(`[schema-bundle] 列=${result.columnCount} 索引=${result.indexCount} 数据迁移=${result.dataMigrations}`);
    console.log(`[schema-bundle] structureHash=${hash.slice(0, 16)} → ${result.manifestFile}`);
  }
  return result;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--template') out.templateFile = argv[(i += 1)];
    else if (a === '--schema') out.schemaFile = argv[(i += 1)];
    else if (a === '--out') out.outDir = argv[(i += 1)];
    else if (a === '--data-migrations') out.dataMigrationsDir = argv[(i += 1)];
    else if (a === '--schema-version') out.schemaVersion = Number(argv[(i += 1)]);
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法：node desktop/scripts/make-schema-bundle.js [--template <db>] [--schema <prisma>] [--out <dir>] [--schema-version <n>]');
    return;
  }
  buildManifest(args);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[schema-bundle] 失败：${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  buildManifest,
  loadPrismaModels,
  structureHash,
  parseArgs,
  DEFAULT_SCHEMA_VERSION
};
