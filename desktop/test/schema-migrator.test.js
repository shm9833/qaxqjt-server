'use strict';

/**
 * desktop/test/schema-migrator.test.js —— P0/P1 单测
 *
 * 覆盖：
 *   1) manifest 生成与 85 表断言
 *   2) 旧库（52 表）差异统计
 *   3) 结构升级：补 33 表 / 13 列 / 索引，备份、台账、版本标记
 *   4) 幂等：第二次运行零变更、无备份
 *   5) dry-run：只报告不修改
 *   6) 失败回滚：坏 DDL → 结构事务回滚 + 备份还原
 *   7) 数据迁移：按台账执行且只执行一次
 *   8) T1–T10 回归：首装、有数据旧库、备份失败、磁盘不足、破坏性列、Prisma 冒烟、旧版回退
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { buildManifest } = require('../scripts/make-schema-bundle');
const { readDbSchema, diffSchema } = require('../lite/schema-diff');
const { ensureSchema } = require('../lite/migrator');

const APP_ROOT = path.resolve(__dirname, '..');
const TEMPLATE = path.join(APP_ROOT, 'resources', 'sqlite-template.db');
const PRISMA = path.resolve(APP_ROOT, '..', 'server', 'prisma', 'schema.prisma');

const LEGACY_TABLES = [
  'appointment_callbacks',
  'approval_flow_defs',
  'approval_flow_versions',
  'approval_instances',
  'approval_rule_logs',
  'approval_tasks',
  'message_deliveries',
  'message_template_versions',
  'message_templates',
  'messages',
  'software_customer_flow_logs_v1',
  'software_customers_v1',
  'software_license_codes_v1',
  'software_machine_codes_v1',
  'software_mail_messages_v1',
  'software_self_order_logs_v1',
  'software_self_orders_v1',
  'ticket_check_ins_v1',
  'ticket_e_tickets_v1',
  'ticket_events_v1',
  'ticket_finance_entries_v1',
  'ticket_order_items_v1',
  'ticket_orders_v1',
  'ticket_reconciles_v1',
  'ticket_seats_v1',
  'ticket_sessions_v1',
  'ticket_subscribe_logs_v1',
  'ticket_types_v1',
  'ticket_venues_v1',
  'ticket_wx_sync_conflicts_v1',
  'ticket_wx_sync_tasks_v1',
  'ticket_wx_user_changes_v1',
  'ticket_wx_users'
];

const LEGACY_COLUMNS = {
  appointments: ['schedule_id', 'ticket_count', 'callback_due_at', 'callback_status', 'callback_at', 'callback_by', 'callback_result', 'archived_at', 'purge_after'],
  orders: ['archived_at', 'purge_after'],
  schedules_v2: ['ticket_capacity', 'ticket_booked']
};

const LEGACY_INDEXES = ['idx_appt_callback', 'idx_appt_archive_purge', 'idx_order_archive_purge'];

let workDir;
let schemaDir;
let manifest;

function tableCount(db) {
  return Number(
    db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n
  );
}

function copyTemplate(target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(TEMPLATE, target);
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(`${TEMPLATE}${suffix}`)) fs.copyFileSync(`${TEMPLATE}${suffix}`, `${target}${suffix}`);
  }
}

/** 生成 52 表旧库夹具（不依赖额外二进制文件） */
function makeLegacyDb(file) {
  copyTemplate(file);
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    for (const idx of LEGACY_INDEXES) db.exec(`DROP INDEX IF EXISTS "${idx}"`);
    for (const table of LEGACY_TABLES) db.exec(`DROP TABLE IF EXISTS "${table}"`);
    for (const [table, columns] of Object.entries(LEGACY_COLUMNS)) {
      for (const column of columns) db.exec(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
    }
    // 模拟真实旧库已有的初始化标记，验证迁移不会动存量设置
    const now = Date.now();
    db.prepare(
      `INSERT OR REPLACE INTO settings
         (id, key, value, "group", description, is_public, updated_at, updated_by, _ts)
       VALUES (?, ?, ?, 'system', ?, 0, ?, ?, ?)`
    ).run('set_sys_init_at', 'system_initialized_at', '2026-11-19T23:41:17.439Z', '系统初始化完成时间标记', now, 'sys_init', now);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}

function legacyDataDir(name) {
  const dataDir = path.join(workDir, name);
  makeLegacyDb(path.join(dataDir, 'db', 'qaxqjt.db'));
  return dataDir;
}

/** 向 52 表旧库写入业务数据（只使用旧列集合），供 T3/T10 验证 */
function seedLegacyBusinessData(dbFile) {
  const db = new DatabaseSync(dbFile);
  try {
    const now = Date.now();
    const iso = new Date(now).toISOString();
    db.prepare('INSERT INTO customers_v1 (id, customer_name, phone, updated_at, _ts) VALUES (?, ?, ?, ?, ?)').run(
      'cus_legacy_1', '存量客户', '13900000001', iso, now
    );
    db.prepare('INSERT INTO plays (id, title, updated_at, _ts) VALUES (?, ?, ?, ?)').run(
      'play_legacy_1', '存量剧目', iso, now
    );
    db.prepare(
      `INSERT INTO orders
         (id, order_no, customer_id, customer_name, order_date, total_amount, final_amount, updated_at, _ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('order_legacy_1', 'SO-LEGACY-1', 'cus_legacy_1', '存量客户', iso, 12800, 12000, iso, now);
    db.prepare(
      `INSERT INTO order_items (id, order_id, item_type, item_name, unit_price, subtotal, _ts)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run('item_legacy_1', 'order_legacy_1', 'play', '存量剧目', 12000, 12000, now);
    db.prepare(
      `INSERT INTO schedules_v2
         (id, schedule_no, order_id, play_id, play_title, schedule_date_start, schedule_date_end, venue_city, updated_at, _ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('sch_legacy_1', 'SCH-LEGACY-1', 'order_legacy_1', 'play_legacy_1', '存量剧目', iso, iso, '天水市', iso, now);
    db.prepare(
      `INSERT INTO appointments
         (id, appointment_no, customer_id, customer_name, phone, preferred_start_date, updated_at, _ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('appt_legacy_1', 'AP-LEGACY-1', 'cus_legacy_1', '存量客户', '13900000001', iso, iso, now);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}

function backupFiles(dataDir) {
  const dir = path.join(dataDir, 'backup');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => /^pre-migrate-.*\.db$/.test(name)) : [];
}

function snapshotCounts(db) {
  const out = {};
  for (const table of ['roles', 'permissions', 'role_permissions', 'wage_rules_v1']) {
    try {
      out[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n);
    } catch (_) {
      /* 旧库缺表则跳过 */
    }
  }
  // 迁移器会新增 schema_* 三个设置项，这里只统计迁移前已有的设置行
  try {
    out['settings#legacy'] = Number(
      db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key NOT LIKE 'schema_%'").get().n
    );
  } catch (_) {
    /* ignore */
  }
  return out;
}

before(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qaxqjt-mig-'));
  schemaDir = path.join(workDir, 'schema');
  buildManifest({ templateFile: TEMPLATE, schemaFile: PRISMA, outDir: schemaDir, schemaVersion: 8, quiet: true });
  manifest = JSON.parse(fs.readFileSync(path.join(schemaDir, 'manifest.json'), 'utf8'));
});

after(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

test('manifest：85 表、票务新表与索引完整', () => {
  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.schemaVersion, 8);
  assert.equal(manifest.source.tableCount, 85);
  assert.equal(manifest.source.modelCount, 85);
  assert.ok(manifest.source.structureHash);

  const tasks = manifest.tables.ticket_wx_sync_tasks_v1;
  assert.ok(tasks, '应包含 ticket_wx_sync_tasks_v1');
  assert.ok(tasks.columns.some(c => c.name === 'status' && Number(c.notnull) === 1 && c.dflt === "'pending'"));
  assert.ok(tasks.indexes.some(i => i.name === 'idx_twxt_status_retry'));
  assert.match(tasks.sql, /^CREATE TABLE "ticket_wx_sync_tasks_v1"/);
});

test('diff：52 表旧库缺 33 表 / 13 列 / 3 索引', () => {
  const file = path.join(workDir, 'diff', 'qaxqjt.db');
  makeLegacyDb(file);
  const db = new DatabaseSync(file, { readOnly: true });
  let actual;
  try {
    actual = readDbSchema(db);
    assert.equal(Object.keys(actual.tables).length, 52);
  } finally {
    db.close();
  }
  const diff = diffSchema(manifest, actual);
  assert.equal(diff.counts.tables, 33);
  assert.equal(diff.counts.columns, 13);
  assert.equal(diff.counts.indexes, 3);
  assert.equal(diff.isEmpty, false);
  assert.equal(diff.counts.warnings, 0);
});

test('migrate：52 → 85，备份、台账、版本标记与行数保持', () => {
  const dataDir = legacyDataDir('data-migrate');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');

  let beforeCounts;
  {
    const db = new DatabaseSync(dbFile);
    beforeCounts = snapshotCounts(db);
    db.close();
  }

  const result = ensureSchema({ dbFile, dataDir, schemaDir });
  assert.equal(result.ok, true);
  assert.equal(result.fromSchemaVersion, 0);
  assert.equal(result.toSchemaVersion, 8);
  assert.equal(result.created.tables, 33);
  assert.equal(result.created.columns, 13);
  assert.ok(result.created.indexes >= 3, `索引新增数应 >= 3，实际 ${result.created.indexes}`);
  assert.ok(result.backupFile && fs.existsSync(result.backupFile), '应生成并保留备份');
  assert.ok(fs.existsSync(result.logFile), '应生成迁移日志');

  const db = new DatabaseSync(dbFile);
  try {
    assert.equal(tableCount(db), 85);
    const diff = diffSchema(manifest, readDbSchema(db));
    assert.equal(diff.isEmpty, true, JSON.stringify(diff.counts));

    const version = db.prepare("SELECT value FROM settings WHERE key='schema_version'").get();
    assert.equal(Number(version.value), 8);
    assert.ok(db.prepare("SELECT value FROM settings WHERE key='schema_manifest_hash'").get());

    const ledger = db.prepare("SELECT COUNT(*) AS n FROM data_migrations WHERE id LIKE 'schema_sync_%'").get();
    assert.equal(Number(ledger.n), 1);

    for (const [table, count] of Object.entries(beforeCounts)) {
      const sql =
        table === 'settings#legacy'
          ? "SELECT COUNT(*) AS n FROM settings WHERE key NOT LIKE 'schema_%'"
          : `SELECT COUNT(*) AS n FROM "${table}"`;
      const after = Number(db.prepare(sql).get().n);
      assert.equal(after, count, `${table} 行数应保持不变`);
    }
    assert.ok(
      db.prepare("SELECT 1 FROM settings WHERE key='system_initialized_at'").get(),
      '原有初始化标记应保留'
    );
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});

test('幂等：第二次运行零变更且不产生备份', () => {
  const dataDir = legacyDataDir('data-idempotent');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');

  const first = ensureSchema({ dbFile, dataDir, schemaDir });
  assert.equal(first.created.tables, 33);

  const second = ensureSchema({ dbFile, dataDir, schemaDir });
  assert.equal(second.ok, true);
  assert.equal(second.created.tables, 0);
  assert.equal(second.created.columns, 0);
  assert.equal(second.created.indexes, 0);
  assert.equal(second.backupFile, null);
  assert.equal(second.ran.length, 0);

  const db = new DatabaseSync(dbFile);
  try {
    assert.equal(tableCount(db), 85);
  } finally {
    db.close();
  }
});

test('dry-run：只报告差异，不修改数据库', () => {
  const dataDir = legacyDataDir('data-dryrun');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');

  const result = ensureSchema({ dbFile, dataDir, schemaDir, dryRun: true });
  assert.equal(result.dryRun, true);
  assert.equal(result.created.tables, 33);
  assert.equal(result.created.columns, 13);
  assert.equal(result.backupFile, null);

  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    assert.equal(tableCount(db), 52);
  } finally {
    db.close();
  }
  const backups = fs.existsSync(path.join(dataDir, 'backup')) ? fs.readdirSync(path.join(dataDir, 'backup')) : [];
  assert.deepEqual(backups, []);
});

test('失败回滚：坏 DDL 触发结构事务回滚并还原备份', () => {
  const dataDir = legacyDataDir('data-rollback');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');

  const brokenSchemaDir = path.join(workDir, 'schema-broken');
  fs.cpSync(schemaDir, brokenSchemaDir, { recursive: true });
  const broken = JSON.parse(JSON.stringify(manifest));
  broken.tables.zz_broken = { sql: 'CREATE TABLE "zz_broken" (', columns: [], indexes: [] };
  fs.writeFileSync(path.join(brokenSchemaDir, 'manifest.json'), JSON.stringify(broken, null, 2), 'utf8');

  let error;
  try {
    ensureSchema({ dbFile, dataDir, schemaDir: brokenSchemaDir });
  } catch (err) {
    error = err;
  }
  assert.ok(error, '应抛出错误');
  assert.equal(error.code, 'E_STRUCTURE_APPLY_FAILED');
  assert.ok(error.restored && error.restored.failedFile, '应返回恢复现场路径');
  assert.ok(fs.existsSync(error.restored.failedFile), '失败现场文件应存在');

  const db = new DatabaseSync(dbFile);
  try {
    assert.equal(tableCount(db), 52, '应回滚到迁移前 52 表');
    assert.equal(
      Number(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='zz_broken'").get().n),
      0
    );
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});

test('数据迁移：按台账执行且只执行一次', () => {
  // 使用独立清单目录，避免向共享 schemaDir 写入数据迁移清单而影响后续用例
  const dmSchemaDir = path.join(workDir, 'schema-dm');
  fs.cpSync(schemaDir, dmSchemaDir, { recursive: true });
  const dmDir = path.join(dmSchemaDir, 'data-migrations');
  fs.mkdirSync(dmDir, { recursive: true });
  fs.writeFileSync(
    path.join(dmDir, '0001_noop.sql'),
    "UPDATE settings SET value = value WHERE key = 'schema_version';\n",
    'utf8'
  );
  buildManifest({ templateFile: TEMPLATE, schemaFile: PRISMA, outDir: dmSchemaDir, schemaVersion: 8, quiet: true });

  const dataDir = path.join(workDir, 'data-dm');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');
  const first = ensureSchema({ dbFile, dataDir, schemaDir: dmSchemaDir });
  assert.equal(first.ok, true);
  assert.deepEqual(first.ran, ['0001_noop']);

  const ledger = (() => {
    const db = new DatabaseSync(dbFile);
    try {
      return Number(db.prepare("SELECT COUNT(*) AS n FROM data_migrations WHERE id='0001_noop' AND status='success'").get().n);
    } finally {
      db.close();
    }
  })();
  assert.equal(ledger, 1);

  const second = ensureSchema({ dbFile, dataDir, schemaDir: dmSchemaDir });
  assert.equal(second.ran.length, 0);
  assert.equal(second.backupFile, null);
});

test('T1 无库首装：复制模板、差异为 0、不产生备份、写入版本标记', () => {
  const dataDir = path.join(workDir, 'data-fresh');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');

  const result = ensureSchema({ dbFile, dataDir, schemaDir });
  assert.equal(result.ok, true);
  assert.equal(result.freshInstall, true);
  assert.equal(result.created.tables, 0);
  assert.equal(result.created.columns, 0);
  assert.equal(result.created.indexes, 0);
  assert.equal(result.backupFile, null);
  assert.deepEqual(backupFiles(dataDir), []);

  const db = new DatabaseSync(dbFile);
  try {
    assert.equal(tableCount(db), 85);
    assert.equal(diffSchema(manifest, readDbSchema(db)).isEmpty, true);
    assert.equal(Number(db.prepare("SELECT value FROM settings WHERE key='schema_version'").get().value), 8);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});

test('T3 有数据旧库：行数与字段值不变，新增列按默认值回填', () => {
  const dataDir = legacyDataDir('data-with-data');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');
  seedLegacyBusinessData(dbFile);

  let beforeCounts;
  {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      beforeCounts = snapshotCounts(db);
    } finally {
      db.close();
    }
  }

  const result = ensureSchema({ dbFile, dataDir, schemaDir });
  assert.equal(result.ok, true);

  const db = new DatabaseSync(dbFile);
  try {
    assert.equal(tableCount(db), 85);
    for (const [table, count] of Object.entries(beforeCounts)) {
      const sql =
        table === 'settings#legacy'
          ? "SELECT COUNT(*) AS n FROM settings WHERE key NOT LIKE 'schema_%'"
          : `SELECT COUNT(*) AS n FROM "${table}"`;
      assert.equal(Number(db.prepare(sql).get().n), count, `${table} 行数应保持不变`);
    }
    for (const table of ['customers_v1', 'plays', 'orders', 'order_items', 'schedules_v2', 'appointments']) {
      assert.equal(Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n), 1, `${table} 存量行应保留`);
    }

    const order = db.prepare("SELECT * FROM orders WHERE id='order_legacy_1'").get();
    assert.equal(order.order_no, 'SO-LEGACY-1');
    assert.equal(order.customer_name, '存量客户');
    assert.equal(order.total_amount, 12800);
    assert.equal(order.final_amount, 12000);
    assert.equal(order.archived_at, null, '新增 archived_at 应为 NULL');
    assert.equal(order.purge_after, null, '新增 purge_after 应为 NULL');

    const appt = db.prepare("SELECT * FROM appointments WHERE id='appt_legacy_1'").get();
    assert.equal(appt.appointment_no, 'AP-LEGACY-1');
    assert.equal(appt.phone, '13900000001');
    assert.equal(appt.ticket_count, 1, '新增 ticket_count 应回填默认值 1');
    assert.equal(appt.callback_status, 'pending', '新增 callback_status 应回填默认值 pending');
    assert.equal(appt.schedule_id, null);
    assert.equal(appt.callback_at, null);

    const sch = db.prepare("SELECT * FROM schedules_v2 WHERE id='sch_legacy_1'").get();
    assert.equal(sch.schedule_no, 'SCH-LEGACY-1');
    assert.equal(sch.venue_city, '天水市');
    assert.equal(sch.ticket_capacity, null, '新增 ticket_capacity 应为 NULL');
    assert.equal(sch.ticket_booked, 0, '新增 ticket_booked 应回填默认值 0');

    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});

test('T6 备份失败：不修改原库并返回 E_BACKUP_FAILED', () => {
  const dataDir = legacyDataDir('data-backup-fail');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');

  const originalExec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql, ...rest) {
    if (typeof sql === 'string' && /^\s*VACUUM\s+INTO/i.test(sql)) {
      const err = new Error('disk I/O error (simulated read-only backup dir)');
      err.code = 'SQLITE_IOERR';
      throw err;
    }
    return originalExec.call(this, sql, ...rest);
  };
  let error;
  try {
    ensureSchema({ dbFile, dataDir, schemaDir });
  } catch (err) {
    error = err;
  } finally {
    DatabaseSync.prototype.exec = originalExec;
  }

  assert.ok(error, '备份失败应抛出错误');
  assert.equal(error.code, 'E_BACKUP_FAILED');
  assert.deepEqual(backupFiles(dataDir), [], '不应留下备份文件');

  const db = new DatabaseSync(dbFile);
  try {
    assert.equal(tableCount(db), 52, '备份失败时结构不应被修改');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});

test('T7 磁盘不足：不修改原库并返回 E_DISK_SPACE', () => {
  const dataDir = legacyDataDir('data-disk-full');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');

  const originalStatfs = fs.statfsSync;
  fs.statfsSync = () => ({ bavail: 1, bsize: 4096 });
  let error;
  try {
    ensureSchema({ dbFile, dataDir, schemaDir });
  } catch (err) {
    error = err;
  } finally {
    fs.statfsSync = originalStatfs;
  }

  assert.ok(error, '磁盘不足应抛出错误');
  assert.equal(error.code, 'E_DISK_SPACE');
  assert.deepEqual(backupFiles(dataDir), []);

  const db = new DatabaseSync(dbFile);
  try {
    assert.equal(tableCount(db), 52, '磁盘检查失败时结构不应被修改');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});

test('T8 破坏性列：NOT NULL 且无默认值的非空表被拦截，原库不变', () => {
  const dataDir = legacyDataDir('data-destructive');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');

  const dir = path.join(workDir, 'schema-destructive');
  fs.cpSync(schemaDir, dir, { recursive: true });
  const destructive = JSON.parse(JSON.stringify(manifest));
  destructive.tables.roles.columns.push({ name: 'zz_required_note', type: 'TEXT', notnull: 1, dflt: null, pk: 0 });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(destructive, null, 2), 'utf8');

  let error;
  try {
    ensureSchema({ dbFile, dataDir, schemaDir: dir });
  } catch (err) {
    error = err;
  }

  assert.ok(error, '破坏性列应抛出错误');
  assert.equal(error.code, 'E_COLUMN_REBUILD_REQUIRED');
  assert.equal(error.meta.table, 'roles');
  assert.equal(error.meta.column, 'zz_required_note');
  assert.equal(error.meta.rows, 9, 'roles 存量 9 行应被识别');
  assert.deepEqual(backupFiles(dataDir), [], '预检阶段拦截不应产生备份');

  const db = new DatabaseSync(dbFile);
  try {
    assert.equal(tableCount(db), 52, '原库结构不应变化');
    const columns = db.prepare('PRAGMA table_info("roles")').all().map(c => c.name);
    assert.equal(columns.includes('zz_required_note'), false);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});

test('T9 升级后业务冒烟：Prisma 读取关键模型无 P2021', async () => {
  const dataDir = legacyDataDir('data-smoke');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');
  seedLegacyBusinessData(dbFile);

  const result = ensureSchema({ dbFile, dataDir, schemaDir });
  assert.equal(result.ok, true);

  const { createRequire } = require('module');
  const serverRequire = createRequire(path.join(APP_ROOT, '..', 'server', 'package.json'));
  const { PrismaClient } = serverRequire('@prisma/client');
  const url = `file:${dbFile.split(path.sep).join('/')}`;
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const models = [
      ['登录/账号', () => prisma.accountsV2.findMany({ take: 1 })],
      ['角色权限', () => prisma.role.findMany({ take: 1 })],
      ['剧目列表', () => prisma.play.findMany({ take: 1 })],
      ['排期', () => prisma.scheduleV2.findMany({ take: 1 })],
      ['预约', () => prisma.appointment.findMany({ take: 1 })],
      ['订单', () => prisma.order.findMany({ take: 1 })],
      ['工资规则', () => prisma.wageRulesV1.findMany({ take: 1 })],
      ['同步 worker', () => prisma.ticketWxSyncTaskV1.findMany({ take: 1 })]
    ];
    for (const [name, run] of models) {
      try {
        await run();
      } catch (err) {
        assert.fail(`${name}模型查询失败：${err.code || ''} ${err.message}`);
      }
    }
    const version = await prisma.setting.findUnique({ where: { key: 'schema_version' } });
    assert.ok(version, '应能读取 schema_version 设置');
    assert.equal(Number(version.value), 8);
  } finally {
    await prisma.$disconnect();
  }
});

test('T10 旧版本回退：旧表/旧列在新库中仍可读，旧写法可写入', () => {
  const dataDir = legacyDataDir('data-downgrade');
  const dbFile = path.join(dataDir, 'db', 'qaxqjt.db');
  seedLegacyBusinessData(dbFile);

  let beforeSchema;
  {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      beforeSchema = readDbSchema(db);
    } finally {
      db.close();
    }
  }

  const result = ensureSchema({ dbFile, dataDir, schemaDir });
  assert.equal(result.ok, true);

  const quote = name => `"${String(name).replace(/"/g, '""')}"`;
  const db = new DatabaseSync(dbFile);
  try {
    const afterSchema = readDbSchema(db);
    for (const [table, before] of Object.entries(beforeSchema.tables)) {
      const current = afterSchema.tables[table];
      assert.ok(current, `旧表 ${table} 应仍存在`);
      const legacyColumns = before.columns.map(c => c.name);
      for (const column of legacyColumns) {
        assert.ok(current.columns.some(c => c.name === column), `旧列 ${table}.${column} 应保留`);
      }
      // 按旧列集合执行查询：新增表/列不会影响旧版 SQL
      db.prepare(`SELECT ${legacyColumns.map(quote).join(', ')} FROM ${quote(table)} LIMIT 1`).all();
    }

    // 旧版只写旧列，新增列依靠默认值/NULL 正常落库
    const now = Date.now();
    const iso = new Date(now).toISOString();
    db.prepare('INSERT INTO plays (id, title, updated_at, _ts) VALUES (?, ?, ?, ?)').run('play_old_app', '旧版写入剧目', iso, now);
    const row = db.prepare("SELECT title, status FROM plays WHERE id='play_old_app'").get();
    assert.equal(row.title, '旧版写入剧目');
    assert.equal(row.status, 'active', '旧写法应命中新列默认值');

    assert.equal(tableCount(db), 85);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});
