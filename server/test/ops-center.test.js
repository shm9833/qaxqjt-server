'use strict';

/**
 * 运营中心闭环回归测试（0024）
 * ---------------------------------------------------------------------------
 * 覆盖三块新增能力，全部用内存桩，不连数据库、不发网络：
 *   ① 智能客服待办：分类规则 / 优先级 / SLA / 处置话术（触发→分配→处理→闭环的判定基础）
 *   ② 飞书消息中心：模板渲染 / Webhook 脱敏 / 发送落库 / 失败重试上限
 *   ③ 单据↔凭证关联：幂等 / 双向查询 / 订单号自动关联
 *   ④ 税率口径：小微预设数值 / 反推当前口径 / 非法口径拒绝
 *   ⑤ 档期判定：开始+结束日期 → 天数 / 场次 / 冲突推荐
 *
 * 重点防的坑：
 *   · 飞书 token 在 URL 末段，脱敏漏掉即泄露 → 断言掩码里不含完整 token
 *   · 关联表唯一键（voucher_no+doc_type+doc_no）重复写入必须返回 duplicated 而不是报错
 *   · 分类命中多个关键词时取 SLA 最短的（否则紧急工单被普通 SLA 拖死）
 */

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const srcDir = path.resolve(__dirname, '../src');
const rel = p => path.join(srcDir, p);

function stubModule(relPath, exports) {
  const id = require.resolve(rel(relPath));
  require.cache[id] = { id, filename: id, loaded: true, exports };
  return id;
}
function freshRequire(relPath) {
  const id = require.resolve(rel(relPath));
  delete require.cache[id];
  return require(id);
}

/** 通用内存表：够用的 findMany / findFirst / findUnique / create / update / count / groupBy */
function memTable(seed) {
  const rows = (seed || []).slice();
  let seq = 0;
  const match = (r, where) =>
    Object.keys(where || {}).every(k => {
      const w = where[k];
      if (w && typeof w === 'object' && !(w instanceof Date)) {
        if (w.contains != null) return String(r[k] || '').indexOf(String(w.contains)) >= 0;
        if (w.in) return w.in.indexOf(r[k]) >= 0;
        if (w.notIn) return w.notIn.indexOf(r[k]) < 0;
        if (w.not != null) return r[k] !== w.not;
        return true;
      }
      return r[k] === w;
    });
  return {
    rows,
    findMany: async ({ where, take } = {}) => rows.filter(r => match(r, where)).slice(0, take || 1000),
    findFirst: async ({ where } = {}) => rows.filter(r => match(r, where))[0] || null,
    findUnique: async ({ where } = {}) => rows.filter(r => match(r, where))[0] || null,
    count: async ({ where } = {}) => rows.filter(r => match(r, where)).length,
    groupBy: async ({ where, by }) => {
      const key = by[0];
      const out = {};
      rows
        .filter(r => match(r, where))
        .forEach(r => {
          const k = r[key];
          out[k] = out[k] || { [key]: k, _count: { _all: 0 } };
          out[k]._count._all += 1;
        });
      return Object.values(out);
    },
    create: async ({ data }) => {
      const row = Object.assign({ id: data.id || `mem_${++seq}`, createdAt: new Date(), _ts: 0 }, data);
      rows.push(row);
      return row;
    },
    update: async ({ where, data }) => {
      const row = rows.filter(r => match(r, where))[0];
      if (!row) throw new Error('record not found');
      Object.assign(row, data);
      return row;
    },
    delete: async ({ where }) => {
      const i = rows.findIndex(r => match(r, where));
      if (i < 0) throw new Error('record not found');
      return rows.splice(i, 1)[0];
    },
    deleteMany: async ({ where } = {}) => ({ count: rows.filter(r => match(r, where)).length })
  };
}

function buildPrisma(overrides) {
  const db = Object.assign(
    {
      setting: memTable(),
      feishuMessageLogV1: memTable(),
      finDocLinkV1: memTable(),
      finLedgerV1: memTable(),
      order: memTable(),
      kefuQuestion: memTable(),
      accountsV2: memTable()
    },
    overrides || {}
  );
  return db;
}

// ───────────────────────── ① 智能客服待办 ─────────────────────────
test('客服待办：关键词分类与 SLA（紧急类优先，命中多个取最紧急）', () => {
  stubModule('utils/prisma', buildPrisma());
  const todo = freshRequire('services/kefu-todo');

  const pay = todo.classify('我付款成功了但是订单没生效');
  assert.equal(pay.key, 'payment');
  assert.equal(pay.priority, 'urgent');
  assert.equal(pay.slaMinutes, 120);

  const refund = todo.classify('想退款，怎么退票');
  assert.equal(refund.key, 'refund');
  assert.equal(refund.priority, 'high');

  // "退款失败" 同时命中 payment(120) 与 refund(240) → 取 120（最紧急）
  const both = todo.classify('退款失败，钱没到账，是不是重复扣款');
  assert.equal(both.key, 'payment');
  assert.equal(both.slaMinutes, 120);

  const other = todo.classify('你们的演出好看吗');
  assert.equal(other.key, 'other');
  assert.equal(other.slaMinutes, 1440);
});

test('客服待办：分类标签覆盖全部类别 & 处置话术非空', () => {
  stubModule('utils/prisma', buildPrisma());
  const todo = freshRequire('services/kefu-todo');
  todo.CATEGORY_KEYS.forEach(k => {
    assert.ok(todo.CATEGORY_LABEL[k], `缺少 ${k} 的中文标签`);
  });
  ['payment', 'refund', 'reschedule', 'invoice', 'booking', 'contract', 'account', 'complaint', 'other'].forEach(k => {
    const s = todo.suggestionFor(k);
    assert.ok(s.reply && s.reply.length > 5, `${k} 的话术不能为空`);
    assert.ok(s.nextAction, `${k} 缺少下一步动作`);
  });
});

test('客服待办：超时扫描会提升优先级并写 escalatedAt', async () => {
  const old = new Date(Date.now() - 3 * 3600 * 1000);
  const prisma = buildPrisma({
    kefuQuestion: memTable([
      {
        id: 'q1',
        question: '退款',
        status: 'assigned',
        priority: 'high',
        dueAt: old,
        slaMinutes: 240,
        assigneeName: '张三',
        category: 'refund',
        escalatedAt: null
      }
    ])
  });
  stubModule('utils/prisma', prisma);
  const todo = freshRequire('services/kefu-todo');
  const r = await todo.sweep({ limit: 10 });
  assert.equal(r.scanned, 1);
  assert.equal(r.escalated, 1);
  const row = prisma.kefuQuestion.rows[0];
  assert.equal(row.priority, 'urgent', 'high 超时后应升到 urgent');
  assert.ok(row.escalatedAt, '必须记录升级时间，否则无法解释告警');
});

test('客服待办：闭环写入 closedAt，忽略不计入闭环', async () => {
  const prisma = buildPrisma({
    kefuQuestion: memTable([
      {
        id: 'q1',
        question: 'x',
        status: 'assigned',
        priority: 'normal',
        dueAt: new Date(),
        slaMinutes: 60,
        createdAt: new Date()
      },
      {
        id: 'q2',
        question: 'y',
        status: 'new',
        priority: 'normal',
        dueAt: new Date(),
        slaMinutes: 60,
        createdAt: new Date()
      }
    ])
  });
  stubModule('utils/prisma', prisma);
  const todo = freshRequire('services/kefu-todo');
  const closed = await todo.close('q1', '已电话回复', 'admin');
  assert.equal(closed.status, 'handled');
  assert.ok(closed.closedAt);
  const ignored = await todo.ignore('q2', '无效提问');
  assert.equal(ignored.status, 'ignored');
  assert.ok(ignored.closedAt);
});

// ───────────────────────── ② 飞书消息中心 ─────────────────────────
function stubNotifier(result) {
  stubModule('services/finance-notifier', {
    feishuWebhookOf: () => 'https://open.feishu.cn/open-apis/bot/v2/hook/abcdef1234567890',
    feishuSecretOf: () => '',
    maskFeishu: url => String(url),
    sendFeishu: async () => result || { ok: true }
  });
}

test('飞书中心：模板渲染占位符，未提供变量不留 {{x}}', () => {
  stubModule('utils/prisma', buildPrisma());
  stubNotifier();
  const c = freshRequire('services/feishu-center');
  const out = c.render('notice', { content: '今晚停演', actor: '调度员' });
  assert.equal(out.title, '【秦剧团 · 运营通知】');
  assert.ok(out.content.indexOf('今晚停演') >= 0);
  assert.ok(out.content.indexOf('调度员') >= 0);
  assert.equal(out.content.indexOf('{{'), -1, '不允许把占位符原样发到群里');
});

test('飞书中心：Webhook 脱敏不泄露完整 token', () => {
  stubModule('utils/prisma', buildPrisma());
  stubNotifier();
  const c = freshRequire('services/feishu-center');
  const url = 'https://open.feishu.cn/open-apis/bot/v2/hook/abcdef1234567890';
  const masked = c.maskWebhook(url);
  assert.ok(masked.indexOf('abcdef1234567890') < 0, '脱敏后不得包含原始 token');
  assert.ok(masked.indexOf('***') >= 0);
});

test('飞书中心：发送成功落 sent，失败落 failed 带错误码', async () => {
  const prisma = buildPrisma();
  stubModule('utils/prisma', prisma);
  stubNotifier({ ok: true });
  let c = freshRequire('services/feishu-center');
  const ok = await c.send({ template: 'notice', vars: { content: '测试' }, actor: 'tester' });
  assert.equal(ok.ok, true);
  assert.equal(prisma.feishuMessageLogV1.rows[0].status, 'sent');
  assert.equal(prisma.feishuMessageLogV1.rows[0].attempts, 1);

  stubNotifier({ ok: false, code: 'FEISHU_ERR_19024', error: 'Key Words Not Found' });
  c = freshRequire('services/feishu-center');
  const bad = await c.send({ template: 'notice', vars: { content: '测试2' }, actor: 'tester' });
  assert.equal(bad.ok, false);
  const last = prisma.feishuMessageLogV1.rows[prisma.feishuMessageLogV1.rows.length - 1];
  assert.equal(last.status, 'failed');
  assert.equal(last.errorCode, 'FEISHU_ERR_19024');
  assert.ok(last.errorMsg.indexOf('Key Words') >= 0);
});

test('飞书中心：未配置任何目标时抛 FEISHU_NOT_CONFIGURED', async () => {
  stubModule('utils/prisma', buildPrisma());
  stubModule('services/finance-notifier', {
    feishuWebhookOf: () => '',
    feishuSecretOf: () => '',
    maskFeishu: url => String(url),
    sendFeishu: async () => ({ ok: true })
  });
  const c = freshRequire('services/feishu-center');
  await assert.rejects(
    () => c.send({ template: 'notice', vars: { content: 'x' } }),
    err => err.code === 'FEISHU_NOT_CONFIGURED'
  );
});

// ───────────────────────── ③ 单据 ↔ 凭证关联 ─────────────────────────
test('关联：同一凭证+单据重复建立只留一条（幂等）', async () => {
  const prisma = buildPrisma();
  stubModule('utils/prisma', prisma);
  const svc = freshRequire('services/fin-doc-link');
  const a = await svc.link({ voucherNo: 'LTB20261211-0001', docType: 'payout', docNo: 'lotpay_1' });
  assert.equal(a.duplicated, false);
  const b = await svc.link({ voucherNo: 'LTB20261211-0001', docType: 'payout', docNo: 'lotpay_1' });
  assert.equal(b.duplicated, true);
  assert.equal(prisma.finDocLinkV1.rows.length, 1);
});

test('关联：非法 docType 拒绝；按单据查询带回凭证摘要', async () => {
  const prisma = buildPrisma({
    finLedgerV1: memTable([
      {
        id: 'l1',
        voucherNo: 'LSR20261211-0001',
        voucherDate: new Date('2026-12-11T00:00:00Z'),
        voucherType: 'receipt',
        voucherCategory: '演出收入',
        summary: '庙会票款',
        debitAmount: 0,
        creditAmount: 800,
        status: 'checked',
        orderId: 'ord_1'
      }
    ])
  });
  stubModule('utils/prisma', prisma);
  const svc = freshRequire('services/fin-doc-link');
  await assert.rejects(
    () => svc.link({ voucherNo: 'X', docType: 'unknown', docNo: '1' }),
    err => err.code === 'VALIDATION_ERROR'
  );

  await svc.link({ voucherNo: 'LSR20261211-0001', docType: 'order', docNo: 'QX202612' });
  const r = await svc.listByDoc('order', 'QX202612');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].voucher.summary, '庙会票款');
  assert.equal(Number(r.items[0].voucher.creditAmount), 800);
});

test('关联：凭证带订单号时自动建立 order 关联', async () => {
  const prisma = buildPrisma({
    order: memTable([{ id: 'ord_1', orderNo: 'QX202612001' }])
  });
  stubModule('utils/prisma', prisma);
  const svc = freshRequire('services/fin-doc-link');
  const out = await svc.autoFromVoucher({
    id: 'l1',
    voucherNo: 'LED20261211-0001',
    orderId: 'ord_1',
    relatedBatchId: null
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].docNo, 'QX202612001');
  assert.equal(prisma.finDocLinkV1.rows[0].docType, 'order');
});

test('关联：relatedBatchId 前缀识别为对应单据类型', async () => {
  const prisma = buildPrisma();
  stubModule('utils/prisma', prisma);
  const svc = freshRequire('services/fin-doc-link');
  const out = await svc.autoFromVoucher({
    id: 'l2',
    voucherNo: 'LTB20261211-0002',
    orderId: null,
    relatedBatchId: 'LOTTERY_AWARD:lotpay_9'
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].docType, 'payout');
  assert.equal(out[0].docNo, 'lotpay_9');
});

// ───────────────────────── ④ 税率口径 ─────────────────────────
test('税率口径：小微预设为 1% + 6% + 所得税 5%，并能反推当前口径', () => {
  stubModule('utils/prisma', buildPrisma());
  const tax = freshRequire('services/finance-tax');
  const p = tax.PROFILES.micro_small;
  assert.equal(p.VAT_OUTPUT_RATE, 1);
  assert.equal(p.SURCHARGE_RATE, 6);
  assert.equal(p.citRate, 5);
  assert.equal(tax.detectProfile({ VAT_OUTPUT_RATE: 1, SURCHARGE_RATE: 6 }), 'micro_small');
  assert.equal(tax.detectProfile({ VAT_OUTPUT_RATE: 6, SURCHARGE_RATE: 12 }), 'general_taxpayer');
  assert.equal(tax.detectProfile({ VAT_OUTPUT_RATE: 4.5, SURCHARGE_RATE: 9 }), 'custom');
});

test('税率口径：套用产出三个配置项，未知口径拒绝', () => {
  stubModule('utils/prisma', buildPrisma());
  const tax = freshRequire('services/finance-tax');
  const items = tax.profileItems('micro_small', 'admin');
  assert.deepEqual(items.map(i => i.key).sort(), ['SURCHARGE_RATE', 'TAX_EXEMPT_CATEGORIES', 'VAT_OUTPUT_RATE']);
  assert.equal(items[0].group, 'finance_tax');
  assert.throws(
    () => tax.profileItems('nope', 'admin'),
    err => err.code === 'VALIDATION_ERROR'
  );
});

// ───────────────────────── ⑤ 档期判定 ─────────────────────────
test('档期判定：开始/结束日期算出天数与总场次；冲突时带可约区间', async () => {
  stubModule('utils/prisma', buildPrisma());
  stubModule('services/schedule-availability', {
    checkAndSuggest: async ({ start, end }) => ({
      occupied: true,
      message: '您所选的时段已被占用，请您更改时间',
      range: { startDate: start, endDate: end, days: 4 },
      conflicts: [{ date: end }],
      suggestions: [{ startDate: '2027-01-05', endDate: '2027-01-08', days: 4 }],
      elapsedMs: 2
    })
  });
  const ctrl = freshRequire('controllers/schedules');
  const ctx = { query: { start: '2026-12-20', end: '2026-12-23', perDayShows: '2' }, request: {}, state: {} };
  let payload = null;
  const fakeCtx = Object.assign({}, ctx, { body: null });
  // controller 走 success(ctx, data) → 从 ctx.body 取
  await ctrl.availability(fakeCtx);
  payload = fakeCtx.body && fakeCtx.body.data;
  assert.ok(payload, '应有返回体');
  assert.equal(payload.occupied, true);
  assert.equal(payload.totalShows, 8, '4 天 × 2 场 = 8 场');
  assert.equal(payload.suggestions.length, 1);
});

test('档期判定：缺开始日期或结束早于开始必须报错', async () => {
  stubModule('utils/prisma', buildPrisma());
  stubModule('services/schedule-availability', { checkAndSuggest: async () => ({ occupied: false }) });
  const ctrl = freshRequire('controllers/schedules');
  await assert.rejects(
    () => ctrl.availability({ query: {}, request: {}, state: {} }),
    err => /start/.test(err.message)
  );
  await assert.rejects(
    () => ctrl.availability({ query: { start: '2026-12-20', end: '2026-12-19' }, request: {}, state: {} }),
    err => /结束日期/.test(err.message)
  );
});

// ───────────────── ⑥ 飞书签名：误填 Webhook 当密钥（线上真实事故） ─────────────────
/**
 * 事故复盘：业务方把机器人 Webhook 整条粘进了「签名密钥」框。
 * 旧实现会拿 URL 当 HMAC key 算出「看起来有签名」的假签名，
 * 飞书统一回 code=19021 "sign match fail or timestamp is not within one hour"，
 * 文案把排查方向误导到「服务器时间不对 / 银行认证失败」，实际只是密钥填错。
 * 下面四条锁死：入口拦截 → 体检识别 → 错误翻译 → 正确密钥时签名算法不变。
 */
function stubNotifierDeps(cfg) {
  stubModule('services/runtime-config', {
    getStr: k => (cfg[k] == null ? '' : String(cfg[k])),
    getNum: k => (cfg[k] == null ? 0 : Number(cfg[k])),
    reload: async () => {}
  });
  stubModule('utils/logger', { info() {}, warn() {}, error() {}, debug() {} });
}

test('飞书签名：密钥形态拦截 Webhook 地址 / 含空白 / 空值', () => {
  stubNotifierDeps({});
  const n = freshRequire('services/finance-notifier');
  const shape = n.secretShape;
  assert.equal(shape('https://open.feishu.cn/open-apis/bot/v2/hook/abc').ok, false);
  assert.equal(shape('https://open.feishu.cn/open-apis/bot/v2/hook/abc').code, 'LOOKS_LIKE_WEBHOOK');
  assert.equal(shape('abc def ghi').code, 'HAS_WHITESPACE');
  assert.equal(shape('').code, 'EMPTY');
  assert.equal(shape('   ').code, 'EMPTY');
  assert.equal(shape('V9XgvXvXabcdefgh12345678').ok, true, '正常字符密钥必须放行');
});

test('飞书签名：体检把「密钥与 Webhook 同串」判为 same_as_webhook 并给出指引', () => {
  const url = 'https://open.feishu.cn/open-apis/bot/v2/hook/abcdef1234567890';
  stubNotifierDeps({ FINANCE_ALERT_FEISHU_WEBHOOK: url, FINANCE_ALERT_FEISHU_SECRET: url });
  const n = freshRequire('services/finance-notifier');
  const st = n.feishuSignState();
  assert.equal(st.state, 'same_as_webhook');
  assert.equal(st.sameAsWebhook, true);
  assert.ok(st.hint.length > 20, '必须给出可操作指引');
  assert.ok(/Secret/.test(st.hint));
});

test('飞书签名：19021 翻译成可操作指引，且非法密钥绝不参与签名', async () => {
  const url = 'https://open.feishu.cn/open-apis/bot/v2/hook/abcdef1234567890';
  stubNotifierDeps({ FINANCE_ALERT_FEISHU_WEBHOOK: url, FINANCE_ALERT_FEISHU_SECRET: url });
  const n = freshRequire('services/finance-notifier');
  const oldFetch = global.fetch;
  let sent = null;
  global.fetch = async (u, opt) => {
    sent = JSON.parse(opt.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ code: 19021, msg: 'sign match fail or timestamp is not within one hour from current time' })
    };
  };
  try {
    const r = await n.sendFeishu({ text: 'x' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'FEISHU_SIGN_INVALID', '不能原样抛 FEISHU_ERR_19021，必须收敛为可诊断的签名错误');
    assert.equal(r.signState, 'invalid_secret');
    assert.deepEqual(r.bizCode, 19021);
    assert.ok(/Secret|签名/.test(r.hint));
    assert.equal(sent.timestamp, undefined, '非法密钥不得带 timestamp');
    assert.equal(sent.sign, undefined, '非法密钥不得带 sign（否则假签名更难排查）');
  } finally {
    global.fetch = oldFetch;
  }
});

test('飞书签名：合法密钥的 sign 必须等于官方算法 base64(HMAC-SHA256(key=ts+"\\n"+secret, msg=""))', async () => {
  const secret = 'V9XgvXvXabcdefgh12345678';
  stubNotifierDeps({
    FINANCE_ALERT_FEISHU_WEBHOOK: 'https://open.feishu.cn/open-apis/bot/v2/hook/abcdef1234567890',
    FINANCE_ALERT_FEISHU_SECRET: secret
  });
  const n = freshRequire('services/finance-notifier');
  const oldFetch = global.fetch;
  let sent = null;
  global.fetch = async (u, opt) => {
    sent = JSON.parse(opt.body);
    return { ok: true, status: 200, json: async () => ({ code: 0, msg: 'success' }) };
  };
  try {
    const r = await n.sendFeishu({ text: 'yin shi ce shi' });
    assert.equal(r.ok, true);
    assert.equal(r.signState, 'signed');
    assert.ok(/^\d{10}$/.test(String(sent.timestamp)), 'timestamp 必须是秒级 10 位，毫秒会触发「超期1小时」');
    const expect = require('crypto')
      .createHmac('sha256', sent.timestamp + '\n' + secret)
      .update('')
      .digest('base64');
    assert.equal(sent.sign, expect);
    assert.equal(sent.msg_type, 'text');
    assert.equal(typeof sent.content.text, 'string');
  } finally {
    global.fetch = oldFetch;
  }
});
