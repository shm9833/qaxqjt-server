/*!
 * js/admin-pages/finance-ops.js
 * 财务中心扩展能力前端（I-03 / I-04 / I-06 / I-07 / I-10 / I-13）
 *
 * 覆盖后台财务页的 4 个新页签：
 *   科目账     试算平衡 + 科目余额 + 会计科目表
 *   税费       税率配置 + 计提 + 计提流水
 *   告警       账实差异告警概览 / 列表 / 认领 / 处置 / 忽略 + 手动巡检
 *   对账结算   银行流水导入 / 自动核销 / 对账单 + 分账结算单生成确认付款
 *   报表       报表生成 / 导出(CSV·HTML) / 推送 + 订阅管理 + 快照列表
 *
 * 设计要点：
 *   - 页签懒加载：首次切到该页签才拉数据，避免首屏请求膨胀
 *   - 全部走 API.get/post（统一鉴权 + 错误 toast）
 *   - 导出走后端统一口径（CSV 带 BOM、HTML 可打印），前端不再自行拼表
 */
(function () {
  'use strict';
  if (window.__finOpsLoaded) return;
  window.__finOpsLoaded = true;

  // 与 setup-guide.js 同因修复：api-request.js 暴露 window.QAXQJT_API，无 window.API 别名。
  // 旧代码 var API = window.API 会定格为 undefined，导致财务中心所有 API.post 调用失败。
  function _api() { return window.QAXQJT_API || window.API; }
  var API = {
    request: function () { var a = _api(); return a && a.request.apply(a, arguments); },
    get: function () { var a = _api(); return a && a.get.apply(a, arguments); },
    post: function () { var a = _api(); return a && a.post.apply(a, arguments); },
    put: function () { var a = _api(); return a && a.put.apply(a, arguments); },
    patch: function () { var a = _api(); return a && a.patch.apply(a, arguments); },
    del: function () { var a = _api(); return a && a.del.apply(a, arguments); }
  };
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  function T(msg, type) {
    try {
      if (window.QinApp && window.QinApp.Utils && window.QinApp.Utils.toast) {
        window.QinApp.Utils.toast(msg, type || 'info', 3200);
        return;
      }
    } catch (_) {}
    if (type === 'error') console.error('[finOps]', msg);
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(v) {
    var n = Number(v || 0);
    return '¥' + n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function rows(d) {
    if (Array.isArray(d)) return d;
    if (d && Array.isArray(d.items)) return d.items;
    return [];
  }

  // ─────────── 中文标签字典（后台全中文展示，界面不再出现英文字段值）───────────
  var ACCOUNT_TYPE = { asset: '资产类', liability: '负债类', equity: '所有者权益类', income: '收入类', cost: '成本类', expense: '费用类' };
  var DIRECTION = { debit: '借方', credit: '贷方' };
  var LEDGER_STATUS = { draft: '草稿', checked: '已复核', void: '已作废' };
  var ACCRUAL_STATUS = { draft: '草稿', pending: '待确认', confirmed: '已确认', posted: '已入账', void: '已作废' };
  var SETTLE_STATUS = { draft: '待确认', confirmed: '已确认', paying: '付款中', paid: '已付款', cancelled: '已取消' };
  var SEVERITY = { critical: '严重', warning: '警告', info: '提示' };
  var ALERT_STATUS = { open: '待处理', ack: '处理中', resolved: '已处置', ignored: '已忽略' };
  var RECON_STATUS = { balanced: '已平', diff: '有差异', draft: '草稿', matched: '已核销', pending: '待核销' };
  var REPORT_LABEL = {
    finance_summary: '财务收支月度汇总',
    trial_balance: '试算平衡表',
    receivables: '应收台账',
    settlement: '分账结算汇总',
    book_diff: '账实差异巡检'
  };
  var TAX_TYPE = {
    VAT_OUTPUT: '销项增值税', VAT: '销项增值税', vat_output: '销项增值税',
    SURCHARGE: '附加税费', surcharge: '附加税费',
    CIT: '企业所得税', cit: '企业所得税'
  };
  var VOUCHER_TYPE = { receipt: '收款', payment: '付款', transfer: '转账', adjustment: '调整' };
  var CH_LABEL = { email: '邮件', wecom: '企业微信', feishu: '飞书' };
  var PUSH_STATUS = { success: '已送达', failed: '失败', pending: '待发送', retry: '重试中' };

  function labelOf(map, v, fallback) {
    if (v == null || v === '') return fallback == null ? '—' : fallback;
    return map[v] || map[String(v).toUpperCase()] || String(v);
  }
  function lastMonth() {
    var d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - 1);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1);
  }
  function setText(sel, html) { var el = $(sel); if (el) el.innerHTML = html; }
  function loading(sel, cols) {
    setText(sel, '<tr><td colspan="' + cols + '" style="text-align:center;padding:24px;color:var(--text-light);">正在加载…</td></tr>');
  }

  // ─────────── 科目账（试算平衡 / 科目表）───────────
  var loaded = {};

  async function loadTrialBalance() {
    var month = ($('#foTbMonth') || {}).value || lastMonth();
    try {
      var tb = await API.get('/v1/fin/journals/trial-balance', { query: { fromDate: month + '-01' } });
      var bal = await API.get('/v1/fin/journals/balances', { query: { fromDate: month + '-01' } });
      var head = [
        { k: '借方发生额', v: money(tb.totalDebit), c: '#0F4C81' },
        { k: '贷方发生额', v: money(tb.totalCredit), c: '#166534' },
        { k: '差额', v: money((tb.totalDebit || 0) - (tb.totalCredit || 0)), c: '#b45309' },
        { k: '平衡', v: tb.balanced ? '是' : '否', c: tb.balanced ? '#166534' : '#b91c1c' }
      ];
      setText('#foTbHead', head.map(function (h) {
        return '<div style="background:#fafafa;border:1px solid var(--border-light);border-radius:10px;padding:12px 14px;">' +
          '<div style="font-size:.78rem;color:var(--text-light);">' + esc(h.k) + '</div>' +
          '<div style="font-size:1.3rem;font-weight:700;color:' + h.c + ';margin-top:4px;">' + esc(h.v) + '</div></div>';
      }).join(''));

      var note = $('#foTbNote');
      var bRows = (bal && bal.rows) || [];
      if (note) {
        if (!bRows.length) {
          note.style.display = 'block';
          note.textContent = '⚠️ 本期无复式分录数据，「平衡」为假性平衡（不构成校验通过）。分录由凭证创建时自动生成。';
        } else {
          note.style.display = 'none';
        }
      }
      var body = bRows.map(function (r) {
        return '<tr><td>' + esc(r.accountCode) + '</td><td>' + esc(r.accountName) + '</td>' +
          '<td style="text-align:right;">' + money(r.debit) + '</td>' +
          '<td style="text-align:right;">' + money(r.credit) + '</td>' +
          '<td style="text-align:right;">' + money(r.balance) + '</td></tr>';
      }).join('');
      setText('#foTbTbody', body || '<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-light);">本期暂无分录</td></tr>');
    } catch (e) {
      setText('#foTbTbody', '<tr><td colspan="5" style="text-align:center;padding:24px;color:#b91c1c;">加载失败：' + esc(e.message || e) + '</td></tr>');
    }
  }

  async function loadAccounts() {
    loading('#foAccTbody', 6);
    try {
      var list = await API.get('/v1/fin/accounts');
      var arr = Array.isArray(list) ? list : [];
      setText('#foAccTbody', arr.map(function (a) {
        return '<tr><td>' + esc(a.accountCode) + '</td><td>' + esc(a.accountName) + '</td>' +
          '<td>' + esc(labelOf(ACCOUNT_TYPE, a.accountType)) + '</td>' +
          '<td>' + esc(labelOf(DIRECTION, a.direction)) + '</td>' +
          '<td>' + esc(a.parentCode || '—') + '</td>' +
          '<td>' + (a.status === 'active' ? '启用' : '停用') + '</td></tr>';
      }).join('') || '<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-light);">暂无科目</td></tr>');
    } catch (e) {
      setText('#foAccTbody', '<tr><td colspan="6" style="text-align:center;padding:24px;color:#b91c1c;">加载失败</td></tr>');
    }
  }

  // ─────────── 税费 ───────────
  async function loadTaxConfig() {
    try {
      var cfg = await API.get('/v1/fin/tax/config');
      if ($('#foTaxVat')) $('#foTaxVat').value = cfg.VAT_OUTPUT_RATE != null ? cfg.VAT_OUTPUT_RATE : 0;
      if ($('#foTaxSur')) $('#foTaxSur').value = cfg.SURCHARGE_RATE != null ? cfg.SURCHARGE_RATE : 0;
      if ($('#foTaxExempt')) $('#foTaxExempt').value = cfg.TAX_EXEMPT_CATEGORIES || '';
    } catch (e) {
      T('税率配置加载失败：' + (e.message || e), 'error');
    }
  }

  async function loadAccruals() {
    loading('#foTaxTbody', 9);
    try {
      var d = await API.get('/v1/fin/tax/accruals', { query: { page: 1, pageSize: 100 } });
      var arr = rows(d);
      setText('#foTaxTbody', arr.map(function (r) {
        return '<tr><td>' + esc(r.accrualNo) + '</td><td>' + esc(r.taxPeriod) + '</td><td>' + esc(labelOf(TAX_TYPE, r.taxType, r.taxType === 'VAT_OUTPUT' ? '销项增值税' : r.taxType)) + '</td>' +
          '<td style="text-align:right;">' + money(r.baseAmount) + '</td>' +
          '<td style="text-align:right;">' + esc(r.taxRate) + '%</td>' +
          '<td style="text-align:right;">' + money(r.taxAmount) + '</td>' +
          '<td>' + esc(r.voucherNo || '—') + '</td><td>' + esc(r.taxVoucherNo || '—') + '</td>' +
          '<td>' + esc(labelOf(ACCRUAL_STATUS, r.status)) + '</td></tr>';
      }).join('') || '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-light);">暂无计提记录（税率未配置时计提关闭）</td></tr>');
    } catch (e) {
      setText('#foTaxTbody', '<tr><td colspan="9" style="text-align:center;padding:24px;color:#b91c1c;">加载失败</td></tr>');
    }
  }

  // ─────────── 告警 ───────────
  var ALERT_TYPE_LABEL = {
    diff_mismatch: '账实差异',
    journal_missing: '分录缺失',
    journal_unbalanced: '分录不平',
    tax_duplicate: '税费重复',
    stale_draft: '草稿未复核',
    recon_diff: '对账差异',
    split_inconsistent: '分账不自洽',
    voucher_flow_orphan: '凭证孤儿',
    refund_ledger_failed: '退款红冲失败',
    settlement_overdue: '结算逾期'
  };

  async function loadAlerts() {
    var filter = ($('#foAlertFilter') || {}).value || 'open';
    loading('#foAlertTbody', 8);
    try {
      var st = await API.get('/v1/fin/alerts/stats');
      var head = [
        { k: '待处理', v: st.open || 0, c: '#b45309' },
        { k: '严重', v: st.critical || 0, c: '#b91c1c' },
        { k: '警告', v: st.warning || 0, c: '#d97706' },
        { k: '累计', v: st.total || 0, c: '#0F4C81' }
      ];
      setText('#foAlertHead', head.map(function (h) {
        return '<div style="background:#fafafa;border:1px solid var(--border-light);border-radius:10px;padding:12px 14px;">' +
          '<div style="font-size:.78rem;color:var(--text-light);">' + esc(h.k) + '</div>' +
          '<div style="font-size:1.5rem;font-weight:700;color:' + h.c + ';margin-top:4px;">' + esc(h.v) + '</div></div>';
      }).join(''));

      var q = { page: 1, pageSize: 100 };
      if (filter) q.status = filter;
      var d = await API.get('/v1/fin/alerts', { query: q });
      var arr = rows(d);
      setText('#foAlertTbody', arr.map(function (a) {
        var sev = a.severity === 'critical' ? '#b91c1c' : (a.severity === 'warning' ? '#d97706' : '#0F4C81');
        var acts = '';
        if (a.status === 'open') acts += '<button class="btn btn-secondary" data-fo-act="ack" data-id="' + esc(a.id) + '">认领</button> ';
        if (a.status === 'open' || a.status === 'ack') acts += '<button class="btn" data-fo-act="resolve" data-id="' + esc(a.id) + '">处置</button> ';
        if (a.status !== 'resolved' && a.status !== 'ignored') acts += '<button class="btn btn-secondary" data-fo-act="ignore" data-id="' + esc(a.id) + '">忽略</button>';
        return '<tr><td><span style="color:' + sev + ';font-weight:700;">' + esc(labelOf(SEVERITY, a.severity)) + '</span></td>' +
          '<td>' + esc(ALERT_TYPE_LABEL[a.alertType] || a.alertType) + '</td>' +
          '<td title="' + esc(a.detail || '') + '">' + esc(a.title) + '</td>' +
          '<td style="text-align:right;">' + (a.amount != null ? money(a.amount) : '—') + '</td>' +
          '<td>' + esc(a.occurrences) + '</td>' +
          '<td>' + esc((a.lastSeenAt || '').slice(0, 16).replace('T', ' ')) + '</td>' +
          '<td>' + esc(labelOf(ALERT_STATUS, a.status)) + '</td><td>' + acts + '</td></tr>';
      }).join('') || '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-light);">当前无告警</td></tr>');
    } catch (e) {
      setText('#foAlertTbody', '<tr><td colspan="8" style="text-align:center;padding:24px;color:#b91c1c;">加载失败：' + esc(e.message || e) + '</td></tr>');
    }
  }

  // ─────────── 对账 ───────────
  function parseBankText(text) {
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line) return;
      var parts = line.split(/[,，\t]+/).map(function (s) { return s.trim(); });
      if (parts.length < 3) return;
      var d = parts[0];
      var dir = (parts[1] || 'in').toLowerCase() === 'out' ? 'out' : 'in';
      var amt = Number(parts[2]);
      if (!d || !isFinite(amt) || amt <= 0) return;
      out.push({ txnDate: d, direction: dir, amount: amt, counterparty: parts[3] || '', summary: parts[4] || '', bankRef: parts[5] || '' });
    });
    return out;
  }

  async function loadRecons() {
    loading('#foReconTbody', 9);
    try {
      var arr = await API.get('/v1/fin/recons');
      var list = Array.isArray(arr) ? arr : [];
      setText('#foReconTbody', list.map(function (r) {
        var diff = Number(r.reconDifference || 0);
        var c = Math.abs(diff) > 0.005 ? '#b91c1c' : '#166534';
        return '<tr><td>' + esc(r.reconNo) + '</td><td>' + esc(r.reconMonth) + '</td><td>' + esc(r.account) + '</td>' +
          '<td style="text-align:right;">' + money(r.bookBalance) + '</td>' +
          '<td style="text-align:right;">' + money(r.bankBalance) + '</td>' +
          '<td style="text-align:right;color:' + c + ';font-weight:700;">' + money(diff) + '</td>' +
          '<td>' + esc(r.matchedCount || 0) + '</td><td>' + esc(r.unmatchedCount || 0) + '</td>' +
          '<td>' + esc(labelOf(RECON_STATUS, r.reconStatus)) + '</td></tr>';
      }).join('') || '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-light);">暂无对账单</td></tr>');
    } catch (e) {
      setText('#foReconTbody', '<tr><td colspan="9" style="text-align:center;padding:24px;color:#b91c1c;">加载失败</td></tr>');
    }
  }

  async function loadSettlements() {
    loading('#foSettleTbody', 9);
    try {
      var arr = await API.get('/v1/fin/settlements');
      var list = Array.isArray(arr) ? arr : [];
      setText('#foSettleTbody', list.map(function (s) {
        var acts = '';
        if (s.status === 'draft') acts += '<button class="btn" data-fo-act="settle-confirm" data-id="' + esc(s.id) + '">确认</button> ';
        if (s.status === 'confirmed') acts += '<button class="btn" data-fo-act="settle-pay" data-id="' + esc(s.id) + '">执行付款</button> ';
        return '<tr><td>' + esc(s.settlementNo) + '</td><td>' + esc(s.period) + '</td>' +
          '<td style="text-align:right;">' + money(s.grossAmount) + '</td>' +
          '<td style="text-align:right;">' + money(s.feeAmount) + '</td>' +
          '<td style="text-align:right;">' + money(s.splitAmount) + '</td>' +
          '<td style="text-align:right;">' + money(s.netAmount) + '</td>' +
          '<td>' + esc(s.payeeName || '—') + '</td><td>' + esc(labelOf(SETTLE_STATUS, s.status)) + '</td><td>' + acts + '</td></tr>';
      }).join('') || '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-light);">暂无结算单</td></tr>');
    } catch (e) {
      setText('#foSettleTbody', '<tr><td colspan="9" style="text-align:center;padding:24px;color:#b91c1c;">加载失败</td></tr>');
    }
  }

  // ─────────── 报表 ───────────
  async function loadReports() {
    loading('#foRepTbody', 7);
    try {
      var arr = await API.get('/v1/fin/reports');
      var list = Array.isArray(arr) ? arr : [];
      setText('#foRepTbody', list.map(function (r) {
        var acts = '<button class="btn btn-secondary" data-fo-act="rep-push" data-id="' + esc(r.id) + '">推送</button>';
        return '<tr><td>' + esc(r.title || labelOf(REPORT_LABEL, r.reportKey, r.reportKey)) + '</td><td>' + esc(r.period) + '</td>' +
          '<td style="text-align:right;">' + esc(r.rowCount) + '</td>' +
          '<td title="' + esc(r.checksum) + '">' + esc(String(r.checksum || '').slice(0, 12)) + '…</td>' +
          '<td>' + esc((r.generatedAt || '').slice(0, 16).replace('T', ' ')) + '</td>' +
          '<td>' + (r.pushedAt ? esc((r.pushedAt || '').slice(0, 16).replace('T', ' ')) : '未推送') + '</td>' +
          '<td>' + acts + '</td></tr>';
      }).join('') || '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-light);">暂无报表快照</td></tr>');
    } catch (e) {
      setText('#foRepTbody', '<tr><td colspan="7" style="text-align:center;padding:24px;color:#b91c1c;">加载失败</td></tr>');
    }
  }

  async function loadSubscriptions() {
    loading('#foSubTbody', 5);
    try {
      var arr = await API.get('/v1/fin/reports/subscriptions');
      var list = Array.isArray(arr) ? arr : [];
      var CH_LABEL = { email: '邮件', wecom: '企业微信', feishu: '飞书' };
      setText('#foSubTbody', list.map(function (s) {
        return '<tr><td>' + esc(labelOf(REPORT_LABEL, s.reportKey, s.reportKey)) + '</td><td>' + esc(CH_LABEL[s.channel] || s.channel) + '</td>' +
          '<td>' + esc(s.target) + '</td><td>' + (s.enabled ? '启用' : '停用') + '</td>' +
          '<td><button class="btn btn-secondary" data-fo-act="sub-toggle" data-id="' + esc(s.id) + '" data-enabled="' + esc(s.enabled) + '">切换</button></td></tr>';
      }).join('') || '<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-light);">暂无订阅</td></tr>');
    } catch (e) {
      setText('#foSubTbody', '<tr><td colspan="5" style="text-align:center;padding:24px;color:#b91c1c;">加载失败</td></tr>');
    }
  }

  // ─────────── 税率口径（小微企业预设）───────────
  var taxProfilesCache = [];

  async function loadTaxProfiles() {
    var box = $('#foTaxProfiles');
    if (box) box.innerHTML = '<div style="color:#999;padding:12px;">加载口径中…</div>';
    try {
      var r = await API.get('/v1/fin/tax/profiles');
      var d = r && r.data ? r.data : r;
      taxProfilesCache = (d && d.profiles) || [];
      var now = labelOf({ micro_small: '小型微利企业（小规模·减按1%）', small_scale: '小规模纳税人（3%）', general_taxpayer: '一般纳税人（6%）', exempt: '免税口径', custom: '自定义' }, d && d.profile);
      var nowEl = $('#foTaxProfileNow');
      if (nowEl) nowEl.textContent = '当前生效：' + now;
      if (!box) return;
      box.innerHTML = taxProfilesCache.map(function (p) {
        var on = d && d.profile === p.key;
        return '<div style="border:1px solid ' + (on ? '#166534' : 'var(--border-light)') + ';border-radius:10px;padding:12px 14px;background:' + (on ? '#f0fdf4' : '#fafafa') + ';">' +
          '<div style="font-weight:600;font-size:.9rem;margin-bottom:4px;">' + esc(p.label) + (on ? ' <span style="font-size:.72rem;color:#166534;background:#dcfce7;padding:1px 6px;border-radius:3px;">生效中</span>' : '') + '</div>' +
          '<div style="font-size:.8rem;color:#555;">增值税 ' + esc(p.vatRate) + '% · 附加税 ' + esc(p.surchargeRate) + '% · 企业所得税 ' + esc(p.citRate) + '%</div>' +
          '<div style="font-size:.76rem;color:#999;margin-top:6px;line-height:1.6;">' + esc(p.note) + '</div>' +
          '<button class="btn btn-secondary" style="margin-top:8px;padding:4px 10px;font-size:.78rem;" data-tax-profile="' + esc(p.key) + '">' + (on ? '重新套用' : '套用此口径') + '</button>' +
          '</div>';
      }).join('');
    } catch (e) {
      if (box) box.innerHTML = '<div style="color:#b91c1c;padding:12px;">加载失败：' + esc(e.message || e) + '</div>';
    }
  }

  // ─────────── 计提确认清单（待计提的收入凭证）───────────
  async function loadAccrueCandidates() {
    loading('#foAccTbody', 9);
    try {
      var month = ($('#foAccMonth') || {}).value || lastMonth();
      var r = await API.get('/v1/fin/tax/accrue-candidates', { query: { period: month } });
      var d = r && r.data ? r.data : r;
      var list = (d && d.rows) || [];
      setText('#foAccPending', (d && d.pendingCount) || 0);
      setText('#foAccTax', money((d && d.pendingTax) || 0));
      if (!list.length) {
        setText('#foAccTbody', '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-light);">本期无收入凭证</td></tr>');
        return;
      }
      setText('#foAccTbody', list.map(function (r2) {
        var can = r2.canAccrue;
        return '<tr>' +
          '<td style="text-align:center;">' + (can ? '<input type="checkbox" data-acc-pick="' + esc(r2.voucherNo) + '" />' : '') + '</td>' +
          '<td>' + esc(r2.voucherNo) + '</td>' +
          '<td>' + esc(String(r2.voucherDate || '').slice(0, 10)) + '</td>' +
          '<td>' + esc(r2.summary || '—') + '</td>' +
          '<td style="text-align:right;">' + money(r2.grossAmount) + '</td>' +
          '<td style="text-align:right;">' + money(r2.estimatedVat) + '</td>' +
          '<td style="text-align:right;">' + money(r2.estimatedSurcharge) + '</td>' +
          '<td>' + (r2.accrued ? '<span style="color:#166534;">已计提</span><div style="font-size:.72rem;color:#999;">' + esc(r2.accrualNo || '') + '</div>' : (can ? '待计提' : '税率未配置')) + '</td>' +
          '<td>' + (can ? '<button class="btn" style="padding:3px 9px;font-size:.78rem;" data-acc-confirm="' + esc(r2.voucherNo) + '">确认计提</button>' : '—') + '</td>' +
          '</tr>';
      }).join(''));
    } catch (e) {
      setText('#foAccTbody', '<tr><td colspan="9" style="text-align:center;padding:24px;color:#b91c1c;">加载失败：' + esc(e.message || e) + '</td></tr>');
    }
  }

  // ─────────── 草稿凭证待复核 ───────────
  async function loadStaleDrafts() {
    loading('#foStaleTbody', 8);
    try {
      var days = Number(($('#foStaleDays') || {}).value || 3);
      var r = await API.get('/v1/fin/ledger/stale-drafts', { query: { days: days } });
      var d = r && r.data ? r.data : r;
      var list = (d && d.items) || [];
      setText('#foStaleCount', (d && d.total) || 0);
      setText('#foStaleAmount', money((d && d.amountTotal) || 0));
      if (!list.length) {
        setText('#foStaleTbody', '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-light);">没有超期未复核的草稿凭证</td></tr>');
        return;
      }
      setText('#foStaleTbody', list.map(function (v) {
        var amt = Number(v.debitAmount || 0) > 0 ? v.debitAmount : v.creditAmount;
        return '<tr>' +
          '<td style="text-align:center;"><input type="checkbox" data-stale-pick="' + esc(v.id) + '" data-vno="' + esc(v.voucherNo) + '" /></td>' +
          '<td>' + esc(v.voucherNo) + '</td>' +
          '<td>' + esc(String(v.voucherDate || '').slice(0, 10)) + '</td>' +
          '<td>' + esc(v.voucherCategory || '—') + '</td>' +
          '<td>' + esc(v.summary || '—') + '</td>' +
          '<td style="text-align:right;">' + money(amt) + '</td>' +
          '<td style="text-align:right;color:#b45309;font-weight:600;">' + esc(v.staleDays) + ' 天</td>' +
          '<td><button class="btn" style="padding:3px 9px;font-size:.78rem;" data-stale-check="' + esc(v.id) + '">复核</button></td>' +
          '</tr>';
      }).join(''));
    } catch (e) {
      setText('#foStaleTbody', '<tr><td colspan="8" style="text-align:center;padding:24px;color:#b91c1c;">加载失败：' + esc(e.message || e) + '</td></tr>');
    }
  }

  // ─────────── 单据 ↔ 凭证关联 ───────────
  async function loadDocLinkCoverage() {
    try {
      var r = await API.get('/v1/fin/doc-links/coverage');
      var d = r && r.data ? r.data : r;
      var by = (d && d.byType) || {};
      var parts = Object.keys(by).map(function (k) { return esc(by[k].label) + ' ' + esc(by[k].count); });
      var el = $('#foLinkCoverage');
      if (el) {
        el.innerHTML = '已关联：' + (parts.length ? parts.join(' · ') : '暂无') +
          ' ｜ 带订单号的凭证 ' + esc((d && d.vouchersWithOrder) || 0) + ' / ' + esc((d && d.vouchersTotal) || 0) + ' 张';
      }
    } catch (e) {
      var el2 = $('#foLinkCoverage');
      if (el2) el2.textContent = '覆盖率加载失败：' + (e.message || e);
    }
  }

  async function queryDocLinks() {
    var docType = ($('#foLinkType') || {}).value || 'order';
    var docNo = String(($('#foLinkNo') || {}).value || '').trim();
    if (!docNo) { T('请输入业务单号', 'error'); return; }
    loading('#foLinkTbody', 8);
    try {
      var r = await API.get('/v1/fin/doc-links', { query: { docType: docType, docNo: docNo } });
      var d = r && r.data ? r.data : r;
      var list = (d && d.items) || [];
      if (!list.length) {
        setText('#foLinkTbody', '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-light);">该单据暂无关联凭证（可点击「补建历史关联」尝试自动关联）</td></tr>');
        return;
      }
      setText('#foLinkTbody', list.map(function (it) {
        var v = it.voucher || {};
        return '<tr><td>' + esc(it.voucherNo) + '</td>' +
          '<td>' + esc(String(v.voucherDate || '').slice(0, 10)) + '</td>' +
          '<td>' + esc(labelOf(VOUCHER_TYPE, v.voucherType)) + '</td>' +
          '<td>' + esc(v.voucherCategory || '—') + '</td>' +
          '<td>' + esc(v.summary || '—') + '</td>' +
          '<td style="text-align:right;">' + money(v.debitAmount) + '</td>' +
          '<td style="text-align:right;">' + money(v.creditAmount) + '</td>' +
          '<td>' + esc(labelOf(LEDGER_STATUS, v.status)) + '</td></tr>';
      }).join(''));
    } catch (e) {
      setText('#foLinkTbody', '<tr><td colspan="8" style="text-align:center;padding:24px;color:#b91c1c;">查询失败：' + esc(e.message || e) + '</td></tr>');
    }
  }

  // ─────────── 事件绑定 ───────────
  function bind() {
    var on = function (sel, ev, fn) { var el = $(sel); if (el) el.addEventListener(ev, fn); };

    on('#foTbRefresh', 'click', function () { loadTrialBalance(); loadAccounts(); });

    on('#foTaxSave', 'click', async function () {
      try {
        await API.patch('/v1/fin/tax/config', {
          VAT_OUTPUT_RATE: Number(($('#foTaxVat') || {}).value || 0),
          SURCHARGE_RATE: Number(($('#foTaxSur') || {}).value || 0),
          TAX_EXEMPT_CATEGORIES: String(($('#foTaxExempt') || {}).value || '')
        });
        T('✅ 税率配置已保存', 'success');
        loadTaxConfig();
      } catch (e) {
        T('❌ 保存失败：' + (e.message || e), 'error');
      }
    });

    on('#foTaxAccrue', 'click', async function () {
      var no = String(($('#foTaxVoucher') || {}).value || '').trim();
      if (!no) { T('请输入凭证号', 'error'); return; }
      try {
        var r = await API.post('/v1/fin/tax/accrue', { voucherNo: no });
        if (r && r.synced === 1) T('✅ 已计提，税额 ' + money(r.taxAmount), 'success');
        else if (r && r.skipped === 'already_accrued') T('⚠️ 该凭证已计提过（幂等拦截，未重复计提）', 'warning');
        else T('ℹ️ 未计提：' + (r && r.skipped ? r.skipped : '未知原因'), 'info');
        loadAccruals();
      } catch (e) {
        T('❌ 计提失败：' + (e.message || e), 'error');
      }
    });

    // 税率口径 / 计提确认 / 草稿复核 / 单据关联（0024 新增入口）
    on('#foAccRefresh', 'click', loadAccrueCandidates);
    on('#foAccMonth', 'change', loadAccrueCandidates);
    on('#foAccAll', 'change', function () {
      var on = this.checked;
      $$('#foAccTbody [data-acc-pick]').forEach(function (el) { el.checked = on; });
    });
    on('#foStaleRefresh', 'click', loadStaleDrafts);
    on('#foStaleDays', 'change', loadStaleDrafts);
    on('#foStaleAll', 'change', function () {
      var on = this.checked;
      $$('#foStaleTbody [data-stale-pick]').forEach(function (el) { el.checked = on; });
    });
    on('#foLinkQuery', 'click', queryDocLinks);
    on('#foLinkNo', 'keydown', function (e) { if (e.key === 'Enter') queryDocLinks(); });

    on('#foAccBatch', 'click', async function () {
      var picked = $$('#foAccTbody [data-acc-pick]').filter(function (el) { return el.checked; }).map(function (el) { return el.getAttribute('data-acc-pick'); });
      if (!picked.length) { T('请先勾选要计提的凭证', 'error'); return; }
      if (!window.confirm('确认对 ' + picked.length + ' 张收入凭证计提税费？计提后不可撤销（幂等，不会重复计提）。')) return;
      var ok = 0, dup = 0, fail = 0;
      for (var i = 0; i < picked.length; i++) {
        try {
          var r = await API.post('/v1/fin/tax/accrue', { voucherNo: picked[i] });
          if (r && r.synced === 1) ok++;
          else if (r && r.skipped === 'already_accrued') dup++;
          else fail++;
        } catch (e) { fail++; }
      }
      T('计提完成：成功 ' + ok + '，已计提跳过 ' + dup + '，失败 ' + fail, fail ? 'warning' : 'success');
      loadAccrueCandidates(); loadAccruals();
    });

    on('#foStaleCheck', 'click', async function () {
      var ids = $$('#foStaleTbody [data-stale-pick]').filter(function (el) { return el.checked; }).map(function (el) { return el.getAttribute('data-stale-pick'); });
      if (!ids.length) { T('请先勾选要复核的草稿凭证', 'error'); return; }
      if (!window.confirm('确认复核 ' + ids.length + ' 张草稿凭证？复核后状态变为「已复核」，不可撤回。')) return;
      try {
        var r = await API.post('/v1/fin/ledger/check-batch', { ids: ids });
        var d = r && r.data ? r.data : r;
        T('复核完成：成功 ' + ((d && d.checked) || 0) + '，失败 ' + ((d && d.failed) || 0), (d && d.failed) ? 'warning' : 'success');
        loadStaleDrafts(); loadAlerts();
      } catch (e) { T('❌ 批量复核失败：' + (e.message || e), 'error'); }
    });

    on('#foLinkBackfill', 'click', async function () {
      if (!window.confirm('将扫描历史凭证并按订单号 / 批次号补建关联，是否继续？')) return;
      try {
        var r = await API.post('/v1/fin/doc-links/backfill', { limit: 300 });
        var d = r && r.data ? r.data : r;
        T('补建完成：扫描 ' + ((d && d.scanned) || 0) + '，新建关联 ' + ((d && d.linked) || 0), 'success');
        loadDocLinkCoverage();
      } catch (e) { T('❌ 补建失败：' + (e.message || e), 'error'); }
    });

    // 表格内按钮委托（0024 新增动作）
    document.addEventListener('click', async function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-tax-profile],[data-acc-confirm],[data-stale-check]') : null;
      if (!el) return;
      try {
        if (el.hasAttribute('data-tax-profile')) {
          var key = el.getAttribute('data-tax-profile');
          if (!window.confirm('套用该税率口径会覆盖当前销项税率与附加税率，是否继续？')) return;
          var pr = await API.post('/v1/fin/tax/profile', { profile: key });
          var pd = pr && pr.data ? pr.data : pr;
          T('✅ 已套用口径，增值税 ' + ((pd && pd.config && pd.config.VAT_OUTPUT_RATE) || 0) + '%', 'success');
          loadTaxProfiles(); loadTaxConfig();
        } else if (el.hasAttribute('data-acc-confirm')) {
          var vno = el.getAttribute('data-acc-confirm');
          var r2 = await API.post('/v1/fin/tax/accrue', { voucherNo: vno });
          if (r2 && r2.synced === 1) T('✅ 已计提 ' + vno + '，税额 ' + money(r2.taxAmount), 'success');
          else if (r2 && r2.skipped === 'already_accrued') T('⚠️ 该凭证已计提（幂等拦截）', 'warning');
          else T('ℹ️ 未计提：' + (r2 && r2.skipped ? r2.skipped : '未知原因'), 'info');
          loadAccrueCandidates(); loadAccruals();
        } else if (el.hasAttribute('data-stale-check')) {
          var id = el.getAttribute('data-stale-check');
          if (!window.confirm('确认复核该凭证？复核后不可撤回。')) return;
          var r3 = await API.post('/v1/fin/ledger/check-batch', { ids: [id] });
          var d3 = r3 && r3.data ? r3.data : r3;
          if (d3 && d3.checked) T('✅ 已复核', 'success');
          else T('⚠️ ' + ((d3 && d3.failed && d3.failed[0] && d3.failed[0].reason) || '复核失败'), 'warning');
          loadStaleDrafts(); loadAlerts();
        }
      } catch (err) {
        T('❌ 操作失败：' + (err.message || err), 'error');
      }
    });

    on('#foAlertRefresh', 'click', loadAlerts);
    on('#foAlertFilter', 'change', loadAlerts);
    on('#foAuditRun', 'click', async function () {
      T('巡检执行中…', 'info');
      try {
        var r = await API.post('/v1/fin/audit/run', {});
        T('✅ 巡检完成：命中 ' + (r.checked || 0) + ' 项，新增告警 ' + (r.raised || 0) + ' 条，自动关闭 ' + (r.resolved || 0) + ' 条', 'success');
        loadAlerts();
      } catch (e) {
        T('❌ 巡检失败：' + (e.message || e), 'error');
      }
    });

    on('#foReconImport', 'click', async function () {
      var rowsIn = parseBankText(($('#foReconInput') || {}).value);
      if (!rowsIn.length) { T('未解析到有效流水（每行：日期,方向,金额,对方,摘要）', 'error'); return; }
      try {
        var r = await API.post('/v1/fin/recons/import', {
          account: String(($('#foReconAccount') || {}).value || '').trim() || undefined,
          rows: rowsIn
        });
        T('✅ 导入完成：新增 ' + r.created + ' 条，跳过重复 ' + r.skipped + ' 条', 'success');
      } catch (e) {
        T('❌ 导入失败：' + (e.message || e), 'error');
      }
    });

    on('#foReconMatch', 'click', async function () {
      try {
        var r = await API.post('/v1/fin/recons/match', {
          account: String(($('#foReconAccount') || {}).value || '').trim() || undefined
        });
        T('✅ 核销完成：匹配 ' + r.matched + ' 笔，未匹配 ' + r.unmatched + ' 笔', 'success');
      } catch (e) {
        T('❌ 核销失败：' + (e.message || e), 'error');
      }
    });

    on('#foReconGen', 'click', async function () {
      var month = ($('#foReconMonth') || {}).value;
      if (!month) { T('请选择对账月份', 'error'); return; }
      try {
        var r = await API.post('/v1/fin/recons/generate', {
          month: month,
          account: String(($('#foReconAccount') || {}).value || '').trim() || undefined
        });
        T('✅ 对账单已生成：差异 ' + money(r.recon.reconDifference), 'success');
        loadRecons();
      } catch (e) {
        T('❌ 生成失败：' + (e.message || e), 'error');
      }
    });

    on('#foSettleGen', 'click', async function () {
      var month = ($('#foSettleMonth') || {}).value;
      if (!month) { T('请选择结算期间', 'error'); return; }
      try {
        var r = await API.post('/v1/fin/settlements/generate', {
          period: month,
          payeeName: String(($('#foSettlePayee') || {}).value || '').trim() || undefined
        });
        T(r.created ? '✅ 结算单已生成' : 'ℹ️ 该期间结算单已存在', r.created ? 'success' : 'info');
        loadSettlements();
      } catch (e) {
        T('❌ 生成失败：' + (e.message || e), 'error');
      }
    });

    on('#foRepGen', 'click', async function () {
      var key = ($('#foRepKey') || {}).value;
      var month = ($('#foRepMonth') || {}).value || lastMonth();
      try {
        var r = await API.post('/v1/fin/reports/' + key + '/generate', { period: month });
        T('✅ 报表已生成：' + r.rowCount + ' 行', 'success');
        loadReports();
      } catch (e) {
        T('❌ 生成失败：' + (e.message || e), 'error');
      }
    });

    on('#foRepExportCsv', 'click', function () { exportReport('csv'); });
    on('#foRepExportHtml', 'click', function () { exportReport('html'); });

    on('#foRepPush', 'click', async function () {
      var key = ($('#foRepKey') || {}).value;
      var month = ($('#foRepMonth') || {}).value || lastMonth();
      try {
        var gen = await API.post('/v1/fin/reports/' + key + '/generate', { period: month });
        var r = await API.post('/v1/fin/reports/snapshot/' + gen.id + '/push', {});
        if (r.pushed) T('✅ 已推送给 ' + r.targets.length + ' 个收件人', 'success');
        else T('⚠️ 未推送：' + (r.error || '无订阅者或 SMTP 未配置'), 'warning');
        loadReports();
      } catch (e) {
        T('❌ 推送失败：' + (e.message || e), 'error');
      }
    });

    on('#foSubSave', 'click', async function () {
      var key = ($('#foSubKey') || {}).value;
      var channel = ($('#foSubChannel') || {}).value || 'email';
      var target = String(($('#foSubTarget') || {}).value || '').trim();
      if (!target) { T(channel === 'wecom' ? '请输入企微 Webhook 地址' : '请输入接收邮箱', 'error'); return; }
      if (channel === 'email' && target.indexOf('@') < 0) {
        T('邮箱格式不正确', 'error'); return;
      }
      try {
        await API.post('/v1/fin/reports/subscriptions', { reportKey: key, channel: channel, target: target, enabled: true });
        T('✅ 订阅已保存', 'success');
        var ti = $('#foSubTarget'); if (ti) ti.value = '';
        loadSubscriptions();
      } catch (e) {
        T('❌ 保存失败：' + (e.message || e), 'error');
      }
    });

    // ── 财务配置页签 ──
    on('#foCfgSave', 'click', saveFinanceConfig);
    on('#foCfgTestEmail', 'click', function () { testPush('email'); });
    on('#foCfgTestWecom', 'click', function () { testPush('wecom'); });
    on('#foCfgTestFeishu', 'click', function () { testPush('feishu'); });
    // 敏感配置「清除」：清空输入框 → 保存时后端按 clear:true 真正删除该项
    document.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-cfg-clear]') : null;
      if (!btn) return;
      var key = btn.getAttribute('data-cfg-clear');
      var input = document.querySelector('#foCfgItems [data-cfg="' + key + '"]');
      if (input) { input.value = ''; input.focus(); }
      T('已清空「' + key + '」，点「保存配置」后生效', 'info');
    });
    on('#foPushRefresh', 'click', function () { loadPushLogs(); });
    on('#foPushKind', 'change', function () { pushPage = 1; loadPushLogs(); });
    on('#foPushStatus', 'change', function () { pushPage = 1; loadPushLogs(); });
    on('#foMailDiag', 'click', runMailDiagnose);

    // 推送日志表格委托：重试 / 翻页
    document.addEventListener('click', async function (e) {
      var retryBtn = e.target && e.target.closest ? e.target.closest('[data-push-retry]') : null;
      if (retryBtn) {
        var rid = retryBtn.getAttribute('data-push-retry');
        try {
          await API.post('/v1/fin/push-logs/' + rid + '/retry', {});
          T('✅ 已重试', 'success');
        } catch (err) {
          T('❌ 重试失败：' + (err.message || err), 'error');
        }
        loadPushLogs();
        return;
      }
      var pageBtn = e.target && e.target.closest ? e.target.closest('[data-push-page]') : null;
      if (pageBtn) {
        pushPage = Number(pageBtn.getAttribute('data-push-page')) || 1;
        loadPushLogs();
      }
    });

    // 表格内按钮委托
    document.addEventListener('click', async function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-fo-act]') : null;
      if (!btn) return;
      var act = btn.getAttribute('data-fo-act');
      var id = btn.getAttribute('data-id');
      try {
        if (act === 'ack') {
          await API.post('/v1/fin/alerts/' + id + '/ack', {});
          T('✓ 已认领', 'success'); loadAlerts();
        } else if (act === 'resolve') {
          var note = window.prompt('处置说明：', '') || '';
          await API.post('/v1/fin/alerts/' + id + '/resolve', { resolution: note });
          T('✓ 已处置', 'success'); loadAlerts();
        } else if (act === 'ignore') {
          var rsn = window.prompt('忽略原因：', '') || '';
          await API.post('/v1/fin/alerts/' + id + '/ignore', { reason: rsn });
          T('✓ 已忽略', 'success'); loadAlerts();
        } else if (act === 'settle-confirm') {
          await API.post('/v1/fin/settlements/' + id + '/confirm', {});
          T('✓ 结算单已确认', 'success'); loadSettlements();
        } else if (act === 'settle-pay') {
          if (!window.confirm('确认执行付款？将生成付款凭证并计入应付账款。')) return;
          await API.post('/v1/fin/settlements/' + id + '/pay', {});
          T('✅ 付款已执行', 'success'); loadSettlements();
        } else if (act === 'rep-push') {
          var pr = await API.post('/v1/fin/reports/snapshot/' + id + '/push', {});
          if (pr.pushed) T('✅ 已推送', 'success');
          else T('⚠️ 未推送：' + (pr.error || '无订阅者'), 'warning');
          loadReports();
        }
      } catch (err) {
        T('❌ 操作失败：' + (err.message || err), 'error');
      }
    });
  }

  // 用令牌把导出文件拉成 blob 再触发浏览器下载（锚点直连无法带 Bearer）
  function downloadExported(fileName) {
    var cfg = window.QAXQJT_API_CONFIG || {};
    var url = (typeof cfg.resolveUrl === 'function' ? cfg.resolveUrl : function (p) { return p; })('/v1/fin/reports/export-file/' + encodeURIComponent(fileName));
    var token = typeof cfg.getAccessToken === 'function' ? cfg.getAccessToken() : null;
    return fetch(url, { headers: token ? { Authorization: 'Bearer ' + token } : {} })
      .then(function (res) {
        if (!res.ok) throw new Error('下载失败 HTTP ' + res.status);
        return res.blob();
      })
      .then(function (blob) {
        var a = document.createElement('a');
        var objUrl = URL.createObjectURL(blob);
        a.href = objUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(objUrl); a.remove(); }, 1200);
      });
  }

  function exportReport(format) {
    var key = ($('#foRepKey') || {}).value;
    var month = ($('#foRepMonth') || {}).value || lastMonth();
    API.get('/v1/fin/reports/' + key + '/export', { query: { period: month, format: format } })
      .then(function (r) {
        if (!r || !r.filePath) { T('导出失败', 'error'); return; }
        T('✅ 已生成：' + r.fileName + '（' + (r.size || 0) + ' 字节），开始下载…', 'success');
        downloadExported(r.fileName).catch(function (e) { T('文件已生成但下载失败：' + (e.message || e) + '；可重新点击导出', 'error'); });
      })
      .catch(function (e) { T('❌ 导出失败：' + (e.message || e), 'error'); });
  }

  // ─────────── 财务配置与推送日志（补建 G2 / G3）───────────
  var cfgState = { items: {} };

  var CFG_FIELD_HINT = {
    FINANCE_ALERT_EMAILS: '多个邮箱用逗号分隔',
    FINANCE_ALERT_WECOM_WEBHOOK: '留空则使用通用告警 Webhook',
    FINANCE_FEISHU_WEBHOOK: '通用飞书机器人地址，账务专用项留空时回落至此',
    FINANCE_ALERT_FEISHU_WEBHOOK: '留空则使用通用飞书 Webhook；建议在机器人安全设置中开启 IP 白名单',
    FINANCE_FEISHU_SECRET: '通用飞书机器人「签名校验」密钥；机器人未开启签名校验时留空',
    FINANCE_ALERT_FEISHU_SECRET: '账务飞书机器人「签名校验」密钥（专用，优先于通用项）；报 sign match fail 时必填',
    FINANCE_VAT_OUTPUT_RATE: '0-1 之间的小数，如 0.06；0 = 关闭计提',
    FINANCE_ALERT_LEVEL: 'info / warning / critical',
    FINANCE_REPORT_PUSH_HOUR: '0–23，默认 1 点',
    FINANCE_REPORT_PUSH_MINUTE: '0–59，默认 17 分（刻意避开 00/30 整点与半点，降低平台限流丢消息风险）'
  };

  async function loadFinanceConfig() {
    var box = $('#foCfgItems');
    if (box) box.innerHTML = '<div style="color:#999;padding:16px;">加载中…</div>';
    try {
      var r = await API.get('/v1/fin/config');
      var data = (r && r.data) || r || {};
      var items = data.items || {};
      cfgState.items = items;

      var chEl = $('#foCfgChannels');
      if (chEl) {
        var chs = data.channels || [];
        var CH_LABEL = { email: '邮件', wecom: '企业微信', feishu: '飞书' };
        chEl.innerHTML = chs.length
          ? chs.map(function (c) {
              return '<span style="display:inline-block;background:#dcfce7;color:#166534;border-radius:4px;padding:2px 8px;margin-right:6px;font-size:.82rem;">' +
                esc(CH_LABEL[c] || c) + '</span>';
            }).join('')
          : '<span style="color:#b45309;">暂无可用通道（请先配置 SMTP、企微或飞书 Webhook）</span>';
      }

      if (!box) return;
      if (!Object.keys(items).length) {
        box.innerHTML = '<div style="color:#999;padding:16px;">暂无配置项</div>';
        return;
      }
      box.innerHTML = Object.keys(items).map(function (key) {
        var it = items[key] || {};
        var v = it.value;
        var input;
        if (it.type === 'boolean') {
          var on = String(v) === '1' || String(v) === 'true';
          input = '<select class="form-control" data-cfg="' + esc(key) + '" data-type="boolean">' +
            '<option value="1"' + (on ? ' selected' : '') + '>开启</option>' +
            '<option value="0"' + (!on ? ' selected' : '') + '>关闭</option></select>';
        } else {
          input = '<input class="form-control" type="text" data-cfg="' + esc(key) + '" data-type="' + esc(it.type || 'string') + '" value="' + esc(v == null ? '' : v) + '" placeholder="' + esc(it.secret ? (it.configured ? '（已配置；清空本框再保存＝删除该项）' : '（未配置，填写后保存生效）') : (it.placeholder || '')) + '">';
          if (it.secret && it.configured) {
            input += ' <button type="button" class="btn btn-secondary btn-sm" data-cfg-clear="' + esc(key) + '" title="清空后点保存即可删除该敏感配置">清除</button>';
          }
        }
        return '<div style="border:1px solid var(--border-light);border-radius:8px;padding:12px 14px;background:#fafafa;">' +
          '<div style="font-weight:600;font-size:.88rem;margin-bottom:4px;">' + esc(it.label || key) +
          (it.configured ? ' <span style="font-size:.72rem;color:#166534;background:#dcfce7;padding:1px 6px;border-radius:3px;">已配置</span>' : '') +
          '</div>' +
          '<div style="font-size:.78rem;color:var(--text-light);margin-bottom:8px;">' + esc(it.desc || '') + '</div>' +
          input +
          (CFG_FIELD_HINT[key] ? '<div style="font-size:.74rem;color:#999;margin-top:4px;">' + esc(CFG_FIELD_HINT[key]) + '</div>' : '') +
          '</div>';
      }).join('');
    } catch (e) {
      if (box) box.innerHTML = '<div style="color:#b91c1c;padding:16px;">加载失败：' + esc(e.message || e) + '</div>';
    }
  }

  async function saveFinanceConfig() {
    var payload = {};
    $$('#foCfgItems [data-cfg]').forEach(function (el) {
      var key = el.getAttribute('data-cfg');
      var type = el.getAttribute('data-type');
      payload[key] = type === 'boolean' ? el.value : el.value;
    });
    try {
      var r = await API.put('/v1/fin/config', { items: payload });
      var saved = (r && r.data && r.data.saved) || [];
      T('✅ 已保存 ' + saved.length + ' 项配置', 'success');
      loadFinanceConfig();
    } catch (e) {
      T('❌ 保存失败：' + (e.message || e), 'error');
    }
  }

  // ─────────── 邮件通道诊断（AUTH_FAILED 535 处置入口）───────────
  async function runMailDiagnose() {
    var box = $('#foMailDiagBox');
    if (box) box.innerHTML = '<span style="color:#666;">诊断中…</span>';
    try {
      var r = await API.get('/v1/fin/config/mail-diagnose');
      var d = (r && r.data) ? r.data : r;
      var acc = (d && d.account) || {};
      var rows = [
        '<div><b>发信账号</b>：' + esc(acc.user || '未配置') + ' @ ' + esc(acc.host || '-') + ':' + esc(acc.port || '-') + (acc.secure ? '（SSL 直连）' : '') + '</div>',
        '<div><b>可用状态</b>：' +
          (d && d.authSuspect
            ? '<span style="color:#b91c1c;font-weight:700;">配置齐全但认证失败（535）</span>'
            : d && d.ready
              ? '<span style="color:#166534;font-weight:700;">已就绪</span>'
              : '<span style="color:#b91c1c;font-weight:700;">未就绪</span>') +
          (d && d.readyText ? '（' + esc(d.readyText) + '）' : '') +
          ' ｜ 告警邮件通道：' + (d && d.recipientsConfigured ? '已启用' : '<span style="color:#b45309;">未启用（收件人为空或 SMTP 未配置）</span>') + '</div>',
        '<div><b>近 30 天失败次数</b>：' + esc((d && d.recentFailCount) || 0) + '</div>'
      ];
      if (d && d.lastFailure) {
        rows.push('<div><b>最近失败</b>：' + esc(String(d.lastFailure.at || '').slice(0, 19).replace('T', ' ')) +
          ' · ' + esc(d.lastFailure.subject || '-') + '<div style="color:#991b1b;word-break:break-all;font-size:0.82rem;margin-top:2px;">' + esc(d.lastFailure.error || '') + '</div></div>');
      }
      if (d && d.lastSuccess) {
        rows.push('<div><b>最近成功</b>：' + esc(String(d.lastSuccess.at || '').slice(0, 19).replace('T', ' ')) + ' · ' + esc(d.lastSuccess.subject || '-') + '</div>');
      }
      if (d && d.hint) {
        rows.push('<div style="margin-top:8px;background:#fef3c7;border-left:4px solid #f59e0b;padding:10px 12px;border-radius:4px;color:#78350f;">' +
          '<b>处置建议</b>：' + esc(d.hint) + '</div>');
      }
      rows.push('<div style="margin-top:8px;font-size:0.8rem;color:#666;">配置位置：' + esc((d && d.configLocation) || '') + '</div>');
      if (box) box.innerHTML = rows.join('');
    } catch (e) {
      if (box) box.innerHTML = '<span style="color:#b91c1c;">诊断失败：' + esc(e.message || e) + '</span>';
    }
  }

  async function testPush(channel) {
    // 关键：失败时必须把服务端返回的原始原因直接摆出来（535 / 19021 各自给中文处置），
    // 不能只提示「请查看推送日志」——运维/业务方不会去日志里挖根因。
    var label = channel === 'email' ? '邮件' : (channel === 'wecom' ? '企微' : '飞书');
    T('正在发送测试' + label + '推送…', 'info');
    try {
      var r = await API.post('/v1/fin/config/test-push', { channel: channel });
      var d = (r && r.data) ? r.data : (r || {});
      var ok = !!d.ok;
      if (ok) {
        T('✅ 测试' + label + '推送已成功送达', 'success');
      } else {
        var reason = String(d.error || '').trim();
        var tip = '';
        if (/535|AUTH_FAILED|authentication/i.test(reason)) {
          tip = '　→ 163 邮箱须用「客户端授权码」（不是登录密码）：系统配置 → 邮件通知 → SMTP 授权码 重填后再点本按钮';
        } else if (/19021|sign match fail/i.test(reason)) {
          tip = '　→ 飞书机器人已开「签名校验」：把安全设置里的 Secret 填到 飞书消息中心 → ① Webhook 与签名（它是一串字符，不是 Webhook 地址）';
        } else if (!reason) {
          reason = '服务端未返回原因';
        }
        T('❌ 测试' + label + '推送失败：' + reason + tip, 'error');
        if (channel === 'email') runMailDiagnose(); // 失败即把原始报错 + 处置建议铺到诊断卡片
      }
      loadPushLogs();
    } catch (e) {
      T('❌ 测试失败：' + (e.message || e), 'error');
      if (channel === 'email') runMailDiagnose();
    }
  }

  var pushPage = 1;
  async function loadPushLogs() {
    loading('#foPushTbody', 9);
    try {
      var kind = ($('#foPushKind') || {}).value || '';
      var status = ($('#foPushStatus') || {}).value || '';
      var q = { page: pushPage, pageSize: 50 };
      if (kind) q.kind = kind;
      if (status) q.status = status;
      var r = await API.get('/v1/fin/push-logs', { query: q });
      var list = rows(r && r.data ? r.data : r);
      var total = (r && r.data && r.data.total) || (r && r.total) || list.length;
      if (!list.length) {
        setText('#foPushTbody', '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-light);">暂无推送记录</td></tr>');
      } else {
        setText('#foPushTbody', list.map(function (row) {
          var st = row.status || '';
          var color = st === 'success' ? '#166534' : (st === 'failed' ? '#b91c1c' : '#b45309');
          var bg = st === 'success' ? '#dcfce7' : (st === 'failed' ? '#fee2e2' : '#fef3c7');
          var dt = row.updatedAt ? new Date(row.updatedAt).toLocaleString('zh-CN') : '-';
          return '<tr>' +
            '<td style="font-size:.8rem;">' + esc(dt) + '</td>' +
            '<td>' + esc(row.kind === 'report' ? '报表' : '告警') + '</td>' +
            '<td>' + esc(CH_LABEL[row.channel] || row.channel || '-') + '</td>' +
            '<td style="font-size:.78rem;word-break:break-all;max-width:160px;">' + esc(row.target || '-') + '</td>' +
            '<td style="font-size:.8rem;max-width:220px;overflow:hidden;text-overflow:ellipsis;" title="' + esc(row.subject || '') + '">' + esc(row.subject || '-') + '</td>' +
            '<td><span style="background:' + bg + ';color:' + color + ';padding:2px 7px;border-radius:4px;font-size:.78rem;">' + esc(st === 'success' ? '已送达' : st === 'failed' ? '失败' : '待发送') + '</span></td>' +
            '<td style="text-align:center;">' + esc(row.attempt == null ? 0 : row.attempt) + '</td>' +
            '<td style="font-size:.76rem;color:#991b1b;max-width:200px;word-break:break-all;">' + esc(row.error || '-') + '</td>' +
            '<td>' + (st === 'failed'
              ? '<button class="btn btn-secondary" style="padding:3px 9px;font-size:.78rem;" data-push-retry="' + esc(row.id) + '">重试</button>'
              : '-') + '</td>' +
            '</tr>';
        }).join(''));
      }
      var pager = $('#foPushPager');
      if (pager) {
        pager.innerHTML = '<span style="font-size:.8rem;color:var(--text-light);">共 ' + total + ' 条 · 第 ' + pushPage + ' 页</span>' +
          (pushPage > 1 ? ' <button class="btn btn-secondary" style="padding:3px 9px;font-size:.78rem;" data-push-page="' + (pushPage - 1) + '">上一页</button>' : '') +
          ((pushPage * 50) < total ? ' <button class="btn btn-secondary" style="padding:3px 9px;font-size:.78rem;" data-push-page="' + (pushPage + 1) + '">下一页</button>' : '');
      }
    } catch (e) {
      setText('#foPushTbody', '<tr><td colspan="9" style="text-align:center;padding:24px;color:#b91c1c;">加载失败：' + esc(e.message || e) + '</td></tr>');
    }
  }

  // 页签懒加载
  var LOADERS = {
    '科目账': function () { loadTrialBalance(); loadAccounts(); },
    '税费': function () { loadTaxConfig(); loadAccruals(); loadTaxProfiles(); loadAccrueCandidates(); },
    '告警': function () { loadAlerts(); loadStaleDrafts(); },
    '对账结算': function () { loadRecons(); loadSettlements(); loadDocLinkCoverage(); },
    '报表': function () { loadReports(); loadSubscriptions(); },
    '配置': function () { loadFinanceConfig(); loadPushLogs(); }
  };

  function init() {
    var m = $('#foTbMonth'); if (m) m.value = lastMonth();
    var rm = $('#foReconMonth'); if (rm) rm.value = lastMonth();
    var sm = $('#foSettleMonth'); if (sm) sm.value = lastMonth();
    var pm = $('#foRepMonth'); if (pm) pm.value = lastMonth();
    var am = $('#foAccMonth'); if (am) am.value = lastMonth();
    bind();
    // 注入页签点击钩子：首次激活时懒加载
    $$('.tab-item').forEach(function (item) {
      item.addEventListener('click', function () {
        var tab = item.getAttribute('data-tab');
        if (!tab || loaded[tab]) return;
        loaded[tab] = true;
        var fn = LOADERS[tab];
        if (fn) { try { fn(); } catch (e) { console.warn('[finOps]', e); } }
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
