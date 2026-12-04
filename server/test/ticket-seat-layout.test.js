'use strict';

/**
 * 单元测试：场馆布局 → 座位池展开
 * 运行：node --test server/test/ticket-seat-layout.test.js
 */
process.env.DATABASE_URL = process.env.DATABASE_URL || 'file:./test-ticket-layout.db';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-0123456789abcdef';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const service = require('../src/services/ticket-service');

function area(code, name, rows, count, typeName) {
  return {
    code,
    name,
    ticketTypeName: typeName,
    rows: Array.from({ length: rows }, (_, i) => ({ label: String(i + 1), count }))
  };
}

test('3 区 8 排 20 座展开为 480 个座位', () => {
  const layout = {
    stage: '舞台',
    areas: [area('A', 'A区', 8, 20, '甲等票'), area('B', 'B区', 8, 20, '乙等票'), area('C', 'C区', 8, 20, '丙等票')]
  };
  const types = [
    { id: 't1', name: '甲等票' },
    { id: 't2', name: '乙等票' },
    { id: 't3', name: '丙等票' }
  ];
  const rows = service.buildSeatRows(layout, types);
  assert.equal(rows.length, 480);
  assert.equal(rows.filter(r => r.areaCode === 'A').length, 160);
  assert.equal(new Set(rows.map(r => r.id)).size, 480);
});

test('区域按名称绑定票种；未绑定回落区域 ticketTypeId', () => {
  const layout = {
    areas: [
      { code: 'A', name: 'A区', ticketTypeName: '甲等票', rows: [{ label: '1', count: 2 }] },
      { code: 'B', name: 'B区', ticketTypeId: 't9', rows: [{ label: '1', count: 2 }] }
    ]
  };
  const rows = service.buildSeatRows(layout, [{ id: 't1', name: '甲等票' }]);
  assert.equal(rows[0].ticketTypeId, 't1');
  assert.equal(rows[2].ticketTypeId, 't9');
});

test('座位标签规则：区域名 + 排 + 号', () => {
  const rows = service.buildSeatRows({ areas: [area('A', 'A区', 1, 3)] }, []);
  assert.deepEqual(
    rows.map(r => r.seatLabel),
    ['A区1排1号', 'A区1排2号', 'A区1排3号']
  );
  assert.deepEqual(
    rows.map(r => r.status),
    ['available', 'available', 'available']
  );
});

test('空布局返回空数组（调用方据此抛 TICKET_LAYOUT_EMPTY）', () => {
  assert.deepEqual(service.buildSeatRows({ areas: [] }, []), []);
  assert.deepEqual(service.buildSeatRows(null, []), []);
});
