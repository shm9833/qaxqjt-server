'use strict';

/**
 * desktop/license-tool/keyfile.js —— 厂商私钥读取（支持明文 PEM 与口令加密两种形态）
 *
 * 明文：keys/vendor-private.pem
 * 加密：keys/vendor-private.enc（AES-256-GCM + scrypt 派生密钥）
 * 环境变量：QAXQJT_VENDOR_KEY（私钥路径）、QAXQJT_VENDOR_PASSPHRASE（口令）
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KEY_DIR = path.join(__dirname, 'keys');
const PLAIN_PATH = path.join(KEY_DIR, 'vendor-private.pem');
const ENC_PATH = path.join(KEY_DIR, 'vendor-private.enc');

function encryptPrivateKey(pem, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(pem, 'utf8'), cipher.final()]);
  return {
    v: 1,
    alg: 'aes-256-gcm+scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64')
  };
}

function decryptPrivateKey(box, passphrase) {
  const key = crypto.scryptSync(passphrase, Buffer.from(box.salt, 'base64'), 32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  const out = Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]);
  return out.toString('utf8');
}

function resolveKeyPath() {
  if (process.env.QAXQJT_VENDOR_KEY) return process.env.QAXQJT_VENDOR_KEY;
  if (fs.existsSync(PLAIN_PATH)) return PLAIN_PATH;
  if (fs.existsSync(ENC_PATH)) return ENC_PATH;
  throw new Error(`未找到厂商私钥，请先执行 keygen.js 生成（${PLAIN_PATH}）`);
}

function loadPrivateKey(passphrase) {
  const file = resolveKeyPath();
  const raw = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.enc')) {
    const code = passphrase || process.env.QAXQJT_VENDOR_PASSPHRASE;
    if (!code) throw new Error('私钥已加密，请提供口令（--passphrase 或 QAXQJT_VENDOR_PASSPHRASE）');
    return crypto.createPrivateKey(decryptPrivateKey(JSON.parse(raw), code));
  }
  return crypto.createPrivateKey(raw);
}

module.exports = {
  KEY_DIR,
  PLAIN_PATH,
  ENC_PATH,
  encryptPrivateKey,
  decryptPrivateKey,
  loadPrivateKey,
  resolveKeyPath
};
