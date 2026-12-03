'use strict';

/**
 * 软件购买客户管理模块 集成测试（HTTP 层 / supertest）
 *
 * 覆盖：
 *   1. 鉴权与权限矩阵（401 / 403，读写角色分离，删除仅超管）
 *   2. 客户 CRUD：必填 5 字段校验、落库、唯一回单号/流水号冲突、软删除
 *   3. 机器码：人工关联、格式校验、跨客户冲突
 *   4. 邮件接收：Token 鉴权、自动关联（linked）、未匹配（unmatched）、幂等（duplicate）
 *   5. 款项流转：submit / confirm / reject 及前置状态校验
 *   6. 交付：前置条件校验与成功流转
 *   7. 提醒机制 / 流程节点 / 统计 / CSV 导出
 *
 * 桩：prisma（software_customers_v1 等四张表）+ audit-service
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.neon.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.JWT_ISSUER = process.env.JWT_ISSUER || 'qaxqjt-cloud';
process.env.JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'qaxqjt-admin-front';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
process.env.SOFTWARE_MAIL_WEBHOOK_TOKEN = 'test-mail-token-123';
process.env.SOFTWARE_IMAP_PASSWORD = '';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const controllerDir = path.resolve(__dirname, '../src/controllers');
const prismaId = require.resolve('../utils/prisma', { paths: [controllerDir] });

const CODE = 'ABCDEFGHJKMNPQRSTVWXYZ0123456789';
const CODE_GROUPED = 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789';

let captured = {};
let _customer = null; // softwareCustomerV1.findUnique 返回值
let _listRows = []; // findMany / count 返回值
let _findFirstImpl = async () => null;
let _mcExisting = null; // softwareMachineCodeV1.findFirst 返回值
let _mailExisting = null; // softwareMailMessageV1.findUnique 返回值

const stubPrisma = {
  softwareCustomerV1: {
    findMany: async args => {
      captured.findMany = args;
      return _listRows;
    },
    count: async args => {
      captured.count = args;
      return _listRows.length;
    },
    findFirst: async args => {
      captured.findFirst = args;
      return _findFirstImpl(args);
    },
    findUnique: async args => {
      captured.findUnique = args;
      return _customer;
    },
    create: async args => {
      captured.create = args;
      return { ...args.data };
    },
    update: async args => {
      captured.update = args;
      return { ...(_customer || {}), ...args.data, id: args.where.id };
    }
  },
  softwareMachineCodeV1: {
    findFirst: async args => {
      captured.mcFindFirst = args;
      return _mcExisting;
    },
    create: async args => {
      captured.mcCreate = args;
      return { ...args.data };
    },
    update: async args => {
      captured.mcUpdate = args;
      return { ...args.data, id: args.where.id };
    }
  },
  softwareMailMessageV1: {
    findUnique: async args => {
      captured.mailFindUnique = args;
      return _mailExisting;
    },
    create: async args => {
      captured.mailCreate = args;
      return { ...args.data };
    },
    update: async args => {
      captured.mailUpdate = args;
      return { ...args.data, id: args.where.id };
    },
    findMany: async args => {
      captured.mailFindMany = args;
      return [];
    },
    count: async () => 0
  },
  softwareCustomerFlowLogV1: {
    create: async args => {
      captured.flowLog = args;
      return { ...args.data };
    },
    findMany: async () => []
  }
};
require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: stubPrisma };

let auditCalls = [];
const auditId = require.resolve('../services/audit-service', { paths: [controllerDir] });
require.cache[auditId] = {
  id: auditId,
  filename: auditId,
  loaded: true,
  exports: {
    audit: async entry => {
      auditCalls.push(entry);
    }
  }
};

const app = require('../src/app');
const handler = app.callback();

function signToken(role) {
  return jwt.sign(
    { sub: 'acc_test', username: 'testadmin', role, realName: '测试管理员' },
    process.env.JWT_ACCESS_SECRET,
    { issuer: process.env.JWT_ISSUER, audience: process.env.JWT_AUDIENCE, expiresIn: '1h' }
  );
}
const auth = role => ({ Authorization: 'Bearer ' + signToken(role) });

function daysAgo(n) {
  return new Date(Date.now() - n * 86400000);
}

function customerFixture(overrides = {}) {
  const at = new Date();
  return {
    id: 'swc_001',
    customerNo: 'SW-202611-0001',
    customerType: 'organization',
    customerName: '秦安某文化传媒公司',
    contactPerson: '王经理',
    phone: '13800000001',
    email: 'buyer@example.com',
    region: '甘肃天水',
    address: '秦安县兴国镇',
    licenseEdition: 'standard',
    licenseYears: 1,
    orderAmount: '6600.00',
    receiptAccount: '中国农业银行 6228480000000000000',
    receiptQrUrl: 'https://cdn.example.com/qr/pay.png',
    payerUnit: '秦安某文化传媒公司',
    receiptNo: 'HD20261107001',
    serialNo: 'LS20261107001',
    machineCode: null,
    machineCodeStatus: 'pending',
    machineCodeSource: null,
    machineCodeAt: null,
    paymentStatus: 'unpaid',
    paymentAt: null,
    paymentBy: null,
    deliveryStatus: 'pending',
    deliveredAt: null,
    deliveryNote: null,
    currentStep: 'customer_created',
    status: 'active',
    remark: null,
    createdBy: 'acc_test',
    createdAt: at,
    updatedAt: at,
    ts: BigInt(at.getTime()),
    ...overrides
  };
}

/** 合法创建体：5 个必填字段齐全 */
function createBody(overrides = {}) {
  return {
    customerType: 'organization',
    customerName: '秦安某文化传媒公司',
    contactPerson: '王经理',
    phone: '13800000001',
    email: 'buyer@example.com',
    region: '甘肃天水',
    licenseEdition: 'standard',
    licenseYears: 1,
    orderAmount: 6600,
    receiptAccount: '中国农业银行 6228480000000000000',
    receiptQrUrl: 'https://cdn.example.com/qr/pay.png',
    payerUnit: '秦安某文化传媒公司',
    receiptNo: 'HD20261107001',
    serialNo: 'LS20261107001',
    ...overrides
  };
}

const reset = () => {
  captured = {};
  auditCalls = [];
  _customer = null;
  _listRows = [];
  _findFirstImpl = async () => null;
  _mcExisting = null;
  _mailExisting = null;
};

/* ==================== 鉴权 / 权限 ==================== */

test('GET /v1/software-customers 无 token 返回 401', async () => {
  const res = await request(handler).get('/v1/software-customers');
  assert.strictEqual(res.status, 401);
});

test('GET /v1/software-customers 使用 staff 角色返回 403', async () => {
  const res = await request(handler).get('/v1/software-customers').set(auth('staff'));
  assert.strictEqual(res.status, 403);
  assert.strictEqual(res.body.error.code, 'FORBIDDEN');
});

test('GET /v1/software-customers finance_view 只读角色可访问', async () => {
  reset();
  const res = await request(handler).get('/v1/software-customers').set(auth('finance_view'));
  assert.strictEqual(res.status, 200);
});

test('POST /v1/software-customers finance_admin 无写权限返回 403', async () => {
  const res = await request(handler).post('/v1/software-customers').set(auth('finance_admin')).send(createBody());
  assert.strictEqual(res.status, 403);
});

test('DELETE /v1/software-customers/:id ops 角色非超管返回 403', async () => {
  const res = await request(handler).delete('/v1/software-customers/swc_001').set(auth('ops'));
  assert.strictEqual(res.status, 403);
});

/* ==================== 新增（必填字段） ==================== */

test('POST 缺少必填客户名称返回 400', async () => {
  const body = createBody();
  delete body.customerName;
  const res = await request(handler).post('/v1/software-customers').set(auth('ops')).send(body);
  assert.strictEqual(res.status, 400);
  assert.strictEqual(res.body.error.code, 'VALIDATION_ERROR');
});

test('POST 缺少收款账户返回 400', async () => {
  const body = createBody();
  delete body.receiptAccount;
  const res = await request(handler).post('/v1/software-customers').set(auth('ops')).send(body);
  assert.strictEqual(res.status, 400);
});

test('POST 缺少收款二维码返回 400', async () => {
  const body = createBody();
  delete body.receiptQrUrl;
  const res = await request(handler).post('/v1/software-customers').set(auth('ops')).send(body);
  assert.strictEqual(res.status, 400);
});

test('POST 缺少回单号返回 400', async () => {
  const body = createBody();
  delete body.receiptNo;
  const res = await request(handler).post('/v1/software-customers').set(auth('ops')).send(body);
  assert.strictEqual(res.status, 400);
});

test('POST 缺少流水号返回 400', async () => {
  const body = createBody();
  delete body.serialNo;
  const res = await request(handler).post('/v1/software-customers').set(auth('ops')).send(body);
  assert.strictEqual(res.status, 400);
});

test('POST 成功返回 201 + 5 个必填字段落库 + 自动编号', async () => {
  reset();
  const res = await request(handler).post('/v1/software-customers').set(auth('ops')).send(createBody());
  assert.strictEqual(res.status, 201);
  const data = captured.create.data;
  assert.strictEqual(data.receiptAccount, '中国农业银行 6228480000000000000');
  assert.strictEqual(data.receiptQrUrl, 'https://cdn.example.com/qr/pay.png');
  assert.strictEqual(data.payerUnit, '秦安某文化传媒公司');
  assert.strictEqual(data.receiptNo, 'HD20261107001');
  assert.strictEqual(data.serialNo, 'LS20261107001');
  assert.match(data.customerNo, /^SW-\d{6}-\d{4}$/);
  assert.strictEqual(data.paymentStatus, 'unpaid');
  assert.strictEqual(data.deliveryStatus, 'pending');
  assert.strictEqual(data.currentStep, 'customer_created');
  assert.strictEqual(data.status, 'active');
  // 流程日志 + 操作日志
  assert.strictEqual(captured.flowLog.data.node, 'customer_created');
  assert.ok(auditCalls.some(c => c.action === 'create' && c.module === 'software_customers'));
});

test('POST 成功后编号的 .0001 序号来自已有客户递增', async () => {
  reset();
  // 编号前缀按当前自然月生成，避免跨月后用例硬编码过期
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  _findFirstImpl = async () => ({ customerNo: `SW-${ym}-0007` });
  const res = await request(handler).post('/v1/software-customers').set(auth('ops')).send(createBody());
  assert.strictEqual(res.status, 201);
  assert.strictEqual(captured.create.data.customerNo, `SW-${ym}-0008`);
});

/* ==================== 列表 / 详情 / 编辑 ==================== */

test('GET 列表返回分页 meta 且默认只查 active', async () => {
  reset();
  _listRows = [customerFixture()];
  const res = await request(handler).get('/v1/software-customers?page=2&pageSize=10').set(auth('super_admin'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.meta.page, 2);
  assert.strictEqual(res.body.meta.pageSize, 10);
  assert.strictEqual(res.body.meta.total, 1);
  assert.strictEqual(captured.findMany.where.status, 'active');
  assert.strictEqual(captured.findMany.skip, 10);
});

test('GET 列表按款项状态筛选透传 where', async () => {
  reset();
  const res = await request(handler).get('/v1/software-customers?paymentStatus=submitted').set(auth('super_admin'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(captured.findMany.where.paymentStatus, 'submitted');
});

test('GET 列表 keyword 覆盖回单号/流水号/付款单位', async () => {
  reset();
  await request(handler).get('/v1/software-customers?keyword=HD2026').set(auth('super_admin'));
  const or = captured.findMany.where.OR;
  assert.ok(Array.isArray(or));
  const keys = or.map(item => Object.keys(item)[0]);
  ['receiptNo', 'serialNo', 'payerUnit', 'machineCode', 'customerNo'].forEach(k =>
    assert.ok(keys.includes(k), `缺少 ${k}`)
  );
});

test('GET 详情不存在返回 404', async () => {
  reset();
  const res = await request(handler).get('/v1/software-customers/swc_none').set(auth('ops'));
  assert.strictEqual(res.status, 404);
  assert.strictEqual(res.body.error.code, 'NOT_FOUND');
});

test('GET 详情返回客户 + 提醒 + 机器码展示格式', async () => {
  reset();
  _customer = customerFixture({ machineCode: CODE, machineCodeStatus: 'linked' });
  const res = await request(handler).get('/v1/software-customers/swc_001').set(auth('ops'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.machineCodeDisplay, CODE_GROUPED);
  assert.ok(res.body.data.reminder && res.body.data.reminder.code === 'wait_payment');
});

test('PATCH 成功更新字段并写操作日志', async () => {
  reset();
  _customer = customerFixture();
  const res = await request(handler)
    .patch('/v1/software-customers/swc_001')
    .set(auth('ops'))
    .send({ payerUnit: '新付款单位', orderAmount: 8800 });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(captured.update.data.payerUnit, '新付款单位');
  assert.strictEqual(captured.update.data.orderAmount, '8800.00');
  assert.ok(auditCalls.some(c => c.action === 'update'));
});

test('PATCH 回单号与既有客户重复返回 409', async () => {
  reset();
  _customer = customerFixture();
  _findFirstImpl = async args => (args.where && args.where.receiptNo ? { id: 'swc_other' } : null);
  const res = await request(handler)
    .patch('/v1/software-customers/swc_001')
    .set(auth('ops'))
    .send({ receiptNo: 'HD-DUP-001' });
  assert.strictEqual(res.status, 409);
  assert.strictEqual(res.body.error.code, 'CONFLICT');
});

test('PATCH 流水号与既有客户重复返回 409', async () => {
  reset();
  _customer = customerFixture();
  _findFirstImpl = async args => (args.where && args.where.serialNo ? { id: 'swc_other' } : null);
  const res = await request(handler)
    .patch('/v1/software-customers/swc_001')
    .set(auth('ops'))
    .send({ serialNo: 'LS-DUP-001' });
  assert.strictEqual(res.status, 409);
});

test('DELETE 超管软删除成功并写流程日志', async () => {
  reset();
  _customer = customerFixture();
  const res = await request(handler).delete('/v1/software-customers/swc_001').set(auth('super_admin'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(captured.update.data.status, 'deleted');
  assert.strictEqual(captured.flowLog.data.status, 'warn');
});

/* ==================== 机器码 ==================== */

test('POST 机器码人工关联成功（归一化 + 流程节点推进）', async () => {
  reset();
  _customer = customerFixture();
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/machine-code')
    .set(auth('ops'))
    .send({ machineCode: CODE_GROUPED, note: '客服手工录入' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(captured.update.data.machineCode, CODE);
  assert.strictEqual(captured.update.data.machineCodeStatus, 'linked');
  assert.strictEqual(captured.update.data.machineCodeSource, 'manual');
  assert.strictEqual(captured.update.data.currentStep, 'machine_code_linked');
  assert.strictEqual(captured.mcCreate.data.matchStatus, 'matched');
  assert.ok(auditCalls.some(c => c.action === 'link_machine_code'));
});

test('POST 机器码格式非法返回 400', async () => {
  reset();
  _customer = customerFixture();
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/machine-code')
    .set(auth('ops'))
    .send({ machineCode: 'ABC123' });
  assert.strictEqual(res.status, 400);
});

test('POST 机器码已归属其他客户返回 409', async () => {
  reset();
  _customer = customerFixture();
  _findFirstImpl = async args =>
    args.where && args.where.machineCode
      ? { id: 'swc_other', customerName: '其他客户', customerNo: 'SW-202611-0009' }
      : null;
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/machine-code')
    .set(auth('ops'))
    .send({ machineCode: CODE });
  assert.strictEqual(res.status, 409);
});

/* ==================== 邮件接收 ==================== */

function inboundRaw(text) {
  return [
    'Message-ID: <inbound-test@example.com>',
    'From: buyer@example.com',
    'To: qaxqjt@163.com',
    'Subject: 机器码',
    'Content-Type: text/plain; charset=utf-8',
    '',
    text
  ].join('\r\n');
}

test('POST machine-code/inbound 无 Token 且非超管返回 403', async () => {
  const res = await request(handler)
    .post('/v1/software-customers/machine-code/inbound')
    .send({ text: `机器码 ${CODE}` });
  assert.strictEqual(res.status, 403);
});

test('POST machine-code/inbound 携带 X-Mail-Token 可入库', async () => {
  reset();
  const res = await request(handler)
    .post('/v1/software-customers/machine-code/inbound')
    .set('X-Mail-Token', 'test-mail-token-123')
    .send({ raw: inboundRaw(`机器码 ${CODE}`), source: 'webhook' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(captured.mailCreate.data.parsedCode, CODE);
});

test('邮件无客户编号时标记 unmatched', async () => {
  reset();
  const res = await request(handler)
    .post('/v1/software-customers/machine-code/inbound')
    .set('X-Mail-Token', 'test-mail-token-123')
    .send({ raw: inboundRaw(`机器码 ${CODE_GROUPED}`) });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.status, 'unmatched');
  assert.strictEqual(captured.mailUpdate.data.parseStatus, 'unmatched');
});

test('邮件含客户编号时自动关联客户（linked）', async () => {
  reset();
  const fixture = customerFixture();
  _findFirstImpl = async args => (args.where && args.where.customerNo ? fixture : null);
  const res = await request(handler)
    .post('/v1/software-customers/machine-code/inbound')
    .set('X-Mail-Token', 'test-mail-token-123')
    .send({ raw: inboundRaw(`机器码 ${CODE_GROUPED}，客户编号 SW-202611-0001`) });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.status, 'linked');
  assert.strictEqual(res.body.data.customerId, 'swc_001');
  assert.strictEqual(res.body.data.rule, 'customer_no');
  assert.strictEqual(captured.update.data.machineCodeStatus, 'linked');
  assert.strictEqual(captured.mailUpdate.data.parseStatus, 'linked');
  assert.strictEqual(captured.flowLog.data.node, 'machine_code_linked');
});

test('重复 messageId 幂等返回 duplicate=true', async () => {
  reset();
  _mailExisting = { id: 'mail_001', parseStatus: 'linked', parsedCode: CODE, linkedCustomerId: 'swc_001' };
  const res = await request(handler)
    .post('/v1/software-customers/machine-code/inbound')
    .set('X-Mail-Token', 'test-mail-token-123')
    .send({ raw: inboundRaw(`机器码 ${CODE}`) });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.duplicate, true);
  assert.strictEqual(res.body.data.customerId, 'swc_001');
  assert.ok(!captured.mailCreate, '重复邮件不应再次入库');
});

test('邮件机器码与客户已绑定机器码不一致时标记 mismatch', async () => {
  reset();
  const fixture = customerFixture({ machineCode: 'Z'.repeat(32), machineCodeStatus: 'linked' });
  _findFirstImpl = async args => (args.where && args.where.customerNo ? fixture : null);
  const res = await request(handler)
    .post('/v1/software-customers/machine-code/inbound')
    .set('X-Mail-Token', 'test-mail-token-123')
    .send({ raw: inboundRaw(`机器码 ${CODE}，客户编号 SW-202611-0001`) });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.status, 'mismatch');
  assert.strictEqual(captured.update.data.machineCodeStatus, 'mismatch');
});

test('POST machine-code/poll 未配置 IMAP 授权码返回 422', async () => {
  const res = await request(handler).post('/v1/software-customers/machine-code/poll').set(auth('ops'));
  assert.strictEqual(res.status, 422);
  assert.strictEqual(res.body.error.code, 'UNPROCESSABLE');
});

/* ==================== 款项流转 ==================== */

test('POST payment submit 缺少必填收款信息返回 400', async () => {
  reset();
  _customer = customerFixture({
    receiptAccount: null,
    receiptQrUrl: null,
    payerUnit: null,
    receiptNo: null,
    serialNo: null
  });
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/payment')
    .set(auth('ops'))
    .send({ action: 'submit' });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(res.body.error.code, 'VALIDATION_ERROR');
});

test('POST payment submit 成功置为 submitted', async () => {
  reset();
  _customer = customerFixture();
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/payment')
    .set(auth('ops'))
    .send({ action: 'submit', payerUnit: '新付款单位' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(captured.update.data.paymentStatus, 'submitted');
  assert.strictEqual(captured.update.data.currentStep, 'payment_submitted');
  assert.ok(auditCalls.some(c => c.action === 'payment_submit'));
});

test('POST payment confirm 未登记回单返回 422', async () => {
  reset();
  _customer = customerFixture({ paymentStatus: 'unpaid' });
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/payment')
    .set(auth('finance_admin'))
    .send({ action: 'confirm' });
  assert.strictEqual(res.status, 422);
});

test('POST payment confirm 未关联机器码返回 422', async () => {
  reset();
  _customer = customerFixture({ paymentStatus: 'submitted', machineCode: null });
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/payment')
    .set(auth('finance_admin'))
    .send({ action: 'confirm' });
  assert.strictEqual(res.status, 422);
});

test('POST payment confirm 成功置为 confirmed 并记录核账人', async () => {
  reset();
  _customer = customerFixture({ paymentStatus: 'submitted', machineCode: CODE });
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/payment')
    .set(auth('finance_cashier'))
    .send({ action: 'confirm' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(captured.update.data.paymentStatus, 'confirmed');
  assert.strictEqual(captured.update.data.paymentBy, 'testadmin');
  assert.ok(captured.update.data.paymentAt instanceof Date);
  assert.ok(auditCalls.some(c => c.action === 'payment_confirm'));
});

test('POST payment reject 回退为 unpaid 并写告警流程日志', async () => {
  reset();
  _customer = customerFixture({ paymentStatus: 'submitted' });
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/payment')
    .set(auth('ops'))
    .send({ action: 'reject', remark: '回单金额不符' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(captured.update.data.paymentStatus, 'unpaid');
  assert.strictEqual(captured.flowLog.data.status, 'warn');
  assert.ok(String(captured.flowLog.data.message).includes('回单金额不符'));
});

/* ==================== 交付 ==================== */

test('POST deliver 款项未确认返回 422', async () => {
  reset();
  _customer = customerFixture({ paymentStatus: 'submitted', machineCode: CODE });
  const res = await request(handler).post('/v1/software-customers/swc_001/deliver').set(auth('ops')).send({});
  assert.strictEqual(res.status, 422);
});

test('POST deliver 未关联机器码返回 422', async () => {
  reset();
  _customer = customerFixture({ paymentStatus: 'confirmed', machineCode: null });
  const res = await request(handler).post('/v1/software-customers/swc_001/deliver').set(auth('ops')).send({});
  assert.strictEqual(res.status, 422);
});

test('POST deliver 成功置为 delivered 并结束流程', async () => {
  reset();
  _customer = customerFixture({ paymentStatus: 'confirmed', machineCode: CODE });
  const res = await request(handler)
    .post('/v1/software-customers/swc_001/deliver')
    .set(auth('ops'))
    .send({ deliveryNote: '注册码已发送至客户邮箱' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(captured.update.data.deliveryStatus, 'delivered');
  assert.strictEqual(captured.update.data.currentStep, 'delivered');
  assert.strictEqual(captured.flowLog.data.node, 'delivered');
  assert.ok(auditCalls.some(c => c.action === 'deliver'));
});

/* ==================== 提醒 / 流程节点 / 统计 / 导出 ==================== */

test('GET reminders 按紧急度排序并输出下一步动作', async () => {
  reset();
  _listRows = [
    customerFixture({ id: 'swc_a', customerNo: 'SW-202611-0001', createdAt: daysAgo(5) }), // warning
    customerFixture({
      id: 'swc_b',
      customerNo: 'SW-202611-0002',
      machineCode: CODE,
      machineCodeStatus: 'mismatch',
      createdAt: daysAgo(1)
    }), // danger
    customerFixture({
      id: 'swc_c',
      customerNo: 'SW-202611-0003',
      machineCode: CODE,
      machineCodeStatus: 'linked',
      paymentStatus: 'confirmed',
      currentStep: 'payment_confirmed'
    }) // warning
  ];
  const res = await request(handler).get('/v1/software-customers/reminders').set(auth('ops'));
  assert.strictEqual(res.status, 200);
  const items = res.body.data;
  assert.strictEqual(items.length, 3);
  assert.strictEqual(items[0].reminder.level, 'danger');
  assert.strictEqual(items[0].reminder.code, 'machine_code_mismatch');
  assert.ok(items.every(i => typeof i.reminder.action === 'string' && i.reminder.action.length > 0));
});

test('GET reminders 支持 level 过滤', async () => {
  reset();
  _listRows = [
    customerFixture({ id: 'swc_a', machineCode: CODE, machineCodeStatus: 'mismatch' }),
    customerFixture({ id: 'swc_b' })
  ];
  const res = await request(handler).get('/v1/software-customers/reminders?level=danger').set(auth('ops'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.length, 1);
  assert.strictEqual(res.body.data[0].customerId, 'swc_a');
});

test('GET flow-nodes 返回 6 个流程节点与邮箱配置', async () => {
  const res = await request(handler).get('/v1/software-customers/flow-nodes').set(auth('ops'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.nodes.length, 6);
  assert.deepStrictEqual(
    res.body.data.nodes.map(n => n.node),
    [
      'customer_created',
      'machine_code_received',
      'machine_code_linked',
      'payment_submitted',
      'payment_confirmed',
      'delivered'
    ]
  );
  assert.strictEqual(res.body.data.mailbox.address, 'qaxqjt@163.com');
  assert.strictEqual(res.body.data.mailbox.configured, false);
});

test('GET stats 返回款项/机器码/交付汇总', async () => {
  reset();
  _listRows = [customerFixture(), customerFixture({ id: 'swc_002' })];
  const res = await request(handler).get('/v1/software-customers/stats').set(auth('ops'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.data.total, 2);
  assert.strictEqual(res.body.data.mailbox, 'qaxqjt@163.com');
  assert.strictEqual(res.body.data.imapConfigured, false);
});

test('GET export 输出带 BOM 的 CSV 且含 5 个必填字段列', async () => {
  reset();
  _listRows = [customerFixture({ machineCode: CODE, machineCodeStatus: 'linked' })];
  const res = await request(handler).get('/v1/software-customers/export').set(auth('ops'));
  assert.strictEqual(res.status, 200);
  assert.match(res.headers['content-type'], /text\/csv/);
  assert.match(res.headers['content-disposition'], /attachment/);
  assert.strictEqual(res.text.charCodeAt(0), 0xfeff, 'CSV 应带 UTF-8 BOM');
  ['收款账户', '收款二维码', '付款单位', '回单号', '流水号'].forEach(label => {
    assert.ok(res.text.includes(label), `导出缺少列：${label}`);
  });
  assert.ok(res.text.includes(CODE_GROUPED), '机器码应导出为 4 位分组展示');
  assert.ok(auditCalls.some(c => c.action === 'export'));
});

test('GET machine-code/inbox 返回分页邮件列表', async () => {
  reset();
  const res = await request(handler)
    .get('/v1/software-customers/machine-code/inbox?parseStatus=linked')
    .set(auth('ops'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.meta.page, 1);
  assert.strictEqual(captured.mailFindMany.where.parseStatus, 'linked');
});
