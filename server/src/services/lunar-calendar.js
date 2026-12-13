'use strict';

/**
 * services/lunar-calendar.js —— 农历/公历互转（1900–2100）+ 抽奖固定开放日判定
 *
 * 实现：封装 npm 依赖 solarlunar（ISC License，标准万年历数据，1900–2100），
 *       在其之上叠加本项目业务语义：
 *   1. 抽奖自动开放日（14 个农历日 + 元旦 + 除夕）判定；
 *   2. 农历文本解析（客户按农历表达演出日子时换算公历再校验档期冲突）；
 *   3. 除夕 = 春节（正月初一）的前一天（solarlunar 对无三十的腊月返回 -1，不能用 lunar2solar 直推）。
 */

const solarlunar = require('solarlunar').default;

const MONTH_CN = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '冬月', '腊月'];
const DAY_CN = [
  '初一',
  '初二',
  '初三',
  '初四',
  '初五',
  '初六',
  '初七',
  '初八',
  '初九',
  '初十',
  '十一',
  '十二',
  '十三',
  '十四',
  '十五',
  '十六',
  '十七',
  '十八',
  '十九',
  '二十',
  '廿一',
  '廿二',
  '廿三',
  '廿四',
  '廿五',
  '廿六',
  '廿七',
  '廿八',
  '廿九',
  '三十'
];

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** 农历年 y 的闰月月份（0 = 无闰月） */
function leapMonth(y) {
  return solarlunar.leapMonth(y);
}

/** 农历某年某月的天数（m: 1-12 正月起；leap=true 查闰月） */
function monthDays(y, m, leap) {
  const days = leap ? solarlunar.leapDays(y) : solarlunar.monthDays(y, m);
  if (!days || days < 1) {
    throw new RangeError(`农历 ${y} 年${leap ? '闰' : ''}${MONTH_CN[m - 1]} 不存在或天数异常`);
  }
  return days;
}

/**
 * 农历 → 公历
 * @param {number} y 农历年（公历年号口径：春节落在该公历年）
 * @param {number} m 农历月 1-12（正月=1）
 * @param {number} d 农历日 1-30
 * @param {boolean} [leap=false] 是否闰月（该年须确有此闰月）
 * @returns {Date} 公历日期（本地时区零点）
 */
function lunarToSolar(y, m, d, leap) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
    throw new RangeError('农历年月日须为整数');
  }
  if (y < 1900 || y > 2100) {
    throw new RangeError('仅支持 1900-2100 年');
  }
  if (m < 1 || m > 12) {
    throw new RangeError('农历月份 1-12');
  }
  if (leap && leapMonth(y) !== m) {
    throw new RangeError(`${y} 年农历无闰${MONTH_CN[m - 1]}`);
  }
  const md = monthDays(y, m, !!leap);
  if (d < 1 || d > md) {
    throw new RangeError(`农历${leap ? '闰' : ''}${MONTH_CN[m - 1]}仅有 ${md} 天`);
  }
  const r = solarlunar.lunar2solar(y, m, d, !!leap);
  if (!r || r === -1 || !r.cYear) {
    throw new RangeError(`农历 ${y}年${leap ? '闰' : ''}${MONTH_CN[m - 1]}${DAY_CN[d - 1]} 转换失败`);
  }
  return new Date(r.cYear, r.cMonth - 1, r.cDay);
}

/**
 * 公历 → 农历
 * @param {Date} date
 * @returns {{lYear:number,lMonth:number,lDay:number,leap:boolean,monthName:string,dayName:string,text:string}}
 */
function solarToLunar(date) {
  const r = solarlunar.solar2lunar(date.getFullYear(), date.getMonth() + 1, date.getDate());
  if (!r || !r.lYear) {
    throw new RangeError('仅支持 1900-2100 年');
  }
  return {
    lYear: r.lYear,
    lMonth: r.lMonth,
    lDay: r.lDay,
    leap: !!r.isLeap,
    monthName: r.monthCn,
    dayName: r.dayCn,
    text: `${r.lYear}年${r.monthCn}${r.dayCn}`
  };
}

/** 某公历年份春节（正月初一）的公历日期 */
function lunarNewYear(year) {
  return lunarToSolar(year, 1, 1, false);
}

/** 某公历年份除夕（春节前一天）的公历日期 */
function lunarNewYearEve(year) {
  const ny = lunarNewYear(year);
  return new Date(ny.getTime() - 86400000);
}

/**
 * 抽奖固定自动开放日定义（需求内置，不可改）
 * 农历：正月初九、正月十五、正月二十、二月初二、三月初三、三月十五、
 *       三月二十八、四月初八、五月初五、六月初六、七月十二、八月十五、
 *       九月初九、九月十三
 * 公历：元旦（1 月 1 日）、除夕（农历正月初一前一天）
 */
const LUNAR_OPEN_DAYS = [
  { m: 1, d: 9, name: '正月初九' },
  { m: 1, d: 15, name: '正月十五（元宵）' },
  { m: 1, d: 20, name: '正月二十' },
  { m: 2, d: 2, name: '二月初二（龙抬头）' },
  { m: 3, d: 3, name: '三月初三' },
  { m: 3, d: 15, name: '三月十五' },
  { m: 3, d: 28, name: '三月二十八' },
  { m: 4, d: 8, name: '四月初八' },
  { m: 5, d: 5, name: '五月初五（端午）' },
  { m: 6, d: 6, name: '六月初六' },
  { m: 7, d: 12, name: '七月十二' },
  { m: 8, d: 15, name: '八月十五（中秋）' },
  { m: 9, d: 9, name: '九月初九（重阳）' },
  { m: 9, d: 13, name: '九月十三' }
];

/**
 * 判定某公历日期是否为固定自动开放日
 * @param {Date} date
 * @returns {{match:boolean,name:string|null,type:'lunar'|'solar'|null}}
 */
function isFixedOpenDay(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  // 公历：元旦
  if (d.getMonth() === 0 && d.getDate() === 1) {
    return { match: true, name: '元旦', type: 'solar' };
  }
  // 除夕（春节前一天；春节在公历 1-2 月，除夕与春节同一公历年）
  try {
    const eve = lunarNewYearEve(d.getFullYear());
    if (sameDay(eve, d)) {
      return { match: true, name: '除夕', type: 'lunar' };
    }
  } catch (_e) {
    /* 表范围外忽略 */
  }
  // 农历固定日
  try {
    const lunar = solarToLunar(d);
    if (!lunar.leap) {
      for (const item of LUNAR_OPEN_DAYS) {
        if (lunar.lMonth === item.m && lunar.lDay === item.d) {
          return { match: true, name: item.name, type: 'lunar' };
        }
      }
    }
  } catch (_e) {
    /* 表范围外忽略 */
  }
  return { match: false, name: null, type: null };
}

/**
 * 解析农历文本为公历日期
 * 支持：「2027正月初八」「2027年正月初八」「2025年闰六月初五」「2026年腊月廿九」等。
 * @param {string} text
 * @returns {Date|null} 解析失败返回 null
 */
function parseLunarText(text) {
  if (!text) {
    return null;
  }
  const s = String(text).replace(/\s/g, '');
  const m = /^(\d{4})年?(闰)?([正一二三四五六七八九十冬腊])月([初十廿一二三四五六七八九三十]{1,3})$/.exec(s);
  if (!m) {
    return null;
  }
  const y = Number(m[1]);
  const leap = !!m[2];
  const monthIdx = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'].indexOf(m[3]);
  if (monthIdx < 0) {
    return null;
  }
  const d = DAY_CN.indexOf(m[4]) + 1;
  if (d < 1) {
    return null;
  }
  try {
    return lunarToSolar(y, monthIdx + 1, d, leap);
  } catch (_e) {
    return null;
  }
}

module.exports = {
  LUNAR_OPEN_DAYS,
  leapMonth,
  monthDays,
  lunarToSolar,
  solarToLunar,
  lunarNewYear,
  lunarNewYearEve,
  isFixedOpenDay,
  parseLunarText,
  sameDay
};
