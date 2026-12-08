'use strict';

/**
 * 第三方平台状态映射单元测试
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'file:./test-inbound-status.db';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test_jwt_access_secret_min_64_chars_xxxxxxxxxxxx';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_jwt_refresh_secret_min_64_chars_xxxxxxxxxxx';
process.env.JWT_ISSUER = process.env.JWT_ISSUER || 'qaxqjt-cloud';
process.env.JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'qaxqjt-admin-front';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const { test } = require('node:test');
const assert = require('node:assert');
const { mapOrderStatus, mapAppointmentStatus } = require('../src/services/inbound-message/handlers');

test('订单状态：对方大写码映射', () => {
  assert.equal(mapOrderStatus('PAID'), 'paid');
  assert.equal(mapOrderStatus('PARTIAL_PAID'), 'partial_paid');
  assert.equal(mapOrderStatus('CANCELLED'), 'cancelled');
  assert.equal(mapOrderStatus('CANCELED'), 'cancelled');
  assert.equal(mapOrderStatus('REFUNDED'), 'refunded');
});

test('订单状态：内部值直通与非法值拒绝', () => {
  assert.equal(mapOrderStatus('paid'), 'paid');
  assert.equal(mapOrderStatus('confirmed'), 'confirmed');
  assert.equal(mapOrderStatus('WHATEVER'), null);
  assert.equal(mapOrderStatus(''), null);
});

test('预约状态：对方大写码映射', () => {
  assert.equal(mapAppointmentStatus('PENDING'), 'pending');
  assert.equal(mapAppointmentStatus('CONFIRMED'), 'confirmed');
  assert.equal(mapAppointmentStatus('CONVERTED'), 'converted');
  assert.equal(mapAppointmentStatus('CANCELED'), 'cancelled');
  assert.equal(mapAppointmentStatus('REJECTED'), 'rejected');
});

test('预约状态：内部值直通与非法值拒绝', () => {
  assert.equal(mapAppointmentStatus('cancelled'), 'cancelled');
  assert.equal(mapAppointmentStatus('PAID'), null);
  assert.equal(mapAppointmentStatus(undefined), null);
});
