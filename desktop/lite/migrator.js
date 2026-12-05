'use strict';

/**
 * desktop/lite/migrator.js —— 桌面版数据库结构升级引擎（P1）
 *
 * 流程：预检 → 备份 → 结构对齐（单事务）→ 数据回填（逐条事务）→ 校验/台账/收尾
 *
 * 设计约束：
 *   - 只依赖 Node 内置 node:sqlite，不依赖 prisma CLI / schema-engine
 *   - 自动对齐只做加法：建表、加列、建索引；不删表、不改类型、不改约束
 *   - 任一步失败：结构事务回滚 + 用迁移前备份还原，绝不带病启动
 *   - 幂等：差异为 0 时不产生备份、不写 DDL，仅按需补写版本标记
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { quoteIdent, readDbSchema, diffSchema } = require('./schema-diff');

const APP_ROOT = path.resolve(__dirname, '..');
const DEFAULT_SCHEMA_DIR = path.join(APP_ROOT, 'resources', 'schema');
const DEFAULT_TEMPLATE = path.join(APP_ROOT, 'resources', 'sqlite-template.db');
const KEY_TABLES = [
  'accounts_v2',
  'roles',
  'permissions',
  'role_permissions',
  'settings',
  'plays',
  'play_categories',
  'schedules_v2',
  'orders',
  'order_items',
  'appointments',
  'customers_v1',
  'attendance_v1',
  'wage_batches_v1',
  'wage_items_v1',
  'wage_rules_v1'
];
const BACKUP_KEEP = 3;

class MigratorError extends Error {
  constructor(code, message, meta) {
    super(message);
    this.name = 'MigratorError';
    this.code = code;
    this.meta = meta || null;
  }
}

function stamp(d) {
  const x = d || new Date();
  const p = n => String(n).padStart(2, '0');
  return `${x.getFullYear()}${p(x.getMonth() + 1)}${p(x.getDate())}-${p(x.getHours())}${p(x.getMinutes())}${p(x.getSeconds())}`;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function firstValue(row) {
  if (!row) return null;
  const keys = Object.keys(row);
  return keys.length ? row[keys[0]] : null;
}

function countRows(db, table) {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`).get();
    return row ? Number(row.n) : 0;
  } catch (_) {
    return null;
  }
}

function keyRowCounts(db) {
  const out = {};
  for (const table of KEY_TABLES) {
    const n = countRows(db, table);
    if (n !== null) out[table] = n;
  }
  return out;
}

function createLogger(logsDir, userLogger) {
  fs.mkdirSync(logsDir, { recursive: true });
  const file = path.join(logsDir, `migrate-${stamp()}.log`);
  const write = (level, message, meta) => {
    const line = `[${new Date().toISOString()}] [${level}] ${message}${meta ? ` ${JSON.stringify(meta)}` : ''}`;
    try {
      fs.appendFileSync(file, `${line}\n`, 'utf8');
    } catch (_) {
      /* 日志失败不影响迁移 */
    }
    if (typeof userLogger === 'function') {
      try {
        userLogger(level, message, meta);
      } catch (_) {
        /* ignore */
      }
    }
  };
  return {
    file,
    info: (m, meta) => write('info', m, meta),
    warn: (m, meta) => write('warn', m, meta),
    error: (m, meta) => write('error', m, meta)
  };
}

function loadManifest(schemaDir) {
  const file = path.join(schemaDir, 'manifest.json');
  const manifest = readJson(file);
  if (!manifest || !manifest.tables) {
    throw new MigratorError('E_MANIFEST_MISSING', `缺少结构清单：${file}`);
  }
  if (Number(manifest.manifestVersion) !== 1) {
    throw new MigratorError('E_MANIFEST_VERSION', `不支持的结构清单版本：${manifest.manifestVersion}`);
  }
  return manifest;
}

function loadDataMigrationIndex(schemaDir) {
  const dir = path.join(schemaDir, 'data-migrations');
  const index = readJson(path.join(dir, 'index.json'));
  if (!index || !Array.isArray(index.entries)) return { dir, entries: [] };
  return { dir, entries: index.entries };
}

function hasTable(db, name) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  } catch (_) {
    return false;
  }
}

function isMigrationDone(db, id) {
  if (!hasTable(db, 'data_migrations')) return false;
  try {
    const row = db.prepare("SELECT 1 FROM data_migrations WHERE id=? AND status='success'").get(id);
    return !!row;
  } catch (_) {
    return false;
  }
}

function listPending(db, entries) {
  return entries.filter(entry => !isMigrationDone(db, entry.id));
}

function verifyMigrationHashes(index) {
  const crypto = require('crypto');
  for (const entry of index.entries) {
    const file = path.join(index.dir, entry.file);
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch (e) {
      throw new MigratorError('E_MIGRATION_FILE_MISSING', `数据迁移文件缺失：${file}`);
    }
    const actual = crypto.createHash('sha256').update(buf).digest('hex');
    if (entry.sha256 && actual !== entry.sha256) {
      throw new MigratorError('E_MIGRATION_HASH_MISMATCH', `数据迁移文件被修改：${entry.file}`);
    }
  }
}

function readSchemaVersion(db) {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key='schema_version'").get();
    if (row && Number(row.value) > 0) return Number(row.value);
  } catch (_) {
    /* settings 不存在或结构过旧 */
  }
  try {
    const row = db.prepare("SELECT MAX(batch) AS b FROM data_migrations WHERE id LIKE 'schema_sync_%'").get();
    if (row && Number(row.b) > 0) return Number(row.b);
  } catch (_) {
    /* ignore */
  }
  return 0;
}

/** 无法用 ADD COLUMN 完成的列，提前拦截，避免无谓备份 */
function validateMissingColumns(db, diff) {
  for (const [table, columns] of Object.entries(diff.missingColumns)) {
    const rows = countRows(db, table);
    for (const col of columns) {
      if (Number(col.pk || 0) > 0) {
        throw new MigratorError('E_COLUMN_REBUILD_REQUIRED', `${table}.${col.name} 是主键列，无法直接新增`, { table, column: col.name });
      }
      if (Number(col.notnull || 0) === 1 && col.dflt == null && Number(rows) > 0) {
        throw new MigratorError(
          'E_COLUMN_REBUILD_REQUIRED',
          `${table}.${col.name} 为 NOT NULL 且无默认值，存量 ${rows} 行需要显式重建迁移`,
          { table, column: col.name, rows }
        );
      }
    }
  }
}

function columnDdl(col) {
  let sql = `${quoteIdent(col.name)} ${col.type || 'TEXT'}`;
  if (Number(col.notnull || 0) === 1) sql += ' NOT NULL';
  if (col.dflt != null) sql += ` DEFAULT ${col.dflt}`;
  return sql;
}

function indexExists(db, name) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(name);
  } catch (_) {
    return false;
  }
}

function applyStructural(db, manifest, diff) {
  const applied = { tables: 0, columns: 0, indexes: 0, indexNames: [] };
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of diff.missingTables) {
      const target = manifest.tables[table];
      if (!target || !target.sql) throw new Error(`manifest 缺少 ${table} 的建表 SQL`);
      db.exec(target.sql);
      applied.tables += 1;
    }
    for (const [table, columns] of Object.entries(diff.missingColumns)) {
      for (const col of columns) {
        db.exec(`ALTER TABLE ${quoteIdent(table)} ADD COLUMN ${columnDdl(col)}`);
        applied.columns += 1;
      }
    }
    // 新建表的索引不在 missingIndexes 中（建表前该表不存在），这里统一补齐
    for (const [table, target] of Object.entries(manifest.tables)) {
      if (!hasTable(db, table)) continue;
      for (const idx of target.indexes || []) {
        if (!idx.sql || indexExists(db, idx.name)) continue;
        db.exec(idx.sql);
        applied.indexes += 1;
        applied.indexNames.push(idx.name);
      }
    }
    db.exec('COMMIT');
    return applied;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch (_) {
      /* ignore */
    }
    throw new MigratorError('E_STRUCTURE_APPLY_FAILED', `结构对齐失败：${err.message}`, { cause: err && err.message });
  }
}

function backupDatabase(db, backupDir, fromVersion, toVersion, expectedTableCount, expectedCounts) {
  fs.mkdirSync(backupDir, { recursive: true });
  const file = path.join(backupDir, `pre-migrate-v${fromVersion}-v${toVersion}-${stamp()}.db`);
  const sqlPath = file.split(path.sep).join('/').replace(/'/g, "''");
  try {
    db.exec(`VACUUM INTO '${sqlPath}'`);
  } catch (err) {
    throw new MigratorError('E_BACKUP_FAILED', `备份失败：${err.message}`);
  }

  let check;
  try {
    check = new DatabaseSync(file, { readOnly: true });
    const integrity = firstValue(check.prepare('PRAGMA integrity_check').get());
    if (integrity !== 'ok') throw new Error(`integrity_check=${integrity}`);
    const tables = Number(firstValue(check.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()));
    if (tables !== expectedTableCount) throw new Error(`表数量不一致（${tables} != ${expectedTableCount}）`);
    for (const [table, count] of Object.entries(expectedCounts)) {
      const actual = countRows(check, table);
      if (Number(actual) !== Number(count)) throw new Error(`${table} 行数不一致（${actual} != ${count}）`);
    }
  } catch (err) {
    try {
      check && check.close();
    } catch (_) {}
    throw new MigratorError('E_BACKUP_FAILED', `备份校验失败：${err.message}`);
  } finally {
    try {
      check && check.close();
    } catch (_) {}
  }
  return file;
}

function restoreBackup(dbFile, backupFile, expectedTableCount) {
  const failedFile = `${dbFile}.failed-${stamp()}`;
  try {
    if (fs.existsSync(dbFile)) fs.renameSync(dbFile, failedFile);
  } catch (_) {
    try {
      fs.unlinkSync(dbFile);
    } catch (_) {}
  }
  for (const suffix of ['-wal', '-shm']) {
    try {
      fs.unlinkSync(`${dbFile}${suffix}`);
    } catch (_) {}
  }
  fs.copyFileSync(backupFile, dbFile);
  const check = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const integrity = firstValue(check.prepare('PRAGMA integrity_check').get());
    if (integrity !== 'ok') throw new Error(`integrity_check=${integrity}`);
    const tables = Number(firstValue(check.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()));
    if (tables !== expectedTableCount) throw new Error(`表数量不一致（${tables} != ${expectedTableCount}）`);
  } finally {
    check.close();
  }
  return { failedFile };
}

function insertLedger(db, entry) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO data_migrations
       (id, batch, description, executed_by, expected_row_count, actual_row_count, dry_run, status, executed_at, _ts)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'success', ?, ?)`
  ).run(
    entry.id,
    Number(entry.batch || 0),
    String(entry.description || '').slice(0, 500),
    'desktop-migrator',
    entry.expected == null ? null : Number(entry.expected),
    entry.actual == null ? null : Number(entry.actual),
    now,
    now
  );
}

function runDataMigrations(db, index, pending, log) {
  const ran = [];
  for (const entry of pending) {
    const file = path.join(index.dir, entry.file);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (/\.sql$/i.test(entry.file)) {
        db.exec(fs.readFileSync(file, 'utf8'));
      } else {
        const mod = require(file);
        if (!mod || typeof mod.up !== 'function') throw new Error('JS 迁移必须导出 up(db)');
        const result = mod.up(db);
        if (result && typeof result.then === 'function') throw new Error('迁移 up(db) 必须同步执行');
      }
      insertLedger(db, Object.assign({}, entry, { description: `desktop data migration: ${entry.file}` }));
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch (_) {}
      throw new MigratorError('E_MIGRATION_FAILED', `数据迁移 ${entry.id} 失败：${err.message}`, { id: entry.id, file: entry.file });
    }
    ran.push(entry.id);
    log.info(`数据迁移完成：${entry.id}`);
  }
  return ran;
}

function upsertSetting(db, id, key, value, description) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO settings (id, key, value, "group", description, is_public, updated_at, updated_by, _ts)
     VALUES (?, ?, ?, 'system', ?, 0, ?, 'desktop-migrator', ?)
     ON CONFLICT(key) DO UPDATE SET
       value=excluded.value, updated_at=excluded.updated_at,
       updated_by=excluded.updated_by, _ts=excluded._ts`
  ).run(id, key, String(value), description, now, now);
}

function writeSettings(db, schemaVersion, structureHash) {
  if (!hasTable(db, 'settings')) throw new MigratorError('E_SETTINGS_MISSING', 'settings 表不存在，无法写入结构版本');
  upsertSetting(db, 'set_schema_version', 'schema_version', schemaVersion, '数据库结构版本');
  upsertSetting(db, 'set_schema_manifest_hash', 'schema_manifest_hash', structureHash || '', '结构清单指纹');
  upsertSetting(db, 'set_schema_synced_at', 'schema_synced_at', new Date().toISOString(), '最近一次结构同步时间');
}

function pruneBackups(backupDir) {
  try {
    const files = fs
      .readdirSync(backupDir)
      .filter(name => /^pre-migrate-.*\.db$/.test(name))
      .map(name => ({ name, mtime: fs.statSync(path.join(backupDir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const file of files.slice(BACKUP_KEEP)) {
      try {
        fs.unlinkSync(path.join(backupDir, file.name));
      } catch (_) {}
    }
  } catch (_) {
    /* ignore */
  }
}

function checkDiskSpace(dir, dbFile) {
  try {
    const st = fs.statfsSync(dir);
    const available = Number(st.bavail) * Number(st.bsize);
    const size = fs.existsSync(dbFile) ? fs.statSync(dbFile).size : 0;
    const needed = size * 3 + 32 * 1024 * 1024;
    if (available < needed) {
      throw new MigratorError('E_DISK_SPACE', `磁盘空间不足：可用 ${(available / 1048576).toFixed(1)}MB，需要 ${(needed / 1048576).toFixed(1)}MB`);
    }
  } catch (err) {
    if (err instanceof MigratorError) throw err;
    /* statfs 不可用时跳过检查 */
  }
}

function openSync(file) {
  return new DatabaseSync(file);
}

/**
 * 执行结构升级
 * @param {object} options
 * @param {string} options.dbFile
 * @param {string} options.dataDir
 * @param {string} [options.backupDir]
 * @param {string} [options.logsDir]
 * @param {string} [options.schemaDir]
 * @param {string} [options.templateFile]
 * @param {boolean} [options.dryRun]
 * @param {Function} [options.logger] (level, message, meta) => void
 */
function ensureSchema(options) {
  const opts = options || {};
  if (!opts.dbFile) throw new MigratorError('E_ARGS', '缺少 dbFile');
  const dbFile = path.resolve(opts.dbFile);
  const dataDir = path.resolve(opts.dataDir || path.dirname(path.dirname(dbFile)));
  const backupDir = path.resolve(opts.backupDir || path.join(dataDir, 'backup'));
  const logsDir = path.resolve(opts.logsDir || path.join(dataDir, 'logs'));
  const schemaDir = path.resolve(opts.schemaDir || DEFAULT_SCHEMA_DIR);
  const templateFile = path.resolve(opts.templateFile || DEFAULT_TEMPLATE);
  const dryRun = !!opts.dryRun;
  const startedAt = Date.now();
  const log = createLogger(logsDir, opts.logger);

  const manifest = loadManifest(schemaDir);
  const toVersion = Number(manifest.schemaVersion) || 0;
  const structureHash = (manifest.source && manifest.source.structureHash) || '';

  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  const freshInstall = !fs.existsSync(dbFile);
  if (freshInstall) {
    if (dryRun) {
      const tables = Object.keys(manifest.tables);
      return {
        ok: true,
        dryRun: true,
        freshInstall: true,
        fromSchemaVersion: 0,
        toSchemaVersion: toVersion,
        backupFile: null,
        created: { tables: tables.length, columns: 0, indexes: 0, names: { tables, columns: {}, indexes: {} } },
        ran: [],
        warnings: [],
        durationMs: Date.now() - startedAt,
        logFile: log.file
      };
    }
    if (!fs.existsSync(templateFile)) throw new MigratorError('E_TEMPLATE_MISSING', `缺少模板库：${templateFile}`);
    fs.copyFileSync(templateFile, dbFile);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${templateFile}${suffix}`)) fs.copyFileSync(`${templateFile}${suffix}`, `${dbFile}${suffix}`);
    }
    log.info('数据库不存在，已复制模板库');
  }

  let db = null;
  let backupFile = null;
  let backupVerified = false;
  let preTableCount = 0;
  let preCounts = {};

  try {
    db = openSync(dbFile);
    db.exec('PRAGMA busy_timeout=5000');
    const integrity = firstValue(db.prepare('PRAGMA quick_check').get());
    if (integrity !== 'ok') throw new MigratorError('E_DB_CORRUPT', `数据库快速校验失败：${integrity}`);

    const actual = readDbSchema(db);
    preTableCount = Object.keys(actual.tables).length;
    const fromVersion = readSchemaVersion(db);
    const diff = diffSchema(manifest, actual);
    const index = loadDataMigrationIndex(schemaDir);
    verifyMigrationHashes(index);
    const pending = listPending(db, index.entries);
    validateMissingColumns(db, diff);
    preCounts = keyRowCounts(db);

    log.info('预检完成', {
      dbFile,
      fromVersion,
      toVersion,
      tables: preTableCount,
      missing: diff.counts,
      pending: pending.map(p => p.id),
      warnings: diff.counts.warnings
    });
    for (const warning of diff.warnings.slice(0, 50)) log.warn('结构告警', warning);

    const needsWork = !diff.isEmpty || pending.length > 0;
    if (!needsWork) {
      try {
        const current = db.prepare("SELECT value FROM settings WHERE key='schema_version'").get();
        if (!current || Number(current.value) !== toVersion) writeSettings(db, toVersion, structureHash);
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch (err) {
        log.warn(`写入版本标记失败（非致命）：${err.message}`);
      }
      pruneBackups(backupDir);
      return {
        ok: true,
        freshInstall,
        fromSchemaVersion: fromVersion,
        toSchemaVersion: toVersion,
        backupFile: null,
        created: { tables: 0, columns: 0, indexes: 0, names: { tables: [], columns: {}, indexes: {} } },
        ran: [],
        warnings: diff.warnings,
        durationMs: Date.now() - startedAt,
        logFile: log.file
      };
    }

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        fromSchemaVersion: fromVersion,
        toSchemaVersion: toVersion,
        backupFile: null,
        created: { tables: diff.counts.tables, columns: diff.counts.columns, indexes: diff.counts.indexes, names: { tables: diff.missingTables, columns: diff.missingColumns, indexes: diff.missingIndexes } },
        ran: [],
        pending: pending.map(p => p.id),
        warnings: diff.warnings,
        durationMs: Date.now() - startedAt,
        logFile: log.file
      };
    }

    checkDiskSpace(path.dirname(dbFile), dbFile);
    backupFile = backupDatabase(db, backupDir, fromVersion, toVersion, preTableCount, preCounts);
    backupVerified = true;
    log.info('已创建迁移前备份', { backupFile });

    const applied = applyStructural(db, manifest, diff);
    log.info('结构对齐完成', { ...diff.counts, applied });

    const afterCounts = keyRowCounts(db);
    for (const table of Object.keys(preCounts)) {
      if (Number(afterCounts[table]) !== Number(preCounts[table])) {
        throw new MigratorError('E_ROWCOUNT_MISMATCH', `${table} 结构对齐前后行数不一致（${preCounts[table]} → ${afterCounts[table]}）`, { table });
      }
    }

    const ran = runDataMigrations(db, index, pending, log);

    const finalSchema = readDbSchema(db);
    const finalDiff = diffSchema(manifest, finalSchema);
    if (!finalDiff.isEmpty) {
      throw new MigratorError('E_VERIFY_FAILED', `迁移后仍有结构缺失：${JSON.stringify(finalDiff.counts)}`, { counts: finalDiff.counts });
    }

    try {
      const syncId = `schema_sync_${String(structureHash).slice(0, 8) || 'unknown'}`;
      if (!isMigrationDone(db, syncId)) {
        insertLedger(db, {
          id: syncId,
          batch: toVersion,
          description: JSON.stringify({ from: fromVersion, to: toVersion, applied: diff.counts }),
          expected: preTableCount,
          actual: Object.keys(finalSchema.tables).length
        });
      }
    } catch (err) {
      throw new MigratorError('E_LEDGER_FAILED', `迁移台账写入失败：${err.message}`);
    }

    writeSettings(db, toVersion, structureHash);
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (_) {
      /* WAL 被占用时忽略 */
    }
    pruneBackups(backupDir);
    log.info('迁移完成', { tables: Object.keys(finalSchema.tables).length, ran, durationMs: Date.now() - startedAt });

    return {
      ok: true,
      freshInstall,
      fromSchemaVersion: fromVersion,
      toSchemaVersion: toVersion,
      backupFile,
      created: {
        tables: applied.tables,
        columns: applied.columns,
        indexes: applied.indexes,
        names: { tables: diff.missingTables, columns: diff.missingColumns, indexes: applied.indexNames }
      },
      ran,
      warnings: diff.warnings,
      durationMs: Date.now() - startedAt,
      logFile: log.file
    };
  } catch (err) {
    log.error('迁移失败', { code: err.code || 'E_UNKNOWN', message: err.message });
    if (backupFile && backupVerified) {
      try {
        if (db) {
          try {
            db.close();
          } catch (_) {}
          db = null;
        }
        const restored = restoreBackup(dbFile, backupFile, preTableCount);
        log.warn('已恢复到迁移前备份', restored);
        if (err instanceof MigratorError) err.restored = restored;
      } catch (restoreErr) {
        throw new MigratorError('E_RESTORE_FAILED', `${err.message}；恢复失败：${restoreErr.message}`, {
          original: err.code || 'E_UNKNOWN',
          backupFile
        });
      }
    }
    if (err instanceof MigratorError) throw err;
    throw new MigratorError('E_MIGRATION_FAILED', err.message, { cause: err && err.stack });
  } finally {
    if (db) {
      try {
        db.close();
      } catch (_) {}
    }
  }
}

module.exports = {
  ensureSchema,
  MigratorError,
  KEY_TABLES,
  BACKUP_KEEP,
  DEFAULT_SCHEMA_DIR,
  DEFAULT_TEMPLATE
};
