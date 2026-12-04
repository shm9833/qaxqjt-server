'use strict';

/**
 * software-mailbox 单元测试（纯函数层，不依赖数据库/网络）
 * 覆盖：机器码抽取与归一化、展示格式、客户编号抽取、RFC2047 解码、
 *       quoted-printable 解码、RFC822 解析（纯文本 / multipart+base64 / HTML）、
 *       无机器码邮件、邮箱默认配置。
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://stub:stub@stub.neon.db/stub';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.JWT_ISSUER = process.env.JWT_ISSUER || 'qaxqjt-cloud';
process.env.JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'qaxqjt-admin-front';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const test = require('node:test');
const assert = require('node:assert');

const mailbox = require('../src/services/software-mailbox');

// 合法机器码（32 位克罗克福德 Base32，去掉 I/L/O/U）
const CODE = 'ABCDEFGHJKMNPQRSTVWXYZ0123456789';
const CODE_GROUPED = 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789';

/* ---------------- 归一化 / 展示 ---------------- */

test('normalizeMachineCode 接受 4 位分组格式', () => {
  assert.strictEqual(mailbox.normalizeMachineCode(CODE_GROUPED), CODE);
});

test('normalizeMachineCode 接受小写与空格分隔', () => {
  const lower = 'abcdefgh-jkmnpqrs-tvwxyz01-23456789';
  assert.strictEqual(mailbox.normalizeMachineCode(lower), CODE);
});

test('normalizeMachineCode 将 I/L 归一为 1、O 归一为 0', () => {
  assert.strictEqual(mailbox.normalizeMachineCode('O'.repeat(32)), '0'.repeat(32));
  assert.strictEqual(mailbox.normalizeMachineCode('I'.repeat(32)), '1'.repeat(32));
  assert.strictEqual(mailbox.normalizeMachineCode('L'.repeat(32)), '1'.repeat(32));
});

test('normalizeMachineCode 长度或字符合法性不符返回 null', () => {
  assert.strictEqual(mailbox.normalizeMachineCode('ABC'), null);
  assert.strictEqual(mailbox.normalizeMachineCode(''), null);
  assert.strictEqual(mailbox.normalizeMachineCode(null), null);
  // U 不在克罗克福德字母表内
  assert.strictEqual(mailbox.normalizeMachineCode(CODE.slice(0, 31) + 'U'), null);
});

test('formatMachineCode 输出 8 组 × 4 字符', () => {
  assert.strictEqual(mailbox.formatMachineCode(CODE), CODE_GROUPED);
  assert.strictEqual(mailbox.formatMachineCode(''), '');
});

/* ---------------- 抽取 ---------------- */

test('extractMachineCode 从分组文本中抽取', () => {
  const r = mailbox.extractMachineCode(`您好，机器码如下：\n${CODE_GROUPED}\n请查收`);
  assert.strictEqual(r.machineCode, CODE);
  assert.strictEqual(r.raw, CODE_GROUPED);
});

test('extractMachineCode 从连续 32 位文本中抽取', () => {
  const r = mailbox.extractMachineCode(`机器码 ${CODE} 谢谢`);
  assert.strictEqual(r.machineCode, CODE);
});

test('extractMachineCode 无机器码返回 null', () => {
  const r = mailbox.extractMachineCode('这是一封普通邮件，没有机器码。');
  assert.strictEqual(r.machineCode, null);
  assert.strictEqual(r.raw, null);
});

test('extractCustomerNo 抽取并规范化客户编号', () => {
  assert.strictEqual(mailbox.extractCustomerNo('客户编号 SW-202611-0001'), 'SW-202611-0001');
  assert.strictEqual(mailbox.extractCustomerNo('客户编号 sw 202611 0002'), 'SW-202611-0002');
  assert.strictEqual(mailbox.extractCustomerNo('无编号'), null);
});

/* ---------------- 编码解码 ---------------- */

test('decodeRfc2047 解码 UTF-8 Base64 编码字', () => {
  assert.strictEqual(mailbox.decodeRfc2047('=?UTF-8?B?5rWL6K+V?='), '测试');
  assert.strictEqual(mailbox.decodeRfc2047('机器码通知'), '机器码通知');
});

test('decodeQuotedPrintable 处理转义与软换行', () => {
  assert.strictEqual(mailbox.decodeQuotedPrintable(Buffer.from('hello=20world')).toString('utf8'), 'hello world');
  assert.strictEqual(mailbox.decodeQuotedPrintable(Buffer.from('abc=\r\ndef')).toString('utf8'), 'abcdef');
  assert.strictEqual(mailbox.decodeQuotedPrintable(Buffer.from('a=3Db')).toString('utf8'), 'a=b');
});

/* ---------------- RFC822 解析 ---------------- */

function buildMail(lines) {
  return lines.join('\r\n');
}

test('parseMail 解析纯文本邮件：头部、机器码、客户编号', () => {
  const raw = buildMail([
    'Message-ID: <abc123@example.com>',
    'From: "张三" <zhangsan@example.com>',
    'To: qaxqjt@163.com',
    'Subject: 机器码',
    'Date: Mon, 03 Nov 2026 10:00:00 +0800',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    '您好，我的机器码是：',
    CODE_GROUPED,
    '客户编号 SW-202611-0001'
  ]);
  const mail = mailbox.parseMail(raw);
  assert.strictEqual(mail.messageId, 'abc123@example.com');
  assert.strictEqual(mail.fromAddress, 'zhangsan@example.com');
  assert.strictEqual(mail.toAddress, 'qaxqjt@163.com');
  assert.strictEqual(mail.subject, '机器码');
  assert.strictEqual(mail.machineCode, CODE);
  assert.strictEqual(mail.customerNo, 'SW-202611-0001');
  assert.ok(mail.receivedAt instanceof Date);
});

test('parseMail 解码 RFC2047 主题与 multipart/base64 正文', () => {
  const body = Buffer.from(`机器码：${CODE_GROUPED}`, 'utf8').toString('base64');
  const raw = buildMail([
    'Message-ID: <m2@example.com>',
    'From: a@b.com',
    'To: qaxqjt@163.com',
    'Subject: =?UTF-8?B?5rWL6K+V?=',
    'Content-Type: multipart/alternative; boundary="BOUND"',
    '',
    '--BOUND',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    '--BOUND--'
  ]);
  const mail = mailbox.parseMail(raw);
  assert.strictEqual(mail.subject, '测试');
  assert.strictEqual(mail.machineCode, CODE);
  assert.ok(mail.bodyText.includes('机器码'));
});

test('parseMail multipart 中的 HTML 正文会被去标签', () => {
  const raw = buildMail([
    'Message-ID: <m3@example.com>',
    'From: a@b.com',
    'Content-Type: multipart/mixed; boundary="X"',
    '',
    '--X',
    'Content-Type: text/html; charset=utf-8',
    '',
    `<p>机器码：${CODE_GROUPED}</p>`,
    '--X--'
  ]);
  const mail = mailbox.parseMail(raw);
  assert.strictEqual(mail.machineCode, CODE);
  assert.ok(!mail.bodyText.includes('<p>'), 'HTML 标签应被剥离');
});

test('parseMail 无 Message-ID 时生成稳定本地指纹', () => {
  const raw = buildMail(['From: a@b.com', 'Subject: 无编号', '', 'hello']);
  const first = mailbox.parseMail(raw);
  const second = mailbox.parseMail(raw);
  assert.match(first.messageId, /^local-[0-9a-f]{32}@qaxqjt$/);
  assert.strictEqual(first.messageId, second.messageId);
});

test('parseMail 无机器码时 machineCode 为 null', () => {
  const raw = buildMail(['Message-ID: <m4@example.com>', 'From: a@b.com', 'Subject: 普通邮件', '', '没有机器码']);
  const mail = mailbox.parseMail(raw);
  assert.strictEqual(mail.machineCode, null);
});

/* ---------------- 真实客户端格式兼容（回归） ---------------- */

test('extractMachineCode 忽略零宽字符与零宽实体', () => {
  const withZeroWidth = `机器码：${CODE_GROUPED.slice(0, 9)}\u200B${CODE_GROUPED.slice(9)}`;
  assert.strictEqual(mailbox.extractMachineCode(withZeroWidth).machineCode, CODE);
  const withEntity = `机器码：${CODE_GROUPED}&ZeroWidthSpace;`;
  assert.strictEqual(mailbox.extractMachineCode(withEntity).machineCode, CODE);
});

test('parseMail 解码 HTML 数字实体中的零宽字符', () => {
  const raw = buildMail([
    'Message-ID: <zw@example.com>',
    'From: a@b.com',
    'Content-Type: text/html; charset=utf-8',
    '',
    `<div>机器码：${CODE_GROUPED.slice(0, 9)}&#8203;${CODE_GROUPED.slice(9)}</div>`,
    '<div>谢谢</div>'
  ]);
  const mail = mailbox.parseMail(raw);
  assert.strictEqual(mail.machineCode, CODE);
});

test('parseMail multipart 纯文本与 HTML 并存时，仅 HTML 含码也能解析', () => {
  const raw = buildMail([
    'Message-ID: <alt@example.com>',
    'From: a@b.com',
    'Content-Type: multipart/alternative; boundary="ALT"',
    '',
    '--ALT',
    'Content-Type: text/plain; charset=utf-8',
    '',
    '请使用支持 HTML 的邮箱客户端查看本邮件。',
    '--ALT',
    'Content-Type: text/html; charset=utf-8',
    '',
    `<p>您的机器码：${CODE_GROUPED}</p>`,
    '--ALT--'
  ]);
  const mail = mailbox.parseMail(raw);
  assert.strictEqual(mail.machineCode, CODE);
});

test('parseMail 验证码类邮件不会误判为机器码', () => {
  const raw = buildMail([
    'Message-ID: <code6@example.com>',
    'From: a@b.com',
    'Subject: 找回密码验证码',
    'Content-Type: text/plain; charset=utf-8',
    '',
    '您的验证码是 123456，10 分钟内有效。'
  ]);
  const mail = mailbox.parseMail(raw);
  assert.strictEqual(mail.machineCode, null);
});

/* ---------------- 邮箱配置 ---------------- */

test('mailboxConfig 默认指向 qaxqjt@163.com / imap.163.com:993', () => {
  const cfg = mailbox.mailboxConfig();
  assert.strictEqual(cfg.mailbox, 'qaxqjt@163.com');
  assert.strictEqual(cfg.host, 'imap.163.com');
  assert.strictEqual(cfg.port, 993);
  assert.strictEqual(cfg.secure, true);
});

test('未配置授权码时 isImapConfigured 为 false', () => {
  const saved = process.env.SOFTWARE_IMAP_PASSWORD;
  delete process.env.SOFTWARE_IMAP_PASSWORD;
  assert.strictEqual(mailbox.isImapConfigured(), false);
  if (saved !== undefined) process.env.SOFTWARE_IMAP_PASSWORD = saved;
});

/* ---------------- 多邮箱账号解析 ---------------- */

const { env } = require('../src/config');

function withAccounts(raw, fn) {
  const saved = env.SOFTWARE_IMAP_ACCOUNTS;
  env.SOFTWARE_IMAP_ACCOUNTS = raw;
  try {
    fn();
  } finally {
    env.SOFTWARE_IMAP_ACCOUNTS = saved;
  }
}

test('未配置 SOFTWARE_IMAP_ACCOUNTS 时回退为单邮箱 primary', () => {
  withAccounts('', () => {
    const list = mailbox.mailboxAccounts();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].id, 'primary');
    assert.strictEqual(list[0].mailbox, 'qaxqjt@163.com');
    assert.strictEqual(list[0].host, 'imap.163.com');
    assert.strictEqual(list[0].port, 993);
  });
});

test('SOFTWARE_IMAP_ACCOUNTS 解析多个邮箱并继承缺省 host/port', () => {
  withAccounts(
    JSON.stringify([
      { id: 'main', mailbox: 'a@163.com', user: 'a@163.com', password: 'pw-a' },
      { id: 'ops', mailbox: 'b@163.com', user: 'b@163.com', password: 'pw-b', port: 1993 }
    ]),
    () => {
      const list = mailbox.mailboxAccounts();
      assert.strictEqual(list.length, 2);
      assert.deepStrictEqual(
        list.map(a => a.id),
        ['main', 'ops']
      );
      assert.strictEqual(list[0].host, 'imap.163.com');
      assert.strictEqual(list[0].port, 993);
      assert.strictEqual(list[0].secure, true);
      assert.strictEqual(list[1].port, 1993);
    }
  );
});

test('enabled=false 的邮箱被过滤', () => {
  withAccounts(
    JSON.stringify([
      { id: 'a', mailbox: 'a@163.com', password: 'pw' },
      { id: 'b', mailbox: 'b@163.com', password: 'pw', enabled: false }
    ]),
    () => {
      assert.deepStrictEqual(
        mailbox.mailboxAccounts().map(a => a.id),
        ['a']
      );
    }
  );
});

test('SOFTWARE_IMAP_ACCOUNTS 非法 JSON 时回退为单邮箱', () => {
  withAccounts('[{bad json', () => {
    const list = mailbox.mailboxAccounts();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].id, 'primary');
  });
});

test('id 重复时自动追加序号避免冲突', () => {
  withAccounts(
    JSON.stringify([
      { id: 'dup', mailbox: 'a@163.com', password: 'pw' },
      { id: 'dup', mailbox: 'b@163.com', password: 'pw' }
    ]),
    () => {
      assert.deepStrictEqual(
        mailbox.mailboxAccounts().map(a => a.id),
        ['dup', 'dup#2']
      );
    }
  );
});

test('configuredAccounts 只保留凭据完整的邮箱', () => {
  withAccounts(
    JSON.stringify([
      { id: 'a', mailbox: 'a@163.com', password: 'pw' },
      { id: 'b', mailbox: 'b@163.com', password: '' }
    ]),
    () => {
      assert.deepStrictEqual(
        mailbox.configuredAccounts().map(a => a.id),
        ['a']
      );
      assert.strictEqual(mailbox.isImapConfigured(), true);
      assert.strictEqual(mailbox.isImapConfigured({ host: '', user: '', password: '' }), false);
    }
  );
});

test('findAccount 支持 id / 邮箱地址 / 登录账号', () => {
  withAccounts(JSON.stringify([{ id: 'ops', mailbox: 'b@163.com', user: 'login-b', password: 'pw' }]), () => {
    assert.strictEqual(mailbox.findAccount('ops').mailbox, 'b@163.com');
    assert.strictEqual(mailbox.findAccount('B@163.com').id, 'ops');
    assert.strictEqual(mailbox.findAccount('login-b').id, 'ops');
    assert.strictEqual(mailbox.findAccount('nope@163.com'), null);
    assert.strictEqual(mailbox.findAccount(''), null);
  });
});

test('mailboxConfig(account) 返回传入账号，mailboxConfig() 返回首个账号', () => {
  withAccounts(JSON.stringify([{ id: 'x', mailbox: 'x@163.com', password: 'pw' }]), () => {
    assert.strictEqual(mailbox.mailboxConfig().id, 'x');
    const custom = { id: 'y', mailbox: 'y@163.com' };
    assert.strictEqual(mailbox.mailboxConfig(custom), custom);
  });
});
