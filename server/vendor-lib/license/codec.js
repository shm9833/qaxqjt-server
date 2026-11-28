'use strict';

/**
 * desktop/license/codec.js —— 注册码载荷编解码
 *
 * 载荷 26 字节（大端）：
 *   version(1) | edition(1) | customerId(4) | issueDay(4) | expiryDay(4) | machineHash(8) | nonce(4)
 *
 * 注册码结构：
 *   QJT1- + Base32(payload(26) + sig(Ed25519 64B))  = 90 字节 → 144 字符 → 6 组 × 24 字符
 * day 口径：UTC 天数 = Math.floor(ms / 86400000)，0 表示永久有效。
 */
const crypto = require('crypto');
const base32 = require('./base32');

const PREFIX = 'QJT1-';
const PAYLOAD_LEN = 26;
const SIG_LEN = 64;
const GROUP_SIZE = 24;
const VERSION = 1;
const EDITION_LITE = 1;
const EDITION_STANDARD = 2;
const EDITION_PRO = 3;
const EDITION_NAMES = { 1: '基础版', 2: '标准版', 3: '旗舰版' };
const VALID_EDITIONS = [EDITION_LITE, EDITION_STANDARD, EDITION_PRO];

function editionNameOf(edition) {
  return EDITION_NAMES[Number(edition)] || `未知版本(${edition})`;
}

const DAY_MS = 86400000;

function dayNow(now) {
  return Math.floor((now === undefined ? Date.now() : now) / DAY_MS);
}

function machineHash(machineCode) {
  return crypto.createHash('sha256').update(`mc|${String(machineCode || '').toUpperCase()}`).digest().subarray(0, 8);
}

function encodePayload(input) {
  const opts = input || {};
  const payload = Buffer.alloc(PAYLOAD_LEN);
  payload.writeUInt8(opts.version === undefined ? VERSION : opts.version, 0);
  payload.writeUInt8(opts.edition === undefined ? EDITION_LITE : opts.edition, 1);
  payload.writeUInt32BE(opts.customerId >>> 0, 2);
  payload.writeUInt32BE(opts.issueDay >>> 0, 6);
  payload.writeUInt32BE((opts.expiryDay || 0) >>> 0, 10);
  const mh = Buffer.isBuffer(opts.machineHash) ? opts.machineHash : machineHash(opts.machineCode);
  if (mh.length !== 8) throw new Error('machineHash 必须为 8 字节');
  mh.copy(payload, 14);
  payload.writeUInt32BE((opts.nonce || crypto.randomBytes(4).readUInt32BE(0)) >>> 0, 22);
  return payload;
}

function decodePayload(buf) {
  if (!Buffer.isBuffer(buf) || buf.length !== PAYLOAD_LEN) throw new Error('载荷长度必须为 26 字节');
  return {
    version: buf.readUInt8(0),
    edition: buf.readUInt8(1),
    customerId: buf.readUInt32BE(2),
    issueDay: buf.readUInt32BE(6),
    expiryDay: buf.readUInt32BE(10),
    machineHash: buf.subarray(14, 22),
    nonce: buf.readUInt32BE(22)
  };
}

function buildCode(payload, sig) {
  const raw = Buffer.concat([payload, sig]);
  const encoded = base32.encode(raw);
  const groups = [];
  for (let i = 0; i < encoded.length; i += GROUP_SIZE) groups.push(encoded.slice(i, i + GROUP_SIZE));
  return PREFIX + groups.join('-');
}

function normalize(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[^A-Z0-9-]/g, '');
}

function parseCode(code) {
  const normalized = normalize(code);
  if (!normalized.startsWith(PREFIX)) throw new Error('注册码前缀不合法');
  const body = normalized.slice(PREFIX.length).replace(/-/g, '');
  if (body.length !== 144) throw new Error(`注册码长度不合法（期望 144 字符，实际 ${body.length}）`);
  const raw = base32.decode(body);
  if (raw.length !== PAYLOAD_LEN + SIG_LEN) throw new Error('注册码内容长度不合法');
  return { payload: raw.subarray(0, PAYLOAD_LEN), sig: raw.subarray(PAYLOAD_LEN) };
}

function formatDay(day) {
  if (!day) return '永久';
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

module.exports = {
  PREFIX,
  PAYLOAD_LEN,
  SIG_LEN,
  VERSION,
  EDITION_LITE,
  EDITION_STANDARD,
  EDITION_PRO,
  EDITION_NAMES,
  VALID_EDITIONS,
  editionNameOf,
  DAY_MS,
  dayNow,
  machineHash,
  encodePayload,
  decodePayload,
  buildCode,
  parseCode,
  normalize,
  formatDay
};
