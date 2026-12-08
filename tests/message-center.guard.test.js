'use strict';
/* 后台消息列表全链路校验回归（零依赖，Node 直接运行） */
const assert = require('node:assert/strict');
const path = require('node:path');
const G = require(path.join(__dirname, '..', 'js', 'admin-pages', 'message-guard.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); pass++; }
  catch (e) { console.log('FAIL ' + name + ' :: ' + e.message); fail++; }
}

check('类型识别：演出预约消息', () => {
  const m = { id: 'm1', type: 'appointment_submitted', category: 'appointment', title: '预约已受理', body: '详情', payloadJson: JSON.stringify({ appointmentNo: 'AP001' }) };
  const c = G.classify(m);
  assert.equal(c.kind, G.KINDS.APPOINTMENT);
  assert.equal(c.valid, true);
  assert.equal(G.validateMessage(m).valid, true);
});

check('类型识别：订座消息不与预约串线', () => {
  const m = { id: 'm2', type: 'ticket_order_paid', category: 'ticket', bizType: 'ticket', title: '订座成功', body: '座位', payloadJson: JSON.stringify({ orderNo: 'TK001', appointmentNo: 'AP001' }) };
  const c = G.classify(m);
  assert.equal(c.kind, G.KINDS.SEAT);
  assert.notEqual(c.kind, G.KINDS.APPOINTMENT);
  assert.equal(G.validateMessage(m).valid, true);
});

check('消息完整性：损坏 payload 被识别但不阻断', () => {
  const m = { id: 'm3', type: 'notice', title: '异常格式', body: '', payloadJson: '{bad-json' };
  const v = G.validateMessage(m);
  assert.equal(v.valid, false);
  assert.ok(v.issues.some((x) => x.indexOf('payloadJson') >= 0));
  assert.ok(v.normalized.title);
});

check('消息完整性：空条目 / undefined 不抛错', () => {
  assert.equal(G.classify(undefined).kind, G.KINDS.INVALID);
  assert.equal(G.classify(null).kind, G.KINDS.INVALID);
  assert.equal(G.validateMessage({}).valid, false);
  assert.deepEqual(G.parsePayload(null), {});
});

check('消息类型未定义：兜底为 unknown', () => {
  const c = G.classify({ id: 'm4', type: '', title: '无类型', body: '' });
  assert.equal(c.kind, G.KINDS.UNKNOWN);
  assert.equal(c.valid, false);
  assert.match(c.reason, /未定义/);
});

check('状态单校验：预约状态合法', () => {
  const v = G.validateStatus(G.KINDS.APPOINTMENT, { data: [{ id: 'a1', appointmentNo: 'AP001', status: 'pending', customerName: '张三' }] });
  assert.equal(v.valid, true);
  assert.equal(v.data.status, 'pending');
});

check('状态单校验：预约状态枚举非法被拦截', () => {
  const v = G.validateStatus(G.KINDS.APPOINTMENT, { data: [{ id: 'a1', status: 'weird' }] });
  assert.equal(v.valid, false);
  assert.ok(v.issues.some((x) => x.indexOf('枚举') >= 0));
});

check('状态单校验：订座状态合法', () => {
  const v = G.validateStatus(G.KINDS.SEAT, { id: 'o1', orderNo: 'TK001', status: 'paid' });
  assert.equal(v.valid, true);
  assert.equal(v.data.orderNo, 'TK001');
});

check('状态单校验：空数据 / 失败响应返回结构化问题', () => {
  assert.equal(G.validateStatus(G.KINDS.SEAT, { data: [] }).valid, false);
  const f = G.validateStatus(G.KINDS.APPOINTMENT, { ok: false, error: { message: '接口 500' } });
  assert.equal(f.valid, false);
  assert.match(f.issues[0], /500/);
});

check('自动回复状态：枚举值与后台一致', () => {
  assert.equal(G.normalizeReplyStatus('new').label, '待回复');
  assert.equal(G.normalizeReplyStatus('handled').label, '已回复');
  assert.equal(G.normalizeReplyStatus('ignored').label, '无需回复');
  assert.equal(G.normalizeReplyStatus('auto').label, '自动回复');
  assert.equal(G.normalizeReplyStatus(true).code, 'auto');
});

check('自动回复状态：未知值不再冒充自动答复', () => {
  const u = G.normalizeReplyStatus('auto_replied_v2');
  assert.equal(u.code, 'unknown');
  assert.equal(u.label, '状态未知');
  assert.equal(u.valid, false);
  assert.equal(G.normalizeReplyStatus(null).code, 'unknown');
});

check('状态单包装兼容：数组 / data / items / rows', () => {
  const row = { id: 'x', status: 'pending' };
  for (const p of [[row], { data: [row] }, { items: [row] }, { rows: [row] }]) {
    assert.equal(G.validateStatus(G.KINDS.APPOINTMENT, p).valid, true);
  }
});

check('关联信息与附件提取', () => {
  const m = { id: 'm5', type: 'ticket_order_created', payloadJson: JSON.stringify({ orderNo: 'TK2', customerName: '王五', attachments: [{ name: '合同.pdf', url: '/a.pdf' }] }) };
  assert.equal(G.relationOf(m).orderNo, 'TK2');
  assert.equal(G.attachmentsOf(m)[0].name, '合同.pdf');
  assert.deepEqual(G.attachmentsOf({ id: 'm6', type: 'notice' }), []);
});

console.log('\n结果：' + pass + '/' + (pass + fail) + ' PASS');
process.exit(fail ? 1 : 0);
