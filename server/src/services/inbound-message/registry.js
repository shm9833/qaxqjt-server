'use strict';

/**
 * 入站消息处理器注册表
 * - 精确类型优先；其次是通配前缀（如 order.*、*），最长前缀胜出
 * - 注册在进程内完成，不落库；处理器必须幂等（至少一次语义）
 */

const TYPE_RE = /^[a-zA-Z0-9][\w.:-]{0,63}$/;

const handlers = new Map();

function _normalize(type) {
  return String(type === undefined || type === null ? '' : type).trim();
}

/**
 * 注册处理器
 * @param {string} type 消息类型，支持末尾 * 通配（如 order.created、order.*、*）
 * @param {(payload:object, ctx:{record:object, attempt:number, logger:object}) => Promise<any>} handler
 */
function register(type, handler) {
  const t = _normalize(type);
  const wildcard = t === '*' || t.endsWith('*');
  const base = wildcard ? t.slice(0, -1) : t;
  const valid = wildcard ? t === '*' || TYPE_RE.test(base) : TYPE_RE.test(t);
  if (!valid) {
    throw new Error(`[inbound] 无效的消息类型：${t || '(empty)'}`);
  }
  if (typeof handler !== 'function') {
    throw new Error(`[inbound] 处理器必须是函数：${t}`);
  }
  if (handlers.has(t)) {
    throw new Error(`[inbound] 处理器重复注册：${t}`);
  }
  handlers.set(t, handler);
  return handler;
}

/**
 * 解析类型对应的处理器：精确匹配优先，其次最长前缀通配
 * @returns {Function|null}
 */
function resolve(type) {
  const t = _normalize(type);
  if (!t) {
    return null;
  }
  if (handlers.has(t)) {
    return handlers.get(t);
  }
  let matched = null;
  let matchedLen = -1;
  for (const [key, fn] of handlers) {
    if (!key.endsWith('*')) {
      continue;
    }
    const prefix = key.slice(0, -1);
    if (t.startsWith(prefix) && prefix.length > matchedLen) {
      matched = fn;
      matchedLen = prefix.length;
    }
  }
  return matched;
}

function list() {
  return Array.from(handlers.keys());
}

function clear() {
  handlers.clear();
}

module.exports = { register, resolve, list, clear, TYPE_RE };
