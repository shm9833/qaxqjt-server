'use strict';

/**
 * src/controllers/public.js —— 前台公开只读接口（无鉴权）
 * 用于门户页面展示真实业务数据：剧目、剧目分类、演职员花名册、演出排期、汇总计数。
 * 安全原则：仅返回公开展示字段，绝不泄露手机号/身份证/银行卡/工资等敏感信息。
 */
const prisma = require('../utils/prisma');
const { success } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');

// ========== 公开剧目（仅 active）==========
const plays = async ctx => {
  // 剧目封面需后台更新后即时生效：禁用强缓存，避免浏览器/边缘节点沿用旧列表
  ctx.set('Cache-Control', 'no-cache, must-revalidate');
  const where = { status: 'active' };
  const genre = (ctx.query.genre || '').trim();
  if (genre) {
    where.genre = genre;
  }
  const kw = (ctx.query.keyword || '').trim();
  if (kw) {
    where.OR = [{ title: { contains: kw } }, { subtitle: { contains: kw } }, { author: { contains: kw } }];
  }
  const take = Math.min(Number(ctx.query.pageSize) || 200, 200);
  const rows = await prisma.play.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take,
    select: {
      id: true,
      playCode: true,
      title: true,
      subtitle: true,
      genre: true,
      durationMinutes: true,
      author: true,
      posterUrl: true,
      images: true, // 轮播图/剧照 JSON（生产库已有数据），前端解析为绝对 URL 数组
      synopsis: true,
      castSummary: true,
      difficultyLevel: true,
      updatedAt: true // 供前端拼接封面缓存版本参数
    }
  });
  return success(ctx, rows, { total: rows.length });
};

// ========== 公开剧目分类 ==========
const playCategories = async ctx => {
  const rows = await prisma.playCategory.findMany({
    where: { status: 'active' },
    orderBy: { sortOrder: 'asc' },
    take: 100,
    select: { id: true, name: true, sortOrder: true, note: true }
  });
  return success(ctx, rows, { total: rows.length });
};

// ========== 公开演职员花名册（仅在岗+审核通过；脱敏）==========
const performers = async ctx => {
  const where = { status: 'active', reviewStatus: 'approved' };
  const primaryRole = (ctx.query.primaryRole || '').trim();
  if (primaryRole) {
    where.primaryRole = primaryRole;
  }
  const rankGrade = (ctx.query.rankGrade || '').trim();
  if (rankGrade) {
    where.rankGrade = rankGrade;
  }
  const take = Math.min(Number(ctx.query.pageSize) || 300, 300);
  const rows = await prisma.performersDbV1.findMany({
    where,
    orderBy: [{ primaryRole: 'asc' }, { staffNo: 'asc' }],
    take,
    select: {
      id: true,
      staffNo: true,
      name: true,
      gender: true,
      rankGrade: true,
      primaryRole: true,
      employmentType: true,
      avatarUrl: true,
      hireDate: true
    }
  });
  const list = rows.map(r => ({
    id: r.id,
    staffNo: r.staffNo || '',
    name: r.name,
    gender: r.gender || '',
    rankGrade: r.rankGrade || '',
    primaryRole: r.primaryRole || '',
    employmentType: r.employmentType || '',
    avatarUrl: r.avatarUrl || '',
    hireDate: r.hireDate ? new Date(r.hireDate).toISOString().slice(0, 10) : ''
  }));
  return success(ctx, list, { total: list.length });
};

// ========== 公开演出排期（默认仅未来已排期/已确认；pastDays 可回看已演场次）==========
// 短 TTL 缓存（5s）+ 写时失效：管理端 create/update/remove 后主动清缓存，
// 确保公开页数据同步延迟 ≤5s（满足实时同步要求）
// 缓存按 pastDays 分桶，避免「含历史」与「仅未来」两种口径互相污染
const _pubSchedulesCache = new Map();
const PUB_SCHEDULES_TTL = 5 * 1000;
const PUB_SCHEDULES_MAX_PAST = 90;

/** 失效公开排期缓存（供 schedules 控制器在写操作后调用） */
function invalidateSchedulesCache() {
  _pubSchedulesCache.clear();
}

const schedules = async ctx => {
  const pastDays = Math.min(Math.max(Math.floor(Number(ctx.query.pastDays) || 0), 0), PUB_SCHEDULES_MAX_PAST);
  const now = Date.now();
  const hit = _pubSchedulesCache.get(pastDays);
  if (hit && now - hit.ts < PUB_SCHEDULES_TTL) {
    ctx.set('X-Cache', 'HIT');
    return success(ctx, hit.list, { total: hit.list.length, pastDays: pastDays });
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const from = new Date(today.getTime() - pastDays * 86400000);
  const rows = await prisma.scheduleV2.findMany({
    where: {
      // 有历史口径时把「已完成」也一并纳入；无历史口径维持原行为不变
      status: { in: pastDays > 0 ? ['scheduled', 'confirmed', 'completed'] : ['scheduled', 'confirmed'] },
      scheduleDateStart: { gte: pastDays > 0 ? from : today }
    },
    orderBy: { scheduleDateStart: 'asc' },
    take: 100,
    select: {
      id: true,
      scheduleNo: true,
      status: true,
      playId: true,
      playTitle: true,
      scheduleDateStart: true,
      scheduleDateEnd: true,
      performanceTime: true,
      venueProvince: true,
      venueCity: true,
      venueDistrict: true,
      venueAddress: true,
      ticketCapacity: true,
      ticketBooked: true
    }
  });
  const weeks = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const statusText = { scheduled: '已排期', confirmed: '已确认', completed: '已演' };
  const list = rows.map(r => {
    const d = new Date(r.scheduleDateStart);
    const pad = n => String(n).padStart(2, '0');
    const dateStr = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    const end = r.scheduleDateEnd ? new Date(r.scheduleDateEnd) : null;
    return {
      id: r.id,
      scheduleNo: r.scheduleNo || '',
      status: r.status,
      statusText: statusText[r.status] || r.status,
      playId: r.playId || '',
      playTitle: r.playTitle || '',
      date: dateStr,
      dateEnd:
        end && end.getTime() !== d.getTime()
          ? end.getFullYear() + '-' + pad(end.getMonth() + 1) + '-' + pad(end.getDate())
          : '',
      week: weeks[d.getDay()],
      time: r.performanceTime || '',
      venue: [r.venueDistrict, r.venueAddress].filter(Boolean).join(' · '),
      venueCity: r.venueCity || '',
      venueDistrict: r.venueDistrict || '',
      venueAddress: r.venueAddress || '',
      // 票池：capacity 为 null 表示线上不限制；remaining 为剩余可约名额
      capacity: r.ticketCapacity ?? null,
      booked: r.ticketBooked || 0,
      remaining: r.ticketCapacity == null ? null : Math.max(r.ticketCapacity - (r.ticketBooked || 0), 0)
    };
  });

  _pubSchedulesCache.set(pastDays, { ts: now, list: list });
  ctx.set('X-Cache', 'MISS');
  return success(ctx, list, { total: list.length, pastDays: pastDays });
};

// ========== 公开汇总计数（首页真实统计）==========
const stats = async ctx => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [plays, performers, categories, news, upcomingShows] = await Promise.all([
    prisma.play.count({ where: { status: 'active' } }),
    prisma.performersDbV1.count({ where: { status: 'active' } }),
    prisma.playCategory.count({ where: { status: 'active' } }),
    prisma.contentV2.count({ where: { publishStatus: 'published' } }),
    prisma.scheduleV2.count({
      where: { status: { in: ['scheduled', 'confirmed'] }, scheduleDateStart: { gte: today } }
    })
  ]);
  return success(ctx, { plays, performers, categories, news, upcomingShows });
};

// ========== 公开演出阵容列表（仅已确认/已锁定，扫码可见）==========
const castSheets = async ctx => {
  const where = { status: { in: ['confirmed', 'locked'] }, deletedAt: null };
  const play = (ctx.query.play || ctx.query.playTitle || '').trim();
  if (play) {
    where.playTitle = { contains: play };
  }
  const take = Math.min(Number(ctx.query.pageSize) || 20, 50);
  const rows = await prisma.castSheetsV1.findMany({
    where,
    orderBy: [{ performanceDate: 'desc' }, { updatedAt: 'desc' }],
    take,
    select: {
      id: true,
      sheetNo: true,
      status: true,
      playId: true,
      playTitle: true,
      performanceDate: true,
      performanceTime: true,
      venueFull: true,
      directorName: true,
      conductorName: true,
      stageManagerName: true
    }
  });
  const list = rows.map(r => ({
    id: r.id,
    sheetNo: r.sheetNo || '',
    status: r.status,
    statusText: r.status === 'locked' ? '已锁定' : '已确认',
    playId: r.playId || '',
    playTitle: r.playTitle || '',
    performanceDate: r.performanceDate ? new Date(r.performanceDate).toISOString().slice(0, 10) : '',
    performanceTime: r.performanceTime || '',
    venueFull: r.venueFull || '',
    directorName: r.directorName || '',
    conductorName: r.conductorName || '',
    stageManagerName: r.stageManagerName || ''
  }));
  return success(ctx, list, { total: list.length });
};

// ========== 公开演出阵容详情（仅已确认/已锁定；不含工资/考勤等内部字段）==========
const castSheetDetail = async ctx => {
  const row = await prisma.castSheetsV1.findUnique({
    where: { id: ctx.params.id },
    include: { crew: { orderBy: { sortOrder: 'asc' } } }
  });
  if (!row || row.deletedAt || ['confirmed', 'locked'].indexOf(row.status) === -1) {
    throw new BusinessError('NOT_FOUND', '演出阵容暂未发布');
  }
  const crew = row.crew.map((c, idx) => ({
    category: c.category || '',
    roleName: c.roleName || '',
    performerName: c.performerName || '',
    note: c.note || '',
    sortOrder: c.sortOrder != null ? Number(c.sortOrder) : idx
  }));
  return success(ctx, {
    id: row.id,
    sheetNo: row.sheetNo || '',
    status: row.status,
    statusText: row.status === 'locked' ? '已锁定' : '已确认',
    playId: row.playId || '',
    playTitle: row.playTitle || '',
    performanceDate: row.performanceDate ? new Date(row.performanceDate).toISOString().slice(0, 10) : '',
    performanceTime: row.performanceTime || '',
    venueFull: row.venueFull || '',
    directorName: row.directorName || '',
    conductorName: row.conductorName || '',
    stageManagerName: row.stageManagerName || '',
    crewNote: row.crewNote || '',
    crew
  });
};

module.exports = {
  plays,
  playCategories,
  performers,
  schedules,
  stats,
  castSheets,
  castSheetDetail,
  invalidateSchedulesCache
};
