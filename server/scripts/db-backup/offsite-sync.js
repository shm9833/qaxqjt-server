'use strict';
/**
 * offsite-sync.js —— 数据库备份异地副本（生产 1.14.106.173 -> 本机）
 *
 * 背景：生产 QaxqjtDbBackup 每天 04:00 用 VACUUM INTO 生成 WAL 一致性快照，
 * 但备份与源库同盘，磁盘故障会一起丢。本脚本复用现成的 qaxqjt-prod SSH 通道
 * （公钥认证、无需新增任何凭据），把「最新一份且 integrity=ok」的备份拉到本机。
 *
 * 模式：
 *   --dry-run   只读预演：连远端列目录/读 manifest、探测 scp 可用性、展示计划。
 *               不传备份文件、不写任何文件（含 manifest/log/.part）、不建计划任务。
 *               dry-run 中唯一一次写是系统临时目录里的 scp 探针，用完立即删除。
 *   --apply     下载 -> SHA256/大小/SQLite 头校验 -> 原子落盘 -> 留痕 -> 按策略清理。
 *   --status    查看本机已有副本与最近同步时间。
 *
 * 安全边界（务必保留）：
 *   - 远端命令只读（cd / type / dir / if exist），绝不删除或修改生产任何文件；
 *     生产侧备份清理由 QaxqjtDbBackup 自己负责。
 *   - 本机写入仅限 --out 目录内的 qaxqjt-prod-*.db、*.part、offsite-manifest.jsonl、
 *     offsite-sync.log；清理只删严格匹配 /^qaxqjt-prod-\d{8}-\d{6}\.db$/ 的文件。
 *   - 不碰 .env、数据库、PM2、计划任务以外的任何配置。
 *
 * 校验依据：远端 backup-manifest.jsonl 里每条记录都是生产侧 --apply 时
 * 用独立 Prisma 连接跑完 integrity_check + accounts_v2 行数比对后才写入的，
 * 所以本地只需比对 SHA256 与 size 即可等价于复核生产侧校验结果。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const HOST = 'qaxqjt-prod';
const REMOTE_ROOT = 'C:/qaxqjt-server';
const REMOTE_SUB = 'backups/db';
const MANIFEST_NAME = 'backup-manifest.jsonl';
const NAME_RE = /^qaxqjt-prod-\d{8}-\d{6}\.db$/;
const SHA_RE = /^[0-9a-f]{64}$/i;
// 注意：__dirname 随部署位置变化。脚本入仓到 server/scripts/db-backup 后，
// 默认路径会指向仓库根，因此正式运行一律显式传 --out（或设 QAXQJT_OFFSITE_OUT），
// 避免备份副本混进代码仓库被误提交。
const DEFAULT_LOCAL = process.env.QAXQJT_OFFSITE_OUT
  ? path.resolve(process.env.QAXQJT_OFFSITE_OUT)
  : path.resolve(__dirname, '../../..', 'offsite-backups');

const args = process.argv.slice(2);
const has = f => args.includes(f);
const val = (f, d) => {
  const i = args.indexOf(f);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d;
};
const MODE = has('--apply') ? 'apply' : has('--status') ? 'status' : 'dry-run';
const OUT = path.resolve(val('--out', DEFAULT_LOCAL));
const KEEP_DAYS = Number(val('--keep-days', 30));
const MAX_FILES = Number(val('--max-files', 40));
const MIN_INTERVAL_H = Number(val('--min-interval-hours', 20));
// 默认等价于每次 --apply 都带 --force：忽略 20h 时间节流。
// 去重交给后面的 SKIP_ALREADY_HAVE（按远端最新那份是否同名同 SHA 判断），比按墙钟时间更准；
// 否则生产 04:00 出新备份后，会被 87 分钟前的那次同步挡住，异地副本 RPO 被拉长到近 20h。
// 如需恢复原节流行为，显式传 --respect-throttle（窗口仍可用 --min-interval-hours 调整）。
const FORCE = !has('--respect-throttle');
const LOCAL_MANIFEST = path.join(OUT, 'offsite-manifest.jsonl');
const LOCAL_LOG = path.join(OUT, 'offsite-sync.log');

function out(tag, msg) {
  console.log('[' + tag + '] ' + msg);
}
function fail(tag, msg) {
  out(tag, msg);
  process.exit(1);
}
function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}
function clean(buf) {
  // 远端 cmd 输出可能夹带 UTF-16 空字节；我们的内容全 ASCII，直接剔除即可
  return buf.toString('utf8').replace(/\0/g, '');
}
function ssh(remoteCmd, timeoutMs) {
  return clean(
    execFileSync(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ConnectionAttempts=2', HOST, remoteCmd],
      { timeout: timeoutMs || 40000, stdio: ['ignore', 'pipe', 'pipe'] }
    )
  );
}
function toMsys(p) {
  const s = p.split(path.sep).join('/');
  const m = /^([A-Za-z]):\/(.*)$/.exec(s);
  return m ? '/' + m[1].toLowerCase() + '/' + m[2] : s;
}
function localArg(p, style) {
  const s = p.split(path.sep).join('/');
  return style === 'msys' ? toMsys(p) : s;
}
function scp(remoteRel, localPath, style, timeoutMs) {
  execFileSync(
    'scp',
    [
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=20',
      '-o',
      'ConnectionAttempts=2',
      HOST + ':' + REMOTE_ROOT + '/' + REMOTE_SUB + '/' + remoteRel,
      localArg(localPath, style)
    ],
    { timeout: timeoutMs || 180000, stdio: ['ignore', 'pipe', 'pipe'] }
  );
}
function fwd(p) {
  return p.split(path.sep).join('/');
}

/** 远端只读：取 manifest 文本 + 备份文件名列表 */
function remoteState() {
  const raw = ssh(
    'cd /d C:\\qaxqjt-server & echo ===MANIFEST=== & type backups\\db\\' +
      MANIFEST_NAME +
      ' & echo ===FILES=== & dir /b backups\\db\\qaxqjt-prod-*.db'
  );
  const mi = raw.indexOf('===MANIFEST===');
  const fi = raw.indexOf('===FILES===');
  if (mi < 0 || fi < 0) fail('ABORT_REMOTE', '远端输出分段缺失，原始输出：' + raw.slice(0, 300));
  const manifestText = raw.slice(mi + '===MANIFEST==='.length, fi);
  const filesText = raw.slice(fi + '===FILES==='.length);
  const records = manifestText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => {
      try {
        return JSON.parse(l);
      } catch (_e) {
        return null;
      }
    })
    .filter(Boolean);
  const files = filesText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(n => NAME_RE.test(n));
  return { records, files };
}

/** 选最新一条 integrity=ok 且 sha/size 合法、远端文件仍在的记录 */
function pickLatest(state) {
  const ok = state.records.filter(
    r =>
      r.integrity === 'ok' &&
      NAME_RE.test(String(r.file || '')) &&
      SHA_RE.test(String(r.sha256 || '')) &&
      Number(r.size) > 0
  );
  if (!ok.length) fail('ABORT_MANIFEST', '远端 manifest 无 integrity=ok 的有效记录');
  // manifest 是 append-only，按 ts 兜底排序，避免行序异常
  ok.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
  const rec = ok[ok.length - 1];
  if (!state.files.includes(rec.file)) {
    fail('ABORT_MISSING', '最新记录 ' + rec.file + ' 不在远端文件列表中（可能已被清理）');
  }
  return rec;
}

function localFiles() {
  if (!fs.existsSync(OUT)) return [];
  return fs
    .readdirSync(OUT)
    .filter(n => NAME_RE.test(n))
    .map(n => {
      const p = path.join(OUT, n);
      const st = fs.statSync(p);
      return { name: n, path: p, size: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}
function lastSyncTs() {
  if (!fs.existsSync(LOCAL_MANIFEST)) return null;
  const lines = fs.readFileSync(LOCAL_MANIFEST, 'utf8').split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const r = JSON.parse(lines[i]);
      if (r.result === 'OK' && r.ts) return Date.parse(r.ts);
    } catch (_e) {
      /* 跳过坏行 */
    }
  }
  return null;
}
function diskFree() {
  try {
    const s = fs.statfsSync(fs.existsSync(OUT) ? OUT : path.dirname(OUT));
    return Math.round(((Number(s.bavail) * Number(s.bsize)) / 1024 / 1024 / 1024) * 100) / 100;
  } catch (_e) {
    return null;
  }
}
function prunePlan(files) {
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  return files.filter((f, i) => i >= MAX_FILES || f.mtime < cutoff);
}
function writeRecords(rec, localPath, style) {
  fs.mkdirSync(OUT, { recursive: true });
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    result: 'OK',
    remoteFile: rec.file,
    localFile: fwd(localPath),
    size: rec.size,
    sha256: rec.sha256,
    method: rec.method || '',
    sourceIntegrity: rec.integrity,
    pathStyle: style
  });
  fs.appendFileSync(LOCAL_MANIFEST, line + '\n', 'utf8');
  fs.appendFileSync(
    LOCAL_LOG,
    '[' +
      new Date().toISOString() +
      '] SYNC_OK ' +
      rec.file +
      ' ' +
      rec.size +
      'B sha=' +
      rec.sha256.slice(0, 12) +
      ' style=' +
      style +
      '\n',
    'utf8'
  );
}

/** dry-run：探测 scp 目标路径写法，探针文件用完即删 */
function probeScpStyle() {
  const probe = path.join(os.tmpdir(), 'qaxqjt-offsite-probe-' + process.pid + '.tmp');
  try {
    try {
      scp(MANIFEST_NAME, probe, 'plain', 60000);
    } catch (_e1) {
      scp(MANIFEST_NAME, probe, 'msys', 60000);
      return finish('msys');
    }
    return finish('plain');
  } catch (e) {
    fail('ABORT_SCP', 'scp 探针失败：' + e.message.slice(0, 200));
  }
  function finish(style) {
    const size = fs.existsSync(probe) ? fs.statSync(probe).size : 0;
    if (size <= 0) fail('ABORT_SCP', '探针文件为空，scp 路径写法可能仍不正确');
    fs.unlinkSync(probe);
    return { style, size, tmpRemoved: true };
  }
}

function status() {
  const files = localFiles();
  out(
    'STATUS',
    'mode=status out=' +
      fwd(OUT) +
      ' copies=' +
      files.length +
      ' totalMB=' +
      Math.round((files.reduce((s, f) => s + f.size, 0) / 1048576) * 100) / 100 +
      ' freeGB=' +
      (diskFree() === null ? 'unknown' : diskFree())
  );
  for (const f of files.slice(0, 8)) {
    out('COPY', f.name + ' ' + f.size + 'B mtime=' + new Date(f.mtime).toISOString());
  }
  const last = lastSyncTs();
  out('LAST_SYNC', last ? new Date(last).toISOString() : 'never');
  process.exit(0);
}

async function main() {
  if (MODE === 'status') return status();

  out('MODE', MODE.toUpperCase() + ' — ' + (MODE === 'dry-run' ? '不传备份、不写文件、不建任务' : '执行同步'));
  out(
    'CONFIG',
    JSON.stringify({
      host: HOST,
      remote: REMOTE_ROOT + '/' + REMOTE_SUB,
      out: fwd(OUT),
      keepDays: KEEP_DAYS,
      maxFiles: MAX_FILES,
      minIntervalHours: MIN_INTERVAL_H,
      force: FORCE
    })
  );

  // 1. 远端只读预检
  const state = remoteState();
  const rec = pickLatest(state);
  out(
    'REMOTE',
    'files=' +
      state.files.length +
      ' manifestRecords=' +
      state.records.length +
      ' latest=' +
      rec.file +
      ' size=' +
      rec.size +
      ' sha=' +
      rec.sha256.slice(0, 12) +
      ' integrity=' +
      rec.integrity +
      ' accounts_v2=' +
      rec.accounts_v2
  );

  // 2. 本机现状
  const files = localFiles();
  const existing = files.find(f => f.name === rec.file);
  const sameAlready = existing && sha256(existing.path) === rec.sha256;
  const freeGB = diskFree();
  out(
    'LOCAL',
    'outDirExists=' +
      fs.existsSync(OUT) +
      ' copies=' +
      files.length +
      ' freeGB=' +
      (freeGB === null ? 'unknown' : freeGB) +
      ' alreadyHaveSame=' +
      Boolean(sameAlready)
  );
  out('VERIFY_PLAN', 'scp -> SHA256 比对远端 manifest -> size 比对 -> SQLite 头(16B) -> 原子 rename');
  out(
    'PRUNE_PLAN',
    'keepDays=' +
      KEEP_DAYS +
      ' maxFiles=' +
      MAX_FILES +
      ' wouldPrune=' +
      prunePlan(files).length +
      ' only /^qaxqjt-prod-\\d{8}-\\d{6}\\.db$/ inside out'
  );

  // 3. 节流（仅 apply 生效；默认由 FORCE 关闭，去重交给下面的 SKIP_ALREADY_HAVE）
  const last = lastSyncTs();
  if (MODE === 'apply' && !FORCE && last && Date.now() - last < MIN_INTERVAL_H * 3600000) {
    out(
      'SKIP_THROTTLED',
      '距上次同步 ' +
        Math.round((Date.now() - last) / 60000) +
        ' 分钟 < ' +
        MIN_INTERVAL_H +
        'h；此分支仅在 --respect-throttle 下触发'
    );
    process.exit(0);
  }
  if (MODE === 'apply' && sameAlready) {
    out('SKIP_ALREADY_HAVE', rec.file + ' 已存在且 SHA256 一致，无需重复下载');
    process.exit(0);
  }

  // 4. 计划任务说明（凭据约束如实写出，不在本脚本内创建）
  out(
    'TASK_NOTE',
    '本机 SSH 私钥在用户配置文件下，SYSTEM 账户读不到；且登录密码未知 -> ' +
      '不能用 /ru SYSTEM 或 /ru 用户+密码。推荐 ONLOGON 任务（登录触发、无需密码）' +
      '或 WorkBuddy 定时自动化；重复触发由 SKIP_ALREADY_HAVE 按内容去重，' +
      '默认不启用 ' +
      MIN_INTERVAL_H +
      'h 时间节流（如需恢复传 --respect-throttle）。二者均需单独确认。'
  );
  out(
    'TASK_EXAMPLE',
    'node=' +
      fwd(process.execPath) +
      ' script=' +
      fwd(path.join(__dirname, 'offsite-sync.js')) +
      ' | schtasks /create /tn QaxqjtOffsiteSync /sc ONLOGON /tr "<node> <script> --apply --force" /f'
  );

  if (MODE === 'dry-run') {
    const probe = probeScpStyle();
    out('SCP_PROBE', 'style=' + probe.style + ' probeBytes=' + probe.size + ' tmp_removed=' + probe.tmpRemoved);
    out(
      'TARGET',
      'would fetch ' + REMOTE_ROOT + '/' + REMOTE_SUB + '/' + rec.file + ' -> ' + fwd(path.join(OUT, rec.file))
    );
    out('DRY_RUN_OK', '远端只读预检通过、scp 路径写法已实测；未传备份、未写项目文件、未建任务');
    process.exit(0);
  }

  // 5. apply：下载 -> 校验 -> 落盘 -> 留痕 -> 清理
  const probe = probeScpStyle();
  const style = probe.style;
  fs.mkdirSync(OUT, { recursive: true });
  const part = path.join(OUT, rec.file + '.part');
  try {
    scp(rec.file, part, style);
  } catch (e) {
    if (fs.existsSync(part)) fs.unlinkSync(part);
    fail('ABORT_DOWNLOAD', 'scp 失败：' + e.message.slice(0, 200));
  }
  if (!fs.existsSync(part)) fail('ABORT_DOWNLOAD', 'scp 返回成功但本地无 .part 文件');
  const size = fs.statSync(part).size;
  const sha = sha256(part);
  const head = fs.readFileSync(part).subarray(0, 16).toString('latin1');
  if (size !== Number(rec.size) || sha !== rec.sha256 || !head.startsWith('SQLite format 3')) {
    fs.unlinkSync(part);
    fail('ABORT_VERIFY', JSON.stringify({ size, expectedSize: rec.size, sha, expectedSha: rec.sha256, head }));
  }
  const target = path.join(OUT, rec.file);
  fs.renameSync(part, target);
  writeRecords(rec, target, style);
  const pruned = prunePlan(localFiles());
  for (const f of pruned) fs.unlinkSync(f.path);
  out('PRUNED', String(pruned.length));
  out(
    'SYNC_OK',
    JSON.stringify({
      file: rec.file,
      size,
      sha256: sha,
      integrity: 'verified-by-sha+header',
      local: fwd(target),
      copies: localFiles().length
    })
  );
  process.exit(0);
}

main().catch(e => fail('FATAL', e && e.message ? e.message : String(e)));
