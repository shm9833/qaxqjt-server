'use strict';
/**
 * 地理位置校验（防作弊）
 *
 * 判定思路（不做「绝对位置正确」的强断言，只做「异常识别 + 分级处置」）：
 *   1) 采集精度过滤：accuracy > 阈值 的定位视为弱证据，不参与强判定
 *   2) 距离判定：签约定位 与 场馆坐标 的球面距离，按「同区/同市/跨市」三档阈值
 *   3) 坐标合法性：非法经纬度、0,0 空点、精度为 0 的伪造特征直接标记
 *   4) 处置分级：ok / weak / far / manual / block —— 由配置 geoAction 决定是否拦截
 *
 * 重要限制（写入评估报告）：浏览器/小程序定位均可被模拟器与开发者工具篡改，
 * 单个坐标系不足以作为处罚依据，只能作为「冲突评分的一项证据」。
 */

const EARTH_R = 6371.0088; // km

const toRad = d => (Number(d) * Math.PI) / 180;

/** Haversine 球面距离（km），对短距离足够精确（<0.5% 误差） */
function haversineKm(lat1, lng1, lat2, lng2) {
  const a = { lat: Number(lat1), lng: Number(lng1) };
  const b = { lat: Number(lat2), lng: Number(lng2) };
  if (![a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) {
    return null;
  }
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** 坐标合法性：范围 + 空点(0,0) + 精度异常 */
function validateCoord({ lat, lng, accuracy }) {
  const la = Number(lat);
  const ln = Number(lng);
  const ac = accuracy == null ? null : Number(accuracy);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) {
    return { ok: false, reason: 'INVALID_NUMBER' };
  }
  if (la < -90 || la > 90 || ln < -180 || ln > 180) {
    return { ok: false, reason: 'OUT_OF_RANGE' };
  }
  // 0,0 在陆地上不存在，几乎必然是被置空或伪造
  if (Math.abs(la) < 0.0001 && Math.abs(ln) < 0.0001) {
    return { ok: false, reason: 'NULL_ISLAND' };
  }
  if (ac != null && (!Number.isFinite(ac) || ac < 0)) {
    return { ok: false, reason: 'BAD_ACCURACY' };
  }
  if (ac != null && ac === 0) {
    return { ok: false, reason: 'FORGED_ZERO_ACCURACY' };
  }
  return { ok: true, lat: la, lng: ln, accuracy: ac };
}

/**
 * 综合评估
 * @param {object} p
 *   sign      { lat, lng, accuracy }        签约人提交时的定位
 *   venue     { lat, lng }                  场馆坐标（后台维护）
 *   sameDistrict / sameCity  boolean        签约定位逆地理结果与预约行政区是否一致（可选）
 *   cfg       { geoAccuracyMaxM, geoSameDistrictKm, geoSameCityKm, geoAction, geoEnabled }
 */
function evaluateGeo(p = {}) {
  const cfg = p.cfg || {};
  if (cfg.geoEnabled === false) {
    return { status: 'disabled', level: 'none', action: 'none', distanceKm: null };
  }

  const sign = p.sign || {};
  const v = validateCoord(sign);
  if (!v.ok) {
    return {
      status: 'invalid',
      level: 'medium',
      action: 'manual',
      reason: v.reason,
      distanceKm: null,
      message: '定位数据不合法（' + v.reason + '）'
    };
  }

  const maxAcc = Number(cfg.geoAccuracyMaxM == null ? 2000 : cfg.geoAccuracyMaxM);
  const weakAccuracy = v.accuracy != null && v.accuracy > maxAcc;

  const venue = p.venue || {};
  if (!Number.isFinite(Number(venue.lat)) || !Number.isFinite(Number(venue.lng))) {
    // 无场馆坐标：只能用行政区文本比对（若可用）
    if (p.sameDistrict === false && p.sameCity === false) {
      return {
        status: 'far',
        level: 'high',
        action: cfg.geoAction || 'flag',
        reason: 'DISTRICT_MISMATCH',
        distanceKm: null,
        weakAccuracy
      };
    }
    return {
      status: 'unknown',
      level: 'low',
      action: 'none',
      reason: 'VENUE_COORD_MISSING',
      distanceKm: null,
      weakAccuracy
    };
  }

  const d = haversineKm(v.lat, v.lng, venue.lat, venue.lng);
  if (d == null) {
    return { status: 'unknown', level: 'low', action: 'none', reason: 'CALC_FAILED', distanceKm: null };
  }

  const sameDistrictKm = Number(cfg.geoSameDistrictKm == null ? 50 : cfg.geoSameDistrictKm);
  const sameCityKm = Number(cfg.geoSameCityKm == null ? 150 : cfg.geoSameCityKm);

  let level;
  let status;
  let reason;
  if (p.sameDistrict === true) {
    // 行政区一致时用更严的阈值（能抓住「同区但明显不在村里」的情况）
    if (d <= sameDistrictKm) {
      status = 'ok';
      level = 'none';
      reason = 'WITHIN_DISTRICT';
    } else {
      status = 'far';
      level = 'high';
      reason = 'EXCEED_DISTRICT_RADIUS';
    }
  } else if (p.sameCity === true) {
    if (d <= sameCityKm) {
      status = 'ok';
      level = 'medium';
      reason = 'WITHIN_CITY';
    } else {
      status = 'far';
      level = 'high';
      reason = 'EXCEED_CITY_RADIUS';
    }
  } else if (p.sameDistrict === false && p.sameCity === false) {
    status = 'far';
    level = 'high';
    reason = 'DISTRICT_MISMATCH';
  } else if (d <= sameDistrictKm) {
    status = 'ok';
    level = 'none';
    reason = 'NEAR_VENUE';
  } else if (d <= sameCityKm) {
    status = 'weak';
    level = 'medium';
    reason = 'FAR_BUT_SAME_CITY_RANGE';
  } else {
    status = 'far';
    level = 'high';
    reason = 'BEYOND_MAX_RADIUS';
  }

  // 精度过差 → 降级为弱证据
  if (status === 'ok' && weakAccuracy) {
    status = 'weak';
    level = 'medium';
    reason = reason + '_LOW_ACCURACY';
  }

  const action = status === 'ok' ? 'none' : status === 'weak' ? 'flag' : cfg.geoAction || 'flag'; // far/invalid 交给配置：flag 标记 / manual 转人工 / block 拒绝

  return {
    status,
    level,
    action,
    reason,
    distanceKm: Math.round(d * 10) / 10,
    weakAccuracy,
    accuracy: v.accuracy,
    thresholdKm: p.sameDistrict === true ? sameDistrictKm : sameCityKm
  };
}

module.exports = { haversineKm, validateCoord, evaluateGeo, EARTH_R };
