'use strict';
/* 服务端执行器：读取 payload JSON，通过本机接口写入配置中心（审计 + 热生效）
 * 用法：node fill-wxpay-runner.js <payload.json>
 * 说明：由 fill-wxpay-secrets.ps1 自动上传、执行并删除，不要单独长期保留 */
process.chdir('C:/qaxqjt-server');
require('C:/qaxqjt-server/node_modules/dotenv').config({ path: 'C:/qaxqjt-server/.env' });
const fs = require('fs');
const { signAccess } = require('C:/qaxqjt-server/src/utils/crypto');

const BASE = 'http://127.0.0.1:3001';
const WATCH = [
  'WXPAY_MCHID', 'WXPAY_APPID', 'WXPAY_SERIAL_NO', 'WXPAY_APIV3_KEY',
  'WXPAY_PRIVATE_KEY', 'WXPAY_PRIVATE_KEY_PATH', 'WXPAY_NOTIFY_URL', 'WXPAY_ENABLED'
];

(async () => {
  const payloadPath = process.argv[2];
  if (!payloadPath || !fs.existsSync(payloadPath)) {
    console.log('FATAL 缺少 payload 文件');
    process.exit(1);
  }
  const items = JSON.parse(fs.readFileSync(payloadPath, 'utf8'));
  if (!Array.isArray(items) || !items.length) {
    console.log('FATAL payload 为空');
    process.exit(1);
  }

  const token = signAccess({ sub: 'cfg-cli', username: 'admin', role: 'super_admin', realName: '系统管理员' });
  const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };

  const put = await fetch(BASE + '/v1/admin/config', {
    method: 'PUT', headers: auth, body: JSON.stringify({ items })
  });
  const text = await put.text();
  console.log('PUT_STATUS=' + put.status);
  let j = null;
  try { j = JSON.parse(text); } catch (_) { j = null; }
  if (!j || !j.data) {
    console.log('PUT_BODY=' + text.slice(0, 400));
    process.exit(2);
  }
  console.log('CHANGED=' + j.data.changed);
  for (const c of (j.data.changes || [])) {
    console.log('  ' + c.key + ' :: ' + JSON.stringify(c.before) + ' -> ' + JSON.stringify(c.after));
  }

  const g = await fetch(BASE + '/v1/admin/config', { headers: { Authorization: 'Bearer ' + token } });
  const gj = JSON.parse(await g.text());
  const all = ((gj.data && gj.data.groups) || []).flatMap(x => x.items || []);
  for (const k of WATCH) {
    const it = all.find(x => x.key === k) || {};
    if (it.secret) {
      console.log(k + ' => configured=' + it.configured + ' masked=' + (it.masked || '') + ' source=' + it.source);
    } else {
      console.log(k + ' => value=' + JSON.stringify(it.value) + ' source=' + it.source);
    }
  }

  const p = await fetch(BASE + '/v1/public/self-order/config');
  const pj = JSON.parse(await p.text());
  const d = pj.data || pj;
  console.log('PUBLIC payEnabled=' + d.payEnabled + ' payMode=' + d.payMode);
})().catch(e => {
  console.error('FATAL ' + (e && e.message));
  process.exit(1);
});
