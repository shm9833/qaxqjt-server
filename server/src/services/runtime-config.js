'use strict';

/**
 * src/services/runtime-config.js —— 配置运行时热加载
 *
 * 取值优先级：settings 表（后台保存值） > .env（启动默认值） > 注册表 fallback
 * 保存后立即刷新内存缓存，所有消费方每次调用 get() 都能读到新值，无需重启服务。
 *
 * 敏感项（secret）在内存中保持明文供业务使用，落库前用 utils/secret-box 加密，
 * 对外（describe）只输出脱敏值，永不回传明文。
 */
const prisma = require('../utils/prisma');
const { env } = require('../config');
const registry = require('../config/registry');
const box = require('../utils/secret-box');
const { BusinessError } = require('../middleware/error-handler');
const logger = require('../utils/logger');

/** key -> 明文值（secret 为解密后明文） */
const cache = new Map();

function fallbackOf(item) {
  const fromEnv = env[item.key];
  if (fromEnv !== undefined && fromEnv !== null && String(fromEnv) !== '') {
    return fromEnv;
  }
  if (item.fallback !== undefined) {
    return item.fallback;
  }
  return '';
}

function coerce(item, raw) {
  if (raw === undefined || raw === null || raw === '') {
    if (item.type === 'boolean') {
      return false;
    }
    if (item.type === 'number' || item.type === 'money') {
      return null;
    }
    return '';
  }
  switch (item.type) {
    case 'boolean':
      return raw === true || raw === 'true' || raw === 1 || raw === '1';
    case 'number':
    case 'money': {
      const num = Number(raw);
      return Number.isFinite(num) ? num : null;
    }
    default:
      return String(raw);
  }
}

/** 读取配置（secret 返回明文，仅限服务端内部使用） */
function get(key) {
  const item = registry.getItem(key);
  if (!item) {
    return env[key];
  }
  const raw = cache.has(key) ? cache.get(key) : fallbackOf(item);
  return coerce(item, raw);
}

function getBool(key) {
  return Boolean(get(key));
}

function getNum(key) {
  const value = get(key);
  return value === null || value === undefined || value === '' ? null : Number(value);
}

function getStr(key) {
  const value = get(key);
  return value === null || value === undefined ? '' : String(value);
}

/** 值是否来自数据库（用于页面提示“当前为 .env 默认值”） */
function sourceOf(key) {
  return cache.has(key) ? 'db' : 'env';
}

/** 从数据库加载全部注册项到内存 */
async function reload() {
  const rows = await prisma.setting.findMany({ where: { key: { in: registry.keys } } });
  cache.clear();
  for (const row of rows) {
    const item = registry.getItem(row.key);
    if (!item) {
      continue;
    }
    let value = row.value === null || row.value === undefined ? '' : String(row.value);
    if (item.secret && value !== '') {
      try {
        value = box.decrypt(value);
      } catch (err) {
        logger.error({ key: item.key, err: err.message }, '配置项密文解密失败，已忽略该值');
        value = '';
      }
    }
    cache.set(row.key, value);
  }
  logger.info({ loaded: cache.size, total: registry.keys.length }, '运行时配置已加载');
  return cache.size;
}

/** 校验并转换为入库字符串 */
function toStored(item, input) {
  const raw = input === undefined || input === null ? '' : input;
  switch (item.type) {
    case 'boolean': {
      const val = raw === true || raw === 'true' || raw === 1 || raw === '1';
      return val ? 'true' : 'false';
    }
    case 'number': {
      const num = Number(raw);
      if (!Number.isFinite(num) || !Number.isInteger(num)) {
        throw new BusinessError('VALIDATION_ERROR', `${item.label}必须是整数`);
      }
      if (item.min !== undefined && num < item.min) {
        throw new BusinessError('VALIDATION_ERROR', `${item.label}不能小于 ${item.min}`);
      }
      if (item.max !== undefined && num > item.max) {
        throw new BusinessError('VALIDATION_ERROR', `${item.label}不能大于 ${item.max}`);
      }
      return String(num);
    }
    case 'money': {
      const yuan = Number(raw);
      if (!Number.isFinite(yuan) || yuan < 0) {
        throw new BusinessError('VALIDATION_ERROR', `${item.label}必须是不小于 0 的金额`);
      }
      const fen = Math.round(yuan * 100);
      if (item.min !== undefined && fen < item.min) {
        throw new BusinessError('VALIDATION_ERROR', `${item.label}不能小于 ${item.min} 分`);
      }
      return String(fen);
    }
    case 'url': {
      const text = String(raw).trim();
      if (text && !/^https?:\/\//i.test(text)) {
        throw new BusinessError('VALIDATION_ERROR', `${item.label}必须以 http:// 或 https:// 开头`);
      }
      if (text.length > 500) {
        throw new BusinessError('VALIDATION_ERROR', `${item.label}长度超限`);
      }
      return text;
    }
    default: {
      const text = String(raw);
      const limit = item.type === 'textarea' ? 20000 : 2000;
      if (text.length > limit) {
        throw new BusinessError('VALIDATION_ERROR', `${item.label}长度超限`);
      }
      if (item.required && !text.trim()) {
        throw new BusinessError('VALIDATION_ERROR', `${item.label}不能为空`);
      }
      return item.type === 'textarea' ? text.trim() : text.trim();
    }
  }
}

function storedForItem(item, plain) {
  return item.secret ? box.encrypt(plain) : plain;
}

function displayValue(item, value) {
  if (item.type === 'money') {
    if (value === null || value === undefined || value === '') {
      return '';
    }
    return (Number(value) / 100).toFixed(2);
  }
  return value === null || value === undefined ? '' : value;
}

/** 供页面渲染：分组 + 当前值（secret 脱敏） */
function describe() {
  const groups = registry.GROUPS.map(group => ({
    key: group.key,
    label: group.label,
    desc: group.desc,
    items: registry.itemsOfGroup(group.key).map(item => {
      const value = get(item.key);
      const base = {
        key: item.key,
        label: item.label,
        type: item.type,
        desc: item.desc || '',
        placeholder: item.placeholder || '',
        min: item.min,
        max: item.max,
        secret: Boolean(item.secret),
        source: sourceOf(item.key)
      };
      if (item.secret) {
        const info = box.mask(value);
        return Object.assign(base, { value: '', configured: info.configured, masked: info.masked });
      }
      return Object.assign(base, { value: displayValue(item, value) });
    })
  }));
  return { groups, total: registry.keys.length, loaded: cache.size };
}

/**
 * 批量保存并热加载
 * @param {Array<{key:string,value:any,clear?:boolean}>} list
 * @param {string} actor 操作人
 * @returns {Promise<Array<{key:string,label:string,secret:boolean,before:string,after:string}>>}
 */
async function saveBatch(list, actor) {
  if (!Array.isArray(list) || list.length === 0) {
    throw new BusinessError('VALIDATION_ERROR', '没有需要保存的配置项');
  }
  const changes = [];
  for (const entry of list) {
    const item = registry.getItem(entry && entry.key);
    if (!item) {
      throw new BusinessError('VALIDATION_ERROR', `未知配置项：${entry && entry.key}`);
    }

    const before = get(item.key);
    let plain;
    if (item.secret) {
      const clearing = entry.clear === true;
      const incoming = entry.value === undefined || entry.value === null ? '' : String(entry.value);
      if (!clearing && incoming === '') {
        continue;
      } // 留空 = 不修改
      plain = clearing ? '' : incoming;
    } else {
      plain = toStored(item, entry.value);
    }

    const stored = entry.clear === true ? '' : storedForItem(item, plain);
    await prisma.setting.upsert({
      where: { key: item.key },
      create: {
        id: `sett_${item.key.toLowerCase()}`,
        key: item.key,
        value: stored,
        group: item.group,
        description: (item.label || '').slice(0, 200),
        isPublic: false,
        updatedBy: actor || null,
        ts: BigInt(Date.now())
      },
      update: { value: stored, group: item.group, updatedBy: actor || null, ts: BigInt(Date.now()) }
    });

    const after = item.secret ? plain : plain;
    const changed = item.secret ? before !== after : String(before) !== String(after);
    if (changed) {
      const beforeShow = item.secret ? box.mask(before).masked : displayValue(item, before);
      const afterShow = item.secret ? box.mask(after).masked : displayValue(item, after);
      changes.push({
        key: item.key,
        label: item.label,
        secret: Boolean(item.secret),
        before: beforeShow,
        after: afterShow
      });
    }
  }
  await reload();
  if (changes.length > 0) {
    // 配置变更通常同时影响开关与文案展示，两个域一并推进版本
    require('./realtime').bumpMany(['config', 'content']);
  }
  return changes;
}

module.exports = {
  get,
  getBool,
  getNum,
  getStr,
  sourceOf,
  reload,
  describe,
  saveBatch
};
