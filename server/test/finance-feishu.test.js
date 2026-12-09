'use strict';

/**
 * 飞书告警通道 + 月报推送时刻 单元测试（2026-12-10）
 *
 * 覆盖：
 *   F1  飞书发送器：code=0 判成功、code≠0 判失败（业务码必须解析）
 *   F2  飞书发送器：HTTP 非 2xx、超时、响应体不可识别 → 一律判失败
 *   F3  飞书 webhook 地址脱敏（token 在路径末段，不能按企微的 key= 处理）
 *   F4  channelsOf：配置飞书 webhook 后探测出 feishu 通道
 *   F5  push-queue：deliver 走 feishu 分支并落库为 feishu 通道
 *   F6  push-queue：飞书失败记录可自动重投（target 脱敏但可用全局 webhook）
 *   F7  reports：feishu 订阅按飞书通道投递，未知 channel 被跳过
 *   F8  worker：resolvePushTime / msUntilPushTime 正确解析并避开整点
 *   F9  worker：未到推送时刻则预约而非立即执行
 *   F10 订阅 channel 白名单：非法值被入口拦死（防静默跳过）
 */

process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const serviceDir = path.resolve(__dirname, '../src/services');
const controllerDir = path.resolve(__dirname, '../src/controllers');

// ─────────── 桩：prisma ───────────
function makePrismaStub() {
  const state = {
    pushLogs: [],
    alerts: [],
    snapshots: [],
    subscriptions: [],
    settings: []
  };
  const stub = {
    finPushLogV1: {
      create: async ({ data }) => {
        const row = { id: data.id || 'pl_' + (state.pushLogs.length + 1), ...data };
        state.pushLogs.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const i = state.pushLogs.findIndex(r => r.id === where.id);
        if (i >= 0) state.pushLogs[i] = { ...state.pushLogs[i], ...data };
        return state.pushLogs[i] || null;
      },
      findMany: async ({ where } = {}) => {
        let rows = state.pushLogs.slice();
        if (where && where.status) rows = rows.filter(r => r.status === where.status);
        if (where && where.nextRetryAt && where.nextRetryAt.lte) {
          const t = where.nextRetryAt.lte.getTime
            ? where.nextRetryAt.lte.getTime()
            : new Date(where.nextRetryAt.lte).getTime();
          rows = rows.filter(r => !r.nextRetryAt || new Date(r.nextRetryAt).getTime() <= t);
        }
        if (where && where.kind) rows = rows.filter(r => r.kind === where.kind);
        if (where && where.channel) rows = rows.filter(r => r.channel === where.channel);
        return rows;
      },
      findUnique: async ({ where }) => state.pushLogs.find(r => r.id === where.id) || null,
      count: async () => state.pushLogs.length
    },
    finAlertV1: {
      findUnique: async ({ where }) => state.alerts.find(r => r.id === where.id) || null,
      update: async ({ where, data }) => {
        const i = state.alerts.findIndex(r => r.id === where.id);
        if (i >= 0) state.alerts[i] = { ...state.alerts[i], ...data };
        return state.alerts[i] || null;
      }
    },
    finReportSnapshotV1: {
      findUnique: async ({ where }) => state.snapshots.find(r => r.id === where.id) || null,
      findMany: async ({ where } = {}) => {
        let rows = state.snapshots.slice();
        if (where && where.reportKey && where.reportKey.in) {
          rows = rows.filter(r => where.reportKey.in.includes(r.reportKey));
        }
        return rows;
      },
      update: async ({ where, data }) => {
        const i = state.snapshots.findIndex(r => r.id === where.id);
        if (i >= 0) state.snapshots[i] = { ...state.snapshots[i], ...data };
        return state.snapshots[i] || null;
      }
    },
    finReportSubscriptionV1: {
      findMany: async ({ where } = {}) => {
        let rows = state.subscriptions.slice();
        if (where && where.reportKey) rows = rows.filter(r => r.reportKey === where.reportKey);
        if (where && where.enabled) rows = rows.filter(r => r.enabled === where.enabled);
        return rows;
      },
      upsert: async ({ where, create, update }) => {
        const i = state.subscriptions.findIndex(r => r.reportKey === where.reportKey && r.channel === where.channel);
        if (i >= 0) {
          state.subscriptions[i] = { ...state.subscriptions[i], ...update };
          return state.subscriptions[i];
        }
        const row = { id: 'sub_' + (state.subscriptions.length + 1), ...create };
        state.subscriptions.push(row);
        return row;
      }
    },
    setting: {
      findMany: async () => state.settings.map(s => ({ key: s.key, value: s.value })),
      findUnique: async ({ where }) => state.settings.find(s => s.key === where.key) || null
    },
    $queryRawUnsafe: async () => []
  };
  stub.__state = state;
  return stub;
}

// ─────────── 桩：runtime-config ───────────
function makeRuntimeStub(values = {}) {
  const map = new Map(Object.entries(values));
  return {
    get: key => map.get(key),
    getStr: key => {
      const v = map.get(key);
      return v === undefined || v === null ? '' : String(v);
    },
    getNum: key => {
      const v = map.get(key);
      if (v === undefined || v === null || v === '') return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    },
    reload: async () => {},
    saveBatch: async () => {}
  };
}

// ─────────── 桩：smtp-sender ───────────
function makeSmtpStub(ready = true) {
  return { isMailerReady: () => ready, sendMail: async () => ({ ok: true }) };
}

/**
 * 装载被测模块，注入桩
 * 关键：必须直接写 require.cache（Module._load 拦截在模块缓存后失效）
 */
function loadModules(opts = {}) {
  const prisma = opts.prisma || makePrismaStub();
  const runtime = opts.runtime || makeRuntimeStub(opts.runtimeValues || {});
  const smtp = opts.smtp || makeSmtpStub();
  const sent = [];
  const fetchImpl =
    opts.fetch || (async () => ({ ok: true, status: 200, json: async () => ({ code: 0, msg: 'success' }) }));

  const prismaId = require.resolve('../utils/prisma', { paths: [serviceDir] });
  const runtimeId = require.resolve('../services/runtime-config', { paths: [serviceDir] });
  const smtpId = require.resolve('../services/smtp-sender', { paths: [serviceDir] });

  const notifierId = require.resolve('../services/finance-notifier', { paths: [serviceDir] });
  const queueId = require.resolve('../services/finance-push-queue', { paths: [serviceDir] });
  const reportsId = require.resolve('../services/finance-reports', { paths: [serviceDir] });
  const workerId = require.resolve('../services/finance-worker', { paths: [serviceDir] });

  // 关键：必须先清掉被测模块缓存，再注入新桩。
  //   否则第二次 loadModules 拿到的仍是上一次的模块实例（它持有上一次的桩），
  //   会造成「改了配置却没生效」的假失败。
  for (const id of [notifierId, queueId, reportsId, workerId]) delete require.cache[id];

  require.cache[prismaId] = { id: prismaId, filename: prismaId, loaded: true, exports: prisma };
  require.cache[runtimeId] = { id: runtimeId, filename: runtimeId, loaded: true, exports: runtime };
  require.cache[smtpId] = { id: smtpId, filename: smtpId, loaded: true, exports: smtp };

  const origFetch = global.fetch;
  global.fetch = async (url, init) => {
    sent.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null });
    return fetchImpl(url, init);
  };

  const clean = () => {
    global.fetch = origFetch;
    for (const id of [notifierId, queueId, reportsId, workerId]) delete require.cache[id];
  };

  return {
    prisma,
    runtime,
    sent,
    clean,
    notifier: () => require('../src/services/finance-notifier'),
    queue: () => require('../src/services/finance-push-queue'),
    reports: () => require('../src/services/finance-reports'),
    worker: () => require('../src/services/finance-worker')
  };
}

const FEISHU_WEBHOOK = 'https://open.feishu.cn/open-apis/bot/v2/hook/AbCdEf123456SecretToken';

// ─────────── F1/F2/F3：发送器 ───────────
test('F1 飞书发送器：code=0 判成功，code≠0 判失败（业务码必须解析）', async () => {
  const m = loadModules({ runtimeValues: { FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK } });
  try {
    const notifier = m.notifier();

    const ok = await notifier.sendFeishu({ webhook: FEISHU_WEBHOOK, title: 'T', text: '内容' });
    assert.strictEqual(ok.ok, true, 'code=0 应判成功');
    assert.strictEqual(ok.code, undefined);

    // 业务错误：飞书对业务失败同样返回 HTTP 200
    const m2 = loadModules({
      runtimeValues: { FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK },
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ code: 19024, msg: 'Key Words Not Found' }) })
    });
    try {
      const bad = await m2.notifier().sendFeishu({ webhook: FEISHU_WEBHOOK, text: 'x' });
      assert.strictEqual(bad.ok, false, 'code≠0 必须判失败（否则会误记 success）');
      assert.strictEqual(bad.code, 'FEISHU_ERR_19024');
      assert.match(bad.error, /Key Words/);
    } finally {
      m2.clean();
    }

    // 请求体结构：必须是飞书的 msg_type/content 形态
    const body = m.sent[0].body;
    assert.strictEqual(body.msg_type, 'text');
    assert.ok(body.content && typeof body.content.text === 'string');
    assert.match(body.content.text, /T/, '标题应并入正文');
  } finally {
    m.clean();
  }
});

test('F2 飞书发送器：HTTP 非 2xx / 响应不可识别，一律判失败', async () => {
  const cases = [
    {
      name: 'HTTP 500',
      fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
      expectCode: 'FEISHU_HTTP_500'
    },
    {
      name: '响应体无 code 字段',
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) }),
      expectCode: 'FEISHU_BAD_RESPONSE'
    },
    {
      name: '响应体非 JSON',
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error('not json');
        }
      }),
      expectCode: 'FEISHU_BAD_RESPONSE'
    }
  ];
  for (const c of cases) {
    const m = loadModules({
      runtimeValues: { FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK },
      fetch: c.fetch
    });
    try {
      const res = await m.notifier().sendFeishu({ webhook: FEISHU_WEBHOOK, text: 'x' });
      assert.strictEqual(res.ok, false, `${c.name} 应判失败`);
      assert.strictEqual(res.code, c.expectCode, `${c.name} 错误码不符`);
    } finally {
      m.clean();
    }
  }
});

test('F3 飞书 webhook 脱敏：token 在路径末段，企微脱敏器必须转交飞书脱敏', async () => {
  const m = loadModules({ runtimeValues: { FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK } });
  try {
    const notifier = m.notifier();
    const masked = notifier.maskFeishu(FEISHU_WEBHOOK);
    assert.ok(!masked.includes('SecretToken'), 'token 明文不得出现');
    assert.ok(masked.includes('****'), '应脱敏');

    // 关键安全契约：企微脱敏器若直接处理飞书 URL 会**泄露 token 明文**
    //（企微靠 key= 匹配查询参数，而飞书 token 在路径末段，尾部截断盖不住）
    const viaWecom = notifier.maskTarget(FEISHU_WEBHOOK);
    assert.ok(!viaWecom.includes('SecretToken'), '经 maskTarget 也不得泄露飞书 token');
    assert.ok(viaWecom.includes('****'), 'maskTarget 应识别飞书形态并转交飞书脱敏');

    // 企微 URL 仍按原逻辑脱敏
    const wecomUrl = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcdef123456';
    const wecomMasked = notifier.maskTarget(wecomUrl);
    assert.ok(!wecomMasked.includes('abcdef123456'), '企微 key 不得明文出现');
    assert.ok(wecomMasked.includes('****'));
  } finally {
    m.clean();
  }
});

// ─────────── F4：通道探测 ───────────
test('F4 channelsOf：配置飞书 webhook 后探测出 feishu 通道', async () => {
  const m = loadModules({
    runtimeValues: { FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK },
    smtp: makeSmtpStub(false)
  });
  try {
    const notifier = m.notifier();
    const alertChs = await notifier.channelsOf('alert');
    assert.ok(alertChs.includes('feishu'), '告警通道应含 feishu');
    assert.ok(!alertChs.includes('email'), 'SMTP 未就绪时不应含 email');

    // 报表通道受独立开关控制
    const reportChs = await notifier.channelsOf('report');
    assert.ok(reportChs.includes('feishu'), '报表通道默认应含 feishu');

    const m2 = loadModules({
      runtimeValues: {
        FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK,
        FINANCE_REPORT_FEISHU_ENABLED: '0'
      },
      smtp: makeSmtpStub(false)
    });
    try {
      const r2 = await m2.notifier().channelsOf('report');
      assert.ok(!r2.includes('feishu'), '报表飞书开关关闭后不应出现 feishu');
    } finally {
      m2.clean();
    }
  } finally {
    m.clean();
  }
});

// ─────────── F5：push-queue 走飞书分支 ───────────
test('F5 push-queue：deliver 走 feishu 分支，落库 channel=feishu', async () => {
  const m = loadModules({ runtimeValues: { FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK } });
  try {
    const queue = m.queue();
    const res = await queue.deliver({
      kind: 'alert',
      channel: 'feishu',
      target: FEISHU_WEBHOOK,
      subject: '测试标题',
      text: '测试正文'
    });
    assert.strictEqual(res.ok, true);
    const row = m.prisma.__state.pushLogs[0];
    assert.strictEqual(row.channel, 'feishu', '落库 channel 应为 feishu');
    assert.strictEqual(row.status, 'success');
    assert.ok(!String(row.target).includes('SecretToken'), '落库 target 必须脱敏');
    assert.strictEqual(m.sent[0].body.msg_type, 'text');
    assert.match(m.sent[0].body.content.text, /测试正文/);
  } finally {
    m.clean();
  }
});

// ─────────── F6：飞书失败可自动重投 ───────────
test('F6 push-queue：飞书失败记录可用全局 webhook 自动重投（target 已脱敏）', async () => {
  let call = 0;
  const m = loadModules({
    runtimeValues: { FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK },
    fetch: async () => {
      call += 1;
      // 首次失败（业务码），后续成功
      return call === 1
        ? { ok: true, status: 200, json: async () => ({ code: 11232, msg: 'frequency limited' }) }
        : { ok: true, status: 200, json: async () => ({ code: 0, msg: 'success' }) };
    }
  });
  try {
    const queue = m.queue();
    const first = await queue.deliver({
      kind: 'alert',
      channel: 'feishu',
      target: FEISHU_WEBHOOK,
      subject: 'S',
      text: 'T'
    });
    assert.strictEqual(first.ok, false, '首次应失败');
    const row = m.prisma.__state.pushLogs[0];
    assert.strictEqual(row.status, 'failed');
    assert.ok(row.nextRetryAt, '失败应安排重试');

    // 把重试时间调到过去，触发自动重试
    await m.prisma.finPushLogV1.update({
      where: { id: row.id },
      data: { nextRetryAt: new Date(Date.now() - 1000) }
    });
    const retry = await queue.retryPending(10);
    assert.strictEqual(retry.succeeded, 1, '飞书应能自动重投成功');
    const after = m.prisma.__state.pushLogs[0];
    assert.strictEqual(after.status, 'success');
    assert.strictEqual(after.attempt, 2);
  } finally {
    m.clean();
  }
});

// ─────────── F7：报表订阅按飞书分发 ───────────
test('F7 reports：feishu 订阅按飞书通道投递，未知 channel 被跳过', async () => {
  const m = loadModules({ runtimeValues: { FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK } });
  try {
    const reports = m.reports();
    const st = m.prisma.__state;
    st.snapshots.push({
      id: 'snap_1',
      reportKey: 'finance_summary',
      title: '财务收支月度汇总',
      period: '2026-11',
      rowCount: 12,
      checksum: 'abcdef0123456789',
      periodType: 'month'
    });
    st.subscriptions.push({ id: 's1', reportKey: 'finance_summary', channel: 'feishu', target: '', enabled: true });
    st.subscriptions.push({ id: 's2', reportKey: 'finance_summary', channel: 'wecom', target: '', enabled: true });
    st.subscriptions.push({ id: 's3', reportKey: 'finance_summary', channel: 'dingtalk', target: 'x', enabled: true });

    const res = await reports.pushSnapshot('snap_1');
    assert.strictEqual(res.pushed, true);
    assert.ok(res.channels.includes('feishu'), '飞书订阅应被投递');
    // 未知 channel 必须被跳过且不得误投
    const sentUrls = m.sent.map(s => s.url);
    assert.ok(!sentUrls.some(u => String(u).includes('dingtalk')), '未知 channel 不得被投递');
  } finally {
    m.clean();
  }
});

// ─────────── F8/F9：worker 推送时刻 ───────────
test('F8 worker：resolvePushTime / msUntilPushTime 正确解析且默认避开整点', () => {
  const m = loadModules();
  try {
    const worker = m.worker();
    const t = worker.resolvePushTime({});
    assert.strictEqual(t.hour, worker.DEFAULT_PUSH_HOUR);
    assert.strictEqual(t.minute, worker.DEFAULT_PUSH_MINUTE);
    assert.notStrictEqual(t.minute, 0, '默认分不得为 0（整点）');
    assert.notStrictEqual(t.minute, 30, '默认分不得为 30（半点）');

    // 越界夹取
    const oob = worker.resolvePushTime({ FINANCE_REPORT_PUSH_HOUR: 99, FINANCE_REPORT_PUSH_MINUTE: -5 });
    assert.strictEqual(oob.hour, 23);
    assert.strictEqual(oob.minute, 0);

    // 非法值回落默认
    const bad = worker.resolvePushTime({ FINANCE_REPORT_PUSH_HOUR: 'abc', FINANCE_REPORT_PUSH_MINUTE: 'xyz' });
    assert.strictEqual(bad.hour, worker.DEFAULT_PUSH_HOUR);
    assert.strictEqual(bad.minute, worker.DEFAULT_PUSH_MINUTE);

    // 距离计算：未到点为正，已过点为 0
    const now = new Date(2026, 11, 1, 0, 30, 0);
    const wait = worker.msUntilPushTime({ FINANCE_REPORT_PUSH_HOUR: 1, FINANCE_REPORT_PUSH_MINUTE: 17 }, now);
    assert.strictEqual(wait, 47 * 60 * 1000, '距 01:17 应为 47 分钟');
    const past = worker.msUntilPushTime(
      { FINANCE_REPORT_PUSH_HOUR: 1, FINANCE_REPORT_PUSH_MINUTE: 17 },
      new Date(2026, 11, 1, 2, 0, 0)
    );
    assert.strictEqual(past, 0, '已过点应返回 0（立即执行）');
  } finally {
    m.clean();
  }
});

test('F9 worker：未到推送时刻则预约定时器，而非立即执行', async () => {
  const m = loadModules({
    runtimeValues: {
      FINANCE_WORKER_ENABLED: '1',
      FINANCE_REPORT_DAY: '1',
      FINANCE_REPORT_PUSH: '1',
      FINANCE_REPORT_PUSH_HOUR: '1',
      FINANCE_REPORT_PUSH_MINUTE: '17'
    }
  });
  try {
    const worker = m.worker();
    // 造一个"今天 00:30"的场景：月报未生成 → 应走预约分支
    const realNow = Date.now;
    const fake = new Date();
    fake.setHours(0, 30, 0, 0);
    Date.now = () => fake.getTime();
    const origDate = global.Date;
    global.Date = class extends origDate {
      constructor(...a) {
        if (a.length === 0) return new origDate(fake.getTime());
        return new origDate(...a);
      }
      static now() {
        return fake.getTime();
      }
    };
    try {
      const res = await worker.tick();
      assert.strictEqual(res.report, null, '未到时刻不应立即生成月报');
    } finally {
      global.Date = origDate;
      Date.now = realNow;
    }
  } finally {
    m.clean();
  }
});

// ─────────── F10：订阅 channel 白名单 ───────────
test('F10 订阅接口：非法 channel 被入口拦死（防静默跳过）', () => {
  const m = loadModules();
  try {
    const ctrl = require('../src/controllers/finance-ops');
    assert.ok(typeof ctrl.subscriptionUpsert === 'function', '应导出 subscriptionUpsert');
    const src = require('fs').readFileSync(path.resolve(controllerDir, 'finance-ops.js'), 'utf8');
    assert.match(src, /ALLOWED\s*=\s*\['email',\s*'wecom',\s*'feishu'\]/, '应校验 channel 白名单');
    assert.match(src, /不支持的推送渠道/, '非法 channel 应抛业务错误');
  } finally {
    m.clean();
  }
});

// ─────────── F11：通用飞书 webhook 回落必须真实生效 ───────────
test('F11 通用 FINANCE_FEISHU_WEBHOOK 已注册且回落链真实生效（非死代码）', () => {
  const m = loadModules();
  try {
    // (1) registry 必须注册该键 —— runtime-config 只加载 registry.keys 白名单内的配置，
    //     未注册 = 代码读不到 = 回落分支是死代码、界面文案是空承诺
    const registry = require('../src/config/registry');
    const item = registry.getItem('FINANCE_FEISHU_WEBHOOK');
    assert.ok(item, 'registry 必须注册 FINANCE_FEISHU_WEBHOOK，否则回落链断裂');
    assert.strictEqual(item.secret, true, 'Webhook 属敏感信息，必须标记 secret');
    assert.ok(registry.keys.includes('FINANCE_FEISHU_WEBHOOK'), '必须在运行时加载白名单内');

    // (2) 后台配置接口必须能读到/写入该键
    const ctrlSrc = require('fs').readFileSync(path.resolve(controllerDir, 'finance-ops.js'), 'utf8');
    assert.match(
      ctrlSrc,
      /'FINANCE_FEISHU_WEBHOOK'/,
      '财务配置 CONFIG_KEYS 必须含通用飞书项，否则后台看不到也存不进去'
    );

    // (3) 回落链：只配通用项 → 也能取到地址；专用项优先
    const m2 = loadModules({ runtimeValues: { FINANCE_FEISHU_WEBHOOK: FEISHU_WEBHOOK } });
    try {
      assert.strictEqual(m2.notifier().feishuWebhookOf(), FEISHU_WEBHOOK, '仅配置通用项时应回落取到通用地址');
    } finally {
      m2.clean();
    }

    const dedicated = 'https://open.feishu.cn/open-apis/bot/v2/hook/DedicatedToken999';
    const m3 = loadModules({
      runtimeValues: {
        FINANCE_FEISHU_WEBHOOK: FEISHU_WEBHOOK,
        FINANCE_ALERT_FEISHU_WEBHOOK: dedicated
      }
    });
    try {
      assert.strictEqual(m3.notifier().feishuWebhookOf(), dedicated, '专用项应优先于通用项');
    } finally {
      m3.clean();
    }
  } finally {
    m.clean();
  }
});

// ─────────── F12：签名校验开启时请求体带正确 timestamp + sign ───────────
test('F12 sendFeishu：配置 secret 后请求体带飞书官方 HMAC-SHA256 签名', async () => {
  const crypto = require('crypto');
  const SECRET = 'feishu_sign_secret_abc123';
  const m = loadModules({
    runtimeValues: {
      FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK,
      FINANCE_ALERT_FEISHU_SECRET: SECRET
    }
  });
  try {
    const notifier = m.notifier();
    const res = await notifier.sendFeishu({ webhook: FEISHU_WEBHOOK, title: 'T', text: '告警内容' });
    assert.strictEqual(res.ok, true, '签名正确应判成功');

    const body = m.sent[0].body;
    assert.ok(body.timestamp, '请求体必须带 timestamp');
    assert.ok(body.sign, '请求体必须带 sign');
    // 飞书官方算法：stringToSign = ts + "\n" + secret（ts 单位秒）
    //   sign = base64( HmacSHA256(key=stringToSign, msg="") )
    // 等价于 Python: hmac.new(stringToSign.encode(), digestmod=sha256).digest()
    const stringToSign = body.timestamp + '\n' + SECRET;
    const expected = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
    assert.strictEqual(body.sign, expected, 'sign 必须符合飞书官方算法');
    assert.ok(/^\d{10}$/.test(body.timestamp), 'timestamp 必须是秒级 Unix 时间戳（10 位）');
    // 未篡改 msg_type/content
    assert.strictEqual(body.msg_type, 'text');
    assert.match(body.content.text, /T/);
  } finally {
    m.clean();
  }
});

// ─────────── F13：未配置 secret 时不签名（兼容未开校验的机器人）───────────
test('F13 sendFeishu：未配置 secret 时请求体不带签名（向后兼容）', async () => {
  const m = loadModules({
    runtimeValues: { FINANCE_ALERT_FEISHU_WEBHOOK: FEISHU_WEBHOOK }
  });
  try {
    const res = await m.notifier().sendFeishu({ webhook: FEISHU_WEBHOOK, text: 'x' });
    assert.strictEqual(res.ok, true);
    const body = m.sent[0].body;
    assert.strictEqual(body.sign, undefined, '无 secret 时不应带 sign');
    assert.strictEqual(body.timestamp, undefined, '无 secret 时不应带 timestamp');
  } finally {
    m.clean();
  }
});

// ─────────── F14：secret 注册与脱敏 + 专用优先回落 ───────────
test('F14 飞书 secret 配置：registry 注册/脱敏 + 专用优先回落生效', () => {
  const m = loadModules();
  try {
    const registry = require('../src/config/registry');
    for (const key of ['FINANCE_FEISHU_SECRET', 'FINANCE_ALERT_FEISHU_SECRET']) {
      const item = registry.getItem(key);
      assert.ok(item, `registry 必须注册 ${key}，否则配置存不进去`);
      assert.strictEqual(item.secret, true, `${key} 属敏感信息，必须标记 secret`);
      assert.ok(registry.keys.includes(key), `${key} 必须在运行时白名单内`);
    }
    const m2 = loadModules({ runtimeValues: { FINANCE_FEISHU_SECRET: 'GENERIC_SECRET' } });
    try {
      assert.strictEqual(m2.notifier().feishuSecretOf(), 'GENERIC_SECRET', '应回落取通用 secret');
    } finally {
      m2.clean();
    }
    const m3 = loadModules({
      runtimeValues: { FINANCE_FEISHU_SECRET: 'GENERIC_SECRET', FINANCE_ALERT_FEISHU_SECRET: 'DEDICATED_SECRET' }
    });
    try {
      assert.strictEqual(m3.notifier().feishuSecretOf(), 'DEDICATED_SECRET', '专用 secret 应优先');
    } finally {
      m3.clean();
    }
  } finally {
    m.clean();
  }
});
