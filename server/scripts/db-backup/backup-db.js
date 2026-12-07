'use strict';
/**
 * scripts/db-backup/backup-db.js —— SQLite 一致性定时备份
 *
 * 用法：
 *   node backup-db.js --dry-run        只读预演（临时目录做能力探测，用完即删）
 *   node backup-db.js --apply         生成备份 + 校验 + 记录 + 清理过期
 *   node backup-db.js --verify <file> 校验指定备份文件
 *   node backup-db.js --prune         仅按保留策略清理
 *
 * 安全边界：
 *   - 只在 C:\qaxqjt-server\backups\db\ 下创建/删除 ^qaxqjt-prod-\d{8}-\d{6}\.db$ 文件；
 *   - 绝不触碰 prisma\ 下已有的 .bak-* / schema.prisma.bak-*；
 *   - 不改 .env、不重启服务、不动数据库业务数据。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const cp = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const DB = path.join(ROOT, 'prisma', 'prod.db');
const OUT = path.join(ROOT, 'backups', 'db');
const MANIFEST = path.join(OUT, 'backup-manifest.jsonl');
const LOG = path.join(OUT, 'backup.log');
const KEEP_DAYS = 14;
const KEEP_MAX = 30;
const NAME_RE = /^qaxqjt-prod-\d{8}-\d{6}\.db$/;
const PREFIX = 'qaxqjt-prod-';

const args = process.argv.slice(2);
const mode = args.find(a => ['--dry-run', '--apply', '--verify', '--prune'].includes(a)) || '--dry-run';

function out(tag, v) {
  console.log('[' + tag + '] ' + v);
}
function fwd(p) {
  return p.replace(/\\/g, '/');
}
function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return (
    '' +
    d.getFullYear() +
    p(d.getMonth() + 1) +
    p(d.getDate()) +
    '-' +
    p(d.getHours()) +
    p(d.getMinutes()) +
    p(d.getSeconds())
  );
}
function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}
function sqliteCli() {
  try {
    const s = cp.execSync('where sqlite3', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return (s.split(/\r?\n/).find(l => /sqlite3\.exe/i.test(l)) || '').trim() || null;
  } catch (e) {
    return null;
  }
}
function freeBytes() {
  try {
    const s = fs.statfsSync(ROOT);
    return s.bavail * s.bsize;
  } catch (e) {
    return null;
  }
}

try {
  require(path.join(ROOT, 'node_modules', 'dotenv')).config({ path: path.join(ROOT, '.env') });
} catch (e) {
  out('DOTENV', 'WARN ' + e.message);
}
const prisma = require(path.join(ROOT, 'src', 'utils', 'prisma.js'));
const { PrismaClient } = require(path.join(ROOT, 'node_modules', '@prisma/client'));

async function precheck() {
  const v = await prisma.$queryRawUnsafe('SELECT sqlite_version() AS v');
  const jm = await prisma.$queryRawUnsafe('PRAGMA journal_mode');
  const ig = await prisma.$queryRawUnsafe('PRAGMA integrity_check');
  const c = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n FROM accounts_v2');
  return {
    sqliteVer: String(v[0].v),
    journal: String(Object.values(jm[0])[0]),
    integrity: String(Object.values(ig[0])[0]),
    accounts: Number(c[0].n)
  };
}

/** 用新 PrismaClient 打开备份文件做完整性 + 行数校验 */
async function verifyFile(file) {
  // datasource url 必须是绝对路径：相对路径会以 schema.prisma 目录为基准解析，
  // 导致打不开备份文件并静默降级成 header-only（假绿）。
  const abs = path.resolve(file);
  let client = null;
  try {
    client = new PrismaClient({ datasources: { db: { url: 'file:' + fwd(abs) } } });
    const ig = await client.$queryRawUnsafe('PRAGMA integrity_check');
    const c = await client.$queryRawUnsafe('SELECT COUNT(*) AS n FROM accounts_v2');
    return { integrity: String(Object.values(ig[0])[0]), accounts: Number(c[0].n) };
  } catch (e) {
    const head = fs.readFileSync(abs).subarray(0, 16).toString('ascii');
    return {
      integrity: head.indexOf('SQLite format 3') === 0 ? 'header-only' : 'BAD_HEADER',
      accounts: null,
      note: 'PrismaClient datasource override unavailable: ' + e.message.slice(0, 100)
    };
  } finally {
    if (client) {
      try {
        await client.$disconnect();
      } catch (_e) {}
    }
  }
}

/** 在系统临时目录做全链路能力探测，用完即删，不污染生产目录 */
async function probe() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qaxqjt-bk-probe-'));
  const target = path.join(tmp, 'probe.db');
  let method = null;
  let err = null;
  let result = { integrity: 'n/a', accounts: null };
  let size = 0;
  try {
    try {
      await prisma.$executeRawUnsafe("VACUUM INTO '" + fwd(target) + "'");
      method = 'VACUUM INTO';
    } catch (e) {
      err = e.message;
    }
    if (!method) {
      const cli = sqliteCli();
      if (cli) {
        try {
          cp.execFileSync(cli, [DB, '.backup "' + fwd(target) + '"'], { stdio: 'pipe', timeout: 120000 });
          method = 'sqlite3 .backup';
        } catch (e2) {
          err = e2.message;
        }
      }
    }
    if (method) {
      result = await verifyFile(target);
      size = fs.statSync(target).size;
    }
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      out('PROBE_CLEANUP', 'WARN ' + e.message);
    }
  }
  return { method, err, size, integrity: result.integrity, accounts: result.accounts, note: result.note || '' };
}

function prune() {
  if (!fs.existsSync(OUT)) return [];
  const now = Date.now();
  const files = fs
    .readdirSync(OUT)
    .filter(f => NAME_RE.test(f))
    .map(f => ({ f, t: fs.statSync(path.join(OUT, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  const removed = [];
  files.forEach((it, i) => {
    const tooOld = now - it.t > KEEP_DAYS * 86400000;
    if (tooOld || i >= KEEP_MAX) {
      fs.rmSync(path.join(OUT, it.f), { force: true });
      removed.push(it.f);
    }
  });
  return removed;
}

async function dryRun() {
  out('MODE', 'DRY_RUN — 不写正式备份、不建计划任务、不改任何配置');
  const p = await precheck();
  out('ENV', 'node=' + process.version + ' sqlite=' + p.sqliteVer + ' journal_mode=' + p.journal);
  const wal = fs.existsSync(DB + '-wal') ? fs.statSync(DB + '-wal').size : 0;
  out(
    'SOURCE',
    'db=' +
      DB +
      ' size=' +
      fs.statSync(DB).size +
      'B wal=' +
      wal +
      'B integrity=' +
      p.integrity +
      ' accounts_v2=' +
      p.accounts
  );
  const fb = freeBytes();
  out('DISK', fb ? (fb / 1024 / 1024 / 1024).toFixed(2) + ' GB free' : 'unavailable');
  out('SQLITE_CLI', sqliteCli() || 'not found');
  const pr = await probe();
  out(
    'PROBE',
    'method=' +
      (pr.method || 'UNAVAILABLE') +
      ' integrity=' +
      pr.integrity +
      ' accounts=' +
      pr.accounts +
      ' probeSize=' +
      pr.size +
      'B tmp_removed=true' +
      (pr.err ? ' err=' + String(pr.err).slice(0, 120) : '') +
      (pr.note ? ' note=' + pr.note.slice(0, 120) : '')
  );
  out('BACKEND', pr.method || 'NONE — 需改用 checkpoint+copy 兜底方案');
  out('TARGET_EXAMPLE', path.join(OUT, PREFIX + stamp() + '.db'));
  out('VERIFY_PLAN', 'PRAGMA integrity_check + accounts_v2 行数比对 + SHA256');
  out('RETENTION', 'keep ' + KEEP_DAYS + ' days / max ' + KEEP_MAX + ' files; only ' + NAME_RE + ' in backups\\db');
  out('MANIFEST', MANIFEST);
  out('LOG', LOG);
  out(
    'TASK_CMD',
    'schtasks /create /tn "QaxqjtDbBackup" /tr "\\"C:\\nodejs\\node.exe\\" C:\\qaxqjt-server\\scripts\\db-backup\\backup-db.js --apply" /sc DAILY /st 04:00 /ru SYSTEM /f'
  );
  out('DRY_RUN_OK', pr.method ? 'backend verified; ready for --apply' : 'BACKEND_UNAVAILABLE');
  process.exit(pr.method ? 0 : 2);
}

async function apply() {
  const p = await precheck();
  if (p.integrity !== 'ok') {
    out('ABORT', 'source integrity=' + p.integrity);
    process.exit(1);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const target = path.join(OUT, PREFIX + stamp() + '.db');
  if (fs.existsSync(target)) {
    out('ABORT', 'target already exists: ' + target);
    process.exit(1);
  }
  let method;
  const cli = sqliteCli();
  if (cli) {
    cp.execFileSync(cli, [DB, '.backup "' + fwd(target) + '"'], { stdio: 'pipe', timeout: 180000 });
    method = 'sqlite3 .backup';
  } else {
    await prisma.$executeRawUnsafe("VACUUM INTO '" + fwd(target) + "'");
    method = 'VACUUM INTO';
  }
  const v = await verifyFile(target);
  // 只有真正跑过 PRAGMA integrity_check + 行数比对才算有效备份；
  // header-only 是降级结果，不允许写进 manifest 造成假绿。
  if (v.integrity !== 'ok' || v.accounts === null) {
    out(
      'ABORT',
      'backup verify degraded: integrity=' +
        v.integrity +
        ' accounts=' +
        v.accounts +
        '; file kept for inspection: ' +
        target
    );
    process.exit(1);
  }
  const st = fs.statSync(target);
  const rec = {
    ts: new Date().toISOString(),
    file: path.basename(target),
    size: st.size,
    sha256: sha256(target),
    method: method,
    integrity: v.integrity,
    accounts_v2: v.accounts,
    sourceAccounts: p.accounts
  };
  fs.appendFileSync(MANIFEST, JSON.stringify(rec) + '\n', 'utf8');
  const removed = prune();
  fs.appendFileSync(
    LOG,
    '[' +
      rec.ts +
      '] ' +
      rec.file +
      ' ' +
      rec.size +
      'B sha=' +
      rec.sha256.slice(0, 12) +
      ' method=' +
      method +
      ' integrity=' +
      v.integrity +
      ' accounts=' +
      v.accounts +
      ' pruned=' +
      removed.length +
      '\n',
    'utf8'
  );
  out('BACKUP_OK', JSON.stringify(rec));
  out('PRUNED', String(removed.length) + (removed.length ? ' :: ' + removed.join(', ') : ''));
  process.exit(0);
}

async function verifyOnly() {
  const f = args[args.indexOf('--verify') + 1];
  if (!f || !fs.existsSync(f)) {
    out('ABORT', 'backup file missing');
    process.exit(1);
  }
  const v = await verifyFile(f);
  out(
    'VERIFY',
    JSON.stringify({
      file: f,
      size: fs.statSync(f).size,
      sha256: sha256(f),
      integrity: v.integrity,
      accounts_v2: v.accounts,
      note: v.note || ''
    })
  );
  if (v.integrity !== 'ok' || v.accounts === null) {
    out('VERIFY_FAIL', '独立校验未完成完整性/行数比对' + (v.note ? ' :: ' + v.note : ''));
    process.exit(1);
  }
  process.exit(0);
}

(async () => {
  try {
    if (mode === '--dry-run') await dryRun();
    else if (mode === '--apply') await apply();
    else if (mode === '--prune') {
      const removed = prune();
      out('PRUNED', String(removed.length) + (removed.length ? ' :: ' + removed.join(', ') : ''));
      process.exit(0);
    } else await verifyOnly();
  } catch (e) {
    out('ERROR', e.message);
    try {
      await prisma.$disconnect();
    } catch (_e) {}
    process.exit(1);
  }
})();
