'use strict';

/**
 * src/services/smtp-sender.js —— 极简 SMTP 发信客户端（纯 Node，无第三方依赖）
 *
 * 用途：自助下单支付成功后，自动把注册码发送到客户邮箱。
 * 协议：EHLO → AUTH LOGIN(base64) → MAIL FROM → RCPT TO → DATA → QUIT（支持 465 隐式 TLS）。
 * 编码：主题 RFC2047（=?UTF-8?B?..?=），正文 text/plain + base64（避免行首点号被当成结束符）。
 *
 * 配置（src/config，.env）：
 *   SOFTWARE_SMTP_HOST          默认 smtp.163.com
 *   SOFTWARE_SMTP_PORT          默认 465
 *   SOFTWARE_SMTP_SECURE        默认 true（隐式 TLS）
 *   SOFTWARE_SMTP_USER          缺省回退 SOFTWARE_IMAP_USER
 *   SOFTWARE_SMTP_PASSWORD      缺省回退 SOFTWARE_IMAP_PASSWORD（163 客户端授权码）
 *   SOFTWARE_SMTP_FROM          缺省回退 SOFTWARE_MAILBOX
 */

const tls = require('tls');
const net = require('net');
const os = require('os');
const crypto = require('crypto');
const { env } = require('../config');
// SMTP 参数支持后台配置（保存即生效），未配置时回落到 .env / IMAP 账号
const runtimeConfig = require('./runtime-config');
const logger = require('../utils/logger');

const DEFAULT_TIMEOUT_MS = 25000;

/** 把底层 SMTP 错误归成可运营的类别（不改变对外的统一 503 语义） */
function classifySmtpError(err) {
  const text = String((err && err.message) || '');
  const phaseMatch = /^([A-Z_]+)\s/.exec(text);
  const phase = phaseMatch ? phaseMatch[1] : 'unknown';
  let code = 'SMTP_UNKNOWN';
  if (/^AUTH_FAILED/.test(text) || /\b535\b/.test(text)) {
    code = 'SMTP_AUTH_FAILED';
  } else if (/SMTP_TIMEOUT|SMTP_CONNECT_TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT/.test(text)) {
    code = 'SMTP_TIMEOUT';
  } else if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|SMTP_CONNECTION_CLOSED|GREETING_FAILED/.test(text)) {
    code = 'SMTP_CONNECT_FAILED';
  } else if (/^(EHLO|AUTH_LOGIN|AUTH_USER|MAIL_FROM|RCPT_TO|DATA|DATA_END)_FAILED/.test(text)) {
    code = 'SMTP_REJECTED';
  } else if (/CERT|TLS|SSL|ERR_TLS/.test(text)) {
    code = 'SMTP_TLS_FAILED';
  }
  return { code, phase };
}

/** 解析发信账号配置（SMTP_* 优先，缺省回退 IMAP 账号与主邮箱） */
function resolveAccount() {
  const user = String(runtimeConfig.getStr('SOFTWARE_SMTP_USER') || env.SOFTWARE_IMAP_USER || '').trim();
  const password = String(runtimeConfig.getStr('SOFTWARE_SMTP_PASSWORD') || env.SOFTWARE_IMAP_PASSWORD || '').trim();
  const from = String(runtimeConfig.getStr('SOFTWARE_SMTP_FROM') || env.SOFTWARE_MAILBOX || user || '').trim();
  const secureRaw = runtimeConfig.get('SOFTWARE_SMTP_SECURE');
  return {
    host: String(runtimeConfig.getStr('SOFTWARE_SMTP_HOST') || 'smtp.163.com').trim(),
    port: Number(runtimeConfig.getNum('SOFTWARE_SMTP_PORT') || 465),
    secure: secureRaw === null || secureRaw === '' ? true : Boolean(secureRaw),
    user,
    password,
    from
  };
}

/** 发信能力是否就绪（未配置账号时返回 false，不抛错） */
function isMailerReady() {
  const acc = resolveAccount();
  return Boolean(acc.host && acc.port && acc.user && acc.password && acc.from);
}

/** 供页面/接口展示的发信账号信息（不含密码） */
function mailerInfo() {
  const acc = resolveAccount();
  return {
    ready: isMailerReady(),
    host: acc.host,
    port: acc.port,
    secure: acc.secure,
    user: acc.user,
    from: acc.from
  };
}

/** RFC2047 编码（UTF-8 + Base64），按 45 字节分段（按字符切分，避免撕裂多字节汉字） */
function encodeHeader(value) {
  const text = String(value || '');
  if (/^[\x20-\x7e]*$/.test(text)) {
    return text;
  }
  const chunks = [];
  let current = '';
  let bytes = 0;
  for (const ch of text) {
    const len = Buffer.byteLength(ch, 'utf8');
    if (bytes + len > 45 && current) {
      chunks.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += len;
  }
  if (current) {
    chunks.push(current);
  }
  return chunks.map(c => `=?UTF-8?B?${Buffer.from(c, 'utf8').toString('base64')}?=`).join('\r\n ');
}

/** base64 正文按 76 字符折行 */
function base64Body(text) {
  return Buffer.from(String(text || ''), 'utf8')
    .toString('base64')
    .replace(/.{1,76}/g, '$&\r\n')
    .trim();
}

/** 从 From 中拆出纯地址（用于 MAIL FROM） */
function bareAddress(value) {
  const angle = /<([^>]+)>/.exec(String(value || ''));
  if (angle) {
    return angle[1].trim();
  }
  return String(value || '').trim();
}

/** SMTP 会话客户端：按行读写、阶段化错误信息 */
class SmtpClient {
  constructor(acc, timeoutMs) {
    this.acc = acc;
    this.timeoutMs = timeoutMs || DEFAULT_TIMEOUT_MS;
    this.socket = null;
    this.buffer = '';
    this.waiters = [];
    this.closed = false;
    this.error = null;
    this.timer = null;
  }

  _onData(chunk) {
    this.buffer += chunk.toString('utf8');
    this._flush();
  }

  _flush() {
    const list = this.waiters;
    this.waiters = [];
    list.forEach(fn => fn());
  }

  _waitData() {
    return new Promise((resolve, reject) => {
      this.waiters.push(resolve);
      if (this.error) {
        reject(this.error);
      } else if (this.closed) {
        reject(new Error('SMTP_CONNECTION_CLOSED'));
      }
    });
  }

  async _readLine() {
    for (;;) {
      const idx = this.buffer.indexOf('\r\n');
      if (idx >= 0) {
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 2);
        return line;
      }
      if (this.closed) {
        throw new Error('SMTP_CONNECTION_CLOSED');
      }

      await this._waitData();
    }
  }

  async _readReply() {
    const lines = [];
    for (;;) {
      const line = await this._readLine();
      lines.push(line);
      // 多行响应：第 4 位为 '-' 表示还有后续行
      if (line.length < 4 || line[3] !== '-') {
        break;
      }
    }
    const last = lines[lines.length - 1] || '';
    return { code: Number(last.slice(0, 3)), text: lines.join(' | ') };
  }

  async connect() {
    const { host, port, secure } = this.acc;
    // IP 直连时不能设置 servername（Node 会抛 ERR_INVALID_ARG_VALUE）
    const tlsOptions = net.isIP(host) ? { host, port } : { host, port, servername: host };
    this.socket = secure ? tls.connect({ ...tlsOptions, rejectUnauthorized: false }) : net.connect({ host, port });
    this.socket.setEncoding('utf8');
    this.socket.setTimeout(this.timeoutMs);
    this.socket.on('data', chunk => this._onData(chunk));
    this.socket.on('error', err => {
      this.error = err;
      this._flush();
    });
    this.socket.on('close', () => {
      this.closed = true;
      this._flush();
    });
    this.socket.on('timeout', () => {
      this.error = new Error('SMTP_TIMEOUT');
      try {
        this.socket.destroy();
      } catch (_) {
        /* ignore */
      }
      this._flush();
    });

    await new Promise((resolve, reject) => {
      const event = secure ? 'secureConnect' : 'connect';
      const timer = setTimeout(() => reject(new Error('SMTP_CONNECT_TIMEOUT')), this.timeoutMs);
      this.socket.once(event, () => {
        clearTimeout(timer);
        resolve();
      });
      this.socket.once('error', err => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const greeting = await this._readReply();
    if (greeting.code !== 220) {
      throw new Error(`GREETING_FAILED ${greeting.code} ${greeting.text}`);
    }
  }

  /** 发送一条命令并断言返回码 */
  async command(line, expect, phase) {
    this.socket.write(`${line}\r\n`);
    const reply = await this._readReply();
    if (reply.code !== expect) {
      throw new Error(`${phase} ${reply.code} ${reply.text}`);
    }
    return reply;
  }

  async auth() {
    this.socket.write('AUTH LOGIN\r\n');
    const challenge = await this._readReply();
    if (challenge.code !== 334) {
      throw new Error(`AUTH_LOGIN ${challenge.code} ${challenge.text}`);
    }
    this.socket.write(`${Buffer.from(this.acc.user, 'utf8').toString('base64')}\r\n`);
    const userReply = await this._readReply();
    if (userReply.code !== 334) {
      throw new Error(`AUTH_USER ${userReply.code} ${userReply.text}`);
    }
    this.socket.write(`${Buffer.from(this.acc.password, 'utf8').toString('base64')}\r\n`);
    const passReply = await this._readReply();
    if (passReply.code !== 235) {
      throw new Error(`AUTH_FAILED ${passReply.code} ${passReply.text}`);
    }
  }

  /** 握手：EHLO + AUTH（不产生任何邮件，供连通性自检复用） */
  async handshake() {
    await this.command(`EHLO ${os.hostname() || 'qaxqjt-cloud'}`, 250, 'EHLO_FAILED');
    await this.auth();
  }

  async send(message, recipients) {
    const from = bareAddress(this.acc.from);
    await this.handshake();
    await this.command(`MAIL FROM:<${from}>`, 250, 'MAIL_FROM_FAILED');
    for (const rcpt of recipients) {
      await this.command(`RCPT TO:<${rcpt}>`, 250, 'RCPT_TO_FAILED');
    }
    this.socket.write('DATA\r\n');
    const dataReply = await this._readReply();
    if (dataReply.code !== 354) {
      throw new Error(`DATA_FAILED ${dataReply.code} ${dataReply.text}`);
    }
    // 正文 base64，无需做点号转义；结尾必须 CRLF.CRLF
    this.socket.write(`${message}\r\n.\r\n`);
    const endReply = await this._readReply();
    if (endReply.code !== 250) {
      throw new Error(`DATA_END_FAILED ${endReply.code} ${endReply.text}`);
    }
  }

  quit() {
    try {
      this.socket.write('QUIT\r\n');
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
 * 发送一封邮件
 * @param {{to:string, subject:string, text?:string, html?:string}} input
 * @returns {Promise<{messageId:string}>}
 */
async function sendMail(input) {
  const acc = resolveAccount();
  if (!isMailerReady()) {
    const err = new Error('MAIL_NOT_CONFIGURED：未配置 SMTP 账号（SOFTWARE_SMTP_USER / SOFTWARE_SMTP_PASSWORD）');
    err.code = 'MAIL_NOT_CONFIGURED';
    throw err;
  }

  const to = String((input && input.to) || '')
    .split(/[,;]/)
    .map(s => s.trim())
    .filter(Boolean);
  if (!to.length) {
    const err = new Error('MAIL_NO_RECIPIENT');
    err.code = 'MAIL_NO_RECIPIENT';
    throw err;
  }

  const subject = String((input && input.subject) || '软件授权注册码');
  const body = String((input && (input.text || input.html)) || '');
  const domain = (bareAddress(acc.from).split('@')[1] || 'qaxqjt.local').trim();
  const messageId = `<${Date.now().toString(36)}.${crypto.randomBytes(6).toString('hex')}@${domain}>`;

  const headers = [
    `From: ${acc.from}`,
    `To: ${to.join(', ')}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64'
  ];
  const message = `${headers.join('\r\n')}\r\n\r\n${base64Body(body)}`;

  const client = new SmtpClient(acc, DEFAULT_TIMEOUT_MS);
  const timer = setTimeout(() => {
    client.error = new Error('SMTP_TIMEOUT');
    try {
      client.socket && client.socket.destroy();
    } catch (_) {
      /* ignore */
    }
    client._flush();
  }, DEFAULT_TIMEOUT_MS);

  try {
    await client.connect();
    await client.send(message, to);
    return { messageId };
  } catch (err) {
    const { code, phase } = classifySmtpError(err);
    err.code = code;
    err.smtpPhase = phase;
    logger.warn({ code, phase, err: err.message, to, host: acc.host, port: acc.port, user: acc.user }, 'SMTP 发信失败');
    throw err;
  } finally {
    clearTimeout(timer);
    client.quit();
  }
}

/**
 * 只验证「能否连上并通过认证」：不发信、不写库、不消耗业务配额。
 * 供 scripts/smtp-selftest.js 与后续后台「测试连接」复用。
 */
async function verifySmtp() {
  const acc = resolveAccount();
  if (!isMailerReady()) {
    const err = new Error('MAIL_NOT_CONFIGURED：SMTP 账号或授权码未配置');
    err.code = 'MAIL_NOT_CONFIGURED';
    throw err;
  }
  const client = new SmtpClient(acc, DEFAULT_TIMEOUT_MS);
  const timer = setTimeout(() => {
    client.error = new Error('SMTP_TIMEOUT');
    if (client.socket) {
      client.socket.destroy();
    }
    client._flush();
  }, DEFAULT_TIMEOUT_MS);
  try {
    await client.connect();
    await client.handshake();
    return {
      ok: true,
      host: acc.host,
      port: acc.port,
      secure: acc.secure,
      user: acc.user,
      source: runtimeConfig.sourceOf('SOFTWARE_SMTP_PASSWORD')
    };
  } catch (err) {
    const classified = classifySmtpError(err);
    err.code = classified.code;
    err.smtpPhase = classified.phase;
    throw err;
  } finally {
    clearTimeout(timer);
    client.quit();
  }
}

module.exports = { isMailerReady, sendMail, mailerInfo, verifySmtp };
