'use strict';

/**
 * desktop/license-tool/issue.js —— 注册码签发核心（CLI 与 GUI 共用）
 */
const crypto = require('crypto');
const codec = require('../license/codec');
const keyfile = require('./keyfile');

function normalizeMachineCode(input) {
  return String(input || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');
}

/**
 * @param {{machineCode:string, customerId:number, customerName?:string, days?:number,
 *          expiryDay?:number, edition?:number, passphrase?:string, now?:number}} opts
 */
function issue(opts) {
  const options = opts || {};
  const machineCode = normalizeMachineCode(options.machineCode);
  if (machineCode.length !== 32) {
    const e = new Error(`机器码应为 32 位（当前 ${machineCode.length} 位），请让客户从激活页完整复制`);
    e.code = 'INVALID_MACHINE_CODE';
    throw e;
  }
  const customerId = Number(options.customerId);
  if (!Number.isInteger(customerId) || customerId < 1 || customerId > 0xffffffff) {
    const e = new Error('客户编号必须是 1 ~ 4294967295 的整数');
    e.code = 'INVALID_CUSTOMER_ID';
    throw e;
  }
  const now = options.now === undefined ? Date.now() : options.now;
  const issueDay = codec.dayNow(now);
  let expiryDay = Number(options.expiryDay || 0);
  if (!expiryDay) {
    const days = Number(options.days || 0);
    expiryDay = days > 0 ? issueDay + days : 0;
  }
  if (expiryDay && expiryDay <= issueDay) {
    const e = new Error('到期日必须晚于今天');
    e.code = 'INVALID_EXPIRY';
    throw e;
  }
  const edition = options.edition === undefined ? codec.EDITION_LITE : Number(options.edition);
  if (!codec.VALID_EDITIONS.includes(edition)) {
    const e = new Error('版本必须是 1(基础版)/2(标准版)/3(旗舰版)');
    e.code = 'INVALID_EDITION';
    throw e;
  }

  const privateKey = keyfile.loadPrivateKey(options.passphrase);
  const payload = codec.encodePayload({
    edition,
    customerId,
    issueDay,
    expiryDay,
    machineCode
  });
  const sig = crypto.sign(null, payload, privateKey);
  const code = codec.buildCode(payload, sig);

  return {
    ok: true,
    code,
    customerId,
    customerName: options.customerName || '',
    machineCode,
    issuedAt: new Date(now).toISOString(),
    issueDay,
    expiryDay,
    expiryDate: codec.formatDay(expiryDay),
    edition,
    editionName: codec.editionNameOf(edition)
  };
}

module.exports = { issue, normalizeMachineCode };
