'use strict';

/**
 * src/services/realtime.js —— 实时版本与事件总线
 *
 * 设计：
 * - 每个业务域维护单调递增的版本号（config/catalog/content/schedule/seat/ticket）
 * - 任何“已发布”数据的写入方调用 bump(domain)，随即向所有 WS 客户端广播
 * - 版本号落库到 settings（realtime.version.<domain>），重启后不倒退
 * - 客户端仅凭版本号判断是否需要重新拉取，避免推送大对象
 */
const { EventEmitter } = require('events');
const prisma = require('../utils/prisma');
const logger = require('../utils/logger');

const DOMAINS = ['config', 'catalog', 'content', 'schedule', 'seat', 'ticket', 'booking', 'message'];
const KEY_PREFIX = 'realtime.version.';

const emitter = new EventEmitter();
emitter.setMaxListeners(200);

/** domain -> version */
const versions = new Map(DOMAINS.map(domain => [domain, 0]));
let loaded = false;

function keyOf(domain) {
  return `${KEY_PREFIX}${domain}`;
}

/** 启动时从 settings 恢复版本号 */
async function load() {
  if (loaded) {
    return;
  }
  try {
    const rows = await prisma.setting.findMany({ where: { key: { startsWith: KEY_PREFIX } } });
    for (const row of rows) {
      const domain = row.key.slice(KEY_PREFIX.length);
      if (!versions.has(domain)) {
        continue;
      }
      const value = Number(row.value);
      if (Number.isFinite(value) && value > versions.get(domain)) {
        versions.set(domain, value);
      }
    }
  } catch (err) {
    logger.warn({ err: err.message }, '实时版本号恢复失败，从 0 开始');
  }
  loaded = true;
}

function persist(domain) {
  const value = versions.get(domain);
  prisma.setting
    .upsert({
      where: { key: keyOf(domain) },
      create: {
        id: `sett_${keyOf(domain)}`,
        key: keyOf(domain),
        value: String(value),
        group: 'realtime',
        description: `实时版本号：${domain}`,
        isPublic: false,
        ts: BigInt(Date.now())
      },
      update: { value: String(value), ts: BigInt(Date.now()) }
    })
    .catch(err => logger.warn({ domain, err: err.message }, '实时版本号落库失败'));
}

function maxVersion() {
  let max = 0;
  for (const value of versions.values()) {
    if (value > max) {
      max = value;
    }
  }
  return max;
}

/**
 * 发布一个域的新版本
 * @param {string} domain
 * @param {object} [payload] 可选轻量载荷（客户端一般只用版本号）
 */
function bump(domain, payload) {
  if (!versions.has(domain)) {
    logger.warn({ domain }, '未知实时域，忽略 bump');
    return null;
  }
  const version = versions.get(domain) + 1;
  versions.set(domain, version);
  const event = {
    v: maxVersion(),
    type: 'change',
    domain,
    version,
    ts: Date.now(),
    payload: payload || undefined
  };
  persist(domain);
  emitter.emit('change', event);
  logger.info({ domain, version }, '[realtime] 域版本更新');
  return event;
}

/** 批量发布（如配置保存同时影响 config 与 content） */
function bumpMany(domains, payload) {
  return domains.map(domain => bump(domain, payload)).filter(Boolean);
}

function getVersions() {
  const domains = {};
  for (const [domain, version] of versions.entries()) {
    domains[domain] = version;
  }
  return domains;
}

async function readVersions() {
  const merged = new Map(versions);
  try {
    const rows = await prisma.setting.findMany({ where: { key: { startsWith: KEY_PREFIX } } });
    for (const row of rows) {
      const domain = row.key.slice(KEY_PREFIX.length);
      if (!merged.has(domain)) {
        continue;
      }
      const value = Number(row.value);
      if (Number.isFinite(value) && value > merged.get(domain)) {
        merged.set(domain, value);
      }
    }
  } catch (err) {
    logger.warn({ err: err.message }, '实时版本号读取失败，使用进程内版本');
  }
  return Object.fromEntries(merged);
}

function maxOf(domains) {
  let max = 0;
  for (const value of Object.values(domains)) {
    if (value > max) {
      max = value;
    }
  }
  return max;
}

/**
 * GET /v1/realtime/version
 * 版本号以数据库为准（PM2 cluster 下各 worker 均能读到最新值），
 * 进程内版本作为兜底，避免 DB 抖动导致刚发布的版本回退。
 */
async function versionPayload(since) {
  const domains = await readVersions();
  const maxVersion = maxOf(domains);
  const sinceNum = Number(since);
  return {
    domains,
    maxVersion,
    changed: Number.isFinite(sinceNum) ? maxVersion > sinceNum : true,
    since: Number.isFinite(sinceNum) ? sinceNum : null,
    serverTs: Date.now()
  };
}

function subscribe(listener) {
  emitter.on('change', listener);
  return () => emitter.off('change', listener);
}
module.exports = {
  DOMAINS,
  load,
  bump,
  bumpMany,
  getVersions,
  readVersions,
  maxVersion,
  versionPayload,
  subscribe
};
