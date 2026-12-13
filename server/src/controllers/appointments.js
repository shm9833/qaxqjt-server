'use strict';

/**
 * src/controllers/appointments.js —— 预约 CRUD
 * 兼容 J1 三大场景：
 *   · 庙会包场：packageType=temple_fair, performanceCount>=3, estimatedBudget>¥30k
 *   · 文旅演出：packageType=cultural_tourism, performanceCount=1
 *   · 校园巡演：packageType=campus_tour, performanceCount>=2 + sourceChannel=school
 * 公开页匿名可提交；admin 端全接口；状态机安全流转
 */
const { nanoid } = require('nanoid');
const prisma = require('../utils/prisma');
const { success, created, noContent, parsePage, pagedSuccess } = require('../utils/response');
const { idByCtx, nowMs } = require('../config');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const retention = require('../services/data-retention');
const realtime = require('../services/realtime');
const approvalEngine = require('../services/approval-engine');
const notify = require('../services/notify');
const bookingLinkage = require('../services/booking-linkage');
const scheduleAvailability = require('../services/schedule-availability');

// 合法状态流转（预约上游）
const STATUS_FLOW = {
  pending: ['confirmed', 'rejected', 'cancelled', 'converted'],
  confirmed: ['converted', 'cancelled', 'pending'],
  rejected: ['pending'],
  cancelled: ['pending'],
  converted: [] // 终态：已转订单
};
// 驳回原因分类（与后台下拉一致）：保证每条驳回原因都能归类，便于影子对比做原因分布
const REJECT_CATEGORIES = ['档期冲突', '人数超限', '预算不符', '资质缺失', '重复提交', '支付异常', '其他'];
function _composeRejectReason(category, note) {
  const text = String(note === undefined || note === null ? '' : note).trim();
  const cat = REJECT_CATEGORIES.indexOf(String(category || '')) >= 0 ? String(category) : '';
  if (cat) {
    return text ? `${cat}：${text}` : cat;
  }
  if (!text) {
    return '其他';
  }
  // 兼容历史文本：已带类别前缀的直接保留，其余统一归入「其他」
  const prefixed = REJECT_CATEGORIES.some(c => text === c || text.indexOf(`${c}：`) === 0);
  return prefixed ? text : `其他：${text}`;
}

const _checkFlow = (from, to) => {
  if (from === to) {
    return;
  }
  const allows = STATUS_FLOW[from] || [];
  if (!allows.includes(to)) {
    // 附一句人话指引：这类报错只在「已取消/已驳回的预约还被点确认」时出现
    const hint = from === 'cancelled' && to === 'confirmed' ? '；已取消的预约需先「↺ 重新待审」，再执行确认' : '';
    throw new BusinessError(
      'UNPROCESSABLE',
      `当前预约状态为「${STATUS_TEXT[from] || from}」，不能直接变更为「${STATUS_TEXT[to] || to}」（可变更：${allows.map(s => STATUS_TEXT[s] || s).join('、') || '无'}）${hint}`
    );
  }
};

const _genAppointmentNo = () => {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return (
    'APT' +
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    nanoid(4).toUpperCase()
  );
};

// 生成订单号 ORD + yyMMddHHmm + 4位随机
const _genOrderNo = () => {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return (
    'ORD' +
    String(d.getFullYear()).slice(2) +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    nanoid(4).toUpperCase()
  );
};

/**
 * 预约状态文案（三端统一口径，小程序 / 后台 / 前台网页共用）
 */
const STATUS_TEXT = {
  pending: '待确认',
  confirmed: '已确认',
  converted: '已转订单',
  cancelled: '已取消',
  rejected: '已驳回'
};

const IDEMPOTENCY_ACTION = 'IDEMPOTENCY_KEY';

// 提交后即时反馈统一口径（前端/小程序/消息中心共用，禁止再出现「24 小时」表述）
const SUBMIT_NOTICE = {
  title: '预约已受理',
  message: '业务进行中，剧团专人将在 30 分钟内与您电话回访，确认演出剧目、日期、地点、场次等细节。',
  callbackMinutes: 30
};

/** 取客户端幂等键：body.requestId / body.idempotencyKey / Header Idempotency-Key */
const _idemKeyOf = (ctx, body) => {
  const raw =
    (body && (body.requestId || body.idempotencyKey)) ||
    (typeof ctx.get === 'function' ? ctx.get('Idempotency-Key') : '') ||
    '';
  // 仅保留安全字符，避免特殊字符影响幂等记录的包含匹配
  return String(raw)
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 64);
};

/**
 * 同 key 串行化：同一个幂等键的并发请求只允许一个真正落库，
 * 其余请求在锁释放后命中幂等记录直接返回，避免并发重复占名额。
 * 生产为 fork 单实例，进程内锁即可覆盖；cluster 下由数据库唯一幂等记录兜底。
 */
const _idemChains = new Map();
const _withIdemLock = (key, fn) => {
  if (!key) {
    return fn();
  }
  const prev = _idemChains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const guard = next.catch(() => {});
  _idemChains.set(key, guard);
  guard.then(() => {
    if (_idemChains.get(key) === guard) {
      _idemChains.delete(key);
    }
  });
  return next;
};

/** 按幂等键查找已落库预约（重试请求直接复用首次结果） */
const _findIdempotent = async key => {
  if (!key) {
    return null;
  }
  const record = await prisma.appointmentAudit.findFirst({
    where: {
      actionType: IDEMPOTENCY_ACTION,
      detailJson: { contains: `"requestId":"${key}"` }
    },
    orderBy: { actionTs: 'desc' }
  });
  if (!record) {
    return null;
  }
  return prisma.appointment.findUnique({
    where: { id: record.appointmentId },
    include: { plays: true, customer: true, order: true }
  });
};

/** 场次摘要（对外只暴露展示所需字段） */
const _scheduleBrief = row =>
  row
    ? {
        id: row.id,
        playId: row.playId,
        playTitle: row.playTitle,
        date: row.scheduleDateStart ? row.scheduleDateStart.toISOString().slice(0, 10) : null,
        time: row.performanceTime,
        venue: [row.venueDistrict, row.venueAddress].filter(Boolean).join(' · '),
        status: row.status,
        capacity: row.ticketCapacity,
        booked: row.ticketBooked || 0,
        remaining: row.ticketCapacity == null ? null : Math.max(row.ticketCapacity - (row.ticketBooked || 0), 0)
      }
    : null;

const list = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const where = {};
  const kw = (ctx.query.keyword || '').trim();
  if (kw) {
    where.OR = [
      { appointmentNo: { contains: kw } },
      { customerName: { contains: kw } },
      { organization: { contains: kw } },
      { phone: { contains: kw } }
    ];
  }
  // 回访视图自带状态语义（待回访/超时/已回访），此时忽略预约状态筛选，避免两个状态维度互相遮蔽
  if (ctx.query.status && !ctx.query.callbackStatus) {
    where.status = ctx.query.status;
  }
  // 归档口径：作废数据默认不进默认视图，显式 ?includeArchived=1 才可见（用于运营追溯）
  if (String(ctx.query.includeArchived || '') !== '1') {
    where.archivedAt = null;
  }
  if (ctx.query.packageType) {
    where.packageType = ctx.query.packageType;
  }
  if (ctx.query.source) {
    where.source = ctx.query.source;
  }
  if (ctx.query.customerId) {
    where.customerId = ctx.query.customerId;
  }
  // 回访筛选：pending=待回访 / overdue=已超时 / done=已回访
  // 仅统计启用回访机制的记录（历史预约 callbackDueAt 为空，不进入回访视图）
  if (ctx.query.callbackStatus) {
    where.callbackStatus = String(ctx.query.callbackStatus);
    where.callbackDueAt = { not: null };
  }
  if (ctx.query.fromDate) {
    where.preferredStartDate = { gte: new Date(ctx.query.fromDate) };
  }
  if (ctx.query.toDate) {
    where.preferredStartDate = { ...(where.preferredStartDate || {}), lte: new Date(ctx.query.toDate) };
  }
  const [rows, total] = await Promise.all([
    prisma.appointment.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: 'desc' },
      include: {
        plays: true,
        customer: { select: { id: true, customerName: true, phone: true, level: true } }
      }
    }),
    prisma.appointment.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

// dashboard 统计
const stats = async ctx => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const [byStatus, total, todayNew, pendingCount] = await Promise.all([
    prisma.appointment.groupBy({ by: ['status'], _count: { id: true } }),
    prisma.appointment.count(),
    prisma.appointment.count({ where: { createdAt: { gte: today } } }),
    prisma.appointment.count({ where: { status: 'pending' } })
  ]);
  return success(ctx, {
    total,
    todayNew,
    pendingCount,
    byStatus: Object.fromEntries(byStatus.map(s => [s.status, s._count.id]))
  });
};

/**
 * 在事务内占用档期票池名额。
 * 乐观并发：先读 ticketBooked，再以「ticketBooked = 期望值」为条件做自增，
 * 更新行数为 0 说明被并发抢占，重试若干次；避免 count-then-update 的超卖。
 */
const _reserveTickets = async (tx, scheduleId, count) => {
  for (let i = 0; i < 3; i += 1) {
    const s = await tx.scheduleV2.findUnique({
      where: { id: scheduleId },
      select: { status: true, ticketCapacity: true, ticketBooked: true }
    });
    if (!s) {
      throw new BusinessError('NOT_FOUND', '场次不存在或已下架');
    }
    if (!['scheduled', 'confirmed'].includes(s.status)) {
      throw new BusinessError('CAPACITY_EXCEEDED', '该场次已停止预约');
    }
    const booked = s.ticketBooked || 0;
    if (s.ticketCapacity != null && booked + count > s.ticketCapacity) {
      throw new BusinessError(
        'CAPACITY_EXCEEDED',
        `该场次剩余名额不足（剩余 ${Math.max(s.ticketCapacity - booked, 0)} 个）`
      );
    }
    const r = await tx.scheduleV2.updateMany({
      where: { id: scheduleId, ticketBooked: booked },
      data: { ticketBooked: { increment: count } }
    });
    if (r.count === 1) {
      return;
    }
  }
  throw new BusinessError('CAPACITY_EXCEEDED', '当前预约人数较多，请稍后重试');
};

/**
 * 创建预约（公开页匿名 / 后台人工）
 * 幂等：客户端可传 requestId（或 Header Idempotency-Key），
 * 同一键重复提交（含并发、超时重试）返回首次预约，不重复建档、不重复占名额。
 */
const create = async ctx => {
  const b = ctx.request.body || {};
  const isPublic = !ctx.state.user;
  const idemKey = _idemKeyOf(ctx, b);
  if (!idemKey) {
    return _createOnce(ctx, b, isPublic, '');
  }
  return _withIdemLock(idemKey, async () => {
    const existing = await _findIdempotent(idemKey);
    if (existing) {
      return success(ctx, existing, { idempotent: true });
    }
    return _createOnce(ctx, b, isPublic, idemKey);
  });
};

const _createOnce = async (ctx, b, isPublic, idemKey) => {
  // 1. 必填
  if (!b.customerName || !b.phone || !b.preferredStartDate || !b.performanceCount) {
    throw new BusinessError('VALIDATION_ERROR', 'customerName/phone/preferredStartDate/performanceCount 必填');
  }

  // 2. packageType 场景枚举校验
  const VALID_PKGS = ['temple_fair', 'cultural_tourism', 'campus_tour', 'custom'];
  if (b.packageType && !VALID_PKGS.includes(b.packageType)) {
    throw new BusinessError('VALIDATION_ERROR', `packageType 仅允许：${VALID_PKGS.join('/')}`);
  }

  // 3. 客户：phone 复用老客户；新客户在下方事务内建档，
  //    避免占名额/落单失败时残留孤儿客户（无效客户数据）
  let customer = await prisma.customersV1.findFirst({ where: { phone: b.phone } });

  // 4.1 公开预约防重复：同手机号 + 同场次已有待确认/已确认预约时直接拒绝
  //     小程序本地去重只覆盖同一台设备，清缓存 / 换设备后仍会重复占名额
  const dupScheduleId = isPublic && b.scheduleId ? String(b.scheduleId) : null;
  if (dupScheduleId) {
    const duplicated = await prisma.appointment.findFirst({
      where: {
        phone: b.phone,
        scheduleId: dupScheduleId,
        status: { in: ['pending', 'confirmed'] }
      },
      select: { appointmentNo: true }
    });
    if (duplicated) {
      throw new BusinessError('DUPLICATE_BOOKING', '您已预约该场次，请勿重复提交');
    }
  }

  // 4. 预约主单 + 票池占用（同一事务：占名额失败则不落单，避免超卖）
  const packageType = b.packageType || _guessPackage(b);
  const scheduleId = b.scheduleId ? String(b.scheduleId) : null;
  const ticketCount = Math.min(Math.max(Number(b.ticketCount) || 1, 1), 999);
  // 30 分钟回访时限：以落库时间为起点，worker 按 callbackDueAt 扫描提醒/升级
  const createdAt = new Date();
  const callbackDueAt = new Date(createdAt.getTime() + SUBMIT_NOTICE.callbackMinutes * 60 * 1000);
  const appointment = await prisma.$transaction(async tx => {
    if (!customer) {
      customer = await tx.customersV1.create({
        data: {
          id: idByCtx('customer', 12, nanoid),
          customerType: b.customerType || (b.organization ? 'organization' : 'personal'),
          customerName: b.customerName,
          organization: b.organization || null,
          contactPerson: b.contactPerson || b.customerName,
          phone: b.phone,
          backupPhone: b.backupPhone || null,
          email: b.email || null,
          region: b.region || null,
          address: b.address || null,
          sourceChannel: b.sourceChannel || (isPublic ? 'website' : 'manual'),
          firstContactDate: new Date(),
          createdBy: ctx.state.user?.sub || 'public_booking',
          status: 'active',
          ts: BigInt(nowMs())
        }
      });
    }
    if (scheduleId) {
      await _reserveTickets(tx, scheduleId, ticketCount);
    }
    const appt = await tx.appointment.create({
      data: {
        id: b.id || idByCtx('appointment', 14, nanoid),
        appointmentNo: _genAppointmentNo(),
        source: isPublic ? 'website' : b.source || 'manual',
        status: 'pending',
        callbackStatus: 'pending',
        callbackDueAt,
        createdAt,
        customerId: customer.id,
        customerName: b.customerName,
        customerType: customer.customerType,
        organization: b.organization || customer.organization || null,
        phone: b.phone,
        contactPerson: b.contactPerson || b.customerName,
        preferredStartDate: new Date(b.preferredStartDate),
        preferredEndDate: b.preferredEndDate ? new Date(b.preferredEndDate) : null,
        performanceCount: Number(b.performanceCount),
        scheduleId,
        ticketCount,
        packageType,
        venueProvince: b.venueProvince || null,
        venueCity: b.venueCity || null,
        venueDistrict: b.venueDistrict || null,
        venueAddress: b.venueAddress || null,
        estimatedBudget: b.estimatedBudget ? Number(b.estimatedBudget) : null,
        totalPerformanceFee: b.totalPerformanceFee ? Number(b.totalPerformanceFee) : null,
        depositAmount: b.depositAmount ? Number(b.depositAmount) : null,
        paymentTerms: b.paymentTerms || null,
        specialRequirements: b.specialRequirements || null,
        remarkInternal: b.remarkInternal || null,
        assignedAccountId: b.assignedAccountId || null,
        smsVerifiedFlag: !!b.smsVerifiedFlag,
        sourceChannel: b.sourceChannel || customer.sourceChannel || null,
        createdBy: ctx.state.user?.sub || 'public_booking',
        ts: BigInt(nowMs())
      }
    });

    // 4.2 建档时间线：状态查询页可直接展示「提交预约」节点
    await tx.appointmentAudit.create({
      data: {
        id: idByCtx('apptAudit', 12, nanoid),
        appointmentId: appt.id,
        actionType: 'APPOINTMENT_CREATE',
        actionTs: new Date(),
        operatorAccountId: ctx.state.user?.sub || null,
        operatorName: isPublic ? 'miniapp' : ctx.state.user?.realName || 'system',
        toStatus: 'pending',
        remark: isPublic ? '小程序提交预约' : '后台创建预约',
        detailJson: JSON.stringify({ scheduleId, ticketCount }),
        ts: BigInt(nowMs())
      }
    });

    // 4.3 幂等键落库，与预约主单同事务：要么都成功，要么都不落库
    if (idemKey) {
      await tx.appointmentAudit.create({
        data: {
          id: idByCtx('apptAudit', 12, nanoid),
          appointmentId: appt.id,
          actionType: IDEMPOTENCY_ACTION,
          actionTs: new Date(),
          operatorAccountId: ctx.state.user?.sub || null,
          operatorName: isPublic ? 'miniapp' : ctx.state.user?.realName || 'system',
          detailJson: JSON.stringify({ requestId: idemKey }),
          ts: BigInt(nowMs())
        }
      });
    }

    // 5. 预约-剧目（plays: [{playId, sortOrder, performanceDate, performanceTime, note}]）
    if (Array.isArray(b.plays) && b.plays.length) {
      await tx.appointmentPlay.createMany({
        data: b.plays.map(p => ({
          appointmentId: appt.id,
          playId: String(p.playId),
          sortOrder: Number(p.sortOrder) || 1,
          performanceDate: p.performanceDate ? new Date(p.performanceDate) : null,
          performanceTime: p.performanceTime || null,
          note: p.note || null,
          ts: BigInt(nowMs())
        }))
      });
    }
    return appt;
  });

  // 6. 审计
  await audit({
    ctx,
    module: 'booking',
    action: 'APPOINTMENT_CREATE' + (isPublic ? '_PUBLIC' : ''),
    targetId: appointment.id,
    detail: { no: appointment.appointmentNo, packageType }
  });

  // 7. 公开预约 → 自动生成关联订单（draft），后台订单页即时可见
  //    预约（Appointment）与订单（Order）是上游/下游关系：
  //    公开提交的预约需同步落一条 Order（status=draft），并通过 convertedOrderId 回链。
  //    后台 /v1/orders 列表读取 Order 表，否则前台提交成功但后台订单页看不到。
  if (isPublic) {
    try {
      const orderId = idByCtx('order', 12, nanoid);
      const orderNo = _genOrderNo();
      const venueFull = [b.venueProvince, b.venueCity, b.venueDistrict, b.venueAddress].filter(Boolean).join('');
      const amount =
        b.totalPerformanceFee != null
          ? Number(b.totalPerformanceFee)
          : b.estimatedBudget != null
            ? Number(b.estimatedBudget)
            : 0;
      const order = await prisma.order.create({
        data: {
          id: orderId,
          orderNo: orderNo,
          orderType: 'performance',
          status: 'draft',
          customerId: customer.id,
          customerName: b.customerName,
          organization: b.organization || customer.organization || null,
          phone: b.phone,
          appointmentId: appointment.id,
          orderDate: new Date(),
          totalAmount: amount,
          finalAmount: amount,
          depositAmount: b.depositAmount != null ? Number(b.depositAmount) : 0,
          performanceStartDate: new Date(b.preferredStartDate),
          performanceEndDate: b.preferredEndDate ? new Date(b.preferredEndDate) : null,
          performanceCount: Number(b.performanceCount),
          venueFullAddress: venueFull || null,
          specialRequirements: b.specialRequirements || null,
          internalRemark: b.remarkInternal || null,
          createdBy: 'public_booking',
          ts: BigInt(nowMs())
        }
      });
      // 回链预约 → convertedOrderId，便于详情页跳转订单
      await prisma.appointment.update({
        where: { id: appointment.id },
        data: {
          convertedOrderId: order.id,
          conversionToOrderDate: new Date(),
          updatedAt: new Date(),
          ts: BigInt(nowMs())
        }
      });
      // 同步预约-剧目 → 订单明细（items），便于后台订单页展示剧目
      if (Array.isArray(b.plays) && b.plays.length) {
        await prisma.orderItem.createMany({
          data: b.plays.map(p => ({
            id: idByCtx('orderItem', 12, nanoid),
            orderId: order.id,
            itemType: 'performance',
            playId: p.playId ? String(p.playId) : null,
            itemName: '演出服务',
            quantity: Number(p.sortOrder) || 1,
            unitPrice: 0,
            subtotal: 0,
            performanceDate: p.performanceDate ? new Date(p.performanceDate) : null,
            remark: p.note || null,
            ts: BigInt(nowMs())
          }))
        });
      }
      await audit({
        ctx,
        module: 'booking',
        action: 'APPOINTMENT_AUTO_CONVERT_ORDER',
        targetId: appointment.id,
        detail: { orderNo: order.orderNo, orderId: order.id }
      });
    } catch (_convErr) {
      // 订单生成失败不影响预约主流程（预约已落库，后台可人工补单）
      console.error('[appointments] auto-convert-order failed:', _convErr && _convErr.message);
    }
  }

  // 7.5 提交即受理提醒（P0-1）：客户站内消息 + 后台调度提醒，失败不影响主流程
  //     回访时限（30 分钟）在 P0-2 中以 callbackDueAt 落库，worker 负责超时升级
  try {
    const customerUserId = (await notify.resolveCustomerUserId(b.phone)) || customer.id;
    await notify.emit({
      code: 'appointment_submitted',
      userType: 'customer',
      userId: customerUserId,
      vars: {
        appointmentNo: appointment.appointmentNo,
        customerName: b.customerName,
        phone: b.phone
      },
      biz: { type: 'appointment', id: appointment.id },
      dedupeKey: `appointment_submitted:${appointment.id}`,
      category: 'appointment'
    });
    await notify.emit({
      code: 'appointment_submitted',
      userType: 'admin',
      userId: 'ops',
      vars: {
        appointmentNo: appointment.appointmentNo,
        customerName: b.customerName,
        phone: b.phone
      },
      biz: { type: 'appointment', id: appointment.id },
      dedupeKey: `appointment_submitted_ops:${appointment.id}`,
      category: 'appointment'
    });
  } catch (_notifyErr) {
    console.error('[appointments] submit notify failed:', _notifyErr && _notifyErr.message);
  }

  // 8. 审批流：预约创建后自动判定（首期仅 appointment_created 场景）
  //    引擎内部任何异常都会降级为人工并写 error 消息，不影响预约主流程；
  //    自动通过时状态推进与实例落库在引擎同一事务内完成（回写器复用本文件状态机）
  try {
    const creatorId = ctx.state.user?.sub || 'public_booking';
    // 新建预约尚未产生任何收退款流水；如有预收定金则按现金额参与保护判定
    const cashAmount = Number(appointment.depositAmount || 0) > 0 ? Number(appointment.depositAmount || 0) : 0;
    const facts = {
      'appointment.id': appointment.id,
      'appointment.no': appointment.appointmentNo,
      'appointment.status': 'pending',
      'appointment.packageType': packageType,
      'appointment.performanceCount': Number(appointment.performanceCount) || 1,
      'appointment.ticketCount': ticketCount,
      'appointment.estimatedBudget': Number(appointment.estimatedBudget || 0),
      'appointment.totalPerformanceFee': Number(appointment.totalPerformanceFee || 0),
      'appointment.depositAmount': Number(appointment.depositAmount || 0),
      'appointment.hasPayment': cashAmount > 0,
      'appointment.cashAmount': cashAmount,
      'appointment.creatorId': creatorId,
      'appointment.customerType': customer.customerType || null,
      'appointment.source': appointment.source,
      // 引擎保护项读取的顶层字段
      cashAmount,
      creatorId
    };
    const approval = await approvalEngine.advance({
      bizType: 'appointment',
      bizId: appointment.id,
      event: 'created',
      facts,
      actor: 'system:approval'
    });
    if (approval.auto && approval.action === 'approve') {
      await notify.emit({
        code: 'appointment_confirmed',
        userType: 'customer',
        userId: (await notify.resolveCustomerUserId(b.phone)) || customer.id,
        vars: {
          appointmentNo: appointment.appointmentNo,
          date: appointment.preferredStartDate
            ? new Date(appointment.preferredStartDate).toISOString().slice(0, 10)
            : '',
          count: ticketCount
        },
        biz: { type: 'appointment', id: appointment.id },
        dedupeKey: `appointment_confirmed:${appointment.id}`,
        category: 'appointment'
      });
    }
  } catch (_approvalErr) {
    console.error('[appointments] approval advance failed:', _approvalErr && _approvalErr.message);
  }

  const result = await prisma.appointment.findUnique({
    where: { id: appointment.id },
    include: { plays: true, customer: true, order: true }
  });
  // 三端同步：预约新增会同时改变票池余量 → 推送 booking + schedule 两个域
  realtime.bumpMany(['booking', 'schedule'], {
    action: 'appointment_create',
    id: appointment.id,
    appointmentNo: appointment.appointmentNo
  });
  // 即时反馈：三端共用同一文案，前端直接展示 notice，不再各自维护
  // 预定成功归档与全模块数据联动（客户档案/任务台账/档期资源库/排期/客户管理/资源调度/财务）：
  // 服务内部全量 try/catch 且写联动日志，任何失败不影响预约主流程
  try {
    await bookingLinkage.archiveOnCreated(appointment, { isPublic });
  } catch (_linkageErr) {
    console.error('[appointments] booking linkage failed:', _linkageErr && _linkageErr.message);
  }
  return created(ctx, Object.assign({}, result, { notice: SUBMIT_NOTICE }));
};
const detail = async ctx => {
  const r = await prisma.appointment.findUnique({
    where: { id: ctx.params.id },
    include: {
      plays: { orderBy: { sortOrder: 'asc' } },
      appointmentAudits: { orderBy: { actionTs: 'desc' } },
      callbacks: { orderBy: { calledAt: 'desc' } },
      customer: true,
      order: true
    }
  });
  if (!r) {
    throw new BusinessError('NOT_FOUND', '预约不存在');
  }
  return success(ctx, r);
};

const update = async ctx => {
  const id = ctx.params.id;
  const b = ctx.request.body;
  const old = await prisma.appointment.findUnique({ where: { id } });
  if (!old) {
    throw new BusinessError('NOT_FOUND', '预约不存在');
  }

  // 状态流转校验
  if (b.status && b.status !== old.status) {
    _checkFlow(old.status, b.status);
  }

  const patch = {};
  [
    'customerName',
    'organization',
    'phone',
    'contactPerson',
    'preferredStartDate',
    'preferredEndDate',
    'performanceCount',
    'packageType',
    'venueProvince',
    'venueCity',
    'venueDistrict',
    'venueAddress',
    'estimatedBudget',
    'totalPerformanceFee',
    'depositAmount',
    'paymentTerms',
    'specialRequirements',
    'remarkInternal',
    'assignedAccountId',
    'smsVerifiedFlag',
    'sourceChannel',
    'convertedOrderId'
  ].forEach(k => {
    if (b[k] !== undefined) {
      patch[k] = b[k];
    }
  });
  if (patch.preferredStartDate) {
    patch.preferredStartDate = new Date(patch.preferredStartDate);
  }
  if (patch.preferredEndDate) {
    patch.preferredEndDate = new Date(patch.preferredEndDate);
  }
  if (patch.performanceCount) {
    patch.performanceCount = Number(patch.performanceCount);
  }
  ['estimatedBudget', 'totalPerformanceFee', 'depositAmount'].forEach(k => {
    if (patch[k] != null) {
      patch[k] = Number(patch[k]);
    }
  });

  // 转订单：自动写转换时间
  if (b.status === 'converted' && old.status !== 'converted') {
    patch.conversionToOrderDate = new Date();
  }
  if (b.status === 'rejected') {
    patch.rejectReason = _composeRejectReason(b.rejectCategory, b.rejectReason || old.rejectReason);
  }
  patch.status = b.status || old.status;
  patch.updatedAt = new Date();
  patch.ts = BigInt(nowMs());

  const row = await prisma.appointment.update({ where: { id }, data: patch });

  // 票池同步：进入/退出作废态时归还或重新占用名额（含 cancelled→pending 重新待审）
  await _syncQuota(prisma, old, patch.status);

  // 子资源：剧目整体替换
  if (Array.isArray(b.plays)) {
    await prisma.appointmentPlay.deleteMany({ where: { appointmentId: id } });
    if (b.plays.length) {
      await prisma.appointmentPlay.createMany({
        data: b.plays.map(p => ({
          appointmentId: id,
          playId: String(p.playId),
          sortOrder: Number(p.sortOrder) || 1,
          performanceDate: p.performanceDate ? new Date(p.performanceDate) : null,
          performanceTime: p.performanceTime || null,
          note: p.note || null,
          ts: BigInt(nowMs())
        }))
      });
    }
  }

  // 状态审计
  if (patch.status !== old.status) {
    await prisma.appointmentAudit.create({
      data: {
        id: idByCtx('apptAudit', 12, nanoid),
        appointmentId: id,
        actionType: 'STATUS_CHANGE',
        actionTs: new Date(),
        operatorAccountId: ctx.state.user?.sub || null,
        operatorName: ctx.state.user?.realName || 'system',
        fromStatus: old.status,
        toStatus: patch.status,
        remark: b.rejectReason || null,
        ts: BigInt(nowMs())
      }
    });
  }
  await audit({
    ctx,
    module: 'booking',
    action: 'APPOINTMENT_UPDATE',
    targetId: id,
    detail: { from: old.status, to: patch.status }
  });
  realtime.bumpMany(['booking', 'schedule'], {
    action: 'appointment_update',
    id,
    status: patch.status
  });
  if (patch.status !== old.status) {
    await _notifyStatusChange(
      { id, customerId: old.customerId, appointmentNo: old.appointmentNo, phone: old.phone },
      patch.status,
      b.rejectReason
    );
  }
  return success(ctx, row);
};

const remove = async ctx => {
  const id = ctx.params.id;
  const old = await prisma.appointment.findUnique({ where: { id } });
  if (!old) {
    throw new BusinessError('NOT_FOUND', '预约不存在');
  }
  if (old.status === 'converted') {
    throw new BusinessError('CONFLICT', '已转订单的预约不允许删除');
  }

  // O-001 修复：处理公开预约联动生成的 draft 订单
  //   · 订单仍为 draft 且无收/退款流水 → 随预约在同一事务内安全删除（含订单明细）
  //   · 订单已推进（confirmed/paid 等）或存在收/退款流水 → 阻止删除，保护财务数据
  const linkedOrder = old.convertedOrderId
    ? await prisma.order.findUnique({
        where: { id: old.convertedOrderId },
        include: { payments: true, refunds: true }
      })
    : await prisma.order.findUnique({
        where: { appointmentId: id },
        include: { payments: true, refunds: true }
      });
  if (linkedOrder) {
    const hasMoneyFlow = linkedOrder.payments.length > 0 || linkedOrder.refunds.length > 0;
    if (linkedOrder.status !== 'draft' || hasMoneyFlow) {
      throw new BusinessError(
        'CONFLICT',
        `该预约已关联订单 ${linkedOrder.orderNo}（状态 ${linkedOrder.status}），请先在订单管理中取消或删除该订单后再删除预约`
      );
    }
  }

  await prisma.$transaction(async tx => {
    await tx.appointmentPlay.deleteMany({ where: { appointmentId: id } });
    await tx.appointmentAudit.deleteMany({ where: { appointmentId: id } });
    // 预约本体将被物理删除，先关闭其审批实例，否则审批中心会留下指向不存在业务对象的死待办
    try {
      await approvalEngine.closeInstancesForBiz({
        tx,
        bizType: 'appointment',
        bizId: id,
        reason: '预约已删除，审批自动关闭'
      });
    } catch (closeErr) {
      console.error('[appointments] delete close approval failed:', closeErr && closeErr.message);
    }
    if (linkedOrder) {
      await tx.orderItem.deleteMany({ where: { orderId: linkedOrder.id } });
      await tx.order.delete({ where: { id: linkedOrder.id } });
    }
    await tx.appointment.delete({ where: { id } });
  });
  await audit({
    ctx,
    module: 'booking',
    action: 'APPOINTMENT_DELETE',
    targetId: id,
    detail: { linkedOrderDeleted: linkedOrder ? linkedOrder.orderNo : null }
  });
  realtime.bumpMany(['booking', 'schedule'], { action: 'appointment_delete', id });
  return noContent(ctx);
};

/** 作废态：处于这些状态的预约不占档期票池名额 */
const VOID_STATUSES = ['cancelled', 'canceled', 'rejected'];

/**
 * 进出作废态时同步档期票池名额（与后台编辑、小程序自助取消保持同一口径）
 * 进入作废：归还名额；从作废重新激活：重新占用名额。
 * 幂等：仅当「旧状态是否作废」与「新状态是否作废」不一致时才动票池，重复调用不会多扣/多还。
 */
const _syncQuota = async (tx, appt, toStatus) => {
  if (!appt.scheduleId) {
    return;
  }
  const wasVoid = VOID_STATUSES.includes(appt.status);
  const willVoid = VOID_STATUSES.includes(toStatus);
  if (wasVoid === willVoid) {
    return;
  }
  const count = appt.ticketCount || 1;
  if (willVoid) {
    await tx.scheduleV2.updateMany({
      where: { id: appt.scheduleId, ticketBooked: { gte: count } },
      data: { ticketBooked: { decrement: count } }
    });
  } else {
    // 重新激活：容量校验后归还占用，避免凭空超出计划人数
    const schedule = await tx.scheduleV2.findUnique({
      where: { id: appt.scheduleId },
      select: { status: true, ticketCapacity: true, ticketBooked: true }
    });
    if (!schedule || schedule.status === 'cancelled') {
      return;
    }
    const capacity = Number(schedule.ticketCapacity || 0);
    const booked = Number(schedule.ticketBooked || 0);
    if (capacity > 0 && booked + count > capacity) {
      throw new BusinessError('UNPROCESSABLE', '档期余量不足，无法恢复该预约');
    }
    await tx.scheduleV2.update({
      where: { id: appt.scheduleId },
      data: { ticketBooked: { increment: count } }
    });
  }
};

/**
 * 预约作废时同步关闭关联草稿订单，避免后台仍停留在「待处理」
 * 已推进或已有资金流水的订单不动（与小程序自助取消口径一致）
 */
const _cancelLinkedDraftOrder = async (tx, appointmentId, reason) => {
  const linkedOrder = await tx.order.findUnique({
    where: { appointmentId },
    select: {
      id: true,
      status: true,
      paidAmount: true,
      payments: { select: { id: true }, take: 1 },
      refunds: { select: { id: true }, take: 1 }
    }
  });
  if (!linkedOrder) {
    return false;
  }
  if (linkedOrder.status !== 'draft') {
    return false;
  }
  if (Number(linkedOrder.paidAmount || 0) !== 0) {
    return false;
  }
  if (linkedOrder.payments.length || linkedOrder.refunds.length) {
    return false;
  }
  await tx.order.update({
    where: { id: linkedOrder.id },
    data: {
      status: 'cancelled',
      cancelledDate: new Date(),
      cancelledBy: 'appointment',
      cancellationReason: reason || '预约已作废，关联草稿订单同步取消',
      updatedAt: new Date(),
      ts: BigInt(nowMs())
    }
  });
  await retention.archiveOrder(tx, linkedOrder.id);
  return true;
};

/** 状态推进（简版接口）POST /v1/appointments/:id/transition { to, reason } */
const transition = async ctx => {
  const id = ctx.params.id;
  const { to, reason, rejectCategory } = ctx.request.body;
  if (!to) {
    throw new BusinessError('VALIDATION_ERROR', 'to 必填');
  }
  const old = await prisma.appointment.findUnique({ where: { id } });
  if (!old) {
    throw new BusinessError('NOT_FOUND', '预约不存在');
  }
  // 幂等：重复提交同一目标状态直接返回当前记录，不重复写审计
  if (old.status === to) {
    return success(ctx, old);
  }
  _checkFlow(old.status, to);

  // 状态、票池、关联草稿订单、审计在同一事务内完成：任一失败整体回滚，
  // 避免出现「提示取消成功但名额没归还 / 草稿订单仍在待处理」的中间态
  const row = await prisma.$transaction(async tx => {
    const fresh = await tx.appointment.findUnique({ where: { id } });
    if (!fresh) {
      throw new BusinessError('NOT_FOUND', '预约不存在');
    }
    if (fresh.status === to) {
      return fresh;
    }
    _checkFlow(fresh.status, to);

    const patch = { status: to, updatedAt: new Date(), ts: BigInt(nowMs()) };
    if (to === 'converted') {
      patch.conversionToOrderDate = new Date();
    }
    if (to === 'rejected') {
      patch.rejectReason = _composeRejectReason(rejectCategory, reason || fresh.rejectReason);
    }
    const updated = await tx.appointment.update({ where: { id }, data: patch });

    await _syncQuota(tx, fresh, to);
    if (to === 'cancelled') {
      await _cancelLinkedDraftOrder(tx, id, reason);
    }
    // 预约被取消/驳回后不再需要审批：同事务收尾其审批实例与待办。
    // 否则审批中心会留下「已取消预约」的待办，点通过即报「cancelled → confirmed」。
    if (to === 'cancelled' || to === 'rejected') {
      try {
        await approvalEngine.closeInstancesForBiz({
          tx,
          bizType: 'appointment',
          bizId: id,
          reason: `预约已${to === 'cancelled' ? '取消' : '驳回'}，审批自动关闭`
        });
      } catch (closeErr) {
        console.error('[appointments] close approval instances failed:', closeErr && closeErr.message);
      }
    }
    // 作废即归档：写入 archivedAt/purgeAfter，默认视图立即隐藏，保留期后由清理任务物理删除
    if (to === 'cancelled' || to === 'rejected') {
      await retention.archiveAppointment(tx, id);
    }
    await tx.appointmentAudit.create({
      data: {
        id: idByCtx('apptAudit', 12, nanoid),
        appointmentId: id,
        actionType: 'STATUS_CHANGE',
        actionTs: new Date(),
        operatorAccountId: ctx.state.user?.sub || null,
        operatorName: ctx.state.user?.realName || 'system',
        fromStatus: fresh.status,
        toStatus: to,
        remark: reason || null,
        ts: BigInt(nowMs())
      }
    });
    return updated;
  });

  await audit({
    ctx,
    module: 'booking',
    action: 'APPOINTMENT_TRANSITION',
    targetId: id,
    detail: { from: old.status, to }
  });
  realtime.bumpMany(['booking', 'schedule'], { action: 'appointment_transition', id, status: to });
  await _notifyStatusChange(old, to, reason);
  // 档期状态变更批量联动（档期资源库状态/客户管理聚合/排期推送/资源调度/财务留痕）
  try {
    await bookingLinkage.syncOnTransition(row, old.status, to);
  } catch (_linkageErr) {
    console.error('[appointments] transition linkage failed:', _linkageErr && _linkageErr.message);
  }
  return success(ctx, row);
};

/** 预约状态变更站内消息（模板缺失时 notify 内部跳过并 warn，不影响主流程） */
const _notifyStatusChange = async (appt, to, reason) => {
  const codeMap = {
    confirmed: 'appointment_confirmed',
    rejected: 'appointment_rejected',
    cancelled: 'appointment_cancelled'
  };
  const code = codeMap[to];
  if (!code || !appt) {
    return;
  }
  try {
    // 小程序消息按微信用户 id 落库；无对应小程序用户时回退 CRM 客户 id
    const userId = (await notify.resolveCustomerUserId(appt.phone)) || appt.customerId;
    if (!userId) {
      return;
    }
    await notify.emit({
      code,
      userType: 'customer',
      userId,
      vars: {
        appointmentNo: appt.appointmentNo || '',
        status: STATUS_TEXT[to] || to,
        reason: reason || ''
      },
      biz: { type: 'appointment', id: appt.id },
      dedupeKey: `${code}:${appt.id}`,
      category: 'appointment'
    });
  } catch (err) {
    console.error('[appointments] notify failed:', err && err.message);
  }
};

const listAudits = async ctx => {
  const rows = await prisma.appointmentAudit.findMany({
    where: { appointmentId: ctx.params.id },
    orderBy: { actionTs: 'desc' }
  });
  return success(ctx, rows);
};

const listPlays = async ctx => {
  const rows = await prisma.appointmentPlay.findMany({
    where: { appointmentId: ctx.params.id },
    orderBy: { sortOrder: 'asc' },
    include: { play: true }
  });
  return success(ctx, rows);
};

const setPlays = async ctx => {
  const id = ctx.params.id;
  const list = Array.isArray(ctx.request.body) ? ctx.request.body : [];
  await prisma.$transaction(async tx => {
    await tx.appointmentPlay.deleteMany({ where: { appointmentId: id } });
    if (list.length) {
      await tx.appointmentPlay.createMany({
        data: list.map((p, i) => ({
          appointmentId: id,
          playId: String(p.playId),
          sortOrder: Number(p.sortOrder) || i + 1,
          performanceDate: p.performanceDate ? new Date(p.performanceDate) : null,
          performanceTime: p.performanceTime || null,
          note: p.note || null,
          ts: BigInt(nowMs())
        }))
      });
    }
  });
  await audit({ ctx, module: 'booking', action: 'APPOINTMENT_SET_PLAYS', targetId: id });
  return success(ctx, { ok: true, count: list.length });
};

function _guessPackage(b) {
  const cnt = Number(b.performanceCount) || 1;
  if (b.sourceChannel === 'school' || /校园|学校|学院/.test(b.organization || '')) {
    return 'campus_tour';
  }
  if (cnt === 1) {
    return 'cultural_tourism';
  }
  if (cnt >= 3) {
    return 'temple_fair';
  }
  return 'custom';
}

/**
 * GET /v1/appointments/public/mine?phone= —— 小程序「我的预约」状态同步
 * 仅返回同步所需字段，不暴露其他客户信息
 */
const publicMine = async ctx => {
  const phone = String(ctx.query.phone || '').trim();
  const rows = await prisma.appointment.findMany({
    where: { phone },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: {
      id: true,
      appointmentNo: true,
      status: true,
      scheduleId: true,
      ticketCount: true,
      preferredStartDate: true,
      preferredEndDate: true,
      createdAt: true,
      updatedAt: true
    }
  });

  // 补齐档期摘要，供小程序「我的预约」直接展示，不必再逐条查详情
  const scheduleIds = [...new Set(rows.map(r => r.scheduleId).filter(Boolean))];
  const schedules = scheduleIds.length
    ? await prisma.scheduleV2.findMany({
        where: { id: { in: scheduleIds } },
        select: {
          id: true,
          playId: true,
          playTitle: true,
          performanceTime: true,
          scheduleDateStart: true,
          venueDistrict: true,
          venueAddress: true,
          status: true,
          ticketCapacity: true,
          ticketBooked: true
        }
      })
    : [];
  const scheduleMap = new Map(schedules.map(s => [s.id, _scheduleBrief(s)]));

  return success(ctx, {
    list: rows.map(row => ({
      ...row,
      statusText: STATUS_TEXT[row.status] || row.status,
      schedule: scheduleMap.get(row.scheduleId) || null
    }))
  });
};

/**
 * GET /v1/appointments/public/:no?phone= —— 预约状态查询（单条）
 * 手机号与预约编号双重校验，返回当前状态 + 档期摘要 + 状态时间线
 */
const publicDetail = async ctx => {
  const no = String(ctx.params.no || '').trim();
  const phone = String(ctx.query.phone || '').trim();
  if (!phone) {
    throw new BusinessError('VALIDATION_ERROR', 'phone 必填');
  }
  const row = await prisma.appointment.findFirst({
    where: { appointmentNo: no },
    include: { plays: true }
  });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '预约不存在');
  }
  if (row.phone !== phone) {
    throw new BusinessError('FORBIDDEN', '手机号与预约信息不匹配');
  }

  const [schedule, timeline] = await Promise.all([
    row.scheduleId
      ? prisma.scheduleV2.findUnique({
          where: { id: row.scheduleId },
          select: {
            id: true,
            playId: true,
            playTitle: true,
            performanceTime: true,
            scheduleDateStart: true,
            venueDistrict: true,
            venueAddress: true,
            status: true,
            ticketCapacity: true,
            ticketBooked: true
          }
        })
      : Promise.resolve(null),
    prisma.appointmentAudit.findMany({
      where: { appointmentId: row.id, actionType: { not: IDEMPOTENCY_ACTION } },
      orderBy: { actionTs: 'desc' },
      take: 20,
      select: { actionType: true, fromStatus: true, toStatus: true, actionTs: true, remark: true }
    })
  ]);

  return success(ctx, {
    appointmentNo: row.appointmentNo,
    status: row.status,
    statusText: STATUS_TEXT[row.status] || row.status,
    ticketCount: row.ticketCount,
    preferredStartDate: row.preferredStartDate,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    phone: row.phone.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2'),
    schedule: _scheduleBrief(schedule),
    plays: row.plays,
    timeline: timeline.map(item => ({
      ...item,
      fromStatusText: item.fromStatus ? STATUS_TEXT[item.fromStatus] || item.fromStatus : null,
      toStatusText: item.toStatus ? STATUS_TEXT[item.toStatus] || item.toStatus : null
    }))
  });
};

/**
 * POST /v1/appointments/public/:no/cancel —— 小程序自助取消（手机号校验）
 * 作废预约并归还票池名额，释放规则与后台 update 保持一致
 */
const publicCancel = async ctx => {
  const no = String(ctx.params.no || '').trim();
  const phone = String((ctx.request.body || {}).phone || '').trim();
  const row = await prisma.appointment.findFirst({
    where: { appointmentNo: no },
    select: { id: true, phone: true, status: true, scheduleId: true, ticketCount: true, customerId: true }
  });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '预约不存在');
  }
  if (row.phone !== phone) {
    throw new BusinessError('FORBIDDEN', '手机号与预约信息不匹配');
  }
  if (!['pending', 'confirmed', 'cancelled'].includes(row.status)) {
    throw new BusinessError('UNPROCESSABLE', `当前状态（${row.status}）不可取消`);
  }
  const count = row.ticketCount || 1;
  await prisma.$transaction(async tx => {
    // 幂等：重复取消只补齐关联草稿订单，不二次扣减票池或重复写时间线
    if (row.status !== 'cancelled') {
      await tx.appointment.update({
        where: { id: row.id },
        data: { status: 'cancelled', updatedAt: new Date(), ts: BigInt(nowMs()) }
      });
      if (row.scheduleId) {
        await tx.scheduleV2.updateMany({
          where: { id: row.scheduleId, ticketBooked: { gte: count } },
          data: { ticketBooked: { decrement: count } }
        });
      }
      await tx.appointmentAudit.create({
        data: {
          id: idByCtx('apptAudit', 12, nanoid),
          appointmentId: row.id,
          actionType: 'STATUS_CHANGE',
          actionTs: new Date(),
          operatorAccountId: null,
          operatorName: 'miniapp',
          fromStatus: row.status,
          toStatus: 'cancelled',
          remark: '小程序用户自助取消',
          ts: BigInt(nowMs())
        }
      });
      await retention.archiveAppointment(tx, row.id);
      // 用户自助取消后审批不再有意义：同事务关闭审批实例，避免待办残留
      try {
        await approvalEngine.closeInstancesForBiz({
          tx,
          bizType: 'appointment',
          bizId: row.id,
          reason: '用户已取消预约，审批自动关闭'
        });
      } catch (closeErr) {
        console.error('[appointments] publicCancel close approval failed:', closeErr && closeErr.message);
      }
    }

    // 公开预约会自动生成 draft 订单；取消预约时同步关单，避免后台仍显示待处理草稿。
    // 已推进或已有资金流水的订单不由用户自助取消自动变更。
    const linkedOrder = await tx.order.findUnique({
      where: { appointmentId: row.id },
      select: {
        id: true,
        status: true,
        paidAmount: true,
        payments: { select: { id: true }, take: 1 },
        refunds: { select: { id: true }, take: 1 }
      }
    });
    if (
      linkedOrder &&
      linkedOrder.status === 'draft' &&
      Number(linkedOrder.paidAmount || 0) === 0 &&
      !linkedOrder.payments.length &&
      !linkedOrder.refunds.length
    ) {
      await tx.order.update({
        where: { id: linkedOrder.id },
        data: {
          status: 'cancelled',
          cancelledDate: new Date(),
          cancelledBy: 'miniapp',
          cancellationReason: '用户取消预约，关联草稿订单同步取消',
          updatedAt: new Date(),
          ts: BigInt(nowMs())
        }
      });
      await retention.archiveOrder(tx, linkedOrder.id);
    }
  });
  realtime.bumpMany(['booking', 'schedule'], {
    action: 'appointment_public_cancel',
    appointmentNo: no
  });
  if (row.status !== 'cancelled') {
    await _notifyStatusChange(
      { id: row.id, customerId: row.customerId, appointmentNo: no, phone: row.phone },
      'cancelled',
      '小程序用户自助取消'
    );
    // 自助取消同样走批量联动（档期释放/客户聚合/排期推送/财务留痕）
    try {
      await bookingLinkage.syncOnTransition(
        Object.assign({}, row, { status: 'cancelled', appointmentNo: no }),
        row.status,
        'cancelled'
      );
    } catch (_linkageErr) {
      console.error('[appointments] publicCancel linkage failed:', _linkageErr && _linkageErr.message);
    }
  }
  return success(ctx, { appointmentNo: no, status: 'cancelled', idempotent: row.status === 'cancelled' });
};

/**
 * 审批引擎业务回写器：自动通过时在引擎事务内把 pending → confirmed。
 * 与 transition 完全同一套状态机（_checkFlow）、票池口径（_syncQuota）与时间线写法，
 * 不复制第二份状态流转逻辑；名额在创建时已占用（pending/confirmed 均占用），不会重复扣减。
 */
const _applyApprovalApprove = async (tx, { bizId, actor }) => {
  const fresh = await tx.appointment.findUnique({ where: { id: bizId } });
  if (!fresh) {
    // 业务对象已被删除：不抛错（抛错会让整个审批事务回滚、待办永远挂在列表里）
    return { bizSkipped: true, bizStatus: 'missing', reason: '预约已删除，无需审批确认' };
  }
  if (fresh.status === 'confirmed') {
    return fresh;
  } // 幂等：已确认直接返回
  if (fresh.status !== 'pending') {
    // 预约已被用户取消 / 已驳回 / 已转订单：不再做状态流转。
    // 历史问题：此处直接 _checkFlow 会抛「非法状态流转：cancelled → confirmed」，
    // 用户看到 500 式报错、实例与待办却永久挂在审批中心（事务整体回滚）。
    // 交回引擎按 bizSkipped 把实例收尾为 cancelled，并在返回文案里说明原因。
    return {
      bizSkipped: true,
      bizStatus: fresh.status,
      reason: `预约当前状态为「${STATUS_TEXT[fresh.status] || fresh.status}」，已不需要审批确认`
    };
  }
  _checkFlow(fresh.status, 'confirmed');
  const updated = await tx.appointment.update({
    where: { id: bizId },
    data: { status: 'confirmed', updatedAt: new Date(), ts: BigInt(nowMs()) }
  });
  await _syncQuota(tx, fresh, 'confirmed');
  await tx.appointmentAudit.create({
    data: {
      id: idByCtx('apptAudit', 12, nanoid),
      appointmentId: bizId,
      actionType: 'STATUS_CHANGE',
      actionTs: new Date(),
      operatorAccountId: null,
      operatorName: 'system:approval',
      fromStatus: fresh.status,
      toStatus: 'confirmed',
      remark: `审批流自动通过（${actor || 'system:approval'}）`,
      ts: BigInt(nowMs())
    }
  });
  return updated;
};

approvalEngine.registerApplier('appointment', _applyApprovalApprove);

// ============================================================
// P0-2 30 分钟回访机制
//   · GET  /v1/appointments/callbacks        待回访 / 超时列表
//   · POST /v1/appointments/:id/callback     提交回访记录（剧目/日期/场次/地点）
//   · POST /v1/appointments/:id/callback/remind  手动催办
// ============================================================

/** 待回访列表：默认 pending，可传 overdue / done / all */
const listCallbacks = async ctx => {
  const { skip, take, page, pageSize } = parsePage(ctx.query);
  const status = String(ctx.query.status || 'pending');
  const cbStatus = status === 'all' ? ['pending', 'overdue'] : [status];
  const where = {
    archivedAt: null,
    status: { in: ['pending', 'confirmed'] },
    callbackStatus: { in: cbStatus },
    callbackDueAt: { not: null }
  };
  if (status === 'done') {
    delete where.status;
  }
  const [rows, total] = await Promise.all([
    prisma.appointment.findMany({
      where,
      skip,
      take,
      orderBy: { callbackDueAt: 'asc' },
      include: {
        plays: true,
        customer: { select: { id: true, customerName: true, phone: true, level: true } }
      }
    }),
    prisma.appointment.count({ where })
  ]);
  return pagedSuccess(ctx, rows, total, page, pageSize);
};

/** 提交回访记录：落库四项细节确认结果，并将预约标记为已回访 */
const submitCallback = async ctx => {
  const id = ctx.params.id;
  const b = ctx.request.body || {};
  const appt = await prisma.appointment.findUnique({ where: { id } });
  if (!appt) {
    throw new BusinessError('NOT_FOUND', '预约不存在');
  }
  const result = String(b.result || '').trim();
  if (!result) {
    throw new BusinessError('VALIDATION_ERROR', 'result 必填（已确认/改期/取消/无法联系）');
  }

  const now = new Date();
  const operatorId = ctx.state.user?.sub || null;
  const operatorName = ctx.state.user?.realName || ctx.state.user?.username || 'system';
  const [record] = await prisma.$transaction([
    prisma.appointmentCallback.create({
      data: {
        id: idByCtx('apptCallback', 14, nanoid),
        appointmentId: id,
        operatorId,
        operatorName,
        calledAt: now,
        result,
        confirmedPlay: b.confirmedPlay || null,
        confirmedDate: b.confirmedDate ? new Date(b.confirmedDate) : null,
        confirmedSession: b.confirmedSession || null,
        confirmedVenue: b.confirmedVenue || null,
        remark: b.remark || null,
        createdAt: now,
        ts: BigInt(nowMs())
      }
    }),
    prisma.appointment.update({
      where: { id },
      data: {
        callbackStatus: 'done',
        callbackAt: now,
        callbackBy: operatorName,
        callbackResult: result,
        updatedAt: now,
        ts: BigInt(nowMs())
      }
    })
  ]);

  await audit({
    ctx,
    module: 'booking',
    action: 'APPOINTMENT_CALLBACK',
    targetId: id,
    detail: {
      result,
      play: b.confirmedPlay || null,
      date: b.confirmedDate || null,
      session: b.confirmedSession || null,
      venue: b.confirmedVenue || null
    }
  });
  realtime.bump('booking', { action: 'appointment_callback', id });
  return created(ctx, record);
};

/** 手动催办：给调度/运营发一条站内提醒（不改变回访状态） */
const remindCallback = async ctx => {
  const id = ctx.params.id;
  const appt = await prisma.appointment.findUnique({ where: { id } });
  if (!appt) {
    throw new BusinessError('NOT_FOUND', '预约不存在');
  }
  if (appt.callbackStatus === 'done') {
    throw new BusinessError('UNPROCESSABLE', '该预约已完成回访，无需催办');
  }
  await notify.emit({
    code: 'appointment_callback_due',
    userType: 'admin',
    userId: 'ops',
    vars: {
      appointmentNo: appt.appointmentNo,
      customerName: appt.customerName,
      phone: appt.phone
    },
    biz: { type: 'appointment', id },
    dedupeKey: `appointment_callback_manual:${id}:${Date.now()}`,
    category: 'appointment'
  });
  return success(ctx, { ok: true, appointmentNo: appt.appointmentNo });
};

/* ---------------- 档期实时校验与智能推荐（公开，无需登录） ---------------- */

/**
 * GET /v1/appointments/public/slot-check
 *   ?start=YYYY-MM-DD[&end=YYYY-MM-DD][&days=N]
 * 客户选择档期的实时冲突检测：命中演出任务 → occupied=true + 固定提示文案。
 * 轻量索引查询（毫秒级），满足 ≤200ms 实时交互要求。
 */
const slotCheck = async ctx => {
  const { start, end, days } = ctx.query;
  success(ctx, await scheduleAvailability.checkOnly({ start, end, days }));
};

/**
 * GET /v1/appointments/public/slot-suggest
 *   ?start=YYYY-MM-DD[&end=YYYY-MM-DD][&days=N]
 * 空闲档期扫描推荐：接近度 + 时长匹配度评分，返回 top5 供「一键选用推荐档期」。
 */
const slotSuggest = async ctx => {
  const { start, end, days } = ctx.query;
  success(ctx, await scheduleAvailability.checkAndSuggest({ start, end, days }));
};

/**
 * GET /v1/appointments/public/lunar-convert
 *   ?text=2027正月初八 | ?y=2027&m=1&d=8[&leap=1]
 * 农历 → 公历转换（跨年档期按公历参与冲突检测）。
 */
const lunarConvert = async ctx => {
  const { text, y, m, d, leap } = ctx.query;
  success(ctx, scheduleAvailability.convertLunar({ text, y, m, d, leap }));
};

module.exports = {
  list,
  stats,
  create,
  detail,
  update,
  remove,
  transition,
  listAudits,
  listPlays,
  setPlays,
  publicMine,
  publicDetail,
  publicCancel,
  listCallbacks,
  submitCallback,
  remindCallback,
  slotCheck,
  slotSuggest,
  lunarConvert
};
