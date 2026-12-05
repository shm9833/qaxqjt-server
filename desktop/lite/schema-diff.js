'use strict';

/**
 * desktop/lite/schema-diff.js —— SQLite 结构读取与差异比较（P0）
 *
 * 职责：
 *   - readDbSchema(db)       读取 sqlite_master + PRAGMA，得到结构快照
 *   - diffSchema(manifest, actual)  计算“目标结构 - 实际结构”的缺失项与告警
 *   - affinity(type)         SQLite 类型亲和性归一化（只用于告警比较，不用于改结构）
 *
 * 约束：
 *   - 只依赖调用方传入的 node:sqlite DatabaseSync，不在此处创建连接
 *   - 自动迁移只关心“缺失”，多余结构仅作为 warnings，绝不删除
 */
const crypto = require('crypto');

/** 双引号包裹标识符（表名/列名来自 sqlite_master 与 manifest，含引号时按 SQL 规则转义） */
function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/** SQLite 类型亲和性（https://www.sqlite.org/datatype3.html#affinity） */
function affinity(type) {
  const t = String(type || '').toUpperCase();
  if (t.includes('INT')) return 'INTEGER';
  if (t.includes('CHAR') || t.includes('CLOB') || t.includes('TEXT')) return 'TEXT';
  if (t.includes('BLOB') || t === '') return 'BLOB';
  if (t.includes('REAL') || t.includes('FLOA') || t.includes('DOUB')) return 'REAL';
  return 'NUMERIC';
}

/** 表结构指纹：列（顺序、名称、类型、非空、默认值、主键）+ 索引（名称、唯一） */
function tableSignature(table) {
  const cols = (table.columns || []).map(c => [c.name, String(c.type || ''), Number(c.notnull || 0), c.dflt == null ? null : String(c.dflt), Number(c.pk || 0)]);
  const idx = (table.indexes || []).map(i => [i.name, Number(i.unique || 0)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return crypto.createHash('sha256').update(JSON.stringify({ cols, idx })).digest('hex');
}

/**
 * 读取整库结构快照
 * @returns {{tables: Object<string, {sql: string, columns: Array, indexes: Array, signature: string}>, triggers: Array, views: Array}}
 */
function readDbSchema(db) {
  const master = db
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")
    .all();

  const indexSql = new Map();
  const triggers = [];
  const views = [];
  for (const row of master) {
    if (row.type === 'index') indexSql.set(row.name, row.sql);
    else if (row.type === 'trigger') triggers.push({ name: row.name, table: row.tbl_name, sql: row.sql });
    else if (row.type === 'view') views.push({ name: row.name, sql: row.sql });
  }

  const tables = {};
  for (const row of master) {
    if (row.type !== 'table') continue;
    const columns = db
      .prepare(`PRAGMA table_info(${quoteIdent(row.name)})`)
      .all()
      .map(c => ({
        name: c.name,
        type: c.type || '',
        notnull: Number(c.notnull || 0),
        dflt: c.dflt_value == null ? null : String(c.dflt_value),
        pk: Number(c.pk || 0)
      }));
    const indexes = [];
    for (const ix of db.prepare(`PRAGMA index_list(${quoteIdent(row.name)})`).all()) {
      if (String(ix.name).startsWith('sqlite_autoindex_')) continue;
      const sql = indexSql.get(ix.name);
      if (!sql) continue;
      indexes.push({ name: ix.name, unique: Number(ix.unique || 0), origin: ix.origin || '', sql });
    }
    const table = { sql: row.sql, columns, indexes };
    table.signature = tableSignature(table);
    tables[row.name] = table;
  }

  return { tables, triggers, views };
}

/**
 * 计算目标（manifest）相对实际库的差异
 * @param {{tables: Object}} manifest
 * @param {{tables: Object}} actual
 */
function diffSchema(manifest, actual) {
  const missingTables = [];
  const missingColumns = {};
  const missingIndexes = {};
  const extraTables = [];
  const extraColumns = {};
  const warnings = [];

  const targetTables = (manifest && manifest.tables) || {};
  const actualTables = (actual && actual.tables) || {};

  for (const [name, target] of Object.entries(targetTables)) {
    const current = actualTables[name];
    if (!current) {
      missingTables.push(name);
      continue;
    }

    const currentCols = new Map(current.columns.map(c => [c.name, c]));
    for (const col of target.columns || []) {
      const cur = currentCols.get(col.name);
      if (!cur) {
        (missingColumns[name] = missingColumns[name] || []).push(col);
        continue;
      }
      if (affinity(cur.type) !== affinity(col.type)) {
        warnings.push({ code: 'COLUMN_TYPE_DRIFT', table: name, column: col.name, actual: cur.type, expected: col.type });
      }
      if (Number(cur.notnull || 0) !== Number(col.notnull || 0)) {
        warnings.push({ code: 'COLUMN_NOTNULL_DRIFT', table: name, column: col.name, actual: Number(cur.notnull || 0), expected: Number(col.notnull || 0) });
      }
      if (Number(cur.pk || 0) !== Number(col.pk || 0)) {
        warnings.push({ code: 'COLUMN_PK_DRIFT', table: name, column: col.name, actual: Number(cur.pk || 0), expected: Number(col.pk || 0) });
      }
    }
    for (const col of current.columns) {
      if (!(target.columns || []).some(c => c.name === col.name)) {
        (extraColumns[name] = extraColumns[name] || []).push(col.name);
      }
    }

    const currentIdx = new Map(current.indexes.map(i => [i.name, i]));
    for (const idx of target.indexes || []) {
      if (!currentIdx.has(idx.name)) {
        (missingIndexes[name] = missingIndexes[name] || []).push(idx);
      }
    }
    for (const idx of current.indexes) {
      if (!(target.indexes || []).some(i => i.name === idx.name)) {
        warnings.push({ code: 'EXTRA_INDEX', table: name, index: idx.name });
      }
    }
  }

  for (const name of Object.keys(actualTables)) {
    if (!targetTables[name]) extraTables.push(name);
  }

  const missingColumnCount = Object.values(missingColumns).reduce((n, list) => n + list.length, 0);
  const missingIndexCount = Object.values(missingIndexes).reduce((n, list) => n + list.length, 0);

  return {
    missingTables,
    missingColumns,
    missingIndexes,
    extraTables,
    extraColumns,
    warnings,
    counts: {
      tables: missingTables.length,
      columns: missingColumnCount,
      indexes: missingIndexCount,
      extraTables: extraTables.length,
      warnings: warnings.length
    },
    isEmpty: missingTables.length === 0 && missingColumnCount === 0 && missingIndexCount === 0
  };
}

module.exports = {
  quoteIdent,
  affinity,
  tableSignature,
  readDbSchema,
  diffSchema
};
