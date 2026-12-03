'use strict';

/**
 * controllers/license-codes.js —— 注册码手动生成与发放（供应商侧）
 *
 * 能力：手动生成注册码（可配置档位/有效期/绑定机器码/关联软件客户）→ 台账列表（生成时间/状态/
 *      关联用户/档位/关键字筛选 + 分页）→ 多渠道发放（邮件 mailto 唤起 / QQ 唤起 / 微信复制引导 /
 *      仅复制）→ 状态流转（已生成/已发放/已激活/已作废）。
 * 签发内核复用 desktop/license-tool/issue.js（Ed25519 签名）；
 * 厂商私钥经环境变量 QAXQJT_VENDOR_KEY（私钥路径）与 QAXQJT_VENDOR_PASSPHRASE（加密私钥口令）配置，
 * 未配置时生成接口明确报错并提示配置方式，页面同步展示配置状态。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const prisma = require('../utils/prisma');
const { success, created, pagedSuccess, parsePage } = require('../utils/response');
const { BusinessError } = require('../middleware/error-handler');
const { audit } = require('../services/audit-service');
const { writeFlowLog } = require('../services/software-customer-flow');
const issueCore = require('../../vendor-lib/license-tool/issue');
const codec = require('../../vendor-lib/license/codec');

const READ_ROLES = ['super_admin', 'ops', 'director', 'finance_view', 'finance_admin', 'finance_cashier'];
const WRITE_ROLES = ['super_admin', 'ops'];

/* 供应商客服电话（集中配置，可用环境变量覆盖）——发放文案中引导客户联系 */
const SUPPLIER_PHONE = process.env.QAXQJT_SUPPLIER_PHONE || '0938-0000000'; // 占位值，待替换为正确号码

const STATUS = { ISSUED: 'issued', SENT: 'sent', ACTIVATED: 'activated', VOID: 'void' };
const STATUS_TEXT = { issued: '已生成', sent: '已发放', activated: '已激活', void: '已作废' };
const SEND_CHANNELS = ['email', 'wechat', 'qq', 'copy'];
const CHANNEL_TEXT = { email: '邮件', wechat: '微信', qq: 'QQ', copy: '复制外发' };

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

function newCodeNo() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `RC-${ymd}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

/* 厂商签名私钥配置状态（供页面提示） */
function vendorKeyState() {
  const envPath = process.env.QAXQJT_VENDOR_KEY;
  if (envPath && fs.existsSync(envPath)) {
    return { keyConfigured: true, source: 'env' };
  }
  const base = path.join(__dirname, '..', '..', 'vendor-lib', 'license-tool', 'keys');
  if (
    fs.existsSync(path.join(base, 'vendor-private.pem')) ||
    fs.existsSync(path.join(base, 'vendor-private.pem.enc'))
  ) {
    return { keyConfigured: true, source: 'default' };
  }
  return { keyConfigured: false, source: 'none' };
}

function rowView(r) {
  return {
    id: r.id,
    codeNo: r.codeNo,
    code: r.code,
    customerId: r.customerId || '',
    customerNo: r.customerNo || '',
    customerName: r.customerName || '',
    licenseCustomerId: r.licenseCustomerId,
    machineCode: r.machineCode,
    edition: r.edition,
    editionName: r.editionName,
    days: r.days,
    expiryDate: r.expiryDate,
    status: r.status,
    statusText: STATUS_TEXT[r.status] || r.status,
    sentChannel: r.sentChannel || '',
    sentChannelText: CHANNEL_TEXT[r.sentChannel] || r.sentChannel || '',
    sentAt: r.sentAt || null,
    activatedAt: r.activatedAt || null,
    voidAt: r.voidAt || null,
    voidReason: r.voidReason || '',
    remark: r.remark || '',
    createdBy: r.createdBy || '',
    createdAt: r.createdAt
  };
}

/* 发放文案：注册码 + 激活指引 + 客服渠道，一次复制即可外发 */
function buildSendMessage(r) {
  const validity = r.days > 0 ? `${r.expiryDate}（${r.days} 天）` : '永久授权';
  return [
    '【秦安县秦剧团云端系统 · 软件授权注册码】',
    `尊敬的客户${r.customerName ? `（${r.customerName}）` : ''}：`,
    '您的软件授权注册码已签发，信息如下：',
    `注册码：${r.code}`,
    `授权版本：${r.editionName}`,
    `有效期至：${validity}`,
    `绑定机器码：${r.machineCode}`,
    '激活指引：打开软件 → 进入「激活 / 版本升级」页面 → 完整粘贴上方注册码 → 完成激活。',
    `如有疑问请联系客服：${SUPPLIER_PHONE}。`
  ].join('\n');
}

async function generateCodeNo() {
  for (let i = 0; i < 10; i++) {
    const no = newCodeNo();

    const hit = await prisma.softwareLicenseCodeV1.findUnique({ where: { codeNo: no } });
    if (!hit) {
      return no;
    }
  }
  throw new Error('注册码编号生成冲突，请重试');
}

/* 数字客户编号：优先使用请求值，缺省时按台账最大值递增（从 1001 起） */
async function resolveLicenseCustomerId(input) {
  if (input !== undefined && input !== null && input !== '') {
    const n = Number(input);
    if (!Number.isInteger(n) || n < 1 || n > 0xffffffff) {
      throw new BusinessError('VALIDATION_ERROR', '授权客户编号必须是 1 ~ 4294967295 的整数');
    }
    return n;
  }
  const agg = await prisma.softwareLicenseCodeV1.aggregate({ _max: { licenseCustomerId: true } });
  return Math.max(1000, agg._max.licenseCustomerId || 1000) + 1;
}

async function mustGet(id) {
  const row = await prisma.softwareLicenseCodeV1.findUnique({ where: { id } });
  if (!row) {
    throw new BusinessError('NOT_FOUND', '注册码记录不存在');
  }
  return row;
}

const licenseCodesController = {
  READ_ROLES,
  WRITE_ROLES,

  // 配置状态（厂商私钥是否就绪、档位与渠道选项）
  config: async ctx => {
    success(ctx, {
      ...vendorKeyState(),
      supplierPhone: SUPPLIER_PHONE,
      editions: codec.VALID_EDITIONS.map(ed => ({ value: ed, label: codec.editionNameOf(ed) })),
      sendChannels: SEND_CHANNELS.map(ch => ({ key: ch, label: CHANNEL_TEXT[ch] }))
    });
  },

  // 生成注册码
  create: async ctx => {
    const user = ctx.state.user;
    const body = ctx.request.body || {};
    let customer = null;
    if (body.customerId) {
      customer = await prisma.softwareCustomerV1.findUnique({ where: { id: String(body.customerId) } });
      if (!customer) {
        throw new BusinessError('NOT_FOUND', '关联的软件客户不存在');
      }
    }
    const machineCode = issueCore.normalizeMachineCode(body.machineCode || (customer && customer.machineCode) || '');
    const edition = Number(body.edition);
    if (!codec.VALID_EDITIONS.includes(edition)) {
      throw new BusinessError('VALIDATION_ERROR', '授权档位必须是 1(基础版)/2(标准版)/3(旗舰版)');
    }
    const days = body.days === undefined || body.days === null || body.days === '' ? 0 : Number(body.days);
    if (!Number.isInteger(days) || days < 0) {
      throw new BusinessError('VALIDATION_ERROR', '有效天数必须为不小于 0 的整数（0 表示永久）');
    }
    let expiryDay = 0;
    if (body.expiryDate) {
      const ms = Date.parse(`${String(body.expiryDate).trim()}T00:00:00Z`);
      if (!Number.isFinite(ms)) {
        throw new BusinessError('VALIDATION_ERROR', '到期日期格式不正确，应为 YYYY-MM-DD');
      }
      expiryDay = Math.floor(ms / 86400000);
    }
    const customerName = String(body.customerName || (customer && customer.customerName) || '').trim();
    const licenseCustomerId = await resolveLicenseCustomerId(body.licenseCustomerId);

    let issued;
    try {
      issued = issueCore.issue({
        machineCode,
        customerId: licenseCustomerId,
        customerName,
        days,
        expiryDay: expiryDay || undefined,
        edition,
        passphrase: process.env.QAXQJT_VENDOR_PASSPHRASE
      });
    } catch (e) {
      if (e.code === 'VENDOR_KEY_MISSING') {
        throw new BusinessError(
          'UNPROCESSABLE',
          '未配置厂商签名私钥：请设置环境变量 QAXQJT_VENDOR_KEY 指向私钥文件（加密私钥同时配置 QAXQJT_VENDOR_PASSPHRASE）后重启服务'
        );
      }
      if (e.code === 'VENDOR_KEY_INVALID') {
        throw new BusinessError('UNPROCESSABLE', `厂商签名私钥不可用：${e.message}`);
      }
      throw new BusinessError('VALIDATION_ERROR', e.message);
    }

    const row = await prisma.softwareLicenseCodeV1.create({
      data: {
        id: newId('slc'),
        codeNo: await generateCodeNo(),
        code: issued.code,
        customerId: customer ? customer.id : null,
        customerNo: customer ? customer.customerNo : '',
        customerName: customerName || (customer ? customer.customerName : ''),
        licenseCustomerId,
        machineCode: issued.machineCode,
        edition: issued.edition,
        editionName: issued.editionName,
        days,
        issueDay: issued.issueDay,
        expiryDay: issued.expiryDay,
        expiryDate: issued.expiryDay === 0 ? '永久' : issued.expiryDate,
        status: STATUS.ISSUED,
        remark: String(body.remark || '').trim(),
        createdBy: user.username,
        ts: BigInt(Date.now())
      }
    });
    await audit({
      ctx,
      module: 'license-codes',
      action: 'create',
      targetType: 'licenseCode',
      targetId: row.id,
      detail: {
        codeNo: row.codeNo,
        customerName: row.customerName,
        edition: row.editionName,
        days: row.days,
        expiryDate: row.expiryDate
      }
    });
    if (customer) {
      await writeFlowLog({
        customerId: customer.id,
        customerNo: customer.customerNo,
        node: 'payment_confirmed',
        status: 'done',
        operator: user.username,
        message: `已生成注册码 ${row.codeNo}（${row.editionName}，${row.days > 0 ? `${row.days}天` : '永久'}）`,
        detailJson: JSON.stringify({ codeNo: row.codeNo, edition: row.edition, expiryDate: row.expiryDate })
      });
    }
    created(ctx, rowView(row));
  },

  // 列表：生成时间 / 状态 / 关联用户 / 档位 / 关键字筛选 + 分页
  list: async ctx => {
    const { page, pageSize, skip, take } = parsePage(ctx.query);
    const q = ctx.query || {};
    const where = {};
    if (q.status && STATUS_TEXT[q.status]) {
      where.status = q.status;
    }
    if (q.edition && codec.VALID_EDITIONS.includes(Number(q.edition))) {
      where.edition = Number(q.edition);
    }
    if (q.customerId) {
      where.customerId = String(q.customerId);
    }
    if (q.dateFrom || q.dateTo) {
      where.createdAt = {};
      if (q.dateFrom) {
        where.createdAt.gte = new Date(`${q.dateFrom}T00:00:00.000Z`);
      }
      if (q.dateTo) {
        where.createdAt.lte = new Date(`${q.dateTo}T23:59:59.999Z`);
      }
    }
    const keyword = String(q.keyword || '').trim();
    if (keyword) {
      where.OR = ['codeNo', 'code', 'customerName', 'customerNo', 'machineCode', 'remark'].map(f => ({
        [f]: { contains: keyword }
      }));
    }
    const [total, rows] = await Promise.all([
      prisma.softwareLicenseCodeV1.count({ where }),
      prisma.softwareLicenseCodeV1.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take })
    ]);
    pagedSuccess(ctx, rows.map(rowView), total, page, pageSize);
  },

  detail: async ctx => {
    success(ctx, rowView(await mustGet(ctx.params.id)));
  },

  // 发放：组成文案并登记渠道/时间；实际唤起（mailto/QQ/复制）由前端完成
  send: async ctx => {
    const user = ctx.state.user;
    const body = ctx.request.body || {};
    const channel = String(body.channel || '').trim();
    if (!SEND_CHANNELS.includes(channel)) {
      throw new BusinessError('VALIDATION_ERROR', '无效的发放渠道');
    }
    const row = await mustGet(ctx.params.id);
    if (row.status === STATUS.VOID) {
      throw new BusinessError('UNPROCESSABLE', '该注册码已作废，不能发放');
    }
    if (row.status === STATUS.ACTIVATED) {
      throw new BusinessError('UNPROCESSABLE', '该注册码已激活，无需再次发放');
    }

    let target = String(body.target || '').trim();
    if (!target && channel === 'email' && row.customerId) {
      const cust = await prisma.softwareCustomerV1.findUnique({
        where: { id: row.customerId },
        select: { email: true }
      });
      target = (cust && cust.email) || '';
    }
    const message = buildSendMessage(row);
    const updated = await prisma.softwareLicenseCodeV1.update({
      where: { id: row.id },
      data: { status: STATUS.SENT, sentChannel: channel, sentAt: new Date() }
    });
    await audit({
      ctx,
      module: 'license-codes',
      action: 'send',
      targetType: 'licenseCode',
      targetId: row.id,
      detail: { codeNo: row.codeNo, channel, target: target || undefined }
    });
    if (row.customerId) {
      await writeFlowLog({
        customerId: row.customerId,
        customerNo: row.customerNo,
        node: 'delivered',
        status: 'done',
        operator: user.username,
        message: `注册码 ${row.codeNo} 已通过${CHANNEL_TEXT[channel]}渠道发放`,
        detailJson: JSON.stringify({ codeNo: row.codeNo, channel, target: target || undefined })
      });
    }
    success(ctx, {
      row: rowView(updated),
      message,
      // 前端唤起素材
      mailto:
        channel === 'email' && target
          ? `mailto:${encodeURIComponent(target)}?subject=${encodeURIComponent(`软件授权注册码（${row.editionName}）`)}&body=${encodeURIComponent(message)}`
          : '',
      qqLink:
        channel === 'qq' && target
          ? `https://wpa.qq.com/msgrd?v=3&uin=${encodeURIComponent(target)}&site=qq&menu=yes`
          : ''
    });
  },

  // 登记已激活（客户完成激活后由管理员回登，保证台账与实际一致）
  markActivated: async ctx => {
    const user = ctx.state.user;
    const row = await mustGet(ctx.params.id);
    if (row.status === STATUS.VOID) {
      throw new BusinessError('UNPROCESSABLE', '该注册码已作废');
    }
    if (row.status === STATUS.ACTIVATED) {
      throw new BusinessError('UNPROCESSABLE', '该注册码已是已激活状态');
    }
    const updated = await prisma.softwareLicenseCodeV1.update({
      where: { id: row.id },
      data: { status: STATUS.ACTIVATED, activatedAt: new Date() }
    });
    await audit({
      ctx,
      module: 'license-codes',
      action: 'mark_activated',
      targetType: 'licenseCode',
      targetId: row.id,
      detail: { codeNo: row.codeNo, operator: user.username }
    });
    success(ctx, rowView(updated));
  },

  // 作废（已激活的不允许作废）
  void: async ctx => {
    const user = ctx.state.user;
    const reason = String((ctx.request.body || {}).reason || '').trim();
    const row = await mustGet(ctx.params.id);
    if (row.status === STATUS.VOID) {
      throw new BusinessError('UNPROCESSABLE', '该注册码已是作废状态');
    }
    if (row.status === STATUS.ACTIVATED) {
      throw new BusinessError('UNPROCESSABLE', '该注册码已激活，不能作废；如确需停用请联系技术支撑');
    }
    const updated = await prisma.softwareLicenseCodeV1.update({
      where: { id: row.id },
      data: { status: STATUS.VOID, voidAt: new Date(), voidReason: reason || '管理员作废' }
    });
    await audit({
      ctx,
      module: 'license-codes',
      action: 'void',
      targetType: 'licenseCode',
      targetId: row.id,
      detail: { codeNo: row.codeNo, reason: reason || '管理员作废', operator: user.username }
    });
    success(ctx, rowView(updated));
  }
};

module.exports = licenseCodesController;
