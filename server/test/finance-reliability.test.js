'use strict';

/**
 * server/test/finance-reliability.test.js
 *
 * 2026-12-10 深度复审新增的契约测试（prisma 桩）。
 *
 * 背景：本轮对上一轮新写的 finance-worker / finance-push-queue / finance-alerts
 *       做逐行复审，并到生产做只读核实，证实 4 个真实缺陷（不是纸面推演）：
 *
 *   D1【生产正在发生·严重】
 *      finance-worker.getConfig() 用 `Number(r.value)` 解析 settings 表里的值，
 *      而 runtime-config.saveBatch 对 boolean 型配置落库的是字符串 'true'/'false'。
 *      Number('true') === NaN → Number.isFinite(NaN) === false
 *      → 库值被静默丢弃、回落到硬编码默认值。
 *      后果（生产实测）：
 *        a) FINANCE_REPORT_PUSH='true' → 回落 0 → 月报生成但**从不推送**
 *           （生产 3 张快照 pushedAt 全为 null，与此吻合）
 *        b) FINANCE_WORKER_ENABLED='false' → 回落 1 → **总开关关不掉**，
 *           worker 继续巡检、继续发告警邮件
 *      同一批 boolean 键在 runtime-config/notifier 侧解析正确（走 coerce），
 *      所以后台界面显示"已开启"，与 worker 的实际行为**不一致**。
 *
 *   D2【配置项完全无效】
 *      FINANCE_AUDIT_INTERVAL_MIN 已注册、可保存、显示在后台界面上，
 *      但 worker.start() 无参调用 → setInterval 固定 30 分钟；
 *      getConfig() 虽读出该值，tick() 从不使用它 → 改配置毫无反应。
 *
 *   D3【推送内容静默丢失·严重】
 *      retryPending()/retryOne() 重投时，正文分别退化为 `alert.detail` 与
 *      硬编码空字符串 ''：
 *        - report 类型：refId 是 snapshotId，findUnique(finAlertV1) 必为 null
 *          → 走 else 分支 → 发出**正文为空的邮件**，且被记为 success（虚报送达）
 *        - alert 类型：只发 alert.detail，丢掉标题/级别/发生次数/时间线
 *      原文只在内存里，push_logs 表没有正文列 → 重投无法还原。
 *
 *   D5【告警刷屏】
 *      finance-alerts.raise() 对已存在的 open 告警，每轮巡检命中都会再次
 *      notify() → 每 30 分钟给收件人重发同一封告警邮件。
 *      `notified` 字段被维护但**从未用于抑制重复推送**。
 *      生产实测：stale_draft 告警 occurrences=18，即 18 次重复推送。
 *
 * 本文件锁定上述 4 条契约。修复前应失败，修复后应通过。
 */

process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const serviceDir = path.resolve(__dirname, '../src/services');

// ─────────── 桩：prisma ───────────
function makePrismaStub() {
  const state = { pushLogs: [], alerts: [], snapshots: [], subscriptions: [], settings: [], auditLogs: [] };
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
      findUnique: async ({ where }) => {
        if (!where) return null;
        // 真实代码用 fingerprint 做唯一键去重（schema: fingerprint @unique）
        if (where.fingerprint) return state.alerts.find(a => a.fingerprint === where.fingerprint) || null;
        return state.alerts.find(a => a.id === where.id) || null;
      },
      findFirst: async ({ where } = {}) => {
        if (!where || !where.fingerprint) return null;
        return state.alerts.find(a => a.fingerprint === where.fingerprint) || null;
      },
      findMany: async ({ where } = {}) => {
        let rows = state.alerts.slice();
        if (where && where.fingerprint) rows = rows.filter(a => a.fingerprint === where.fingerprint);
        if (where && where.status && where.status.in) rows = rows.filter(a => where.status.in.includes(a.status));
        return rows;
      },
      count: async ({ where } = {}) => {
        let rows = state.alerts;
        if (where && where.status) {
          const st = where.status;
          rows = rows.filter(a => (st.in ? st.in.includes(a.status) : a.status === st));
        }
        return rows.length;
      }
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
      }
    },
    auditLog: {
      create: async ({ data }) => ({ id: 'au_' + (state.auditLogs.length + 1), ...data })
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

  const put = (absPath, exportsObj) => {
    const mod = new Module(absPath, null);
    mod.filename = absPath;
    mod.loaded = true;
    mod.exports = exportsObj;
    require.cache[absPath] = mod;
  };

  for (const p of STUB_PATHS) delete require.cache[p];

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

// ════════════════════════════════════════════════════════════
// D1：boolean 配置必须被正确解析（不能因 Number('true')===NaN 而丢弃）
// ════════════════════════════════════════════════════════════

test('D1：settings 中 boolean 字符串 true 必须被解析为 1（而不是 NaN 被丢弃）', async () => {
  const { worker, prisma } = loadServices();
  prisma.__state.settings.push(
    { key: 'FINANCE_WORKER_ENABLED', value: 'true' },
    { key: 'FINANCE_REPORT_PUSH', value: 'true' }
  );
  const cfg = await worker.getConfig();
  assert.strictEqual(cfg.FINANCE_WORKER_ENABLED, 1, "'true' 必须解析为 1");
  assert.strictEqual(cfg.FINANCE_REPORT_PUSH, 1, "'true' 必须解析为 1（月报推送开关）");
});

test('D1：settings 中 boolean 字符串 false 必须被解析为 0（总开关可真正关闭）', async () => {
  const { worker, prisma } = loadServices();
  prisma.__state.settings.push(
    { key: 'FINANCE_WORKER_ENABLED', value: 'false' },
    { key: 'FINANCE_REPORT_PUSH', value: 'false' }
  );
  const cfg = await worker.getConfig();
  assert.strictEqual(cfg.FINANCE_WORKER_ENABLED, 0, "'false' 必须解析为 0（总开关要能关掉）");
  assert.strictEqual(cfg.FINANCE_REPORT_PUSH, 0);
});

test('D1：数字型配置解析结果不受影响', async () => {
  const { worker, prisma } = loadServices();
  prisma.__state.settings.push(
    { key: 'FINANCE_REPORT_DAY', value: '5' },
    { key: 'FINANCE_AUDIT_INTERVAL_MIN', value: '15' }
  );
  const cfg = await worker.getConfig();
  assert.strictEqual(cfg.FINANCE_REPORT_DAY, 5);
  assert.strictEqual(cfg.FINANCE_AUDIT_INTERVAL_MIN, 15);
});

test('D1：未配置的项保持默认值（空值不得被解析成 0）', async () => {
  const { worker, prisma } = loadServices();
  prisma.__state.settings.push({ key: 'FINANCE_WORKER_ENABLED', value: '' });
  const cfg = await worker.getConfig();
  assert.strictEqual(
    cfg.FINANCE_WORKER_ENABLED,
    worker.DEFAULTS.FINANCE_WORKER_ENABLED,
    '空值应回落默认值，而不是被当成 0（关闭）'
  );
});

test('D1：worker 与 runtime-config 对同一 boolean 值的解析口径必须一致', async () => {
  const { worker, prisma } = loadServices();
  const registry = require('../src/config/registry');
  const item = registry.getItem('FINANCE_REPORT_PUSH');
  assert.strictEqual(item.type, 'boolean');

  // 加载真实 runtime-config（其 prisma 依赖已是桩）验证后台界面显示口径
  const rcPath = require.resolve('../src/services/runtime-config');
  const saved = require.cache[rcPath];
  delete require.cache[rcPath];
  const runtimeConfig = require('../src/services/runtime-config');
  try {
    // 模拟后台保存后 settings 表里的真实形态：boolean 落库为字符串 'true'
    prisma.__state.settings.push({ key: 'FINANCE_REPORT_PUSH', value: 'true' });
    await runtimeConfig.reload();
    const viaRuntime = runtimeConfig.get('FINANCE_REPORT_PUSH');
    assert.strictEqual(viaRuntime, true, 'runtime-config 对 \'true\' 应给出 true（后台界面显示"已开启"）');

    const cfg = await worker.getConfig();
    assert.strictEqual(
      cfg.FINANCE_REPORT_PUSH,
      1,
      'worker 必须与 runtime-config 口径一致（界面显示开启，worker 就必须真的推）'
    );
  } finally {
    delete require.cache[rcPath];
    if (saved) require.cache[rcPath] = saved;
  }
});

// ════════════════════════════════════════════════════════════
// D2：FINANCE_AUDIT_INTERVAL_MIN 必须真正生效
// ════════════════════════════════════════════════════════════

test('D2：巡检间隔配置必须驱动定时器（改配置要能改变实际执行间隔）', () => {
  const { worker } = loadServices();
  // 间隔解析：分钟 → 毫秒，且下限 5 分钟
  assert.strictEqual(worker.resolveIntervalMs(15), 15 * 60 * 1000);
  assert.strictEqual(worker.resolveIntervalMs(1), 5 * 60 * 1000, '低于下限应抬到 5 分钟');
  assert.strictEqual(worker.resolveIntervalMs(0), 5 * 60 * 1000);
  assert.strictEqual(worker.resolveIntervalMs(undefined), 30 * 60 * 1000, '缺省 30 分钟');
});

test('D2：syncInterval 必须把配置间隔写入运行态并重建定时器', () => {
  const { worker } = loadServices();
  worker.syncInterval({ FINANCE_AUDIT_INTERVAL_MIN: 45 });
  assert.strictEqual(worker.status().intervalMs, 45 * 60 * 1000, '运行态应反映新间隔');
  worker.syncInterval({ FINANCE_AUDIT_INTERVAL_MIN: 30 });
  assert.strictEqual(worker.status().intervalMs, 30 * 60 * 1000);
  worker.stop();
});

test('D2：status() 必须暴露实际生效的间隔，便于运维核对', () => {
  const { worker } = loadServices();
  assert.ok('intervalMs' in worker.status(), 'status() 应包含 intervalMs');
  worker.stop();
});

// ════════════════════════════════════════════════════════════
// D3：重投必须还原正文（不能发空正文邮件却记 success）
// ════════════════════════════════════════════════════════════

test('D3：report 类型推送失败后自动重试，必须还原报表正文（不得为空）', async () => {
  const sent = [];
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async (to, subject, text) => {
      sent.push({ to, subject, text });
      return { ok: true };
    },
    sendWecom: async () => ({ ok: false }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: s => '## report ' + s.title
  };
  const { queue, prisma } = loadServices({ notifierStub });

  prisma.__state.snapshots.push({
    id: 'sn_rep1',
    reportKey: 'finance_summary',
    period: '2026-11',
    periodType: 'month',
    title: '财务收支月度汇总',
    payloadJson: JSON.stringify({ columns: [['period', '期间']], rows: [{ period: '2026-11' }] }),
    rowCount: 1,
    checksum: 'abcdef0123456789'
  });
  await prisma.finPushLogV1.create({
    data: {
      id: 'pl_rep_fail',
      kind: 'report',
      channel: 'email',
      target: 'a@example.com',
      subject: '【财务报表】财务收支月度汇总（2026-11）',
      refId: 'sn_rep1', // 报表快照 id（不是告警 id）
      status: 'failed',
      attempt: 1,
      nextRetryAt: new Date(Date.now() - 1000)
    }
  });

  const res = await queue.retryPending(10);
  assert.strictEqual(res.succeeded, 1, '重试应成功');
  assert.strictEqual(sent.length, 1, '应发出 1 封邮件');
  assert.ok(sent[0].text && sent[0].text.length > 0, '重投邮件正文不得为空');
  assert.ok(sent[0].text.includes('2026-11'), '重投正文应包含报表期间');
  assert.ok(sent[0].text.includes('财务收支月度汇总'), '重投正文应包含报表标题');
});

test('D3：alert 类型推送重试，正文不得退化成仅 detail（须含标题/级别/次数）', async () => {
  const sent = [];
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async (to, subject, text) => {
      sent.push({ to, subject, text });
      return { ok: true };
    },
    sendWecom: async () => ({ ok: false }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { queue, prisma } = loadServices({ notifierStub });

  await prisma.finAlertV1.create({
    data: {
      id: 'al_r1',
      alertNo: 'FA202612100001ABCD',
      fingerprint: 'fp_r1',
      alertType: 'diff_mismatch',
      severity: 'warning',
      title: '账实差异：订单 ORD-1',
      detail: '账面 100，实际 90',
      occurrences: 3,
      status: 'open',
      notified: false,
      firstSeenAt: new Date(),
      lastSeenAt: new Date()
    }
  });
  await prisma.finPushLogV1.create({
    data: {
      id: 'pl_al_fail',
      kind: 'alert',
      channel: 'email',
      target: 'a@example.com',
      subject: '[账务告警][warning] 账实差异：订单 ORD-1',
      refId: 'al_r1',
      status: 'failed',
      attempt: 1,
      nextRetryAt: new Date(Date.now() - 1000)
    }
  });

  const res = await queue.retryPending(10);
  assert.strictEqual(res.succeeded, 1);
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].text.includes('FA202612100001ABCD'), '重投正文应含告警编号');
  assert.ok(sent[0].text.includes('账实差异：订单 ORD-1'), '重投正文应含标题');
  assert.ok(sent[0].text.includes('warning'), '重投正文应含级别');
  assert.ok(sent[0].text.includes('3'), '重投正文应含发生次数');
});

test('D3：正文无法重建时也绝不能为空（降级内容须说明原因）', async () => {
  const sent = [];
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async (to, subject, text) => {
      sent.push({ to, subject, text });
      return { ok: true };
    },
    sendWecom: async () => ({ ok: false }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { queue, prisma } = loadServices({ notifierStub });
  // 历史脏数据：既无 refId（无法重建），也未存正文
  await prisma.finPushLogV1.create({
    data: {
      id: 'pl_dirty',
      kind: 'report',
      channel: 'email',
      target: 'a@example.com',
      subject: '【财务报表】财务收支月度汇总（2026-09）',
      refId: null,
      status: 'failed',
      attempt: 1,
      nextRetryAt: new Date(Date.now() - 1000)
    }
  });
  const res = await queue.retryPending(10);
  assert.strictEqual(res.succeeded, 1);
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].text && sent[0].text.trim().length > 0, '降级正文也不得为空');
  assert.ok(sent[0].text.includes('2026-09'), '降级正文至少应保留主题信息');
});

test('D3：后台手动重投同样必须还原正文', async () => {
  const sent = [];
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async (to, subject, text) => {
      sent.push({ to, subject, text });
      return { ok: true };
    },
    sendWecom: async () => ({ ok: false }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { queue, prisma } = loadServices({ notifierStub });
  prisma.__state.snapshots.push({
    id: 'sn_rep2',
    reportKey: 'finance_summary',
    period: '2026-10',
    periodType: 'month',
    title: '财务收支月度汇总',
    payloadJson: JSON.stringify({ columns: [['period', '期间']], rows: [{ period: '2026-10' }] }),
    rowCount: 1,
    checksum: '9988776655443322'
  });
  await prisma.finPushLogV1.create({
    data: {
      id: 'pl_manual',
      kind: 'report',
      channel: 'email',
      target: 'a@example.com',
      subject: '【财务报表】财务收支月度汇总（2026-10）',
      refId: 'sn_rep2',
      status: 'failed',
      attempt: 3,
      error: 'SMTP 失败'
    }
  });
  const res = await queue.retryOne('pl_manual');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].text && sent[0].text.length > 0, '手动重投正文不得为空');
  assert.ok(sent[0].text.includes('2026-10'));
});

// ════════════════════════════════════════════════════════════
// D5：同一未处置告警不得每轮巡检重复推送（防刷屏）
// ════════════════════════════════════════════════════════════

test('D5：同一未处置告警重复命中，不得重复推送邮件（只累加 occurrences）', async () => {
  const sent = [];
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async to => {
      sent.push({ to });
      return { ok: true };
    },
    sendWecom: async () => ({ ok: true }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { alerts, prisma } = loadServices({ notifierStub });

  const payload = {
    type: 'diff_mismatch',
    severity: 'warning',
    title: '账实差异：订单 ORD-9',
    detail: '不一致',
    bizType: 'order',
    bizId: 'ORD-9',
    fingerprint: 'fp_d5'
  };
  const r1 = await alerts.raise(payload);
  assert.strictEqual(r1.created, true);
  assert.strictEqual(sent.length, 1, '首次产生应推送 1 次');

  const r2 = await alerts.raise(payload);
  assert.strictEqual(r2.created, false);
  assert.strictEqual(r2.alert.occurrences, 2, '重复命中应累加 occurrences');
  assert.strictEqual(sent.length, 1, '同一未处置告警不得重复推送（否则每 30 分钟刷一封）');
});

test('D5：已处置告警复发必须重新推送', async () => {
  const sent = [];
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async to => {
      sent.push({ to });
      return { ok: true };
    },
    sendWecom: async () => ({ ok: true }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { alerts, prisma } = loadServices({ notifierStub });

  const payload = {
    type: 'diff_mismatch',
    severity: 'warning',
    title: '账实差异：订单 ORD-10',
    detail: '不一致',
    fingerprint: 'fp_d5b'
  };
  await alerts.raise(payload);
  assert.strictEqual(sent.length, 1);

  // audit-service 需要 ctx.request.body，构造最小可用 ctx
  const fakeCtx = {
    state: { user: { sub: 'tester', username: 'tester' } },
    request: { body: {} },
    ip: '127.0.0.1',
    get: () => 'node-test'
  };
  await alerts.resolve(prisma.__state.alerts[0].id, fakeCtx, '已处理');
  sent.length = 0;

  const r = await alerts.raise(payload);
  assert.strictEqual(r.alert.status, 'open', '已处置告警复发应重新打开');
  assert.strictEqual(sent.length, 1, '复发必须重新推送');
});

test('D5：告警级别升级时必须推送（critical 不能被抑制）', async () => {
  const sent = [];
  const notifierStub = {
    maskTarget: t => t,
    wecomWebhookOf: () => '',
    channelsOf: async () => ['email'],
    sendEmail: async to => {
      sent.push({ to });
      return { ok: true };
    },
    sendWecom: async () => ({ ok: true }),
    buildAlertMarkdown: () => '',
    buildReportMarkdown: () => ''
  };
  const { alerts } = loadServices({ notifierStub });

  await alerts.raise({
    type: 'diff_mismatch',
    severity: 'warning',
    title: 'T',
    detail: 'd',
    fingerprint: 'fp_d5c'
  });
  assert.strictEqual(sent.length, 1);
  await alerts.raise({
    type: 'diff_mismatch',
    severity: 'critical',
    title: 'T',
    detail: 'd',
    fingerprint: 'fp_d5c'
  });
  assert.strictEqual(sent.length, 2, '级别升级必须再次推送');
});
