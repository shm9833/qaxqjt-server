'use strict';

/**
 * src/services/callback-worker.js —— 30 分钟回访时限扫描（P0-2）
 *
 * 规则：
 *   · 预约创建时写入 callbackDueAt = createdAt + 30 分钟、callbackStatus=pending；
 *   · 距到期 5 分钟内：给调度/运营发「待回访提醒」（同预约只提醒一次，按 dedupeKey 去重）；
 *   · 已超过 callbackDueAt：状态置 overdue，并升级提醒（ops + super_admin 各一条）；
 *   · 已完成回访（done）或已归档的预约不参与扫描。
 *
 * 说明：任何异常只记录日志，不抛出，避免影响 HTTP 主流程。
 */
const prisma = require('../utils/prisma');
const { nowMs } = require('../config');
const logger = require('../utils/logger');
const notify = require('./notify');

const INTERVAL_MS = 60 * 1000;
const DUE_SOON_MS = 5 * 60 * 1000;
const SCAN_LIMIT = 50;

let timer = null;

function _ts() {
    return BigInt(nowMs());
}

function _vars(appt) {
    return {
        appointmentNo: appt.appointmentNo,
        customerName: appt.customerName,
        phone: appt.phone
    };
}

async function _emit(code, userId, appt, dedupeKey) {
    try {
        await notify.emit({
            code,
            userType: 'admin',
            userId,
            vars: _vars(appt),
            biz: { type: 'appointment', id: appt.id },
            dedupeKey,
            category: 'appointment'
        });
    } catch (err) {
        logger.warn({ err: err.message, id: appt.id }, '[callback] 回访提醒发送失败（已忽略）');
    }
}

/**
 * 执行一轮扫描（供定时任务与单测调用）
 * @returns {Promise<{dueSoon:number, overdue:number}>}
 */
async function runOnce({ now = new Date() } = {}) {
    const soon = new Date(now.getTime() + DUE_SOON_MS);

    // 1) 即将到期：仍在 pending，且到期时间落在 (now, now+5min]
    const upcoming = await prisma.appointment.findMany({
        where: {
            callbackStatus: 'pending',
            status: { in: ['pending', 'confirmed'] },
            archivedAt: null,
            callbackDueAt: { not: null, gt: now, lte: soon }
        },
        select: { id: true, appointmentNo: true, customerName: true, phone: true, callbackDueAt: true },
        orderBy: { callbackDueAt: 'asc' },
        take: SCAN_LIMIT
    });
    for (const appt of upcoming) {
        await _emit('appointment_callback_due', 'ops', appt, `appointment_callback_due:${appt.id}`);
    }

    // 2) 已超时：pending 且 callbackDueAt <= now → 置 overdue 并升级提醒
    const overdue = await prisma.appointment.findMany({
        where: {
            callbackStatus: 'pending',
            status: { in: ['pending', 'confirmed'] },
            archivedAt: null,
            callbackDueAt: { not: null, lte: now }
        },
        select: { id: true, appointmentNo: true, customerName: true, phone: true, callbackDueAt: true },
        orderBy: { callbackDueAt: 'asc' },
        take: SCAN_LIMIT
    });
    let marked = 0;
    for (const appt of overdue) {
        const r = await prisma.appointment.updateMany({
            where: { id: appt.id, callbackStatus: 'pending' },
            data: { callbackStatus: 'overdue', updatedAt: now, ts: _ts() }
        });
        if (r.count !== 1) continue; // 已被他人回访，跳过
        marked += 1;
        await _emit('appointment_callback_overdue', 'ops', appt, `appointment_callback_overdue:${appt.id}`);
        await _emit('appointment_callback_overdue', 'super_admin', appt, `appointment_callback_overdue:${appt.id}:sa`);
    }

    return { dueSoon: upcoming.length, overdue: marked };
}

function startCallbackWorker(intervalMs = INTERVAL_MS) {
    if (timer) return timer;
    timer = setInterval(() => {
        runOnce().catch(err => logger.warn({ err: err.message }, '[callback] 回访扫描任务异常'));
    }, Math.max(30000, Number(intervalMs) || INTERVAL_MS));
    if (timer.unref) timer.unref();
    return timer;
}

function stopCallbackWorker() {
    if (timer) clearInterval(timer);
    timer = null;
}

module.exports = {
    runOnce,
    startCallbackWorker,
    stopCallbackWorker
};
