'use strict';

/**
 * src/services/software-mailbox.js —— 软件购买客户「机器码邮件」接收与解析
 *
 * 职责（纯能力层，不碰数据库）：
 *   1) RFC822 邮件解析：头部折叠、RFC2047 编码字、base64/quoted-printable、multipart、按 charset 解码
 *   2) 机器码抽取：克罗克福德 Base32（32 位，去掉 I/L/O/U），兼容 4 字符分组展示格式
 *   3) 客户编号抽取：SW-YYYYMM-XXXX
 *   4) IMAP 拉取：163 邮箱 imap.163.com:993（TLS），仅取未读邮件，拉取后标记已读
 *
 * 邮箱配置来自 src/config（.env）：
 *   SOFTWARE_MAILBOX            默认 qaxqjt@163.com
 *   SOFTWARE_IMAP_HOST          默认 imap.163.com
 *   SOFTWARE_IMAP_PORT          默认 993
 *   SOFTWARE_IMAP_USER          默认与 SOFTWARE_MAILBOX 相同
 *   SOFTWARE_IMAP_PASSWORD      163 客户端授权码（非登录密码）
 */

const tls = require('tls');
const net = require('net');
const crypto = require('crypto');
const { env } = require('../config');
const logger = require('../utils/logger');

const DEFAULT_MAILBOX = 'qaxqjt@163.com';

/** 克罗克福德 Base32 字母表（与 desktop/license/base32.js 保持一致：去掉 I/L/O/U） */
const CODE_CLASS = '0-9A-HJKMNP-TV-Z';
const RE_GROUPED = new RegExp(`(?:[${CODE_CLASS}]{4}[-\\s]){7}[${CODE_CLASS}]{4}`, 'gi');
const RE_PLAIN = new RegExp(`(?<![${CODE_CLASS}])[${CODE_CLASS}]{32}(?![${CODE_CLASS}])`, 'gi');
const RE_CUSTOMER_NO = /SW[-\s]?(\d{6})[-\s]?(\d{4})/i;

const MAX_BODY_CHARS = 20000;

/** 单邮箱配置（.env 中 SOFTWARE_IMAP_* 变量），作为多邮箱的字段缺省值与回退 */
function singleAccount() {
  return {
    id: 'primary',
    label: '默认邮箱',
    mailbox: env.SOFTWARE_MAILBOX || DEFAULT_MAILBOX,
    host: env.SOFTWARE_IMAP_HOST || 'imap.163.com',
    port: Number(env.SOFTWARE_IMAP_PORT || 993),
    user: env.SOFTWARE_IMAP_USER || env.SOFTWARE_MAILBOX || DEFAULT_MAILBOX,
    password: env.SOFTWARE_IMAP_PASSWORD || '',
    secure: env.SOFTWARE_IMAP_SECURE !== false,
    enabled: true
  };
}

/** 归一一封邮箱账号配置，缺失字段从单邮箱配置继承 */
function normalizeAccount(item, index, base) {
  const src = item && typeof item === 'object' ? item : {};
  const mailbox = String(src.mailbox || src.user || '').trim() || base.mailbox;
  return {
    id: String(src.id || src.label || mailbox || `account-${index + 1}`),
    label: String(src.label || mailbox || `邮箱${index + 1}`),
    mailbox,
    host: String(src.host || base.host),
    port: Number(src.port || base.port),
    user: String(src.user || mailbox),
    password: String(src.password || ''),
    secure: src.secure === undefined ? base.secure : src.secure !== false,
    enabled: src.enabled === undefined ? true : src.enabled !== false
  };
}

/**
 * 多邮箱账号列表
 * - 配置了 SOFTWARE_IMAP_ACCOUNTS（JSON 数组）时以其为准；
 * - 未配置 / JSON 非法 / 全部 disabled 时回退为 SOFTWARE_IMAP_* 单邮箱。
 */
function mailboxAccounts() {
  const base = singleAccount();
  const raw = String(env.SOFTWARE_IMAP_ACCOUNTS || '').trim();
  if (!raw) {
    return [base];
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    logger.warn({ err: err.message }, 'SOFTWARE_IMAP_ACCOUNTS 不是合法 JSON，已回退为单邮箱配置');
    return [base];
  }

  const list = (Array.isArray(parsed) ? parsed : [parsed]).filter(item => item && typeof item === 'object');
  const seen = new Set();
  const accounts = [];
  list.forEach((item, index) => {
    const account = normalizeAccount(item, index, base);
    if (!account.enabled) {
      return;
    }
    if (seen.has(account.id)) {
      account.id = `${account.id}#${index + 1}`;
    }
    seen.add(account.id);
    accounts.push(account);
  });

  return accounts.length ? accounts : [base];
}

function isAccountReady(account) {
  return Boolean(account && account.host && account.port && account.user && account.password);
}

/** 凭据完整、可实际轮询的邮箱列表 */
function configuredAccounts() {
  return mailboxAccounts().filter(isAccountReady);
}

/** 按 id / 邮箱地址 / 登录账号查找邮箱 */
function findAccount(key) {
  const k = String(key || '')
    .trim()
    .toLowerCase();
  if (!k) {
    return null;
  }
  return (
    mailboxAccounts().find(
      a => a.id.toLowerCase() === k || a.mailbox.toLowerCase() === k || a.user.toLowerCase() === k
    ) || null
  );
}

/** 主邮箱配置（保持旧调用兼容；传入 account 时原样返回） */
function mailboxConfig(account) {
  return account || mailboxAccounts()[0];
}

function isImapConfigured(account) {
  if (account) {
    return isAccountReady(account);
  }
  return configuredAccounts().length > 0;
}

/* ---------------- 文本解码 ---------------- */

/** 去掉 MIME 头里的注释与引号，取 charset */
function charsetOf(contentType) {
  const m = /charset\s*=\s*"?([\w-]+)"?/i.exec(String(contentType || ''));
  return m ? m[1].toLowerCase() : 'utf-8';
}

function decodeBytes(buf, charset) {
  const cs = String(charset || 'utf-8').toLowerCase();
  try {
    return new TextDecoder(cs, { fatal: false }).decode(buf);
  } catch (_) {
    return buf.toString('utf8');
  }
}

/** quoted-printable → Buffer（先按字节还原，再按 charset 解码，避免多字节字符被截断） */
function decodeQuotedPrintable(buf) {
  const out = [];
  for (let i = 0; i < buf.length; i += 1) {
    const b = buf[i];
    if (b !== 0x3d /* = */) {
      out.push(b);
      continue;
    }
    const next = buf[i + 1];
    if (next === 0x0d && buf[i + 2] === 0x0a) {
      i += 2; // 软换行
      continue;
    }
    if (next === 0x0a) {
      i += 1;
      continue;
    }
    const hex = String.fromCharCode(buf[i + 1] || 0, buf[i + 2] || 0);
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      out.push(parseInt(hex, 16));
      i += 2;
    } else {
      out.push(b);
    }
  }
  return Buffer.from(out);
}

function decodeTransfer(buf, encoding) {
  const enc = String(encoding || '')
    .toLowerCase()
    .trim();
  if (enc === 'base64') {
    const text = buf.toString('ascii').replace(/[\r\n]+/g, '');
    try {
      return Buffer.from(text, 'base64');
    } catch (_) {
      return Buffer.alloc(0);
    }
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintable(buf);
  }
  return buf;
}

/** RFC2047 编码字：=?UTF-8?B?xxxx?= / =?GBK?Q?...?= */
function decodeRfc2047(value) {
  return String(value || '').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (whole, charset, enc, text) => {
    try {
      if (enc.toUpperCase() === 'B') {
        const buf = Buffer.from(text, 'base64');
        return decodeBytes(buf, charset);
      }
      const raw = text.replace(/_/g, ' ');
      const buf = Buffer.from(raw, 'latin1');
      return decodeBytes(decodeQuotedPrintable(buf), charset);
    } catch (_) {
      return whole;
    }
  });
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&ZeroWidthSpace;/gi, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* ---------------- RFC822 解析 ---------------- */

function splitHeadBody(buf) {
  const crlf = buf.indexOf(Buffer.from('\r\n\r\n'));
  if (crlf >= 0) {
    return { head: buf.subarray(0, crlf), body: buf.subarray(crlf + 4) };
  }
  const lf = buf.indexOf(Buffer.from('\n\n'));
  if (lf >= 0) {
    return { head: buf.subarray(0, lf), body: buf.subarray(lf + 2) };
  }
  return { head: buf, body: Buffer.alloc(0) };
}

function parseHeaders(headBuf) {
  const headers = {};
  const text = headBuf.toString('utf8').replace(/\r\n/g, '\n');
  const unfolded = text.replace(/\n[ \t]+/g, ' ');
  unfolded.split('\n').forEach(line => {
    const idx = line.indexOf(':');
    if (idx <= 0) {
      return;
    }
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (!headers[key]) {
      headers[key] = value;
    } else {
      headers[key] += `, ${value}`;
    }
  });
  return headers;
}

function splitMultipart(bodyBuf, boundary) {
  const delimiter = Buffer.from(`--${boundary}`);
  const parts = [];
  let index = bodyBuf.indexOf(delimiter);
  if (index < 0) {
    return parts;
  }
  while (index >= 0) {
    const start = index + delimiter.length;
    if (bodyBuf.subarray(start, start + 2).toString() === '--') {
      break;
    } // 结束分隔符
    let cursor = start;
    if (bodyBuf[cursor] === 0x0d) {
      cursor += 2;
    } else if (bodyBuf[cursor] === 0x0a) {
      cursor += 1;
    }
    const next = bodyBuf.indexOf(delimiter, cursor);
    if (next < 0) {
      parts.push(bodyBuf.subarray(cursor));
      break;
    }
    parts.push(bodyBuf.subarray(cursor, next));
    index = next;
  }
  return parts;
}

function extractText(headers, bodyBuf, depth) {
  const contentType = String(headers['content-type'] || 'text/plain');
  const boundaryMatch = /boundary\s*=\s*"?([^";]+)"?/i.exec(contentType);
  if (/^multipart\//i.test(contentType) && boundaryMatch && (depth || 0) < 4) {
    const parts = splitMultipart(bodyBuf, boundaryMatch[1].trim());
    let plain = '';
    let html = '';
    parts.forEach(partBuf => {
      const { head, body } = splitHeadBody(partBuf);
      const sub = parseHeaders(head);
      const text = extractText(sub, body, (depth || 0) + 1);
      if (!text) {
        return;
      }
      if (/^text\/html/i.test(String(sub['content-type'] || ''))) {
        html += `\n${text}`;
      } else {
        plain += `\n${text}`;
      }
    });
    // 纯文本与 HTML 同时存在时合并解析：部分客户端纯文本分支为空壳，机器码只在 HTML 中
    const merged = [plain.trim(), html.trim()].filter(Boolean).join('\n');
    return merged.slice(0, MAX_BODY_CHARS);
  }

  const decoded = decodeTransfer(bodyBuf, headers['content-transfer-encoding']);
  let text = decodeBytes(decoded, charsetOf(contentType));
  if (/^text\/html/i.test(contentType)) {
    text = stripHtml(text);
  }
  return text.replace(/\r\n/g, '\n').trim().slice(0, MAX_BODY_CHARS);
}

/** 从任意文本中抽取机器码（去分组、归一化） */
function extractMachineCode(text) {
  // 去掉零宽/软连字符与未解码的零宽实体，避免机器码被不可见字符打断
  const src = String(text || '')
    .replace(/&(?:#8203|#x200B|ZeroWidthSpace);/gi, '')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '');
  const grouped = src.match(RE_GROUPED);
  const plain = src.match(RE_PLAIN);
  const candidates = [...(grouped || []), ...(plain || [])];
  for (const raw of candidates) {
    const code = normalizeMachineCode(raw);
    if (code) {
      return { machineCode: code, raw: raw.trim() };
    }
  }
  return { machineCode: null, raw: null };
}

/** 归一化机器码：大写 + 去分隔符 + I/L→1、O→0；非法返回 null */
function normalizeMachineCode(input) {
  const clean = String(input || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  if (clean.length !== 32) {
    return null;
  }
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  for (const ch of clean) {
    if (!alphabet.includes(ch)) {
      return null;
    }
  }
  return clean;
}

/** 展示格式：8 组 × 4 字符 */
function formatMachineCode(code) {
  const clean = String(code || '');
  return clean.match(/.{1,4}/g) ? clean.match(/.{1,4}/g).join('-') : clean;
}

/** 抽取客户编号（SW-YYYYMM-XXXX），返回规范大写形式 */
function extractCustomerNo(text) {
  const m = RE_CUSTOMER_NO.exec(String(text || ''));
  return m ? `SW-${m[1]}-${m[2]}`.toUpperCase() : null;
}

function extractAddress(value) {
  const text = String(value || '');
  const angle = /<([^>]+)>/.exec(text);
  if (angle) {
    return angle[1].trim().toLowerCase();
  }
  const plain = /([\w.+-]+@[\w-]+\.[\w.-]+)/.exec(text);
  return plain ? plain[1].toLowerCase() : text.trim().toLowerCase();
}

/**
 * 解析整封原始邮件
 * @param {Buffer|string} rawInput
 * @returns {{messageId:string,fromAddress:string,toAddress:string,subject:string,receivedAt:Date|null,bodyText:string,machineCode:string|null,customerNo:string|null}}
 */
function parseMail(rawInput) {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(String(rawInput || ''), 'utf8');
  const { head, body } = splitHeadBody(buf);
  const headers = parseHeaders(head);
  const bodyText = extractText(headers, body, 0);

  const digest = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32);
  const messageId = String(headers['message-id'] || `<local-${digest}@qaxqjt>`).replace(/^<|>$/g, '');

  const subject = decodeRfc2047(headers.subject || '');
  const fromAddress = extractAddress(headers.from);
  const toAddress = extractAddress(headers.to);
  const dateMs = Date.parse(headers.date || '');
  const receivedAt = Number.isFinite(dateMs) ? new Date(dateMs) : null;

  const combined = `${subject}\n${bodyText}`;
  const { machineCode } = extractMachineCode(combined);
  const customerNo = extractCustomerNo(combined);

  return { messageId, fromAddress, toAddress, subject, receivedAt, bodyText, machineCode, customerNo };
}

/* ---------------- 极简 IMAP 客户端（仅支持本场景所需命令） ---------------- */

function quoteImap(value) {
  return `"${String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')}"`;
}

class ImapClient {
  constructor(opts) {
    this.opts = opts;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.tagSeq = 0;
    this.waiters = [];
    this.closed = false;
    this.error = null;
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this._flushWaiters();
  }

  _flushWaiters() {
    const list = this.waiters;
    this.waiters = [];
    list.forEach(fn => fn());
  }

  _waitData(timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('IMAP_TIMEOUT')), timeoutMs);
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
      if (this.error) {
        clearTimeout(timer);
        reject(this.error);
      } else if (this.closed) {
        clearTimeout(timer);
        reject(new Error('IMAP_CONNECTION_CLOSED'));
      }
    });
  }

  async _readLine() {
    for (;;) {
      const idx = this.buffer.indexOf(Buffer.from('\r\n'));
      if (idx >= 0) {
        const line = this.buffer.subarray(0, idx).toString('utf8');
        this.buffer = this.buffer.subarray(idx + 2);
        return line;
      }
      if (this.closed) {
        return null;
      }

      await this._waitData();
    }
  }

  async _readBytes(n) {
    while (this.buffer.length < n) {
      if (this.closed) {
        throw new Error('IMAP_CONNECTION_CLOSED');
      }

      await this._waitData();
    }
    const out = this.buffer.subarray(0, n);
    this.buffer = this.buffer.subarray(n);
    return out;
  }

  async connect() {
    const { host, port, secure } = this.opts;
    this.socket = secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: false })
      : net.connect({ host, port });
    this.socket.setTimeout(60000);
    this.socket.on('data', chunk => this._onData(chunk));
    this.socket.on('error', err => {
      this.error = err;
      this._flushWaiters();
    });
    this.socket.on('close', () => {
      this.closed = true;
      this._flushWaiters();
    });
    await new Promise((resolve, reject) => {
      const event = secure ? 'secureConnect' : 'connect';
      const timer = setTimeout(() => reject(new Error('IMAP_CONNECT_TIMEOUT')), 20000);
      this.socket.once(event, () => {
        clearTimeout(timer);
        resolve();
      });
      this.socket.once('error', err => {
        clearTimeout(timer);
        reject(err);
      });
    });
    const greeting = await this._readLine();
    if (!greeting || !/^\*\s+OK/i.test(greeting)) {
      throw new Error('IMAP_GREETING_FAILED');
    }
  }

  async command(cmd, tag) {
    const id = tag || `A${++this.tagSeq}`;
    this.socket.write(`${id} ${cmd}\r\n`);
    return this._readUntilTag(id);
  }

  async _readUntilTag(tag) {
    const lines = [];
    const literals = [];
    for (;;) {
      const line = await this._readLine();
      if (line === null) {
        throw new Error('IMAP_CONNECTION_CLOSED');
      }
      const literal = /\{(\d+)\}$/.exec(line);
      if (literal) {
        // 该行是带字面量的响应头，真正的邮件正文在紧随其后的 N 字节

        literals.push(await this._readBytes(Number(literal[1])));
        continue;
      }
      lines.push(line);
      if (line.startsWith(`${tag} `)) {
        return { ok: /^OK\b/i.test(line.slice(tag.length + 1).trim()), lines, literals, status: line };
      }
    }
  }

  close() {
    try {
      this.socket.write('A999 LOGOUT\r\n');
    } catch (_) {
      /* ignore */
    }
    try {
      this.socket.end();
    } catch (_) {
      /* ignore */
    }
  }
}

/**
 * 拉取未读邮件原文
 * @param {{limit?:number, account?:object}} opts account 缺省时使用主邮箱
 * @returns {Promise<{uid:number,raw:Buffer,mailbox:string,accountId:string}[]>}
 */
async function fetchUnreadMessages({ limit = 20, account = null } = {}) {
  const cfg = account || mailboxAccounts()[0];
  if (!isAccountReady(cfg)) {
    throw new Error('IMAP_NOT_CONFIGURED');
  }

  const client = new ImapClient(cfg);
  const out = [];
  try {
    await client.connect();
    const login = await client.command(`LOGIN ${quoteImap(cfg.user)} ${quoteImap(cfg.password)}`);
    if (!login.ok) {
      // 认证失败若继续往下走，163 会在 SELECT 阶段拒绝，日志只看到
      // IMAP_SELECT_FAILED，掩盖「客户端授权码失效」这一真实根因。
      throw new Error('IMAP_LOGIN_FAILED ' + String(login.status || '').slice(0, 160));
    }
    // 163 要求先发 ID 命令，否则 SELECT 可能返回 Unsafe Login
    try {
      await client.command('ID ("name" "qaxqjt-cloud" "version" "1.0" "vendor" "qaxqjt")');
    } catch (_) {
      /* 兼容不支持 ID 的服务端 */
    }
    const selected = await client.command('SELECT "INBOX"');
    if (!selected.ok) {
      throw new Error('IMAP_SELECT_FAILED');
    }

    const search = await client.command('UID SEARCH UNSEEN');
    const searchLine = [...search.lines].reverse().find(l => /^\*\s+SEARCH/i.test(l)) || '';
    const uids = searchLine
      .replace(/^\*\s+SEARCH/i, '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
      .filter(n => Number.isInteger(n) && n > 0)
      .slice(-Math.max(1, Math.min(limit, 100)));

    for (const uid of uids) {
      const fetched = await client.command(`UID FETCH ${uid} (BODY.PEEK[])`);
      if (!fetched.ok || !fetched.literals.length) {
        continue;
      }
      out.push({ uid, raw: fetched.literals[0], mailbox: cfg.mailbox, accountId: cfg.id });

      await client.command(`UID STORE ${uid} +FLAGS (\\Seen)`);
    }
    return out;
  } finally {
    client.close();
  }
}

module.exports = {
  DEFAULT_MAILBOX,
  singleAccount,
  mailboxAccounts,
  configuredAccounts,
  findAccount,
  mailboxConfig,
  isImapConfigured,
  parseMail,
  extractText,
  decodeRfc2047,
  decodeQuotedPrintable,
  decodeBytes,
  extractMachineCode,
  normalizeMachineCode,
  formatMachineCode,
  extractCustomerNo,
  fetchUnreadMessages
};
