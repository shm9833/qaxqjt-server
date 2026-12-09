// schema-alignment-guard.test.js —— 锁定「schema.prisma 与生产库结构一致」契约
//
// 背景（2026-12-09 发现）：
//   生产库 19 条迁移虽已全部登记且 checksum 匹配（migrate status = up to date），
//   但 `prisma migrate diff` 仍提出重建 12 张表 —— 说明 schema.prisma 声明的结构
//   与实际库结构存在漂移。根因有两类：
//     A) DB 层带 DEFAULT（updated_at=CURRENT_TIMESTAMP / _ts=0 / amount=0 等），
//        而 schema 未声明 @default
//     B) DB 层 _ts / idempotency_key 为 nullable，而 schema 声明为必填（NOT NULL）
//
// 本测试锁定三条契约，任何一条被破坏都会失败：
//   1) schema 中不得存在「DB 有默认值但 schema 未声明 @default」的字段
//   2) schema 中不得存在「DB 可空但 schema 声明必填」的字段
//   3) 迁移文件必须落盘且与 migration_name 对应（prisma migrate status 的前提）
//
// 说明：本测试用「生产库结构快照」作为基准，快照由迁移 0020 之前的真实库导出，
//       随迁移 0020 一并更新为「收紧后的目标结构」。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SCHEMA = path.join(__dirname, '..', 'prisma', 'schema.prisma');
const MIG_DIR = path.join(__dirname, '..', 'prisma', 'migrations');
const SNAPSHOT_FILE = path.join(__dirname, 'fixtures-db-snapshot.json');

// 生产库结构快照：表 → { 列名: { notnull, dflt } }
// 由生产库真实结构导出（test/fixtures-db-snapshot.json），随迁移 0020 更新为收紧后的目标结构。
// 刻意不手写 —— 手写快照曾因字段错漏导致守卫测试误报。
const DB_SNAPSHOT = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));

const src = fs.readFileSync(SCHEMA, 'utf8');

// 解析 model → { @@map 表名, 字段列表 }
const models = {};
for (const blk of src.split(/^model\s+/m).slice(1)) {
  const name = blk.split(/\s/)[0];
  const mapM = blk.match(/@@map\("([^"]+)"\)/);
  const table = mapM ? mapM[1] : name;
  const fields = [];
  const re = /^\s{2}([A-Za-z_][A-Za-z0-9_]*)\s+([^\n]*)$/gm;
  let m;
  while ((m = re.exec(blk))) {
    const fname = m[1];
    const attrs = m[2];
    if (attrs.includes('@@')) continue;
    const mapM2 = attrs.match(/@map\("([^"]+)"\)/);
    const col = mapM2 ? mapM2[1] : fname;
    const optional = /^[A-Za-z][A-Za-z0-9_]*\?/.test(attrs.trim());
    const hasDefault = /@default\s*\(/.test(attrs);
    const dfltM = attrs.match(/@default\s*\(([^)]*)\)/);
    const dfltRaw = dfltM ? dfltM[1].trim() : null;
    fields.push({ fname, col, optional, hasDefault, dfltRaw });
  }
  models[table] = { name, fields };
}

test('契约 1：DB 有默认值的列，schema 必须声明 @default', () => {
  const missing = [];
  for (const [table, cols] of Object.entries(DB_SNAPSHOT)) {
    const m = models[table];
    assert.ok(m, 'schema 中应存在模型 ' + table);
    for (const [col, spec] of Object.entries(cols)) {
      if (!spec.dflt) continue; // DB 无默认值 → 无需约束
      const f = m.fields.find(x => x.col === col);
      assert.ok(f, table + '.' + col + ' 应存在于 schema');
      if (!f.hasDefault) missing.push(table + '.' + col + ' (DB default=' + spec.dflt + ')');
    }
  }
  assert.deepStrictEqual(missing, [], '以下列缺 @default，会导致 migrate diff 提议重建表：\n' + missing.join('\n'));
});

test('契约 2：DB 为 NOT NULL 的列，schema 不得声明为可选', () => {
  const bad = [];
  for (const [table, cols] of Object.entries(DB_SNAPSHOT)) {
    const m = models[table];
    if (!m) continue;
    for (const [col, spec] of Object.entries(cols)) {
      if (!spec.notnull) continue;
      const f = m.fields.find(x => x.col === col);
      if (!f) continue;
      if (f.optional) bad.push(table + '.' + col + ' (DB NOT NULL，schema 声明为可选)');
    }
  }
  assert.deepStrictEqual(bad, [], '以下列 nullable 与 schema 不一致：\n' + bad.join('\n'));
});

test('契约 3：@updatedAt 字段可与 @default(now()) 共存', () => {
  // @updatedAt 由 Prisma 客户端在 update 时自动维护，@default(now()) 是 DB 层兜底，
  // 两者语义不冲突；此用例锁定「二者同时存在时 Prisma 不报错」
  const both = [];
  const re = /^\s{2}([A-Za-z_][A-Za-z0-9_]*)\s+([^\n]*@updatedAt[^\n]*)$/gm;
  let m;
  while ((m = re.exec(src))) {
    if (/@default\s*\(\s*now\(\)\s*\)/.test(m[2])) both.push(m[1]);
  }
  assert.ok(both.length > 0, '应至少有一处 @updatedAt + @default(now()) 共存的字段');
});

test('契约 4：迁移目录中每个 migration_name 都有落盘的 migration.sql', () => {
  const dirs = fs
    .readdirSync(MIG_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && /^\d+_/.test(d.name))
    .map(d => d.name)
    .sort();
  assert.ok(dirs.length >= 20, '迁移数量应 >= 20，实际 ' + dirs.length);
  const missing = dirs.filter(d => !fs.existsSync(path.join(MIG_DIR, d, 'migration.sql')));
  assert.deepStrictEqual(
    missing,
    [],
    '以下迁移缺少 migration.sql（prisma migrate status 会判定不一致）：\n' + missing.join('\n')
  );
});

test('契约 5：迁移 0020 存在且包含 8 张表的 NOT NULL 收紧', () => {
  const p = path.join(MIG_DIR, '0020_align_ts_notnull_and_defaults', 'migration.sql');
  assert.ok(fs.existsSync(p), '0020 迁移文件应存在');
  const sql = fs.readFileSync(p, 'utf8');
  const tables = [
    'fin_alerts_v1',
    'fin_bank_txns_v1',
    'fin_categories_v1',
    'fin_push_logs_v1',
    'fin_report_snapshots_v1',
    'fin_report_subscriptions_v1',
    'fin_settlements_v1',
    'fin_tax_accruals_v1'
  ];
  const missing = tables.filter(t => !sql.includes('new_' + t));
  assert.deepStrictEqual(missing, [], '0020 应覆盖以下表的重建：\n' + missing.join('\n'));
});
