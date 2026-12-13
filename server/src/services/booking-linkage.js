'use strict';

/**
 * services/booking-linkage.js —— 预定流程与全业务模块数据联动
 *
 * 需求对应：
 *   1. 预定成功后自动归档：客户档案（CustomersV1）、演出任务台账（Order 草稿即台账）、
 *      档期资源库（ScheduleV2 草稿占位，确认后转 scheduled 正式占用）；
 *   2. 档期状态变更批量同步：演出排期（ScheduleV2 + realtime 推送）、客户管理
 *      （客户聚合指标重算）、资源调度（运维通知）、财务核算（金额一致性校验）；
 *   3. 每次同步写 booking_linkage_log_v1（迁移 0022），(预约, 模块, 动作) 唯一 → 幂等可审计。
 *
 * 原则：联动失败绝不影响预约主流程——所有同步 try/catch，失败记 linkage log（status=failed）。
 */

const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { idByCtx, nowMs } = require('../config');
const logger = require('../utils/logger');
const realtime = require('./realtime');
const notify = require('./notify');

const MODULE_CUSTOMER_PROFILE = 'customer_profile';
const MODULE_TASK_LEDGER = 'task_ledger';
const MODULE_SCHEDULE_LIBRARY = 'schedule_library';
const MODULE_SCHEDULING = 'scheduling';
const MODULE_CUSTOMER_MGMT = 'customer_mgmt';
const MODULE_RESOURCE_DISPATCH = 'resource_dispatch';
const MODULE_FINANCE = 'finance';

/** 档期资源库占位档期在备注里的标记（便于识别联动创建的档期） */
const SCHEDULE_MARKER = 'booking-linkage:auto';

function _ts() {
  return BigInt(nowMs());
}

async function _log(appt, targetModule, action, status, detail) {
  const data = {
    appointmentId: appt.id,
    appointmentNo: appt.appointmentNo || null,
    targetModule,
    action,
    status,
    detailJson: detail ? JSON.stringify(detail) : null,
    ts: _ts()
  };
  try {
    await prisma.bookingLinkageLogV1.upsert({
      where: {
        appointmentId_targetModule_action: {
          appointmentId: appt.id,
          targetModule,
          action
        }
      },
      update: { status, detailJson: data.detailJson, ts: _ts() },
      create: Object.assign({ id: idByCtx('bllink', 14, nanoid) }, data)
    });
  } catch (err) {
    logger.error(
      { err: err.message, apptNo: appt.appointmentNo, targetModule, action },
      '[booking-linkage] 联动日志写入失败'
    );
  }
}

function _venueFull(appt) {
  return [appt.venueProvince, appt.venueCity, appt.venueDistrict, appt.venueAddress].filter(Boolean).join('');
}

function _expectedAmount(appt) {
  const fee = Number(appt.totalPerformanceFee);
  const budget = Number(appt.estimatedBudget);
  if (Number.isFinite(fee) && fee > 0) {
    return fee;
  }
  if (Number.isFinite(budget) && budget > 0) {
    return budget;
  }
  return 0;
}

function _fmtDate(d) {
  if (!d) {
    return null;
  }
  const t = new Date(d);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

/** 档期结束日：优先 preferredEndDate，否则 起始日 + performanceCount - 1 */
function _rangeOf(appt) {
  const start = new Date(appt.preferredStartDate);
  let end = appt.preferredEndDate ? new Date(appt.preferredEndDate) : null;
  const count = Number(appt.performanceCount) || 1;
  if (!end || end < start) {
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + count - 1);
  }
  return { start, end };
}

/**
 * 预定成功后的归档与首次联动（预约创建完成、关联订单生成后调用）
 * @param {object} appt 预约记录（含 preferredStartDate 等）
 * @param {{isPublic?:boolean}} [opts]
 */
async function archiveOnCreated(appt, _opts = {}) {
  if (!appt || !appt.id) {
    return;
  }
  const expected = _expectedAmount(appt);

  // 1) 客户档案：确保建档时间完整 + 客户聚合指标归档（关联订单金额/笔数）
  try {
    const order = await prisma.order.findUnique({
      where: { appointmentId: appt.id },
      select: { id: true, orderNo: true, finalAmount: true }
    });
    const customer = await prisma.customersV1.findUnique({ where: { id: appt.customerId } });
    if (customer) {
      const patch = {};
      if (!customer.firstContactDate) {
        patch.firstContactDate = new Date();
      }
      if (order && Number(order.finalAmount) > 0) {
        patch.totalOrdersCount = (customer.totalOrdersCount || 0) + 1;
        patch.totalOrdersAmount = Number(customer.totalOrdersAmount || 0) + Number(order.finalAmount);
      }
      if (Object.keys(patch).length) {
        await prisma.customersV1.update({ where: { id: customer.id }, data: patch });
      }
      await _log(appt, MODULE_CUSTOMER_PROFILE, 'archive', 'done', {
        customerId: customer.id,
        customerName: customer.customerName,
        updatedFields: Object.keys(patch)
      });
      await _log(appt, MODULE_CUSTOMER_MGMT, 'stats_snapshot', 'done', {
        customerId: customer.id,
        totalOrdersCount: patch.totalOrdersCount != null ? patch.totalOrdersCount : customer.totalOrdersCount,
        totalOrdersAmount: patch.totalOrdersAmount != null ? patch.totalOrdersAmount : customer.totalOrdersAmount
      });
    }
  } catch (err) {
    await _log(appt, MODULE_CUSTOMER_PROFILE, 'archive', 'failed', { error: err.message });
    logger.error({ err: err.message, apptNo: appt.appointmentNo }, '[booking-linkage] 客户档案归档失败');
  }

  // 2) 演出任务台账：公开预约自动生成的 draft 订单即台账入口
  try {
    const order = await prisma.order.findUnique({
      where: { appointmentId: appt.id },
      select: { id: true, orderNo: true, status: true, finalAmount: true }
    });
    if (order) {
      await _log(appt, MODULE_TASK_LEDGER, 'archive', 'done', {
        orderId: order.id,
        orderNo: order.orderNo,
        orderStatus: order.status,
        amount: Number(order.finalAmount)
      });
    } else {
      await _log(appt, MODULE_TASK_LEDGER, 'archive', 'skipped', { reason: '无关联订单（后台手工预约，无自动转单）' });
    }
  } catch (err) {
    await _log(appt, MODULE_TASK_LEDGER, 'archive', 'failed', { error: err.message });
  }

  // 3) 档期资源库：无既有档期时创建草稿占位（确认后转正式占用）
  try {
    if (appt.scheduleId) {
      await _log(appt, MODULE_SCHEDULE_LIBRARY, 'link_existing', 'done', {
        scheduleId: appt.scheduleId,
        mode: 'linked_existing'
      });
    } else {
      const order = await prisma.order.findUnique({ where: { appointmentId: appt.id }, select: { id: true } });
      const dup = await prisma.scheduleV2.findFirst({
        where: {
          remark: { contains: SCHEDULE_MARKER },
          scheduleDateStart: new Date(appt.preferredStartDate),
          orderId: order ? order.id : undefined
        },
        select: { id: true }
      });
      if (dup) {
        await _log(appt, MODULE_SCHEDULE_LIBRARY, 'create_schedule_archive', 'done', {
          scheduleId: dup.id,
          mode: 'already_exists'
        });
      } else if (order) {
        const range = _rangeOf(appt);
        const schedule = await prisma.scheduleV2.create({
          data: {
            id: idByCtx('schedule', 12, nanoid),
            scheduleNo: `SCH-${appt.appointmentNo}`,
            orderId: order.id,
            status: 'draft',
            scheduleDateStart: range.start,
            scheduleDateEnd: range.end,
            performanceTime: null,
            venueProvince: appt.venueProvince || null,
            venueCity: appt.venueCity || null,
            venueDistrict: appt.venueDistrict || null,
            venueAddress: appt.venueAddress || null,
            remark: `${SCHEDULE_MARKER} 预约 ${appt.appointmentNo} 自动归档（草稿占位，确认后转正式档期）`,
            createdBy: 'booking-linkage',
            ts: _ts()
          }
        });
        await _log(appt, MODULE_SCHEDULE_LIBRARY, 'create_schedule_archive', 'done', {
          scheduleId: schedule.id,
          scheduleNo: schedule.scheduleNo,
          mode: 'created_draft',
          startDate: _fmtDate(range.start),
          endDate: _fmtDate(range.end)
        });
      } else {
        await _log(appt, MODULE_SCHEDULE_LIBRARY, 'create_schedule_archive', 'skipped', {
          reason: '无关联订单，档期占位需确认后人工建'
        });
      }
    }
  } catch (err) {
    await _log(appt, MODULE_SCHEDULE_LIBRARY, 'create_schedule_archive', 'failed', { error: err.message });
    logger.error({ err: err.message, apptNo: appt.appointmentNo }, '[booking-linkage] 档期资源库归档失败');
  }

  // 4) 演出排期模块：实时推送（管理端排期视图即时可见）
  try {
    realtime.bumpMany(['schedule'], {
      action: 'booking_linkage_archive',
      id: appt.id,
      appointmentNo: appt.appointmentNo
    });
    await _log(appt, MODULE_SCHEDULING, 'realtime_push', 'done', { domains: ['schedule'] });
  } catch (err) {
    await _log(appt, MODULE_SCHEDULING, 'realtime_push', 'failed', { error: err.message });
  }

  // 5) 资源调度：给调度岗一条站内提醒（场地/人员预排）
  try {
    await notify.emit({
      code: 'appointment_submitted',
      userType: 'admin',
      userId: 'ops',
      vars: {
        appointmentNo: appt.appointmentNo,
        customerName: appt.customerName,
        phone: appt.phone
      },
      biz: { type: 'appointment', id: appt.id },
      dedupeKey: `booking_dispatch:${appt.id}`,
      category: 'appointment'
    });
    await _log(appt, MODULE_RESOURCE_DISPATCH, 'dispatch_notice', 'done', { notifiedTo: 'ops' });
  } catch (err) {
    await _log(appt, MODULE_RESOURCE_DISPATCH, 'dispatch_notice', 'failed', { error: err.message });
  }

  // 6) 财务核算：金额一致性校验（预约口径 ↔ 订单口径），不一致时以预约为准修正草稿订单
  try {
    const order = await prisma.order.findUnique({
      where: { appointmentId: appt.id },
      select: { id: true, orderNo: true, totalAmount: true, finalAmount: true, status: true }
    });
    if (order) {
      const orderAmount = Number(order.finalAmount);
      const fixed =
        expected > 0 &&
        orderAmount !== expected &&
        order.status === 'draft' &&
        Number(order.totalAmount) === orderAmount;
      if (fixed) {
        await prisma.order.update({
          where: { id: order.id },
          data: { totalAmount: expected, finalAmount: expected, ts: _ts() }
        });
      }
      await _log(appt, MODULE_FINANCE, 'amount_reconcile', 'done', {
        orderId: order.id,
        orderNo: order.orderNo,
        appointmentExpected: expected,
        orderAmount,
        fixed
      });
    } else {
      await _log(appt, MODULE_FINANCE, 'amount_reconcile', 'skipped', { reason: '无关联订单' });
    }
  } catch (err) {
    await _log(appt, MODULE_FINANCE, 'amount_reconcile', 'failed', { error: err.message });
  }
}

/**
 * 档期（预约状态）变更后的批量联动
 * @param {object} appt 更新后的预约记录
 * @param {string} from 原状态
 * @param {string} to 新状态
 */
async function syncOnTransition(appt, from, to) {
  if (!appt || !appt.id || from === to) {
    return;
  }

  // 1) 档期资源库：联动创建的草稿档期随预约状态推进
  try {
    const log = await prisma.bookingLinkageLogV1.findUnique({
      where: {
        appointmentId_targetModule_action: {
          appointmentId: appt.id,
          targetModule: MODULE_SCHEDULE_LIBRARY,
          action: 'create_schedule_archive'
        }
      }
    });
    let scheduleId = null;
    if (log && log.detailJson) {
      try {
        scheduleId = JSON.parse(log.detailJson).scheduleId || null;
      } catch (_e) {
        /* 容忍坏 JSON */
      }
    }
    if (appt.scheduleId) {
      scheduleId = appt.scheduleId;
    }
    if (scheduleId) {
      const targetStatus =
        to === 'confirmed' || to === 'converted'
          ? 'scheduled'
          : to === 'cancelled' || to === 'rejected'
            ? 'cancelled'
            : null;
      if (targetStatus) {
        const sched = await prisma.scheduleV2.findUnique({
          where: { id: scheduleId },
          select: { id: true, status: true, scheduleNo: true, remark: true }
        });
        // 只联动「联动创建的草稿档期」与仍是草稿状态的档期，避免覆盖人工建立的正式档期
        if (sched && (sched.status === 'draft' || (sched.remark || '').includes(SCHEDULE_MARKER))) {
          await prisma.scheduleV2.update({
            where: { id: scheduleId },
            data: { status: targetStatus, updatedAt: new Date(), ts: _ts() }
          });
          await _log(appt, MODULE_SCHEDULE_LIBRARY, 'status_sync', 'done', {
            scheduleId,
            scheduleNo: sched.scheduleNo,
            from: sched.status,
            to: targetStatus,
            fromApptStatus: from,
            toApptStatus: to
          });
        } else if (sched) {
          await _log(appt, MODULE_SCHEDULE_LIBRARY, 'status_sync', 'skipped', {
            scheduleId,
            scheduleNo: sched.scheduleNo,
            reason: `档期状态 ${sched.status} 非联动草稿，不自动覆盖`
          });
        }
      }
    }
  } catch (err) {
    await _log(appt, MODULE_SCHEDULE_LIBRARY, 'status_sync', 'failed', { error: err.message });
  }

  // 2) 客户管理：客户聚合指标重算（订单笔数 / 金额合计）
  try {
    const agg = await prisma.order.aggregate({
      where: { customerId: appt.customerId, status: { not: 'cancelled' } },
      _count: { id: true },
      _sum: { finalAmount: true }
    });
    await prisma.customersV1.update({
      where: { id: appt.customerId },
      data: {
        totalOrdersCount: agg._count.id || 0,
        totalOrdersAmount: Number(agg._sum.finalAmount || 0),
        updatedAt: new Date(),
        ts: _ts()
      }
    });
    await _log(appt, MODULE_CUSTOMER_MGMT, 'stats_recount', 'done', {
      customerId: appt.customerId,
      totalOrdersCount: agg._count.id || 0,
      totalOrdersAmount: Number(agg._sum.finalAmount || 0)
    });
  } catch (err) {
    await _log(appt, MODULE_CUSTOMER_MGMT, 'stats_recount', 'failed', { error: err.message });
  }

  // 3) 演出排期：实时推送状态变更
  try {
    realtime.bumpMany(['booking', 'schedule'], {
      action: 'appointment_linkage_transition',
      id: appt.id,
      appointmentNo: appt.appointmentNo,
      from,
      to
    });
    await _log(appt, MODULE_SCHEDULING, 'realtime_push', 'done', { from, to, domains: ['booking', 'schedule'] });
  } catch (err) {
    await _log(appt, MODULE_SCHEDULING, 'realtime_push', 'failed', { error: err.message });
  }

  // 4) 资源调度：确认 → 通知调度岗正式排期；取消/驳回 → 通知释放资源
  try {
    if (to === 'confirmed' || to === 'converted') {
      await notify.emit({
        code: 'appointment_confirmed',
        userType: 'admin',
        userId: 'ops',
        vars: {
          appointmentNo: appt.appointmentNo,
          customerName: appt.customerName,
          phone: appt.phone
        },
        biz: { type: 'appointment', id: appt.id },
        dedupeKey: `booking_dispatch_confirmed:${appt.id}`,
        category: 'appointment'
      });
    }
    await _log(appt, MODULE_RESOURCE_DISPATCH, 'status_notice', 'done', { from, to, notifiedTo: 'ops' });
  } catch (err) {
    await _log(appt, MODULE_RESOURCE_DISPATCH, 'status_notice', 'failed', { error: err.message });
  }

  // 5) 财务核算：状态快照（确认/转单 → 进入财务口径；取消 → 草稿关单已由控制器完成，这里留痕）
  try {
    const order = await prisma.order.findUnique({
      where: { appointmentId: appt.id },
      select: { id: true, orderNo: true, status: true, finalAmount: true }
    });
    await _log(appt, MODULE_FINANCE, 'status_sync', 'done', {
      from,
      to,
      order: order
        ? { id: order.id, orderNo: order.orderNo, status: order.status, amount: Number(order.finalAmount) }
        : null
    });
  } catch (err) {
    await _log(appt, MODULE_FINANCE, 'status_sync', 'failed', { error: err.message });
  }
}

module.exports = {
  MODULE_CUSTOMER_PROFILE,
  MODULE_TASK_LEDGER,
  MODULE_SCHEDULE_LIBRARY,
  MODULE_SCHEDULING,
  MODULE_CUSTOMER_MGMT,
  MODULE_RESOURCE_DISPATCH,
  MODULE_FINANCE,
  SCHEDULE_MARKER,
  archiveOnCreated,
  syncOnTransition,
  _rangeOf
};
