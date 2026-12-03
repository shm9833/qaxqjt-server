'use strict';

/**
 * src/utils/secret-box.js —— 配置项敏感值加解密
 *
 * 设计要点：
 *   1) AES-256-GCM，随机 12 字节 IV，认证标签独立存放，密文格式 enc:v1:iv:tag:data（base64）
 *   2) 主密钥由 JWT_ACCESS_SECRET 经 SHA-256 派生，不额外新增必填环境变量（避免部署中断）
 *   3) 兼容明文：非 enc:v1: 前缀的值原样返回，便于从 .env 平滑迁移
 *   4) 页面展示只用 mask()，绝不回传明文
 */
const crypto = require('crypto');
const { env } = require('../config');

const PREFIX = 'enc:v1:';

function masterKey() {
  return crypto
    .createHash('sha256')
    .update(`qaxqjt:setting:${String(env.JWT_ACCESS_SECRET || '')}`)
    .digest();
}

function encrypt(plain) {
  const text = String(plain === undefined || plain === null ? '' : plain);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${data.toString('base64')}`;
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

function decrypt(stored) {
  const text = String(stored === undefined || stored === null ? '' : stored);
  if (!isEncrypted(text)) {
    return text;
  }
  const parts = text.slice(PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('SECRET_BOX_FORMAT_INVALID');
  }
  const iv = Buffer.from(parts[0], 'base64');
  const tag = Buffer.from(parts[1], 'base64');
  const data = Buffer.from(parts[2], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/**
 * 生成脱敏展示值
 * @param {string} plain 明文（可为空）
 * @returns {{configured:boolean, masked:string}}
 */
function mask(plain) {
  const text = String(plain === undefined || plain === null ? '' : plain);
  if (!text) {
    return { configured: false, masked: '' };
  }
  if (text.length <= 8) {
    return { configured: true, masked: '••••••' };
  }
  return { configured: true, masked: `••••••${text.slice(-4)}` };
}

module.exports = { encrypt, decrypt, isEncrypted, mask, PREFIX };
