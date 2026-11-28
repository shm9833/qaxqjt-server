#!/usr/bin/env node
'use strict';

/**
 * scripts/gen-wxacode.js —— 生成微信小程序码（wxacode.getUnlimited）
 *
 * 用途：为网页二维码位生成「永久小程序码」，长按即可直接唤起小程序，替代原先指向 H5 的普通链接二维码。
 *
 * 用法（在 server 目录执行）：
 *   node scripts/gen-wxacode.js \
 *     --db  <生产 prod.db 副本路径> \
 *     --env <生产 .env 路径> \
 *     --page pages/plays/index \
 *     --scene from=web \
 *     --out <输出 PNG 路径>
 *
 * 认证：AppID/Secret 取自生产配置（settings 表 WXPAY_APPID / WXPAY_APP_SECRET），
 *       密文用 JWT_ACCESS_SECRET 派生密钥解密；脚本不打印、不落盘任何密钥。
 *
 * 依赖：Node.js >= 22（内置 node:sqlite），无需额外 npm 包。
 */

const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function readEnv(file) {
  const text = fs.readFileSync(file, 'utf8');
  const map = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) map[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return map;
}

function decryptSecret(stored, jwtSecret) {
  const text = String(stored || '');
  if (!text.startsWith('enc:v1:')) return text;
  const parts = text.slice('enc:v1:'.length).split(':');
  if (parts.length !== 3) throw new Error('密文格式非法');
  const key = crypto.createHash('sha256').update('qaxqjt:setting:' + String(jwtSecret || '')).digest();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[0], 'base64'));
  decipher.setAuthTag(Buffer.from(parts[1], 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64')), decipher.final()]).toString('utf8');
}

function readSetting(db, key) {
  const row = db.prepare('select value from settings where key = ?').get(key);
  return row ? row.value : null;
}

function pngSize(buf) {
  if (buf.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function getAccessToken(appid, secret) {
  const res = await fetch('https://api.weixin.qq.com/cgi-bin/stable_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credential', appid, secret, force_refresh: false })
  });
  const j = await res.json();
  if (!j.access_token) throw new Error('获取 access_token 失败：errCode=' + j.errcode + ' errMsg=' + j.errmsg);
  return j.access_token;
}

async function genCode(token, page, scene, checkPath) {
  const res = await fetch('https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=' + encodeURIComponent(token), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scene,
      page,
      check_path: checkPath,
      env_version: 'release',
      width: 1000,
      auto_color: false,
      line_color: { r: 0, g: 0, b: 0 },
      is_hyaline: false
    })
  });
  const type = res.headers.get('content-type') || '';
  const buf = Buffer.from(await res.arrayBuffer());
  if (type.indexOf('image') === -1) {
    let j = {};
    try { j = JSON.parse(buf.toString('utf8')); } catch (_) {}
    const err = new Error('生成小程序码失败：errCode=' + j.errcode + ' errMsg=' + j.errmsg);
    err.errcode = j.errcode;
    throw err;
  }
  return { buf, type };
}

(async () => {
  const dbPath = arg('db');
  const envPath = arg('env');
  const page = arg('page', 'pages/plays/index');
  const scene = arg('scene', 'from=web');
  const out = arg('out');
  if (!dbPath || !envPath || !out) throw new Error('缺少 --db / --env / --out 参数');

  const env = readEnv(envPath);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const appid = String(readSetting(db, 'WXPAY_APPID') || '').trim();
  const storedSecret = readSetting(db, 'WXPAY_APP_SECRET');
  db.close();
  if (!appid || !storedSecret) throw new Error('生产配置缺少 WXPAY_APPID / WXPAY_APP_SECRET');
  const secret = decryptSecret(storedSecret, env.JWT_ACCESS_SECRET);
  if (!secret) throw new Error('AppSecret 解密结果为空');

  console.log('appid=' + appid + ' secretLen=' + secret.length + ' page=' + page + ' scene=' + scene);

  const token = await getAccessToken(appid, secret);
  console.log('access_token 获取成功');

  let buf;
  let ctype = '';
  let checkPath = true;
  try {
    const r = await genCode(token, page, scene, true);
    buf = r.buf; ctype = r.type;
    console.log('生成成功（check_path=true，页面已存在于线上版本）');
  } catch (e) {
    if (e.errcode === 41030) {
      checkPath = false;
      console.log('check_path=true 失败（41030：页面不在线上版本），改用 check_path=false 生成');
      const r = await genCode(token, page, scene, false);
      buf = r.buf; ctype = r.type;
      console.log('生成成功（check_path=false）');
    } else {
      throw e;
    }
  }

  fs.writeFileSync(out + '.jpg', buf);
  console.log('contentType=' + ctype + ' head=' + buf.slice(0, 16).toString('hex'));
  const size = pngSize(buf);
  if (!size) {
    console.log(JSON.stringify({ ok: true, checkPath, bytes: buf.length, format: 'jpeg', jpeg: out + '.jpg', note: '微信返回 JPEG，请转换为 PNG 后再作为网页资源使用' }));
    return;
  }
  console.log(JSON.stringify({ ok: true, checkPath, bytes: buf.length, ...size, out }));
})().catch(e => {
  console.error('FAILED ' + e.message);
  process.exitCode = 1;
});
