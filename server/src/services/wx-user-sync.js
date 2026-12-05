'use strict';

/**
 * src/services/wx-user-sync.js —— 小程序用户字段级双向同步
 *
 * 设计：
 *   1) 所有用户写操作统一进入 recordChange()：计算字段级 diff → 写变更日志 → 投递同步任务；
 *   2) 变更日志中的手机号/身份证号以 AES-256-GCM 密文存储，载荷附 MD5 校验；
 *   3) 任务由后台 worker 每秒消费，失败按 1s/2s/4s 退避重试，最多 3 次；
 *   4) 冲突按来源时间戳（changeTs）裁决：新者胜出，相等时以服务端现有值为准；
 *   5) 服务重启时 processing 任务复位为 pending，未完成任务继续执行；
 *   6) 指标接口提供成功率/队列/失败/耗时分布，连续失败用于告警。
 */
const crypto = require('crypto');
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const secretBox = require('../utils/secret-box');
const logger = require('../utils/logger');

const EDITABLE_FIELDS = ['nickname', 'phone', 'idCard', 'tags', 'groupName', 'remark', 'status'];
const SENSITIVE_FIELDS = ['phone', 'idCard'];
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [1000, 2000, 4000];
const STATUS_STATUSES = ['active', 'disabled'];

let timer = null;
let running = false;
let workerStarted = false;

/* ============================== 规范化与 diff ============================== */

function normalizeTags(input) {
  const arr = Array.isArray(input) ? input : String(input || '').split(/[,，;；\s]+/);
  const seen = new Set();
  const out = [];
  arr.forEach(item => {
    const tag = String(item == null ? '' : item)
      .trim()
      .slice(0, 20);
    if (!tag || seen.has(tag)) {
      return;
    }
    seen.add(tag);
    out.push(tag);
  });
  return out.slice(0, 10);
}

/**
 * 把前端字段规范化为可落库的原始值；非法值抛出带 code 的错误。
 * @returns {object} { nickname?, phone?, idCard?, tags?, groupName?, remark?, status? }
 */
function normalizeFields(input = {}) {
  const out = {};
  if (input.nickname !== undefined) {
    out.nickname =
      String(input.nickname == null ? '' : input.nickname)
        .trim()
        .slice(0, 64) || null;
  }
  if (input.phone !== undefined) {
    const phone = String(input.phone == null ? '' : input.phone).trim();
    if (phone && !/^1[3-9]\d{9}$/.test(phone)) {
      const err = new Error('手机号格式不正确');
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    out.phone = phone || null;
  }
  if (input.idCard !== undefined) {
    const idCard = String(input.idCard == null ? '' : input.idCard)
      .trim()
      .toUpperCase();
    if (idCard && !/^(\d{15}|\d{17}[\dX])$/.test(idCard)) {
      const err = new Error('身份证号格式不正确');
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    out.idCard = idCard || null;
  }
  if (input.tags !== undefined || input.tagsJson !== undefined) {
    out.tags = normalizeTags(input.tags !== undefined ? input.tags : input.tagsJson);
  }
  if (input.groupName !== undefined) {
    out.groupName =
      String(input.groupName == null ? '' : input.groupName)
        .trim()
        .slice(0, 40) || null;
  }
  if (input.remark !== undefined) {
    out.remark =
      String(input.remark == null ? '' : input.remark)
        .trim()
        .slice(0, 200) || null;
  }
  if (input.status !== undefined) {
    const status = String(input.status || '');
    if (!STATUS_STATUSES.includes(status)) {
      const err = new Error('状态仅支持 active / disabled');
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    out.status = status;
  }
  return out;
}

function parseTags(row) {
  if (!row) {
    return [];
  }
  try {
    const arr = JSON.parse(row.tagsJson || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function sameValue(field, a, b) {
  if (field === 'tags') {
    const left = normalizeTags(a).slice().sort();
    const right = normalizeTags(b).slice().sort();
    return JSON.stringify(left) === JSON.stringify(right);
  }
  const left = a === null || a === undefined ? '' : String(a);
  const right = b === null || b === undefined ? '' : String(b);
  return left === right;
}

/** 当前库内值（按可编辑字段口径） */
function currentValue(row, field) {
  if (field === 'tags') {
    return parseTags(row);
  }
  return row[field] === undefined ? null : row[field];
}

/**
 * 计算字段级 diff。
 * @returns {{patch:object, before:object, fields:string[]}}
 */
function diffFields(row, normalized) {
  const patch = {};
  const before = {};
  const fields = [];
  EDITABLE_FIELDS.forEach(field => {
    if (normalized[field] === undefined) {
      return;
    }
    const oldValue = currentValue(row, field);
    if (sameValue(field, oldValue, normalized[field])) {
      return;
    }
    patch[field] = normalized[field];
    before[field] = field === 'tags' ? normalizeTags(oldValue) : oldValue;
    fields.push(field);
  });
  return { patch, before, fields };
}

/* ============================== 校验与冲突规则 ============================== */

function canonicalize(payload) {
  const sorted = {};
  Object.keys(payload)
    .sort()
    .forEach(key => {
      sorted[key] = payload[key];
    });
  return JSON.stringify(sorted);
}

function computeChecksum(patch, userId, changeTs) {
  return crypto
    .createHash('md5')
    .update(canonicalize(patch) + '|' + String(userId) + '|' + String(changeTs))
    .digest('hex');
}

/**
 * 冲突裁决：来源时间戳新者胜出；相等时以服务端现有值为准。
 * @returns {'remote'|'local'}
 */
function resolveWinner(changeTs, serverTs) {
  const remote = Number(changeTs) || 0;
  const local = Number(serverTs) || 0;
  if (remote > local) {
    return 'remote';
  }
  return 'local';
}

/** 第 n 次失败后的退避时间（毫秒） */
function nextBackoffMs(attempts) {
  const idx = Math.max(0, Math.min(BACKOFF_MS.length - 1, Number(attempts || 0) - 1));
  return BACKOFF_MS[idx];
}

/** 该任务是否应被 worker 拾取 */
function isDue(task, now = Date.now()) {
  if (!task || task.status !== 'pending') {
    return false;
  }
  if (!task.nextRetryAt) {
    return true;
  }
  const at = new Date(task.nextRetryAt).getTime();
  return !Number.isFinite(at) || at <= now;
}

/* ============================== 加密与落库映射 ============================== */

function sealPatch(patch) {
  const sealed = {};
  Object.keys(patch).forEach(field => {
    const value = patch[field];
    if (SENSITIVE_FIELDS.includes(field)) {
      sealed[field] = value ? secretBox.encrypt(String(value)) : null;
    } else {
      sealed[field] = value;
    }
  });
  return sealed;
}

function openPatch(sealed) {
  const plain = {};
  Object.keys(sealed || {}).forEach(field => {
    const value = sealed[field];
    if (SENSITIVE_FIELDS.includes(field)) {
      try {
        plain[field] = value ? secretBox.decrypt(String(value)) : null;
      } catch (_) {
        plain[field] = null;
      }
    } else {
      plain[field] = value;
    }
  });
  return plain;
}

function toDbData(plain, ts) {
  const data = { ts: BigInt(ts) };
  Object.keys(plain).forEach(field => {
    const value = plain[field];
    if (field === 'tags') {
      data.tagsJson = JSON.stringify(normalizeTags(value));
    } else {
      data[field] = value;
    }
  });
  return data;
}

/** 对外脱敏：身份证只返回掩码，手机号按需明文（后台列表沿用现有口径） */
function maskIdCard(value) {
  const text = String(value || '');
  if (!text) {
    return '';
  }
  if (text.length <= 6) {
    return '••••••';
  }
  return text.slice(0, 3) + '••••••••' + text.slice(-4);
}

/* ============================== 变更记录与任务 ============================== */

async function createTask({ changeId, userId, mode = 'incremental' }) {
  const ts = nowMs();
  return prisma.ticketWxSyncTaskV1.create({
    data: {
      id: idByCtx('wxsync', 12, nanoid),
      changeId,
      userId,
      mode,
      status: 'pending',
      attempts: 0,
      maxAttempts: MAX_ATTEMPTS,
      nextRetryAt: new Date(ts),
      createdAt: new Date(ts),
      updatedAt: new Date(ts),
      ts: BigInt(ts)
    }
  });
}

/**
 * 记录一次用户变更并投递同步任务。
 * @param {object} opts
 * @param {string} opts.userId
 * @param {object} opts.fields 原始输入字段（未规范化）
 * @param {string} [opts.source=admin]
 * @param {string} [opts.actor]
 * @param {number} [opts.changeTs=Date.now()]
 * @param {string} [opts.action=update]
 * @param {boolean} [opts.forceFull=false] 全量同步：所有可编辑字段都进入载荷
 */
async function recordChange({
  userId,
  fields,
  source = 'admin',
  actor = '',
  changeTs = Date.now(),
  action = 'update',
  forceFull = false
}) {
  const row = await prisma.ticketWxUserV1.findUnique({ where: { id: userId } });
  if (!row) {
    const err = new Error('小程序用户不存在');
    err.code = 'NOT_FOUND';
    throw err;
  }

  const normalized = normalizeFields(fields || {});
  let { patch, before, fields: changedFields } = diffFields(row, normalized);
  if (forceFull) {
    const fullPatch = {};
    const fullBefore = {};
    EDITABLE_FIELDS.forEach(field => {
      const value = normalized[field] !== undefined ? normalized[field] : currentValue(row, field);
      fullPatch[field] = field === 'tags' ? normalizeTags(value) : value;
      fullBefore[field] = field === 'tags' ? normalizeTags(currentValue(row, field)) : currentValue(row, field);
    });
    patch = fullPatch;
    before = fullBefore;
    changedFields = EDITABLE_FIELDS.slice();
  }
  if (!changedFields.length) {
    return { changed: 0, changeId: null, taskId: null, user: row };
  }

  const sealedPatch = sealPatch(patch);
  const sealedBefore = sealPatch(before);
  const ts = nowMs();
  const checksum = computeChecksum(sealedPatch, userId, changeTs);
  const change = await prisma.ticketWxUserChangeV1.create({
    data: {
      id: idByCtx('wxchg', 12, nanoid),
      userId,
      openid: row.openid,
      source,
      actor: actor || null,
      action,
      patchJson: JSON.stringify(sealedPatch),
      beforeJson: JSON.stringify(sealedBefore),
      checksum,
      changeTs: BigInt(changeTs),
      createdAt: new Date(ts),
      ts: BigInt(ts)
    }
  });
  const task = await createTask({ changeId: change.id, userId, mode: forceFull ? 'full' : 'incremental' });
  setImmediate(() => {
    processTask(task.id).catch(err =>
      logger.warn({ err: err.message, taskId: task.id }, '[wx-user-sync] 即时处理失败')
    );
  });
  return { changed: changedFields.length, changeId: change.id, taskId: task.id, user: row, fields: changedFields };
}

/* ============================== 任务处理 ============================== */

async function writeConflict({ userId, changeId, field, localValue, remoteValue, winner, reason }) {
  const ts = nowMs();
  try {
    await prisma.ticketWxSyncConflictV1.create({
      data: {
        id: idByCtx('wxcf', 12, nanoid),
        userId,
        changeId: changeId || null,
        field,
        localValue: localValue == null ? null : String(localValue),
        remoteValue: remoteValue == null ? null : String(remoteValue),
        winner,
        reason,
        resolvedBy: 'system:last_write_wins',
        createdAt: new Date(ts),
        ts: BigInt(ts)
      }
    });
  } catch (err) {
    logger.warn({ err: err.message }, '[wx-user-sync] 冲突记录写入失败');
  }
}

async function finishTask(task, status, extra = {}) {
  const ts = nowMs();
  return prisma.ticketWxSyncTaskV1.update({
    where: { id: task.id },
    data: {
      status,
      latencyMs: Math.max(0, ts - new Date(task.createdAt).getTime()),
      finishedAt: new Date(ts),
      nextRetryAt: null,
      ...extra,
      ts: BigInt(ts)
    }
  });
}

async function processTask(taskId) {
  const task = await prisma.ticketWxSyncTaskV1.findUnique({ where: { id: taskId } });
  if (!task || !['pending', 'processing'].includes(task.status)) {
    return { skipped: true };
  }
  await prisma.ticketWxSyncTaskV1.update({
    where: { id: task.id },
    data: { status: 'processing', ts: BigInt(nowMs()) }
  });

  try {
    const change = task.changeId
      ? await prisma.ticketWxUserChangeV1.findUnique({ where: { id: task.changeId } })
      : null;
    if (!change) {
      await finishTask(task, 'failed', { lastError: 'CHANGE_NOT_FOUND' });
      return { ok: false, error: 'CHANGE_NOT_FOUND' };
    }

    const sealed = JSON.parse(change.patchJson || '{}');
    const expect = computeChecksum(sealed, change.userId, Number(change.changeTs));
    if (expect !== change.checksum) {
      await finishTask(task, 'failed', { lastError: 'CHECKSUM_MISMATCH', attempts: task.attempts + 1 });
      logger.error({ taskId: task.id, userId: change.userId }, '[wx-user-sync] 载荷校验失败，拒绝应用');
      return { ok: false, error: 'CHECKSUM_MISMATCH' };
    }

    const row = await prisma.ticketWxUserV1.findUnique({ where: { id: change.userId } });
    if (!row) {
      await finishTask(task, 'failed', { lastError: 'USER_NOT_FOUND' });
      return { ok: false, error: 'USER_NOT_FOUND' };
    }

    const serverTs = row.sourceUpdatedAt ? new Date(row.sourceUpdatedAt).getTime() : 0;
    const winner = resolveWinner(Number(change.changeTs), serverTs);
    const plain = openPatch(sealed);

    if (winner === 'local') {
      for (const field of Object.keys(plain)) {
        const localValue = currentValue(row, field);
        if (!sameValue(field, localValue, plain[field])) {
          await writeConflict({
            userId: change.userId,
            changeId: change.id,
            field,
            localValue: field === 'tags' ? normalizeTags(localValue).join(',') : localValue,
            remoteValue: field === 'tags' ? normalizeTags(plain[field]).join(',') : plain[field],
            winner: 'local',
            reason: Number(change.changeTs) === serverTs ? 'tie_server_wins' : 'remote_older'
          });
        }
      }
      await prisma.ticketWxUserChangeV1.update({
        where: { id: change.id },
        data: { appliedAt: new Date(nowMs()) }
      });
      await finishTask(task, 'success', { lastError: null });
      return { ok: true, applied: false, winner: 'local' };
    }

    const ts = nowMs();
    const data = toDbData(plain, ts);
    data.version = Number(row.version || 0) + 1;
    data.sourceUpdatedAt = new Date(Number(change.changeTs));
    if (plain.status !== undefined) {
      if (plain.status === 'disabled') {
        data.disabledAt = new Date(ts);
        data.disabledBy = change.actor || 'admin';
      } else {
        data.disabledAt = null;
        data.disabledBy = null;
      }
    }

    await prisma.ticketWxUserV1.update({ where: { id: change.userId }, data });
    await prisma.ticketWxUserChangeV1.update({
      where: { id: change.id },
      data: { appliedAt: new Date(ts) }
    });
    await finishTask(task, 'success', { lastError: null });
    return { ok: true, applied: true, winner: 'remote' };
  } catch (err) {
    const attempts = Number(task.attempts || 0) + 1;
    const failed = attempts >= Number(task.maxAttempts || MAX_ATTEMPTS);
    const ts = nowMs();
    await prisma.ticketWxSyncTaskV1.update({
      where: { id: task.id },
      data: {
        status: failed ? 'failed' : 'pending',
        attempts,
        lastError: String(err.message || err).slice(0, 480),
        nextRetryAt: failed ? null : new Date(ts + nextBackoffMs(attempts)),
        finishedAt: failed ? new Date(ts) : null,
        ts: BigInt(ts)
      }
    });
    logger.warn({ taskId: task.id, attempts, failed, err: err.message }, '[wx-user-sync] 任务处理失败');
    return { ok: false, error: err.message };
  }
}

/** 服务重启恢复：processing 复位 pending */
async function resumePending() {
  const ts = nowMs();
  const result = await prisma.ticketWxSyncTaskV1.updateMany({
    where: { status: 'processing' },
    data: { status: 'pending', nextRetryAt: new Date(ts), ts: BigInt(ts) }
  });
  if (result.count) {
    logger.info({ count: result.count }, '[wx-user-sync] 已恢复中断的同步任务');
  }
  return result.count;
}

async function tick() {
  if (running) {
    return;
  }
  running = true;
  try {
    const candidates = await prisma.ticketWxSyncTaskV1.findMany({
      where: { status: 'pending' },
      orderBy: { createdAt: 'asc' },
      take: 20
    });
    for (const task of candidates) {
      if (!isDue(task)) {
        continue;
      }
      await processTask(task.id);
    }
  } catch (err) {
    const msg = String((err && err.message) || '');
    // 旧版桌面库缺少该表时停止轮询，避免每秒刷屏；升级数据库结构后重启即可恢复
    if ((err && err.code === 'P2021') || /does not exist/i.test(msg)) {
      logger.warn({ err: msg }, '[wx-user-sync] 数据表缺失，已停止队列轮询');
      stopWorker();
      return;
    }
    logger.warn({ err: msg }, '[wx-user-sync] 队列轮询失败');
  } finally {
    running = false;
  }
}

function startWorker() {
  if (workerStarted) {
    return;
  }
  workerStarted = true;
  resumePending()
    .catch(() => {})
    .then(() => {
      timer = setInterval(tick, 1000);
      if (timer.unref) {
        timer.unref();
      }
      logger.info('[wx-user-sync] 同步 worker 已启动（1s 轮询）');
    });
}

function stopWorker() {
  workerStarted = false;
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/* ============================== 全量同步与查询 ============================== */

async function fullSync({ actor = '', source = 'admin' } = {}) {
  const rows = await prisma.ticketWxUserV1.findMany({ select: { id: true }, take: 5000 });
  let created = 0;
  for (const row of rows) {
    try {
      const result = await recordChange({
        userId: row.id,
        fields: {},
        source,
        actor,
        action: 'full_sync',
        forceFull: true,
        changeTs: Date.now()
      });
      if (result.changed) {
        created += 1;
      }
    } catch (err) {
      logger.warn({ userId: row.id, err: err.message }, '[wx-user-sync] 全量任务创建失败');
    }
  }
  return { users: rows.length, queued: created };
}

async function metrics() {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [total, success, failed, pending, processing, conflicts, recentSuccess] = await Promise.all([
    prisma.ticketWxSyncTaskV1.count({ where: { createdAt: { gte: since } } }),
    prisma.ticketWxSyncTaskV1.count({ where: { createdAt: { gte: since }, status: 'success' } }),
    prisma.ticketWxSyncTaskV1.count({ where: { createdAt: { gte: since }, status: 'failed' } }),
    prisma.ticketWxSyncTaskV1.count({ where: { status: 'pending' } }),
    prisma.ticketWxSyncTaskV1.count({ where: { status: 'processing' } }),
    prisma.ticketWxSyncConflictV1.count({ where: { createdAt: { gte: since } } }),
    prisma.ticketWxSyncTaskV1.findMany({
      where: { status: 'success', latencyMs: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: { latencyMs: true }
    })
  ]);

  const latencies = recentSuccess.map(item => Number(item.latencyMs || 0)).sort((a, b) => a - b);
  const buckets = [
    { label: '≤100ms', min: 0, max: 100, count: 0 },
    { label: '100-500ms', min: 101, max: 500, count: 0 },
    { label: '500ms-1s', min: 501, max: 1000, count: 0 },
    { label: '1-3s', min: 1001, max: 3000, count: 0 },
    { label: '>3s', min: 3001, max: Infinity, count: 0 }
  ];
  latencies.forEach(ms => {
    const bucket = buckets.find(item => ms >= item.min && ms <= item.max);
    if (bucket) {
      bucket.count += 1;
    }
  });

  const finished = success + failed;
  const successRate = finished ? Number(((success / finished) * 100).toFixed(2)) : 100;
  const p = ratio =>
    latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * ratio))] : 0;
  const failedTasks = await prisma.ticketWxSyncTaskV1.findMany({
    where: { status: 'failed' },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: { id: true, userId: true, lastError: true, attempts: true, createdAt: true }
  });

  return {
    window: '24h',
    total,
    success,
    failed,
    pending,
    processing,
    successRate,
    conflicts,
    latency: {
      avg: latencies.length ? Math.round(latencies.reduce((sum, n) => sum + n, 0) / latencies.length) : 0,
      p50: p(0.5),
      p90: p(0.9),
      max: latencies.length ? latencies[latencies.length - 1] : 0,
      buckets
    },
    alerts: failedTasks.map(item => ({
      taskId: item.id,
      userId: item.userId,
      error: item.lastError || 'UNKNOWN',
      attempts: item.attempts,
      createdAt: item.createdAt
    })),
    alerting: failedTasks.length > 0
  };
}

async function listChanges({ page = 1, pageSize = 20 } = {}) {
  const take = Math.min(Math.max(Number(pageSize) || 20, 1), 200);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;
  const [rows, total] = await Promise.all([
    prisma.ticketWxUserChangeV1.findMany({ orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.ticketWxUserChangeV1.count()
  ]);
  return {
    total,
    page: Math.max(Number(page) || 1, 1),
    pageSize: take,
    items: rows.map(row => {
      let patch = {};
      try {
        patch = openPatch(JSON.parse(row.patchJson || '{}'));
      } catch (_) {}
      return {
        id: row.id,
        userId: row.userId,
        openid: row.openid,
        source: row.source,
        actor: row.actor,
        action: row.action,
        fields: Object.keys(patch),
        patch,
        changeTs: Number(row.changeTs),
        appliedAt: row.appliedAt,
        createdAt: row.createdAt
      };
    })
  };
}

async function changesSince(sinceMs = 0) {
  const rows = await prisma.ticketWxUserChangeV1.findMany({
    where: { changeTs: { gt: BigInt(Number(sinceMs) || 0) } },
    orderBy: { changeTs: 'asc' },
    take: 500
  });
  return rows.map(row => {
    let patch = {};
    try {
      patch = openPatch(JSON.parse(row.patchJson || '{}'));
    } catch (_) {}
    return {
      id: row.id,
      userId: row.userId,
      openid: row.openid,
      source: row.source,
      action: row.action,
      patch,
      changeTs: Number(row.changeTs)
    };
  });
}

async function listConflicts({ page = 1, pageSize = 20 } = {}) {
  const take = Math.min(Math.max(Number(pageSize) || 20, 1), 200);
  const skip = (Math.max(Number(page) || 1, 1) - 1) * take;
  const [rows, total] = await Promise.all([
    prisma.ticketWxSyncConflictV1.findMany({ orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.ticketWxSyncConflictV1.count()
  ]);
  const userIds = Array.from(new Set(rows.map(row => row.userId)));
  const users = userIds.length
    ? await prisma.ticketWxUserV1.findMany({
        where: { id: { in: userIds } },
        select: { id: true, openid: true, nickname: true }
      })
    : [];
  const userMap = new Map(users.map(user => [user.id, user]));
  return {
    total,
    page: Math.max(Number(page) || 1, 1),
    pageSize: take,
    items: rows.map(row => {
      const user = userMap.get(row.userId) || {};
      return {
        id: row.id,
        userId: row.userId,
        openid: user.openid || '',
        nickname: user.nickname || '',
        field: row.field,
        localValue: row.localValue,
        remoteValue: row.remoteValue,
        winner: row.winner,
        reason: row.reason,
        createdAt: row.createdAt
      };
    })
  };
}

/** 手动重试：指定任务或全部失败任务 */
async function retry({ taskId } = {}) {
  const ts = nowMs();
  if (taskId) {
    const task = await prisma.ticketWxSyncTaskV1.findUnique({ where: { id: String(taskId) } });
    if (!task) {
      const err = new Error('同步任务不存在');
      err.code = 'NOT_FOUND';
      throw err;
    }
    await prisma.ticketWxSyncTaskV1.update({
      where: { id: task.id },
      data: {
        status: 'pending',
        attempts: 0,
        lastError: null,
        nextRetryAt: new Date(ts),
        finishedAt: null,
        ts: BigInt(ts)
      }
    });
    tick().catch(() => {});
    return { retried: 1 };
  }
  const result = await prisma.ticketWxSyncTaskV1.updateMany({
    where: { status: 'failed' },
    data: {
      status: 'pending',
      attempts: 0,
      lastError: null,
      nextRetryAt: new Date(ts),
      finishedAt: null,
      ts: BigInt(ts)
    }
  });
  tick().catch(() => {});
  return { retried: result.count };
}

module.exports = {
  EDITABLE_FIELDS,
  SENSITIVE_FIELDS,
  MAX_ATTEMPTS,
  normalizeFields,
  normalizeTags,
  diffFields,
  computeChecksum,
  resolveWinner,
  nextBackoffMs,
  isDue,
  maskIdCard,
  parseTags,
  recordChange,
  processTask,
  resumePending,
  tick,
  startWorker,
  stopWorker,
  fullSync,
  metrics,
  listChanges,
  changesSince,
  listConflicts,
  retry
};
