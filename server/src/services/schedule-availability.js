'use strict';

/**
 * services/schedule-availability.js —— 档期占用检测与空闲档期智能推荐
 *
 * 需求对应：
 *   1. 客户选择的档期时段已存在演出任务 → 实时提示"您所选的时段已被占用，请您更改时间"；
 *   2. 自动扫描可选空闲档期，按「与原选时段的接近度 + 可用时长匹配度」计算最优档期，
 *      生成推荐列表（客户点「一键选用推荐档期」直接回填）；
 *   3. 全部为轻量 SQL 索引查询 + 内存日期运算（单次 <5ms），满足 ≤200ms 实时交互要求；
 *   4. 跨自然年档期天然支持（纯日期运算，无年份边界）。
 *
 * 占用口径：schedules_v2 中 status 不属于 draft/cancelled/canceled 的演出任务
 * （draft 仅为草稿意向，不占用档期；cancelled 已释放）。
 */

const prisma = require('../utils/prisma');

/** 占用档期的演出任务状态 */
const OCCUPY_EXCLUDE = ['draft', 'cancelled', 'canceled'];

/** 推荐扫描窗口：往前 45 天 / 往后 120 天 */
const WINDOW_BEFORE_DAYS = 45;
const WINDOW_AFTER_DAYS = 120;
/** 最多返回推荐条数 */
const MAX_SUGGESTIONS = 5;

function _parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) {
    return null;
  }
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isNaN(d.getTime()) ? null : d;
}

function _fmt(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function _addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function _dayDiff(a, b) {
  return Math.round(
    (new Date(a.getFullYear(), a.getMonth(), a.getDate()) - new Date(b.getFullYear(), b.getMonth(), b.getDate())) /
      86400000
  );
}

function _normalizeRange({ start, end, days }) {
  const startDate = _parseDate(start);
  if (!startDate) {
    const e = new Error('start 必须为 YYYY-MM-DD');
    e.statusCode = 400;
    throw e;
  }
  let dayCount = Number(days) || 0;
  if (end) {
    const endDate = _parseDate(end);
    if (!endDate) {
      const e = new Error('end 必须为 YYYY-MM-DD');
      e.statusCode = 400;
      throw e;
    }
    const diff = _dayDiff(endDate, startDate);
    if (diff < 0) {
      const e = new Error('end 不能早于 start');
      e.statusCode = 400;
      throw e;
    }
    dayCount = diff + 1;
  }
  if (dayCount < 1) {
    dayCount = 1;
  }
  if (dayCount > 180) {
    const e = new Error('档期时长最多 180 天');
    e.statusCode = 400;
    throw e;
  }
  const endDate = _addDays(startDate, dayCount - 1);
  return { startDate, endDate, dayCount };
}

function _dayKey(d) {
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

/**
 * 查询某时段的占用演出任务（公开接口用，仅返回可展示字段）
 */
async function findConflicts({ startDate, endDate }) {
  const rows = await prisma.scheduleV2.findMany({
    where: {
      status: { notIn: OCCUPY_EXCLUDE },
      scheduleDateStart: { lte: endDate },
      scheduleDateEnd: { gte: startDate }
    },
    select: {
      scheduleNo: true,
      status: true,
      playTitle: true,
      scheduleDateStart: true,
      scheduleDateEnd: true,
      performanceTime: true,
      venueProvince: true,
      venueCity: true,
      venueDistrict: true,
      venueAddress: true
    },
    orderBy: { scheduleDateStart: 'asc' },
    take: 20
  });
  return rows.map(r => ({
    scheduleNo: r.scheduleNo,
    status: r.status,
    playTitle: r.playTitle || null,
    startDate: r.scheduleDateStart ? _fmt(r.scheduleDateStart) : null,
    endDate: r.scheduleDateEnd ? _fmt(r.scheduleDateEnd) : null,
    performanceTime: r.performanceTime || null,
    venue: [r.venueProvince, r.venueCity, r.venueDistrict, r.venueAddress].filter(Boolean).join('') || null
  }));
}

/**
 * 扫描空闲档期并按接近度 + 时长匹配度评分
 * 评分（越小越优）：
 *   · 推荐起点取空闲段内最贴近客户原选开始日的合法位置；
 *   · 与客户原选开始日的距离（天）；
 *   · 空闲连续天数超出所需天数的冗余（×0.3，越贴合越好）；
 *   · 早于原选日期 +8 天惩罚（优先推后不推前，避免仓促）。
 * 注意：所有占用档期（含与所选时段冲突的）都必须参与占用日标记——
 *       冲突档期未冲突的其余日子同样不可推荐。
 */
async function suggestSlots({ startDate, endDate, dayCount }) {
  const winStart = _addDays(startDate, -WINDOW_BEFORE_DAYS);
  const winEnd = _addDays(endDate, WINDOW_AFTER_DAYS);

  const rows = await prisma.scheduleV2.findMany({
    where: {
      status: { notIn: OCCUPY_EXCLUDE },
      scheduleDateStart: { lte: winEnd },
      scheduleDateEnd: { gte: winStart }
    },
    select: {
      scheduleNo: true,
      scheduleDateStart: true,
      scheduleDateEnd: true,
      playTitle: true
    },
    orderBy: { scheduleDateStart: 'asc' }
  });

  // 占用日集合（全部占用档期，不排除任何一场）
  const busy = new Set();
  const nearBy = []; // 邻近占用（用于解释推荐理由）
  for (const r of rows) {
    const s = r.scheduleDateStart;
    const e = r.scheduleDateEnd;
    if (!s || !e) {
      continue;
    }
    for (let d = _addDays(s, 0); _dayDiff(d, e) <= 0; d = _addDays(d, 1)) {
      if (_dayDiff(d, winStart) >= 0 && _dayDiff(winEnd, d) >= 0) {
        busy.add(_dayKey(d));
      }
    }
    nearBy.push({ scheduleNo: r.scheduleNo, playTitle: r.playTitle, startDate: _fmt(s), endDate: _fmt(e) });
  }

  // 扫描窗口内连续空闲段
  const runs = [];
  let cur = null;
  for (let d = winStart; _dayDiff(d, winEnd) <= 0; d = _addDays(d, 1)) {
    const free = !busy.has(_dayKey(d));
    if (free) {
      if (!cur) {
        cur = { start: d, len: 0 };
      }
      cur.len += 1;
    } else if (cur) {
      if (cur.len >= dayCount) {
        runs.push(cur);
      }
      cur = null;
    }
  }
  if (cur && cur.len >= dayCount) {
    runs.push(cur);
  }

  // 评分 + 排序（推荐起点取空闲段内最贴近原选开始日的位置）
  const suggestions = runs
    .map(run => {
      const runEnd = _addDays(run.start, run.len - 1);
      const latestStart = _addDays(runEnd, -(dayCount - 1));
      let candidate;
      if (_dayDiff(startDate, run.start) < 0) {
        candidate = run.start; // 原选开始日在空闲段之前 → 从段首起
      } else if (_dayDiff(latestStart, startDate) < 0) {
        candidate = latestStart; // 原选开始日太靠后 → 取段内最晚合法起点
      } else {
        candidate = startDate; // 原选开始日恰在空闲段内
      }
      const prox = Math.abs(_dayDiff(candidate, startDate));
      const slack = run.len - dayCount;
      const past = _dayDiff(candidate, startDate) < 0 ? 8 : 0;
      const score = prox + slack * 0.3 + past;
      const end = _addDays(candidate, dayCount - 1);
      // 推荐理由：说明为什么选这一段
      let nearest = null;
      for (const n of nearBy) {
        const s = _parseDate(n.startDate);
        const e = _parseDate(n.endDate);
        if (!s || !e) {
          continue;
        }
        // 空闲段与占用段不重叠，取两端最近距离
        const gap =
          _dayDiff(s, runEnd) > 0 ? _dayDiff(s, runEnd) : _dayDiff(run.start, e) > 0 ? _dayDiff(run.start, e) : 0;
        if (!nearest || gap < nearest.gap) {
          nearest = { n, gap };
        }
      }
      const reasonParts = [];
      reasonParts.push(prox === 0 ? '紧邻原选日期' : prox <= 7 ? `距原选日期仅 ${prox} 天` : `距原选日期 ${prox} 天`);
      reasonParts.push(`连续空闲 ${run.len} 天（需 ${dayCount} 天${slack > 0 ? `，余量 ${slack} 天` : '，恰好匹配'}）`);
      if (nearest && nearest.gap <= WINDOW_AFTER_DAYS) {
        reasonParts.push(`避开演出任务 ${nearest.n.startDate}~${nearest.n.endDate}`);
      } else {
        reasonParts.push('窗口内无演出任务冲突');
      }
      return {
        startDate: _fmt(candidate),
        endDate: _fmt(end),
        freeDays: run.len,
        dayCount,
        score: Math.round(score * 10) / 10,
        reasons: reasonParts.join('；')
      };
    })
    .sort((a, b) => a.score - b.score || a.startDate.localeCompare(b.startDate))
    .slice(0, MAX_SUGGESTIONS);

  return { suggestions, window: { start: _fmt(winStart), end: _fmt(winEnd) } };
}

/**
 * 一次完成「冲突检测 + 推荐」（公开实时交互接口的主入口，控制在毫秒级）
 */
async function checkAndSuggest({ start, end, days }) {
  const t0 = Date.now();
  const range = _normalizeRange({ start, end, days });
  const conflicts = await findConflicts({ startDate: range.startDate, endDate: range.endDate });
  const occupied = conflicts.length > 0;
  const sug = occupied
    ? await suggestSlots({ startDate: range.startDate, endDate: range.endDate, dayCount: range.dayCount })
    : { suggestions: [], window: null };
  return {
    occupied,
    message: occupied ? '您所选的时段已被占用，请您更改时间' : '您所选的时段空闲，可以直接预约',
    range: { startDate: _fmt(range.startDate), endDate: _fmt(range.endDate), days: range.dayCount },
    conflicts,
    suggestions: sug.suggestions,
    suggestWindow: sug.window,
    elapsedMs: Date.now() - t0
  };
}

/**
 * 仅冲突检测（不带推荐，最快路径）
 */
async function checkOnly({ start, end, days }) {
  const t0 = Date.now();
  const range = _normalizeRange({ start, end, days });
  const conflicts = await findConflicts({ startDate: range.startDate, endDate: range.endDate });
  return {
    occupied: conflicts.length > 0,
    message: conflicts.length ? '您所选的时段已被占用，请您更改时间' : '您所选的时段空闲，可以直接预约',
    range: { startDate: _fmt(range.startDate), endDate: _fmt(range.endDate), days: range.dayCount },
    conflicts,
    elapsedMs: Date.now() - t0
  };
}

/**
 * 公历/农历日期互转（档期校验的双历法支持）
 */
const lunar = require('./lunar-calendar');

function convertLunar({ text, y, m, d, leap }) {
  if (text) {
    const date = lunar.parseLunarText(text);
    if (!date) {
      const e = new Error('农历日期无法识别，示例：2027正月初八 / 2025年闰六月初五');
      e.statusCode = 400;
      throw e;
    }
    return { solar: _fmt(date), lunar: lunar.solarToLunar(date).text };
  }
  if (y && m && d) {
    const date = lunar.lunarToSolar(Number(y), Number(m), Number(d), !!leap);
    return { solar: _fmt(date), lunar: lunar.solarToLunar(date).text };
  }
  const e = new Error('text 或 y/m/d 必填');
  e.statusCode = 400;
  throw e;
}

module.exports = {
  OCCUPY_EXCLUDE,
  findConflicts,
  suggestSlots,
  checkAndSuggest,
  checkOnly,
  convertLunar,
  _normalizeRange
};
