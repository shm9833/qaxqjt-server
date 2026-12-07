'use strict';
/**
 * 风控纯函数集（零依赖：不 require prisma / koa / config）
 * 目的：判定逻辑可被单元测试穷举、可在边缘函数或小程序侧复用、可安全地被反编译混淆
 */

const crypto = require('crypto');
const { intervalCV } = require('../../security/rules');

// ---------------------------------------------------------------------------
// 通用
// ---------------------------------------------------------------------------
const sha256 = v =>
  crypto
    .createHash('sha256')
    .update(String(v == null ? '' : v))
    .digest('hex');
const pad2 = n => String(n).padStart(2, '0');
const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

/** 东八区自然日 YYYY-MM-DD */
function dayKey(d = new Date()) {
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  return t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate());
}

// ---------------------------------------------------------------------------
// 设备指纹标识
// ---------------------------------------------------------------------------
const FP_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** 合法指纹原样保留；缺失/非法时退化为 IP+UA 派生，保证无指纹客户端同样受额度约束 */
function normalizeFingerprint(raw, ip, ua) {
  const s = String(raw || '').trim();
  if (FP_RE.test(s)) {
    return s.slice(0, 128);
  }
  return 'anon_' + sha256((ip || '') + '|' + (ua || '')).slice(0, 40);
}

/** 服务端复合键：伪造 fp 但 IP/UA 不变时仍可归一 */
const composeComposite = (ip, ua, fp) => sha256([ip || '', ua || '', fp || ''].join('|'));

// ---------------------------------------------------------------------------
// 行为特征（进程内序列，由调用方按指纹投喂）
// ---------------------------------------------------------------------------
const SEQ = new Map();
const SEQ_MAX = 20000;

function noteRequest(fingerprint, ts = Date.now()) {
  if (!fingerprint) {
    return;
  }
  if (SEQ.size > SEQ_MAX) {
    let i = 0;
    for (const k of SEQ.keys()) {
      SEQ.delete(k);
      if (++i > 2000) {
        break;
      }
    }
  }
  const arr = SEQ.get(fingerprint) || [];
  arr.push(ts);
  if (arr.length > 20) {
    arr.shift();
  }
  SEQ.set(fingerprint, arr);
}

function requestIntervals(fingerprint) {
  const arr = SEQ.get(fingerprint) || [];
  const out = [];
  for (let i = 1; i < arr.length; i++) {
    out.push(arr[i] - arr[i - 1]);
  }
  return out;
}

function resetBehavior(fingerprint) {
  if (fingerprint) {
    SEQ.delete(fingerprint);
  } else {
    SEQ.clear();
  }
}

/** 机器节奏评分 */
function behaviorScore(fingerprint, cfg = {}) {
  const iv = requestIntervals(fingerprint);
  if (iv.length < 3) {
    return { cv: null, score: 0, reason: 'INSUFFICIENT_SAMPLE', reasons: [] };
  }
  const cv = intervalCV(iv);
  const mean = iv.reduce((a, b) => a + b, 0) / iv.length;
  const minInterval = num(cfg.minIntervalMs, 1500);
  const cvThreshold = num(cfg.intervalCvThreshold, 0.12);

  let score = 0;
  const reasons = [];
  if (cv != null && cv < cvThreshold) {
    score += 40;
    reasons.push('MACHINE_RHYTHM');
  }
  if (mean < minInterval) {
    score += 30;
    reasons.push('TOO_FAST');
  }
  if (mean < 300) {
    score += 30;
    reasons.push('BURST');
  }
  return {
    cv: cv == null ? null : Math.round(cv * 1000) / 1000,
    meanMs: Math.round(mean),
    score: Math.min(100, score),
    reasons
  };
}

// ---------------------------------------------------------------------------
// 冲突评分
// ---------------------------------------------------------------------------
function scoreConflict(p = {}) {
  const cfg = p.cfg || {};
  const W = {
    device: num(cfg.conflictDeviceWeight, 35),
    ip: num(cfg.conflictIpWeight, 20),
    phone: num(cfg.conflictPhoneWeight, 15),
    village: num(cfg.conflictVillageWeight, 20),
    timing: num(cfg.conflictTimingWeight, 10)
  };

  const parts = [];
  const types = [];

  const add = (key, label, count, weight, maxMultiple) => {
    const n = Math.max(0, Math.floor(num(count, 1)));
    if (n < 2) {
      return;
    }
    const raw = Math.min(weight * (n - 1), weight * maxMultiple);
    parts.push({ key, count: n, points: raw });
    types.push(label);
  };

  add('device', 'same_device_multi_order', p.deviceCount, W.device, 2);
  add('ip', 'same_ip_burst', p.ipCount, W.ip, 2);
  add('phone', 'phone_pattern', p.phoneCluster, W.phone, 1);
  add('village', 'same_village_multi_contract', p.villageCount, W.village, 2);
  add('timing', 'timing_burst', p.timingBurst, W.timing, 1);

  if (p.geoLevel === 'high') {
    parts.push({ key: 'geo', count: 1, points: 15 });
    types.push('geo_mismatch');
  } else if (p.geoLevel === 'medium') {
    parts.push({ key: 'geo', count: 1, points: 8 });
    types.push('geo_weak');
  }

  const rawScore = parts.reduce((s, x) => s + x.points, 0);
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  let severity = 'low';
  if (score >= 80) {
    severity = 'critical';
  } else if (score >= 60) {
    severity = 'high';
  } else if (score >= 35) {
    severity = 'medium';
  }

  const autoBlockScore = num(cfg.conflictAutoBlockScore, 80);
  let autoAction = 'none';
  if (score >= autoBlockScore) {
    autoAction = 'hold_settlement';
  } else if (score >= 60) {
    autoAction = 'review';
  } else if (score >= 35) {
    autoAction = 'flag';
  }

  return { score, severity, types, parts, autoAction, passed: score >= 35 };
}

/** 手机号连号：同前 7 位、尾号差 <= 2 视为同批办理 */
function phoneClusterSize(phone, others = []) {
  const base = String(phone || '').replace(/\D/g, '');
  if (base.length < 7) {
    return 1;
  }
  const prefix = base.slice(0, 7);
  const tail = Number(base.slice(-4));
  let n = 1;
  for (const o of others) {
    const s = String(o || '').replace(/\D/g, '');
    if (s.length < 7) {
      continue;
    }
    if (s.slice(0, 7) !== prefix) {
      continue;
    }
    if (Math.abs(Number(s.slice(-4)) - tail) <= 2) {
      n++;
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// 村名 / 庙会名规范化
// ---------------------------------------------------------------------------
function canon(v) {
  let s = String(v == null ? '' : v);
  // 全角 → 半角
  s = s.replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  s = s.replace(/\u3000/g, ' ').replace(/\s+/g, '');
  // 建制后缀统一为「村」：马坊村委会 / 马坊村民委员会 → 马坊村
  s = s.replace(/(村民委员会|村委会)$/, '村');
  // 城市社区后缀直接去掉，保留社区名本体
  s = s.replace(/(社区居委会|居委会)$/, '');
  return s;
}

const keyOf = o =>
  [canon(o && o.province), canon(o && o.city), canon(o && o.district), canon(o && o.villageName)].join('|');

module.exports = {
  sha256,
  pad2,
  dayKey,
  normalizeFingerprint,
  composeComposite,
  noteRequest,
  requestIntervals,
  resetBehavior,
  behaviorScore,
  scoreConflict,
  phoneClusterSize,
  canon,
  keyOf,
  FP_RE
};
