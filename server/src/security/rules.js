'use strict';
/**
 * 入侵检测特征规则（纯函数，无副作用、无 IO）
 * 设计约束：
 *   1) 只匹配 ASCII 攻击特征，避免误伤中文业务参数（剧目名、村名、备注等）
 *   2) 每个命中带字段来源与证据片段，写入事件表可追溯
 *   3) 评分制：critical=100 / high=60 / medium=30，>=100 触发断连
 *   4) 规则可热更新：外部传入规则集覆盖默认集
 */

const MAX_EVIDENCE = 160;

const clip = s => {
  const str = String(s == null ? '' : s);
  return str.length > MAX_EVIDENCE ? str.slice(0, MAX_EVIDENCE) + '…' : str;
};

/** 安全解码：最多解两层，防双重编码绕过 */
function decodeDeep(v) {
  let s = String(v == null ? '' : v);
  for (let i = 0; i < 2; i++) {
    if (!/%[0-9a-fA-F]{2}/.test(s)) {
      break;
    }
    try {
      const d = decodeURIComponent(s);
      if (d === s) {
        break;
      }
      s = d;
    } catch (_e) {
      break;
    }
  }
  return s;
}

const RULES = [
  // ---------------- SQL 注入 ----------------
  { id: 'sqli.union_select', type: 'sqli', severity: 'critical', weight: 100, re: /\bunion\b[\s\S]{0,24}?\bselect\b/i },
  {
    id: 'sqli.or_tautology',
    type: 'sqli',
    severity: 'critical',
    weight: 100,
    re: /\b(or|and)\b\s+['"]?\d+['"]?\s*=\s*['"]?\d+/i
  },
  {
    id: 'sqli.time_delay',
    type: 'sqli',
    severity: 'critical',
    weight: 100,
    re: /\b(sleep|benchmark|pg_sleep|waitfor\s+delay)\s*\(/i
  },
  {
    id: 'sqli.stacked',
    type: 'sqli',
    severity: 'high',
    weight: 60,
    re: /;\s*(drop|truncate|delete\s+from|update\s+\w+\s+set|insert\s+into)\b/i
  },
  { id: 'sqli.comment_tail', type: 'sqli', severity: 'high', weight: 60, re: /['"]\s*(--|#|\/\*)/ },
  {
    id: 'sqli.meta_probe',
    type: 'sqli',
    severity: 'high',
    weight: 60,
    re: /\b(information_schema|sqlite_master|sysobjects|load_file|into\s+outfile)\b/i
  },
  { id: 'sqli.extract', type: 'sqli', severity: 'high', weight: 60, re: /\bextractvalue\s*\(|\bupdatexml\s*\(/i },

  // ---------------- XSS / 模板注入 ----------------
  { id: 'xss.script_tag', type: 'xss', severity: 'high', weight: 60, re: /<\s*script[\s>]/i },
  {
    id: 'xss.event_handler',
    type: 'xss',
    severity: 'medium',
    weight: 30,
    re: /\bon(error|load|click|mouseover|focus)\s*=/i
  },
  { id: 'xss.js_protocol', type: 'xss', severity: 'medium', weight: 30, re: /javascript\s*:/i },
  {
    id: 'ssti.template',
    type: 'ssti',
    severity: 'high',
    weight: 60,
    re: /\{\{[\s\S]{0,40}?(constructor|__proto__|prototype|process|require)[\s\S]{0,40}?\}\}/i
  },

  // ---------------- 路径穿越 / 文件包含 ----------------
  { id: 'path.traversal', type: 'path_traversal', severity: 'high', weight: 60, re: /(\.\.[/\\]){1,}|%2e%2e[/\\%]/i },
  { id: 'path.windows_abs', type: 'path_traversal', severity: 'high', weight: 60, re: /(^|[/\\])[a-zA-Z]:(\\|\/)/ },
  {
    id: 'path.sensitive_file',
    type: 'path_traversal',
    severity: 'high',
    weight: 60,
    re: /(^|\/)\.(env|git|svn|htaccess|htpasswd|aws|ssh)(\/|$)|(\/)(web\.config|config\.php|backup\.(sql|zip|tar|gz))/i
  },
  {
    id: 'path.admin_probe',
    type: 'path_traversal',
    severity: 'medium',
    weight: 30,
    re: /(^|\/)(wp-admin|wp-login|phpmyadmin|phpinfo|actuator|jolokia|console|\.\.;)/i
  },

  // ---------------- 命令注入 ----------------
  {
    id: 'cmdi.shell',
    type: 'command_injection',
    severity: 'critical',
    weight: 100,
    re: /[;|`]\s*(cat|ls|whoami|id|uname|curl|wget|nc|bash|sh|powershell|cmd)\b/i
  },
  { id: 'cmdi.subshell', type: 'command_injection', severity: 'high', weight: 60, re: /\$\([^)]{1,60}\)|`[^`]{1,60}`/ },

  // ---------------- 扫描器 / 自动化工具 ----------------
  {
    id: 'scanner.ua',
    type: 'scanner',
    severity: 'high',
    weight: 60,
    re: /(sqlmap|nikto|nmap|masscan|acunetix|nessus|dirbuster|dirb|gobuster|wpscan|zgrab|fuzz|nuclei|hydra|wfuzz|burp\s?suite)/i
  },
  { id: 'scanner.empty_ua', type: 'scanner', severity: 'low', weight: 10, re: /^$/ },

  // ---------------- 反序列化 / 原型污染 ----------------
  {
    id: 'proto.pollution',
    type: 'prototype_pollution',
    severity: 'high',
    weight: 60,
    re: /(__proto__|constructor\s*\[\s*prototype\s*\]|prototype\s*\]\s*=)/i
  },

  // ---------------- 越权 / 逻辑攻击 ----------------
  {
    id: 'logic.role_escalation',
    type: 'logic',
    severity: 'high',
    weight: 60,
    re: /"(role|roles|isSuperAdmin|permissions)"\s*:\s*(\[|"?(super_admin|admin))/i
  }
];

const DEFAULT_THRESHOLD = 100;

function flatten(obj, depth = 0, out = []) {
  // 嵌套上限放宽到 6 层：业务 body 通常不超过 4 层，过深多为刻意构造
  if (depth > 6 || obj == null) {
    return out;
  }
  if (typeof obj === 'string') {
    out.push(obj);
    return out;
  }
  if (typeof obj === 'number' || typeof obj === 'boolean') {
    return out;
  }
  if (Array.isArray(obj)) {
    for (const v of obj) {
      flatten(v, depth + 1, out);
    }
    return out;
  }
  if (typeof obj === 'object') {
    for (const k of Object.keys(obj)) {
      // 键名也是攻击面（如 __proto__）
      out.push(k);
      flatten(obj[k], depth + 1, out);
    }
  }
  return out;
}

/**
 * @param {object} input { method, path, query, body, userAgent, referer, headers }
 * @param {object} [opts] { rules, threshold }
 * @returns {{ hits: Array, score: number, severity: string, disconnect: boolean }}
 */
function inspectRequest(input = {}, opts = {}) {
  const rules = opts.rules || RULES;
  const threshold = opts.threshold == null ? DEFAULT_THRESHOLD : opts.threshold;
  const rawPath = String(input.path || '');
  const path = decodeDeep(rawPath);

  const fields = [
    { name: 'path', value: path },
    { name: 'query', value: decodeDeep(input.query || '') },
    { name: 'userAgent', value: String(input.userAgent || '') },
    { name: 'referer', value: decodeDeep(input.referer || '') }
  ];

  // body 展开为扁平字符串集合
  const bodyParts = flatten(input.body);
  bodyParts.forEach((v, i) => fields.push({ name: 'body[' + i + ']', value: decodeDeep(v) }));

  const hits = [];
  const seen = new Set();

  for (const rule of rules) {
    for (const f of fields) {
      if (!f.value) {
        continue;
      }
      if (rule.id === 'scanner.empty_ua' && f.name !== 'userAgent') {
        continue;
      }
      if (rule.re.test(f.value)) {
        const key = rule.id;
        const hit = {
          ruleId: rule.id,
          type: rule.type,
          severity: rule.severity,
          weight: rule.weight,
          field: f.name,
          evidence: clip(f.value)
        };
        if (seen.has(key)) {
          // 同规则多字段命中只累计证据不重复计分
          const exist = hits.find(h => h.ruleId === key);
          if (exist) {
            exist.evidence = clip(exist.evidence + ' | ' + f.value);
          }
        } else {
          seen.add(key);
          hits.push(hit);
        }
      }
    }
  }

  const score = hits.reduce((s, h) => s + h.weight, 0);
  const rank = { low: 0, medium: 1, high: 2, critical: 3 };
  let severity = 'low';
  for (const h of hits) {
    if (rank[h.severity] > rank[severity]) {
      severity = h.severity;
    }
  }

  // 断连判定：达到评分阈值，或命中「意图明确、无业务歧义」的攻击类别
  // xss / ssti / prototype_pollution 可能来自正常富文本录入，只拦截不断连
  const HARD_TYPES = new Set(['sqli', 'scanner', 'path_traversal', 'command_injection']);
  const hardHit = hits.some(h => HARD_TYPES.has(h.type));
  const disconnect = score >= threshold || hardHit;

  return { hits, score, severity, disconnect };
}

/** 暴力破解判定：窗口内失败次数超阈值 */
function isBruteForce(fails, maxFail) {
  return Number(fails) >= Number(maxFail);
}

/** 采样间隔变异系数：过低说明机器固定节奏 */
function intervalCV(intervals) {
  const arr = (intervals || []).filter(n => Number.isFinite(n) && n >= 0);
  if (arr.length < 3) {
    return null;
  }
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  if (mean <= 0) {
    return 0;
  }
  const variance = arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length;
  return Math.sqrt(variance) / mean;
}

module.exports = { RULES, inspectRequest, isBruteForce, intervalCV, decodeDeep, DEFAULT_THRESHOLD };
