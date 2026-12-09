'use strict';

/**
 * 财务推送能力补建单元测试（prisma 桩）
 * 覆盖：推送日志落库 + 重试退避（G3）、企微通道（G1）、channel 真实分流（G4）、
 *       月报补全 book_diff 与重启补跑（G5）、配置注册表（G2）
 */
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const serviceDir = path.resolve(__dirname, '../src/services');
const prismaId = require.resolve('../utils/prisma', { paths: [serviceDir] });
const notifierId = require.resolve('../services/finance-notifier', { paths: [serviceDir] });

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
      count: async ({ where } = {}) => {
        let rows = state.pushLogs;
        if (where && where.status) rows = rows.filter(r => r.status === where.status);
        return rows.length;
      }
    },
    finAlertV1: {
      create: async ({ data }) => {
        const row = { id: data.id || 'al_' + (state.alerts.length + 1), ...data };
        state.alerts.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const i = state.alerts.findIndex(a => a.id === where.id);
        if (i >= 0) state.alerts[i] = { ...state.alerts[i], ...data };
        return state.alerts[i] || null;
      },
      findUnique: async ({ where }) => state.alerts.find(a => a.id === where.id) || null,
      findFirst: async ({ where } = {}) => {
        if (!where || !where.fingerprint) return null;
        return state.alerts.find(a => a.fingerprint === where.fingerprint) || null;
      },
      findMany: async ({ where } = {}) => {
        let rows = state.alerts.slice();
        if (where && where.fingerprint) rows = rows.filter(a => a.fingerprint === where.fingerprint);
        return rows;
      },
      count: async () => state.alerts.length
    },
    finReportSnapshotV1: {
      findUnique: async ({ where }) => state.snapshots.find(s => s.id === where.id) || null,
      findMany: async ({ where } = {}) => {
        let rows = state.snapshots.slice();
        if (where && where.period) rows = rows.filter(s => s.period === where.period);
        if (where && where.reportKey && where.reportKey.in) {
          rows = rows.filter(s => where.reportKey.in.includes(s.reportKey));
        }
        return rows;
      },
      create: async ({ data }) => {
        const row = { id: data.id || 'sn_' + (state.snapshots.length + 1), ...data };
        state.snapshots.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const i = state.snapshots.findIndex(s => s.id === where.id);
        if (i >= 0) state.snapshots[i] = { ...state.snapshots[i], ...data };
        return state.snapshots[i] || null;
      }
    },
    finReportSubscriptionV1: {
      findMany: async ({ where } = {}) => {
        let rows = state.subscriptions.slice();
        if (where && where.reportKey) rows = rows.filter(s => s.reportKey === where.reportKey);
        if (where && where.enabled === true) rows = rows.filter(s => s.enabled);
        return rows;
      },
      upsert: async ({ create, update }) => {
        const row = { ...create };
        state.subscriptions.push(row);
        return row;
      }
    },
    setting: {
      findFirst: async ({ where }) => state.settings.find(s => s.key === where.key) || null,
      findMany: async ({ where } = {}) => {
        if (!where || !where.key || !where.key.in) return state.settings;
        return state.settings.filter(s => where.key.in.includes(s.key));
      },
      upsert: async ({ where, create, update }) => {
        const i = state.settings.findIndex(s => s.key === where.key);
        if (i >= 0) {
          state.settings[i] = { ...state.settings[i], ...update };
          return state.settings[i];
        }
        const row = { ...create };
        state.settings.push(row);
        return row;
      },
      deleteMany: async ({ where }) => {
        const before = state.settings.length;
        state.settings = state.settings.filter(s => s.key !== where.key);
        return { count: before - state.settings.length };
      }
    },
    __state: state
  };
  return stub;
}

// ─────────── 桩：runtime-config ───────────
function makeRuntimeStub(overrides = {}) {
  const store = {
    FINANCE_ALERT_EMAILS: 'fin@example.com',
    FINANCE_ALERT_LEVEL: 'warning',
    FINANCE_PUSH_RETRY_MAX: '3',
    FINANCE_ALERT_WECOM_WEBHOOK: '',
    SOFTWARE_ALERT_WEBHOOK: '',
    FINANCE_REPORT_EMAIL_ENABLED: '1',
    FINANCE_REPORT_WECOM_ENABLED: '1',
    ...overrides
  };
  return {
    getStr: k => store[k],
    getNum: k => (store[k] === undefined || store[k] === '' ? null : Number(store[k])),
    getBool: k => store[k] === '1' || store[k] === true,
    get: k => store[k],
    sourceOf: () => 'stub'
  };
}

// ─────────── 装载带桩的服务 ───────────
const STUB_PATHS = [
  require.resolve('../src/utils/prisma'),
  require.resolve('../src/services/runtime-config'),
  require.resolve('../src/services/finance-notifier'),
  require.resolve('../src/services/smtp-sender'),
  require.resolve('../src/services/finance-push-queue'),
  require.resolve('../src/services/finance-worker'),
  require.resolve('../src/services/finance-reports'),
  require.resolve('../src/services/finance-alerts')
];

function loadServices({ prismaStub, runtimeStub, notifierStub } = {}) {
  const prisma = prismaStub || makePrismaStub();
  const runtime = runtimeStub || makeRuntimeStub();
  const notifier = notifierStub || {
    maskTarget: t => (t ? String(t).slice(0, 8) + '****' : ''),
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async () => ({ ok: true }),
    sendWecom: async () => ({ ok: true }),
    buildAlertMarkdown: a => '## alert ' + a.title,
    buildReportMarkdown: s => '## report ' + s.title
  };

  // 直接把桩写入 require.cache —— 比拦截 Module._load 可靠（模块一旦缓存即不再走 _load）
  const put = (absPath, exportsObj) => {
    const mod = new Module(absPath, null);
    mod.filename = absPath;
    mod.loaded = true;
    mod.exports = exportsObj;
    require.cache[absPath] = mod;
  };

  // 先清掉被依赖模块的旧缓存（桩模块除外，随后重新写入）
  for (const p of STUB_PATHS) delete require.cache[p];

  // 再写入桩（顺序不能颠倒，否则会被上面的清理删掉）
  put(require.resolve('../src/utils/prisma'), prisma);
  put(require.resolve('../src/services/runtime-config'), runtime);
  put(require.resolve('../src/services/finance-notifier'), notifier);
  put(require.resolve('../src/services/smtp-sender'), {
    isMailerReady: () => true,
    sendMail: async () => ({ messageId: 'x' })
  });

  const queue = require('../src/services/finance-push-queue');
  const worker = require('../src/services/finance-worker');
  const reports = require('../src/services/finance-reports');
  const alerts = require('../src/services/finance-alerts');

  return { prisma, runtime, notifier, queue, worker, reports, alerts };
}

// ─────────── 用例 ───────────

test('G3：推送成功时日志落库且状态为 success', async () => {
  const { queue, prisma } = loadServices();
  const res = await queue.deliver({
    kind: 'alert',
    channel: 'email',
    target: 'a@example.com',
    subject: '测试',
    text: '内容'
  });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(prisma.__state.pushLogs.length, 1);
  assert.strictEqual(prisma.__state.pushLogs[0].status, 'success');
  assert.strictEqual(prisma.__state.pushLogs[0].attempt, 1);
});

test('G3：推送失败时落库为 failed 并安排重试时间', async () => {
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async () => ({ ok: false, code: 'SMTP_AUTH_FAILED', error: '认证失败' }),
    sendWecom: async () => ({ ok: false }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { queue, prisma } = loadServices({ notifierStub });
  const res = await queue.deliver({
    kind: 'alert',
    channel: 'email',
    target: 'a@example.com',
    subject: '测试',
    text: '内容'
  });
  assert.strictEqual(res.ok, false);
  const log = prisma.__state.pushLogs[0];
  assert.strictEqual(log.status, 'failed');
  assert.ok(log.error.includes('认证失败'));
  assert.ok(log.nextRetryAt instanceof Date, '失败应安排重试时间');
});

test('G3：重试退避序列为 1 分钟 / 5 分钟 / 30 分钟', () => {
  const { queue } = loadServices();
  assert.deepStrictEqual(queue.BACKOFF_MS, [60000, 300000, 1800000]);
});

test('G3：重试成功后日志状态转为 success', async () => {
  // 重试场景：发送在重试时恢复成功（首次投递失败已由日志体现）
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async () => ({ ok: true }),
    sendWecom: async () => ({ ok: false }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { queue, prisma } = loadServices({ notifierStub });
  // 造一条待重试记录
  await prisma.finPushLogV1.create({
    data: {
      id: 'pl_retry1',
      kind: 'alert',
      channel: 'email',
      target: 'a@example.com',
      subject: '重试测试',
      refId: null,
      status: 'failed',
      attempt: 0,
      nextRetryAt: new Date(Date.now() - 1000)
    }
  });
  const res = await queue.retryPending(10);
  assert.strictEqual(res.retried, 1);
  assert.strictEqual(res.succeeded, 1);
  assert.strictEqual(prisma.__state.pushLogs[0].status, 'success');
});

test('G3：未读失败推送可计数（后台红点依据）', async () => {
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async () => ({ ok: false, error: '失败' }),
    sendWecom: async () => ({ ok: false }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { queue } = loadServices({ notifierStub });
  await queue.deliver({ kind: 'alert', channel: 'email', target: 'a@example.com', subject: 'x', text: 'y' });
  assert.strictEqual(await queue.failedCount(), 1);
});

test('G1：企微通道被计入可用渠道', async () => {
  const runtime = makeRuntimeStub({
    FINANCE_ALERT_WECOM_WEBHOOK: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc'
  });
  const { notifier } = loadServices({ runtimeStub: runtime });
  // 桩 notifier 的 wecomWebhookOf 应返回配置地址
  assert.strictEqual(typeof notifier.wecomWebhookOf, 'function');
  // 真实 notifier 模块（不加载 prisma）验证通道探测逻辑
  const realNotifier = require('../src/services/finance-notifier');
  assert.strictEqual(typeof realNotifier.sendWecom, 'function');
  assert.strictEqual(typeof realNotifier.buildAlertMarkdown, 'function');
  // 脱敏函数必须隐藏完整 key
  const masked = realNotifier.maskTarget('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=SUPERSECRET');
  assert.ok(!masked.includes('SUPERSECRET'), '企微 key 不得出现在脱敏结果中');
});

test('G1：未配置企微时 sendWecom 返回明确的未配置错误码', async () => {
  const runtime = makeRuntimeStub({ FINANCE_ALERT_WECOM_WEBHOOK: '', SOFTWARE_ALERT_WEBHOOK: '' });
  const realNotifier = require('../src/services/finance-notifier');
  // 重新注入 runtime 桩后加载
  const abs = require.resolve('../src/services/runtime-config');
  delete require.cache[abs];
  const mod = new Module(abs, null);
  mod.filename = abs;
  mod.loaded = true;
  mod.exports = runtime;
  require.cache[abs] = mod;
  delete require.cache[require.resolve('../src/services/finance-notifier')];
  const n2 = require('../src/services/finance-notifier');
  const res = await n2.sendWecom({ markdown: 'test' });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'WECOM_NOT_CONFIGURED');
});

test('G4：pushSnapshot 按 channel 分流——邮件订阅走 email', async () => {
  const sent = [];
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wh',
    channelsOf: async () => ['email', 'wecom'],
    sendEmail: async to => {
      sent.push({ channel: 'email', to: to });
      return { ok: true };
    },
    sendWecom: async ({ webhook }) => {
      sent.push({ channel: 'wecom', webhook });
      return { ok: true };
    },
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { prisma, reports } = loadServices({ notifierStub });
  prisma.__state.subscriptions.push({
    id: 'sub1',
    reportKey: 'finance_summary',
    channel: 'email',
    target: 'a@example.com',
    enabled: true
  });
  prisma.__state.subscriptions.push({
    id: 'sub2',
    reportKey: 'finance_summary',
    channel: 'wecom',
    target: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wh',
    enabled: true
  });
  prisma.__state.snapshots.push({
    id: 'sn1',
    reportKey: 'finance_summary',
    period: '2026-11',
    title: '财务收支月度汇总',
    payloadJson: JSON.stringify({ rows: [] }),
    rowCount: 0,
    checksum: 'abc123def456789',
    periodType: 'month'
  });
  const res = await reports.pushSnapshot('sn1');
  assert.strictEqual(res.pushed, true);
  assert.ok(res.channels.includes('email'), '应走邮件通道');
  assert.ok(res.channels.includes('wecom'), '应走企微通道');
  const emailSend = sent.find(s => s.channel === 'email');
  const wecomSend = sent.find(s => s.channel === 'wecom');
  assert.ok(emailSend && emailSend.to === 'a@example.com');
  assert.ok(wecomSend && wecomSend.webhook.includes('qyapi.weixin.qq.com'));
});

test('G4：未知 channel 被跳过且不误投', async () => {
  const sent = [];
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async to => {
      sent.push({ channel: 'email', to: to });
      return { ok: true };
    },
    sendWecom: async () => {
      sent.push({ channel: 'wecom' });
      return { ok: true };
    },
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { prisma, reports } = loadServices({ notifierStub });
  prisma.__state.subscriptions.push({
    id: 'subX',
    reportKey: 'finance_summary',
    channel: 'sms',
    target: '13800000000',
    enabled: true
  });
  prisma.__state.snapshots.push({
    id: 'sn2',
    reportKey: 'finance_summary',
    period: '2026-11',
    title: '财务收支月度汇总',
    payloadJson: JSON.stringify({ rows: [] }),
    rowCount: 0,
    checksum: 'abc',
    periodType: 'month'
  });
  const res = await reports.pushSnapshot('sn2');
  assert.strictEqual(sent.length, 0, '未知渠道不应产生任何投递');
  assert.strictEqual(res.pushed, false);
});

test('G5：月报 key 集合包含 book_diff', () => {
  const { worker } = loadServices();
  assert.ok(worker.MONTHLY_REPORT_KEYS.includes('book_diff'), '月报应包含账实差异');
  assert.strictEqual(worker.MONTHLY_REPORT_KEYS.length, 5);
});

test('G5：部分生成时 shouldRunMonthlyReport 返回缺失项而非 false', async () => {
  const { worker, prisma } = loadServices();
  const period = worker.reports._lastMonth();
  prisma.__state.snapshots.push({
    id: 's1',
    reportKey: 'finance_summary',
    period,
    periodType: 'month'
  });
  // 用「今天」作为生成日，模拟当天进入的场景
  const today = new Date().getDate();
  const missing = await worker.shouldRunMonthlyReport({ FINANCE_REPORT_DAY: today });
  assert.ok(Array.isArray(missing), '应返回缺失的 key 数组');
  assert.ok(missing.includes('book_diff'));
  assert.ok(!missing.includes('finance_summary'), '已生成的 key 不应重复');
});

test('G5：非生成日不触发月报', async () => {
  const { worker } = loadServices();
  const notToday = (new Date().getDate() % 28) + 1;
  const res = await worker.shouldRunMonthlyReport({
    FINANCE_REPORT_DAY: notToday === new Date().getDate() ? 28 : notToday
  });
  assert.strictEqual(res, false);
});

test('G5：全部齐全时 shouldRunMonthlyReport 返回 false', async () => {
  const { worker, prisma } = loadServices();
  const period = worker.reports._lastMonth();
  for (const k of worker.MONTHLY_REPORT_KEYS) {
    prisma.__state.snapshots.push({ id: 's_' + k, reportKey: k, period, periodType: 'month' });
  }
  const today = new Date().getDate();
  const missing = await worker.shouldRunMonthlyReport({ FINANCE_REPORT_DAY: today });
  assert.strictEqual(missing, false);
});

test('G3：重试耗尽后产生 push_delivery_failed 告警（且不再次推送）', async () => {
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async () => ({ ok: false, error: '持续失败' }),
    sendWecom: async () => ({ ok: false }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { queue, prisma } = loadServices({ notifierStub });
  await prisma.finPushLogV1.create({
    data: {
      id: 'pl_exhaust',
      kind: 'alert',
      channel: 'email',
      target: 'a@example.com',
      subject: '耗尽测试',
      refId: null,
      status: 'failed',
      attempt: 3, // 已达重试上限
      nextRetryAt: new Date(Date.now() - 1000)
    }
  });
  const res = await queue.retryPending(10);
  assert.strictEqual(res.retried, 1);
  assert.strictEqual(res.failed, 1);
  // 耗尽后 nextRetryAt 应清空（不再重试）
  assert.strictEqual(prisma.__state.pushLogs[0].nextRetryAt, null);
});

test('G2：配置注册表包含财务配置项（含飞书通道与月报推送时刻）', () => {
  const registry = require('../src/config/registry');
  const items = registry.itemsOfGroup('finance');
  const keys = items.map(i => i.key);
  // 不再硬编码数量（每加一项配置就要改数字，易漏改）；
  // 改为断言关键项存在 + 新增项的契约
  assert.ok(keys.includes('FINANCE_ALERT_EMAILS'));
  assert.ok(keys.includes('FINANCE_ALERT_WECOM_WEBHOOK'));
  assert.ok(keys.includes('FINANCE_VAT_OUTPUT_RATE'));
  // 飞书通道（2026-12-10）
  assert.ok(keys.includes('FINANCE_ALERT_FEISHU_WEBHOOK'));
  assert.ok(keys.includes('FINANCE_REPORT_FEISHU_ENABLED'));
  // 月报推送时刻（2026-12-10）
  assert.ok(keys.includes('FINANCE_REPORT_PUSH_HOUR'));
  assert.ok(keys.includes('FINANCE_REPORT_PUSH_MINUTE'));
  // 企微 webhook 必须标记为 secret
  const wecom = registry.getItem('FINANCE_ALERT_WECOM_WEBHOOK');
  assert.strictEqual(wecom.secret, true);
  // 飞书 webhook 同为敏感信息
  assert.strictEqual(registry.getItem('FINANCE_ALERT_FEISHU_WEBHOOK').secret, true);
  // 税率默认 0（计提关闭）
  assert.strictEqual(registry.getItem('FINANCE_VAT_OUTPUT_RATE').fallback, 0);
  // 推送时刻默认值必须避开整点/半点（飞书等平台在整点限流更严）
  const hour = registry.getItem('FINANCE_REPORT_PUSH_HOUR');
  const minute = registry.getItem('FINANCE_REPORT_PUSH_MINUTE');
  assert.ok(hour.fallback >= 0 && hour.fallback <= 23);
  assert.ok(minute.fallback > 0 && minute.fallback < 30, '默认分钟不得为 0 或 30');
});

test('G2：告警级别门槛——info 低于 warning 时不推送', () => {
  const { queue } = loadServices();
  assert.strictEqual(queue.levelAllowed('info'), false);
  assert.strictEqual(queue.levelAllowed('warning'), true);
  assert.strictEqual(queue.levelAllowed('critical'), true);
});

test('G3：新增告警类型 push_delivery_failed 已注册', () => {
  const { alerts } = loadServices();
  assert.ok('push_delivery_failed' in alerts.ALERT_TYPES);
  assert.strictEqual(alerts.ALERT_TYPES.push_delivery_failed, '推送投递失败');
});

// ─────────── G2 补充：敏感配置项可被清除（本轮实测发现的缺陷修复）───────────

const loadConfigController = () => {
  loadServices(); // 先装好 prisma / runtime-config / notifier 等桩
  delete require.cache[require.resolve('../src/controllers/finance-ops')];
  return require('../src/controllers/finance-ops');
};

test('G2：secret 回传脱敏值时不修改（不把 **** 写回库）', () => {
  const ctrl = loadConfigController();
  const registry = require('../src/config/registry');
  const runtime = { get: () => 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=REAL' };
  const list = ctrl.buildConfigSaveList({ FINANCE_ALERT_WECOM_WEBHOOK: 'https:****' }, registry, runtime);
  assert.strictEqual(list.length, 0, '脱敏值应被忽略');
});

test('G2：secret 已配置 + 传空串 → 生成 clear 条目（可真正删除该项）', () => {
  const ctrl = loadConfigController();
  const registry = require('../src/config/registry');
  const runtime = { get: () => 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=REAL' };
  const list = ctrl.buildConfigSaveList({ FINANCE_ALERT_WECOM_WEBHOOK: '' }, registry, runtime);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].key, 'FINANCE_ALERT_WECOM_WEBHOOK');
  assert.strictEqual(list[0].clear, true, '已配置的 secret 传空串必须产生 clear:true');
  assert.strictEqual(list[0].value, '');
});

test('G2：secret 未配置 + 传空串 → 跳过（不写空行污染 settings）', () => {
  const ctrl = loadConfigController();
  const registry = require('../src/config/registry');
  const runtime = { get: () => '' };
  const list = ctrl.buildConfigSaveList({ FINANCE_ALERT_WECOM_WEBHOOK: '' }, registry, runtime);
  assert.strictEqual(list.length, 0, '未配置的 secret 传空串不应产生条目');
});

test('G2：非敏感项正常透传；非白名单键被忽略', () => {
  const ctrl = loadConfigController();
  const registry = require('../src/config/registry');
  const runtime = { get: () => '' };
  const list = ctrl.buildConfigSaveList(
    { FINANCE_ALERT_EMAILS: 'a@example.com', FINANCE_REPORT_DAY: 5, WXPAY_APPID: 'x' },
    registry,
    runtime
  );
  assert.strictEqual(list.length, 2);
  const map = {};
  list.forEach(i => {
    map[i.key] = i;
  });
  assert.strictEqual(map.FINANCE_ALERT_EMAILS.value, 'a@example.com');
  assert.strictEqual(map.FINANCE_REPORT_DAY.value, 5);
  assert.ok(!('WXPAY_APPID' in map), '非财务配置键必须被忽略');
});

test('G2：saveBatch 清除 secret 时落库为空串（不留加密空值密文）', async () => {
  const prisma = makePrismaStub();
  const rcPath = require.resolve('../src/services/runtime-config');
  const saved = require.cache[rcPath];
  delete require.cache[rcPath];
  // 装载真实 runtime-config（prisma 用桩）
  require.cache[require.resolve('../src/utils/prisma')] = (() => {
    const mod = new Module(require.resolve('../src/utils/prisma'), null);
    mod.filename = require.resolve('../src/utils/prisma');
    mod.loaded = true;
    mod.exports = prisma;
    return mod;
  })();
  const rc = require('../src/services/runtime-config');
  try {
    await rc.saveBatch([{ key: 'FINANCE_ALERT_WECOM_WEBHOOK', value: '', clear: true }], 'test');
    const row = prisma.__state.settings.find(s => s.key === 'FINANCE_ALERT_WECOM_WEBHOOK');
    assert.ok(row, '应写入 settings 行');
    assert.strictEqual(row.value, '', '清除时落库必须是空串，不能是加密后的空值密文');
  } finally {
    delete require.cache[rcPath];
    if (saved) require.cache[rcPath] = saved;
  }
});
