'use strict';
/**
 * 行政村 ↔ 庙会名称 唯一绑定
 *
 * 一致性保障三层：
 *   1) 数据库唯一索引 idx_vt_village(province, city, district, village_name) —— 硬约束兜底，应用层竞态也无法写脏
 *   2) 服务层 validateBinding —— 签约前校验，返回结构化错误码与候选建议，避免用户看到裸 500
 *   3) 前端联动 —— 选村自动带出庙会，手改时即时提示已绑定名称
 *
 * 规范化：全角转半角、去空白、去「村民委员会/村委会」后缀，避免同一村因写法差异重复建档
 */
const crypto = require('crypto');
const prisma = require('../../utils/prisma');
const { nowMs } = require('../../config');
const { canon, keyOf } = require('./pure');

const shortId = p => p + '_' + crypto.randomBytes(6).toString('hex');

class BizError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

/**
 * 按村查绑定。省/市/区县采用「有则精确、无则放宽」策略：
 * 真实场景中前端可能只填区县（甚至只填村名），若要求四列全等会查不到已完整建档的记录。
 * 唯一性仍由数据库四列唯一索引保证，此处只影响查询命中。
 */
async function findVillage({ province, city, district, villageName }) {
  const v = canon(villageName);
  if (!v) {
    return null;
  }
  const where = { villageName: v };
  const p = canon(province);
  const c = canon(city);
  const d = canon(district);
  if (p) {
    where.province = p;
  }
  if (c) {
    where.city = c;
  }
  if (d) {
    where.district = d;
  }
  return prisma.villageTemple.findFirst({ where, orderBy: { createdAt: 'asc' } });
}

/**
 * 签约前校验绑定关系
 * @returns {Promise<{ok:boolean, code:string, binding?:object, expected?:string, message?:string}>}
 */
async function validateBinding({
  province,
  city,
  district,
  villageName,
  templeName,
  autoCreate = false,
  operator = 'system'
}) {
  const vName = String(villageName || '').trim();
  const tName = String(templeName || '').trim();
  if (!vName) {
    return { ok: false, code: 'VILLAGE_REQUIRED', message: '请选择或填写行政村' };
  }

  const row = await findVillage({ province, city, district, villageName: vName });

  if (!row) {
    if (!tName) {
      return { ok: false, code: 'TEMPLE_REQUIRED', message: '该行政村尚未绑定庙会名称，请填写' };
    }
    if (!autoCreate) {
      return { ok: true, code: 'UNBOUND', binding: null, message: '该行政村尚未建档' };
    }
    const created = await create(
      { province, city, district: district || '', villageName: vName, templeName: tName, source: 'appointment' },
      operator,
      true
    );
    return { ok: true, code: 'CREATED', binding: created, templeName: created.templeName };
  }

  if (row.status === 'disabled') {
    return { ok: false, code: 'VILLAGE_DISABLED', binding: row, message: '该行政村已被停用，请联系管理员' };
  }

  if (!tName) {
    return { ok: true, code: 'BOUND', binding: row, templeName: row.templeName };
  }

  const got = canon(tName);
  if (got === canon(row.templeName)) {
    return { ok: true, code: 'MATCH', binding: row, templeName: row.templeName };
  }

  const aliases = String(row.templeAliases || '')
    .split('|')
    .map(canon)
    .filter(Boolean);
  if (aliases.includes(got)) {
    return { ok: true, code: 'ALIAS_MATCH', binding: row, templeName: row.templeName };
  }

  return {
    ok: false,
    code: 'TEMPLE_MISMATCH',
    binding: row,
    expected: row.templeName,
    message: '行政村「' + row.villageName + '」已绑定庙会「' + row.templeName + '」，不可填写「' + tName + '」'
  };
}

async function create(input, operator, silent = false) {
  const data = {
    id: shortId('vt'),
    province: canon(input.province),
    city: canon(input.city),
    district: canon(input.district),
    villageName: canon(input.villageName),
    templeName: String(input.templeName || '').trim(),
    templeAliases: input.templeAliases ? String(input.templeAliases).replace(/,/g, '|') : null,
    status: 'active',
    source: input.source || 'manual',
    remark: input.remark ? String(input.remark).slice(0, 500) : null,
    createdBy: operator || null,
    ts: BigInt(nowMs())
  };
  if (!data.villageName) {
    throw new BizError('VILLAGE_REQUIRED', '行政村不能为空');
  }
  if (!data.templeName) {
    throw new BizError('TEMPLE_REQUIRED', '庙会名称不能为空');
  }

  // 建档前宽松查重：同一区县下同名村视为同一主体，避免因省市级缺失产生重复记录
  const existed = await findVillage(data);
  if (existed) {
    if (silent) {
      return existed;
    }
    throw new BizError('VILLAGE_ALREADY_BOUND', '该行政村已绑定「' + existed.templeName + '」，请使用改绑功能', {
      existingId: existed.id,
      expected: existed.templeName
    });
  }

  try {
    return await prisma.villageTemple.create({ data });
  } catch (e) {
    if (e && e.code === 'P2002') {
      const exist = await findVillage(data);
      if (silent && exist) {
        return exist;
      }
      throw new BizError(
        'VILLAGE_ALREADY_BOUND',
        '该行政村已绑定「' + (exist ? exist.templeName : '其他') + '」，请使用改绑功能',
        { existingId: exist && exist.id, expected: exist && exist.templeName }
      );
    }
    throw e;
  }
}

/** 改绑：仅允许对已存在的记录改庙会名，改绑后历史订单保持原值（不追溯改写） */
async function update(id, patch, operator) {
  const row = await prisma.villageTemple.findUnique({ where: { id: String(id) } });
  if (!row) {
    throw new BizError('NOT_FOUND', '绑定记录不存在');
  }
  if (row.status === 'merged') {
    throw new BizError('MERGED', '该记录已合并，请操作合并后的目标记录');
  }

  const data = { updatedBy: operator || null, updatedAt: new Date(), ts: BigInt(nowMs()) };
  if (patch.templeName != null) {
    const t = String(patch.templeName).trim();
    if (!t) {
      throw new BizError('TEMPLE_REQUIRED', '庙会名称不能为空');
    }
    data.templeName = t;
  }
  if (patch.templeAliases != null) {
    data.templeAliases = String(patch.templeAliases).replace(/,/g, '|');
  }
  if (patch.remark != null) {
    data.remark = String(patch.remark).slice(0, 500);
  }
  if (patch.status != null) {
    if (!['active', 'disabled'].includes(patch.status)) {
      throw new BizError('BAD_STATUS', '状态仅支持 active / disabled');
    }
    data.status = patch.status;
  }
  if (patch.villageName != null) {
    data.villageName = canon(patch.villageName);
  }

  try {
    return await prisma.villageTemple.update({ where: { id: row.id }, data });
  } catch (e) {
    if (e && e.code === 'P2002') {
      throw new BizError('VILLAGE_ALREADY_BOUND', '该行政村已被占用，无法改绑');
    }
    throw e;
  }
}

async function list({ keyword, district, status, page = 1, pageSize = 20 } = {}) {
  const where = {};
  if (district) {
    where.district = canon(district);
  }
  if (status) {
    where.status = status;
  }
  if (keyword) {
    const k = String(keyword).trim();
    where.OR = [{ villageName: { contains: k } }, { templeName: { contains: k } }, { templeAliases: { contains: k } }];
  }
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.min(200, Math.max(1, Number(pageSize) || 20));
  const [total, rows] = await Promise.all([
    prisma.villageTemple.count({ where }),
    prisma.villageTemple.findMany({
      where,
      orderBy: [{ district: 'asc' }, { villageName: 'asc' }],
      skip: (p - 1) * ps,
      take: ps
    })
  ]);
  return { total, page: p, pageSize: ps, rows };
}

/** 冲突时的候选建议：同区县内名称相近的已有绑定 */
async function suggest({ district, villageName, limit = 5 }) {
  const d = canon(district);
  const v = canon(villageName);
  if (!d) {
    return [];
  }
  const rows = await prisma.villageTemple.findMany({ where: { district: d, status: 'active' }, take: 200 });
  if (!v) {
    return rows.slice(0, limit);
  }
  return rows
    .map(r => {
      const rv = canon(r.villageName);
      let score;
      if (rv === v) {
        score = 100;
      } else if (rv.includes(v) || v.includes(rv)) {
        score = 70;
      } else {
        let same = 0;
        const n = Math.min(rv.length, v.length);
        for (let i = 0; i < n; i++) {
          if (rv[i] === v[i]) {
            same++;
          }
        }
        score = Math.round((same / Math.max(rv.length, v.length)) * 60);
      }
      return { ...r, matchScore: score };
    })
    .filter(r => r.matchScore >= 30)
    .sort((a, b) => b.matchScore - a.matchScore)
    .slice(0, limit);
}

/** 批量导入（后台）：逐条校验，返回成功/失败明细，不中断整体 */
async function importBatch(rows, operator) {
  const ok = [];
  const failed = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {};
    try {
      const created = await create(r, operator, true);
      ok.push({ index: i, id: created.id, villageName: created.villageName, templeName: created.templeName });
    } catch (e) {
      failed.push({ index: i, code: e.code || 'ERROR', message: e.message, row: r });
    }
  }
  return { total: rows.length, okCount: ok.length, failCount: failed.length, ok, failed };
}

async function stats() {
  const [total, active, disabled] = await Promise.all([
    prisma.villageTemple.count(),
    prisma.villageTemple.count({ where: { status: 'active' } }),
    prisma.villageTemple.count({ where: { status: 'disabled' } })
  ]);
  return { total, active, disabled };
}

module.exports = {
  canon,
  keyOf,
  findVillage,
  validateBinding,
  create,
  update,
  list,
  suggest,
  importBatch,
  stats,
  BizError
};
