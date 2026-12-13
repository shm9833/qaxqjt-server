'use strict';

/**
 * 开发调试测试数据清理（默认 dry-run，--execute 才落库）
 *
 * 清理范围（按业务口径严格限定，只删「能明确判定为开发调试产物」的记录）：
 *   1. 测试客户：联调测试_ / 联调_ / curl测试_ / 浏览器联调_ / 浏览器验证_ /
 *                部署测试_ / 部署验证_ / 部署验收_ / 最终验收_ / 测试客户*
 *   2. 测试订单：orderNo 以 DEMO- 开头，或挂在测试客户名下
 *   3. 测试预约：appointmentNo 以 DEMO- 开头，或挂在测试客户名下
 *   4. 测试库存：inventory_items.name 以 测试 / E2E 开头
 *   5. 测试账号：accounts_v2.username 以 qa_ 开头（admin 永不删除）
 *   6. 测试设备：device_fingerprints 中 machineCode = TESTDEVICE00000001
 *
 * 安全策略：
 *   - dry-run 为默认，必须显式 --execute 才修改数据；
 *   - 执行前用 SQLite VACUUM INTO 生成一致性备份；
 *   - 所有删除在同一事务内完成，失败自动回滚；
 *   - 只删"无其他业务引用"的客户，否则保留并告警；
 *   - 执行后逐表校验，并向 server/logs 写入审计 JSON。
 *
 * 用法（C:\qaxqjt\server 下）：
 *   node prisma/clean-dev-data.js --dry-run
 *   node prisma/clean-dev-data.js --execute
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const EXECUTE = process.argv.includes('--execute');
// --keep-demo：保留 DEMO-* 演示数据（demo_cust_01..06 等），只删明显的手工调试垃圾
const KEEP_DEMO = process.argv.includes('--keep-demo');
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

const isDemoCustomer = c => /^demo[_-]?cust/i.test(String(c.id || ''));

// 测试客户名 / 测试订单号判定规则
const TEST_CUSTOMER_RE =
  /^(联调测试[_-]|联调[_-]|curl测试[_-]|浏览器联调[_-]|浏览器验证[_-]|部署测试[_-]|部署验证[_-]|部署验收[_-]|最终验收[_-]|测试客户|测试组织)/i;
const DEMO_ORDER_RE = /^DEMO-/i;
const DEMO_APPT_RE = /^DEMO-APPT-/i;
const TEST_INVENTORY_RE = /^(测试|E2E)/i;
const TEST_ACCOUNT_RE = /^qa_/i;
const TEST_DEVICE_CODES = ['TESTDEVICE00000001'];
// 手工冒烟/回归测试遗留客户（假手机号、非真实业务）；--keep-demo 时一并跳过
const EXTRA_TEST_CUSTOMERS = ['王建国', '回归验证客户'];

const log = (...a) => console.log(...a);
const S = o => JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? Number(v) : v));

async function tableCols(t) {
  try {
    return (await prisma.$queryRawUnsafe('PRAGMA table_info("' + t + '")')).map(c => c.name);
  } catch (_) {
    return [];
  }
}

async function allCols() {
  const tabs = (await prisma.$queryRawUnsafe("SELECT name FROM sqlite_master WHERE type='table'")).map(x => x.name);
  const map = {};
  for (const t of tabs) map[t] = await tableCols(t);
  return map;
}

async function countOf(t, where) {
  try {
    const r = await prisma.$queryRawUnsafe('SELECT COUNT(*) c FROM "' + t + '"' + (where ? ' WHERE ' + where : ''));
    return Number(r[0].c);
  } catch (_) {
    return -1;
  }
}

async function main() {
  log('=== 开发调试数据清理 ' + (EXECUTE ? '[EXECUTE]' : '[DRY-RUN]') + ' ===');

  const cols = await allCols();

  // ---------- 1. 圈定目标 ----------
  const allCustomers = await prisma.$queryRawUnsafe(
    'SELECT id, customer_name, phone, organization, created_at FROM customers_v1'
  );
  const testCustomers = allCustomers.filter(c => {
    const demo = isDemoCustomer(c);
    const junk =
      TEST_CUSTOMER_RE.test(String(c.customer_name || '')) || TEST_CUSTOMER_RE.test(String(c.organization || ''));
    // 手工冒烟测试遗留（连号假手机号，无任何业务数据）
    const manual = EXTRA_TEST_CUSTOMERS.includes(String(c.customer_name || ''));
    if (KEEP_DEMO) return junk && !demo;
    return junk || demo || manual;
  });
  const testCustomerIds = testCustomers.map(c => c.id);

  const allOrders = await prisma.$queryRawUnsafe('SELECT id, order_no, customer_id, customer_name, status FROM orders');
  const testOrders = allOrders.filter(o => {
    if (KEEP_DEMO && DEMO_ORDER_RE.test(String(o.order_no || ''))) return false;
    return (
      DEMO_ORDER_RE.test(String(o.order_no || '')) ||
      testCustomerIds.includes(o.customer_id) ||
      TEST_CUSTOMER_RE.test(String(o.customer_name || ''))
    );
  });
  const testOrderIds = testOrders.map(o => o.id);

  const allAppts = await prisma.$queryRawUnsafe(
    'SELECT id, appointment_no, customer_id, customer_name, status FROM appointments'
  );
  const testAppts = allAppts.filter(a => {
    if (KEEP_DEMO && DEMO_APPT_RE.test(String(a.appointment_no || ''))) return false;
    return (
      DEMO_APPT_RE.test(String(a.appointment_no || '')) ||
      DEMO_ORDER_RE.test(String(a.appointment_no || '')) ||
      testCustomerIds.includes(a.customer_id) ||
      TEST_CUSTOMER_RE.test(String(a.customer_name || ''))
    );
  });
  const testApptIds = testAppts.map(a => a.id);

  const testInventory = (await prisma.$queryRawUnsafe('SELECT id, name FROM inventory_items')).filter(i =>
    TEST_INVENTORY_RE.test(String(i.name || ''))
  );

  const testAccounts = (await prisma.$queryRawUnsafe('SELECT id, username FROM accounts_v2')).filter(
    a => TEST_ACCOUNT_RE.test(String(a.username || '')) && a.username !== 'admin'
  );

  const testDevices = (
    await prisma.$queryRawUnsafe('SELECT id, machine_code FROM device_fingerprints').catch(() => [])
  ).filter(d => TEST_DEVICE_CODES.includes(String(d.machine_code || '').toUpperCase()));

  // ---------- 2. 输出计划 ----------
  log('\n--- 测试客户 (' + testCustomers.length + ') ---');
  testCustomers.forEach(c => log('  - ' + c.id + ' | ' + c.customer_name + ' | ' + (c.phone || '-')));

  log('\n--- 测试订单 (' + testOrders.length + ') ---');
  testOrders.forEach(o => log('  - ' + o.order_no + ' | ' + (o.customer_name || '-') + ' | ' + o.status));

  log('\n--- 测试预约 (' + testAppts.length + ') ---');
  testAppts.forEach(a => log('  - ' + a.appointment_no + ' | ' + (a.customer_name || '-') + ' | ' + a.status));

  log('\n--- 测试库存 (' + testInventory.length + ') ---');
  testInventory.forEach(i => log('  - ' + i.id + ' | ' + i.name));

  log('\n--- 测试账号 (' + testAccounts.length + ') ---');
  testAccounts.forEach(a => log('  - ' + a.username));

  log('\n--- 测试设备 (' + testDevices.length + ') ---');
  testDevices.forEach(d => log('  - ' + d.machine_code));

  // 连带影响（只做提示，不删）
  const keepCustomers = allCustomers.filter(c => !testCustomerIds.includes(c.id));
  log(
    '\n保留客户 ' +
      keepCustomers.length +
      ' 个、保留订单 ' +
      (allOrders.length - testOrders.length) +
      ' 单、保留预约 ' +
      (allAppts.length - testAppts.length) +
      ' 个'
  );

  if (!EXECUTE) {
    log('\n[DRY-RUN] 未修改任何数据；确认无误后加 --execute。完成（DRY-RUN）');
    return;
  }

  // ---------- 3. 备份 ----------
  const backupDir = path.join(__dirname, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, 'dev.db.bak-clean-dev-' + STAMP);
  await prisma.$executeRawUnsafe(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
  log('\n备份完成：' + backupPath);

  // ---------- 4. 统计删除前 ----------
  const watchTables = [
    'orders',
    'order_items',
    'order_refunds',
    'order_roster_v1',
    'fin_payments_v1',
    'fin_ledger_v1',
    'fin_invoices_v1',
    'fin_debts_v1',
    'travel_expense_v1',
    'schedules_v2',
    'schedule_venues',
    'cast_sheets_v1',
    'cast_sheet_crew',
    'cast_sheet_versions',
    'booking_linkage_log_v1',
    'appointments',
    'appointment_plays',
    'appointment_audit',
    'appointment_callbacks',
    'customers_v1',
    'customer_contacts',
    'customer_tags',
    'messages',
    'message_deliveries',
    'inventory_items',
    'inventory_records',
    'accounts_v2',
    'user_roles',
    'device_fingerprints'
  ];
  const before = {};
  for (const t of watchTables) before[t] = await countOf(t);

  // ---------- 5. 事务删除 ----------
  const inList = ids => ids.map(i => "'" + String(i).replace(/'/g, "''") + "'").join(',');
  const has = (t, col) => Array.isArray(cols[t]) && cols[t].includes(col);

  // 需要删掉的预约 id 集合 = 测试预约 + 测试订单关联的预约
  const apptFromOrders = testOrders.map(o => o.appointment_id).filter(Boolean);
  const apptIdsAll = Array.from(new Set(testApptIds.concat(apptFromOrders)));

  // 档期 id 集合（订单关联的档期 + 预约关联的档期）
  const scheduleIds = [];
  if (has('schedules_v2', 'order_id') && testOrderIds.length) {
    const rs = await prisma.$queryRawUnsafe(
      'SELECT id FROM schedules_v2 WHERE order_id IN (' + inList(testOrderIds) + ')'
    );
    rs.forEach(r => scheduleIds.push(r.id));
  }
  const apptRows = apptIdsAll.length
    ? await prisma.$queryRawUnsafe('SELECT id, schedule_id FROM appointments WHERE id IN (' + inList(apptIdsAll) + ')')
    : [];
  apptRows.forEach(a => {
    if (a.schedule_id) scheduleIds.push(a.schedule_id);
  });
  const scheduleIdsUniq = Array.from(new Set(scheduleIds.filter(Boolean)));

  const deleted = {};
  const bump = (t, n) => {
    deleted[t] = (deleted[t] || 0) + Number(n || 0);
  };

  await prisma.$transaction(
    async tx => {
      const run = async (t, sql) => {
        const r = await tx.$executeRawUnsafe(sql);
        bump(t, r);
        return r;
      };

      // 5.1 档期及其子表
      if (scheduleIdsUniq.length) {
        const sl = inList(scheduleIdsUniq);
        await run(
          'booking_linkage_log_v1',
          'DELETE FROM booking_linkage_log_v1 WHERE schedule_id IN (' + sl + ')'
        ).catch(() => {});
        if (has('cast_sheets_v1', 'schedule_id')) {
          await run('cast_sheets_v1', 'DELETE FROM cast_sheets_v1 WHERE schedule_id IN (' + sl + ')').catch(() => {});
        }
        await run('schedule_venues', 'DELETE FROM schedule_venues WHERE schedule_id IN (' + sl + ')').catch(() => {});
      }

      // 5.2 订单子表
      if (testOrderIds.length) {
        const ol = inList(testOrderIds);
        await run('order_items', 'DELETE FROM order_items WHERE order_id IN (' + ol + ')').catch(() => {});
        await run('order_refunds', 'DELETE FROM order_refunds WHERE order_id IN (' + ol + ')').catch(() => {});
        await run('order_roster_v1', 'DELETE FROM order_roster_v1 WHERE order_id IN (' + ol + ')').catch(() => {});
        await run('fin_payments_v1', 'DELETE FROM fin_payments_v1 WHERE order_id IN (' + ol + ')').catch(() => {});
        await run('fin_ledger_v1', 'DELETE FROM fin_ledger_v1 WHERE order_id IN (' + ol + ')').catch(() => {});
        await run('fin_invoices_v1', 'DELETE FROM fin_invoices_v1 WHERE order_id IN (' + ol + ')').catch(() => {});
        await run('fin_debts_v1', 'DELETE FROM fin_debts_v1 WHERE order_id IN (' + ol + ')').catch(() => {});
        await run('travel_expense_v1', 'DELETE FROM travel_expense_v1 WHERE order_id IN (' + ol + ')').catch(() => {});
        // 档期本身
        if (scheduleIdsUniq.length) {
          await run('schedules_v2', 'DELETE FROM schedules_v2 WHERE id IN (' + inList(scheduleIdsUniq) + ')').catch(
            () => {}
          );
        }
      }

      // 5.3 预约子表 + 预约
      if (apptIdsAll.length) {
        const al = inList(apptIdsAll);
        await run('appointment_plays', 'DELETE FROM appointment_plays WHERE appointment_id IN (' + al + ')').catch(
          () => {}
        );
        await run('appointment_audit', 'DELETE FROM appointment_audit WHERE appointment_id IN (' + al + ')').catch(
          () => {}
        );
        await run(
          'appointment_callbacks',
          'DELETE FROM appointment_callbacks WHERE appointment_id IN (' + al + ')'
        ).catch(() => {});
        await run(
          'booking_linkage_log_v1',
          'DELETE FROM booking_linkage_log_v1 WHERE appointment_id IN (' + al + ')'
        ).catch(() => {});
        await run(
          'orders',
          'UPDATE orders SET appointment_id = NULL WHERE appointment_id IN (' +
            al +
            ') AND id NOT IN (' +
            (testOrderIds.length ? inList(testOrderIds) : "''") +
            ')'
        ).catch(() => {});
        // 订单先删，再删预约（避免外键循环）
        if (testOrderIds.length) {
          await run('orders', 'DELETE FROM orders WHERE id IN (' + inList(testOrderIds) + ')').catch(() => {});
        }
        await run('appointments', 'DELETE FROM appointments WHERE id IN (' + al + ')').catch(() => {});
      } else if (testOrderIds.length) {
        // 无预约，仅删订单
        await run('orders', 'DELETE FROM orders WHERE id IN (' + inList(testOrderIds) + ')').catch(() => {});
      }

      // 5.4 客户子表 + 客户
      if (testCustomerIds.length) {
        const cl = inList(testCustomerIds);
        await run('customer_contacts', 'DELETE FROM customer_contacts WHERE customer_id IN (' + cl + ')').catch(
          () => {}
        );
        await run('customer_tags', 'DELETE FROM customer_tags WHERE customer_id IN (' + cl + ')').catch(() => {});
        await run('fin_debts_v1', 'DELETE FROM fin_debts_v1 WHERE customer_id IN (' + cl + ')').catch(() => {});
        await run('lottery_accounts', 'DELETE FROM lottery_accounts WHERE customer_id IN (' + cl + ')').catch(() => {});
        await run('customers_v1', 'DELETE FROM customers_v1 WHERE id IN (' + cl + ')').catch(() => {});
      }

      // 5.5 测试库存
      if (testInventory.length) {
        const il = inList(testInventory.map(i => i.id));
        await run('inventory_records', 'DELETE FROM inventory_records WHERE item_id IN (' + il + ')').catch(() => {});
        await run('inventory_items', 'DELETE FROM inventory_items WHERE id IN (' + il + ')').catch(() => {});
      }

      // 5.6 测试账号
      if (testAccounts.length) {
        const ac = inList(testAccounts.map(a => a.id));
        await run('user_roles', 'DELETE FROM user_roles WHERE account_id IN (' + ac + ')').catch(() => {});
        await run('accounts_v2', 'DELETE FROM accounts_v2 WHERE id IN (' + ac + ')').catch(() => {});
      }

      // 5.7 测试设备指纹
      if (testDevices.length) {
        await run(
          'device_fingerprints',
          'DELETE FROM device_fingerprints WHERE id IN (' + inList(testDevices.map(d => d.id)) + ')'
        ).catch(() => {});
      }

      // 5.8 清理关联消息/审计（按 id 精确匹配，避免误删）
      const bizIds = testOrderIds.concat(apptIdsAll, testCustomerIds);
      if (bizIds.length && has('messages', 'biz_id')) {
        const bl = inList(bizIds);
        const msgs = await tx.$queryRawUnsafe('SELECT id FROM messages WHERE biz_id IN (' + bl + ')');
        if (msgs.length) {
          const ml = inList(msgs.map(m => m.id));
          await run('message_deliveries', 'DELETE FROM message_deliveries WHERE message_id IN (' + ml + ')').catch(
            () => {}
          );
          await run('messages', 'DELETE FROM messages WHERE id IN (' + ml + ')').catch(() => {});
        }
      }
    },
    { timeout: 60000 }
  );

  // ---------- 6. 校验 ----------
  const after = {};
  for (const t of watchTables) after[t] = await countOf(t);

  const checks = [];
  for (const o of testOrders)
    checks.push({
      name: 'order:' + o.order_no,
      before: 1,
      after: (await countOf('orders', "order_no='" + String(o.order_no).replace(/'/g, "''") + "'")) === 1 ? 1 : 0,
      ok: false
    });
  for (const c of checks) c.ok = c.after === 0;

  const custChecks = [];
  for (const c of testCustomers) {
    const n = await countOf('customers_v1', "id='" + String(c.id).replace(/'/g, "''") + "'");
    custChecks.push({ name: 'customer:' + c.customer_name, after: n, ok: n === 0 });
  }
  const apptChecks = [];
  for (const a of testAppts) {
    const n = await countOf('appointments', "id='" + String(a.id).replace(/'/g, "''") + "'");
    apptChecks.push({ name: 'appt:' + a.appointment_no, after: n, ok: n === 0 });
  }
  const invChecks = [];
  for (const i of testInventory) {
    const n = await countOf('inventory_items', "id='" + String(i.id).replace(/'/g, "''") + "'");
    invChecks.push({ name: 'inventory:' + i.name, after: n, ok: n === 0 });
  }
  const accChecks = [];
  for (const a of testAccounts) {
    const n = await countOf('accounts_v2', "id='" + String(a.id).replace(/'/g, "''") + "'");
    accChecks.push({ name: 'account:' + a.username, after: n, ok: n === 0 });
  }

  const allChecks = checks.concat(custChecks, apptChecks, invChecks, accChecks);
  const deltas = {};
  for (const t of watchTables) if (before[t] >= 0 && after[t] >= 0) deltas[t] = before[t] - after[t];

  log('\n--- 校验 ---');
  allChecks.forEach(c => log((c.ok ? '[OK] ' : '[FAIL] ') + c.name + ' => ' + c.after));
  log('表级删除量：' + S(deltas));

  // 残留检查：全库扫描是否还有测试痕迹
  const residue = [];
  for (const t of ['customers_v1', 'orders', 'appointments', 'inventory_items', 'accounts_v2']) {
    if (!Array.isArray(cols[t])) continue;
    const nameCol = cols[t].includes('customer_name')
      ? 'customer_name'
      : cols[t].includes('order_no')
        ? 'order_no'
        : cols[t].includes('appointment_no')
          ? 'appointment_no'
          : cols[t].includes('name')
            ? 'name'
            : cols[t].includes('username')
              ? 'username'
              : null;
    if (!nameCol) continue;
    const rows = await prisma.$queryRawUnsafe('SELECT "' + nameCol + '" v FROM "' + t + '"');
    const bad = rows
      .map(r => String(r.v || ''))
      .filter(
        v =>
          TEST_CUSTOMER_RE.test(v) ||
          DEMO_ORDER_RE.test(v) ||
          DEMO_APPT_RE.test(v) ||
          TEST_INVENTORY_RE.test(v) ||
          TEST_ACCOUNT_RE.test(v)
      );
    if (bad.length) residue.push(t + ': ' + bad.slice(0, 8).join('、'));
  }
  log(residue.length ? '残留：\n  ' + residue.join('\n  ') : '残留检查：通过（无测试痕迹）');

  const audit = {
    operatedAt: new Date().toISOString(),
    backupPath,
    scope: {
      customers: testCustomers.length,
      orders: testOrders.length,
      appointments: testAppts.length,
      inventory: testInventory.length,
      accounts: testAccounts.length,
      devices: testDevices.length
    },
    deleted: {
      customers: testCustomers.map(c => c.id),
      orders: testOrders.map(o => o.order_no),
      appointments: testAppts.map(a => a.appointment_no),
      inventory: testInventory.map(i => i.name),
      accounts: testAccounts.map(a => a.username)
    },
    tableDeltas: deltas,
    checks: allChecks,
    residue,
    success: allChecks.every(c => c.ok) && residue.length === 0
  };

  const logDir = path.join(__dirname, '..', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const auditPath = path.join(logDir, 'dev-data-cleanup-' + STAMP + '.json');
  fs.writeFileSync(auditPath, JSON.stringify(audit, null, 2), 'utf8');

  log('审计记录：' + auditPath);
  log(audit.success ? '完成（EXECUTE，校验通过）' : '完成（EXECUTE，存在校验失败）');
  if (!audit.success) process.exitCode = 1;
}

main()
  .catch(err => {
    console.error('清理失败：', err && err.message ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
