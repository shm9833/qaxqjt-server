'use strict';

/**
 * 单元测试：小程序用户双端同步核心规则
 * 运行：node --test server/test/wx-user-sync.test.js
 *
 * 覆盖：字段级增量、时间戳冲突裁决、MD5 防篡改、AES 加密、退避重试、重启恢复判据。
 * 说明：只测纯规则，不连接数据库；集成行为由 scripts/verify-wx-user-sync.js 校验。
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'file:./test-wx-user-sync.db';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-0123456789abcdef';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../src/services/wx-user-sync');
const secretBox = require('../src/utils/secret-box');

test('normalizeTags：去重、去空、上限 10 个', () => {
  const tags = sync.normalizeTags('VIP, 回头客, VIP, , 高意向');
  assert.deepEqual(tags, ['VIP', '回头客', '高意向']);
  const many = sync.normalizeTags(new Array(15).fill(0).map((_, i) => 'tag' + i));
  assert.equal(many.length, 10);
});

test('normalizeFields：非法手机号/身份证号被拒绝', () => {
  assert.throws(() => sync.normalizeFields({ phone: '12345' }), /手机号格式不正确/);
  assert.throws(() => sync.normalizeFields({ idCard: '11010119900101123Y' }), /身份证号格式不正确/);
  const ok = sync.normalizeFields({ phone: '13800138000', idCard: '110101199001011234' });
  assert.equal(ok.phone, '13800138000');
  assert.equal(ok.idCard, '110101199001011234');
});

test('diffFields：仅返回变更字段；标签比较与顺序无关', () => {
  const row = {
    nickname: '张三',
    phone: '13800138000',
    idCard: null,
    tagsJson: '["VIP","回头客"]',
    groupName: '企业客户',
    remark: null,
    status: 'active'
  };
  const result = sync.diffFields(row, {
    nickname: '张三',
    phone: '13900139000',
    tags: ['回头客', 'VIP'],
    groupName: '企业客户',
    status: 'active'
  });
  assert.deepEqual(result.fields, ['phone']);
  assert.equal(result.patch.phone, '13900139000');
  assert.deepEqual(result.before.phone, '13800138000');
});

test('computeChecksum：载荷被篡改时校验值变化（MD5 防篡改）', () => {
  const patch = { nickname: '李四', phone: 'enc:v1:aaa:bbb:ccc' };
  const base = sync.computeChecksum(patch, 'u1', 1700000000000);
  assert.equal(base, sync.computeChecksum({ phone: patch.phone, nickname: '李四' }, 'u1', 1700000000000));
  const tampered = sync.computeChecksum({ nickname: '李四改', phone: patch.phone }, 'u1', 1700000000000);
  assert.notEqual(base, tampered);
  assert.match(base, /^[a-f0-9]{32}$/);
});

test('resolveWinner：最后修改时间戳优先，相等时服务端胜出', () => {
  assert.equal(sync.resolveWinner(2000, 1000), 'remote');
  assert.equal(sync.resolveWinner(1000, 2000), 'local');
  assert.equal(sync.resolveWinner(1000, 1000), 'local');
  assert.equal(sync.resolveWinner(0, 0), 'local');
});

test('nextBackoffMs：1s / 2s / 4s 退避且封顶', () => {
  assert.equal(sync.nextBackoffMs(1), 1000);
  assert.equal(sync.nextBackoffMs(2), 2000);
  assert.equal(sync.nextBackoffMs(3), 4000);
  assert.equal(sync.nextBackoffMs(9), 4000);
});

test('isDue：待同步到期才拾取；processing 不重复消费（服务重启恢复判据）', () => {
  const now = 1700000000000;
  assert.equal(sync.isDue({ status: 'pending', nextRetryAt: null }, now), true);
  assert.equal(sync.isDue({ status: 'pending', nextRetryAt: new Date(now + 1000) }, now), false);
  assert.equal(sync.isDue({ status: 'pending', nextRetryAt: new Date(now - 1000) }, now), true);
  assert.equal(sync.isDue({ status: 'processing', nextRetryAt: null }, now), false);
  assert.equal(sync.isDue({ status: 'success', nextRetryAt: null }, now), false);
});

test('AES-256-GCM：敏感字段密文不含明文且可解密还原', () => {
  const plain = '13800138000';
  const cipher = secretBox.encrypt(plain);
  assert.ok(cipher.startsWith('enc:v1:'));
  assert.ok(!cipher.includes(plain));
  assert.equal(secretBox.decrypt(cipher), plain);
  const idCard = '110101199001011234';
  const idCipher = secretBox.encrypt(idCard);
  assert.ok(!idCipher.includes(idCard));
  assert.equal(secretBox.decrypt(idCipher), idCard);
});

test('maskIdCard：仅展示前 3 后 4', () => {
  assert.equal(sync.maskIdCard('110101199001011234'), '110••••••••1234');
  assert.equal(sync.maskIdCard(''), '');
});

test('MAX_ATTEMPTS：自动重试不少于 3 次', () => {
  assert.ok(sync.MAX_ATTEMPTS >= 3);
});
