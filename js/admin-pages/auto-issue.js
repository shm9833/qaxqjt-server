/* auto-issue.js -- 自动发码监控页（供应商侧）
 * 列表筛选（支付/发码/邮件/告警状态 + 关键字 + 生成时间区间）→ 详情（全字段 + 节点日志 + 注册码明文）
 * → 确认收款 / 重试发码发信 / 标记告警已处理 / 关闭订单
 * 依赖：api-config.js（QAXQJT_API_CONFIG），会话存于 localStorage.qaxqjt_admin_session
 */
(function () {
  'use strict';

  var ADMIN_STORAGE_KEY = 'qaxqjt_admin_session';
  var LOGOUT_BLACKLIST_KEY = 'qaxqjt_admin_logout_blacklist';
  var API_BASE = '/v1/self-orders';
  var MAX_MAIL_RETRY = 5; // 与后端 SOFTWARE_SELF_ORDER_MAX_RETRY 默认值保持一致，仅用于展示重试进度

  // ---------------------------------------------------------------- 会话与角色
  var currentSession = null;
  try { currentSession = JSON.parse(localStorage.getItem(ADMIN_STORAGE_KEY) || 'null'); } catch (e) {}
  if (!currentSession || !currentSession.expiresAt || Date.now() > currentSession.expiresAt) {
    try { window.location.replace('login.html'); } catch (e) {}
    return;
  }
  function roleLevel(role) {
    var map = { super_admin: 999, admin: 999, ops: 800, director: 700, finance_checker: 600, finance_maker: 550, finance_cashier: 520, finance_view: 510, finance_admin: 500, finance: 500, staff: 100, employee: 100 };
    return map[role] || 100;
  }
  var userLevel = roleLevel(currentSession.role);
  if (userLevel < 500) { try { window.location.replace('index.html'); } catch (e) {} return; }
  var canWrite = userLevel >= 800;
  // 与后端 FINANCE_ROLES 口径一致：财务/管理员可人工确认收款
  var canFinance = canWrite || ['finance_admin', 'finance_cashier'].indexOf(currentSession.role) >= 0;

  // 菜单权限过滤
  try {
    document.querySelectorAll('.admin-menu-item[data-role-level]').forEach(function (el) {
      var need = parseInt(el.getAttribute('data-role-level'), 10) || 100;
      if (userLevel < need) el.style.display = 'none';
    });
  } catch (e) {}

  // ---------------------------------------------------------------- 顶栏行为
  function initUserInfo() {
    var name = currentSession.name || '管理员';
    var roleName = currentSession.roleName || '管理员';
    var username = currentSession.username || 'a';
    var initial = name.charAt(0) || username.charAt(0).toUpperCase();
    var avatar = document.getElementById('userAvatar'); if (avatar) avatar.textContent = initial;
    function setT(id, v) { var el = document.getElementById(id); if (el) el.textContent = v; }
    setT('userName', name); setT('userRole', roleName); setT('dhName', name);
  }
  initUserInfo();

  var userDropdown = document.getElementById('userDropdown');
  var userToggle = document.getElementById('userToggle');
  if (userToggle) userToggle.addEventListener('click', function (e) { e.stopPropagation(); userDropdown.classList.toggle('open'); });
  document.addEventListener('click', function (e) { if (userDropdown && !userDropdown.contains(e.target)) userDropdown.classList.remove('open'); });

  function logout() {
    if (!window.confirm('确定要退出登录吗？')) return;
    try {
      var curSessId = currentSession.id || null;
      if (curSessId) {
        var blackList = [];
        try { blackList = JSON.parse(localStorage.getItem(LOGOUT_BLACKLIST_KEY) || '[]'); } catch (_) {}
        blackList.push({ id: curSessId, ts: Date.now() });
        if (blackList.length > 100) blackList = blackList.slice(-100);
        try { localStorage.setItem(LOGOUT_BLACKLIST_KEY, JSON.stringify(blackList)); } catch (_) {}
      }
    } catch (_) {}
    localStorage.removeItem(ADMIN_STORAGE_KEY);
    try { window.location.replace('login.html'); } catch (_) {}
  }
  var l1 = document.getElementById('logoutBtnSidebar'); if (l1) l1.addEventListener('click', logout);
  var l2 = document.getElementById('logoutBtnDropdown'); if (l2) l2.addEventListener('click', logout);

  var sidebar = document.getElementById('adminSidebar');
  var overlay = document.getElementById('sidebarOverlay');
  var toggle = document.getElementById('sidebarToggle');
  if (toggle) toggle.addEventListener('click', function () {
    if (sidebar.classList.contains('mobile-open')) { sidebar.classList.remove('mobile-open'); overlay.classList.remove('active'); }
    else { sidebar.classList.add('mobile-open'); overlay.classList.add('active'); }
  });
  if (overlay) overlay.addEventListener('click', function () { sidebar.classList.remove('mobile-open'); overlay.classList.remove('active'); });
  window.toggleFullscreen = function () {
    if (!document.fullscreenElement) { document.documentElement.requestFullscreen && document.documentElement.requestFullscreen(); }
    else { document.exitFullscreen && document.exitFullscreen(); }
  };

  // ---------------------------------------------------------------- Toast
  function showToast(msg, type) {
    var t = document.getElementById('aiToast');
    if (!t) { alert(msg); return; }
    t.textContent = msg;
    t.className = type || 'info';
    t.style.display = 'block';
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.style.display = 'none'; }, 2800);
  }

  // ---------------------------------------------------------------- API
  function apiUrl(path) {
    if (window.QAXQJT_API_CONFIG && typeof QAXQJT_API_CONFIG.resolveUrl === 'function') return QAXQJT_API_CONFIG.resolveUrl(path);
    return path;
  }
  function getToken() {
    if (window.QAXQJT_API_CONFIG && typeof QAXQJT_API_CONFIG.getAccessToken === 'function') return QAXQJT_API_CONFIG.getAccessToken();
    return currentSession.accessToken || currentSession.token || '';
  }
  /* 统一响应包：成功 { ok:true, data, meta }，失败 { ok:false, error:{ code, message } }；
   * 同时兼容 { code, message, data } 形式，便于后续网关切换 */
  function api(method, path, body) {
    return fetch(apiUrl(path), {
      method: method,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getToken() },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      if (r.status === 401) {
        try { window.location.replace('login.html'); } catch (_) {}
        var e401 = new Error('登录已过期，请重新登录');
        e401.status = 401;
        throw e401;
      }
      return r.text().then(function (txt) {
        var j = {};
        try { j = txt ? JSON.parse(txt) : {}; } catch (err) { j = {}; }
        var code = j.code;
        var okFlag = (j.ok !== false) && (code === undefined || code === null || code === 0 || code === 200 || code === 'OK' || code === 'SUCCESS');
        if (r.status >= 400) okFlag = false;
        if (!okFlag) {
          var e = new Error(j.message || (j.error && j.error.message) || ('请求失败（HTTP ' + r.status + '）'));
          e.code = code || (j.error && j.error.code);
          e.status = r.status;
          throw e;
        }
        return j;
      });
    });
  }
  function errText(e) {
    if (!e) return '操作失败';
    if (e.status === 403 || e.code === 'FORBIDDEN') return '当前账号无此操作权限';
    return e.message || '操作失败';
  }

  // ---------------------------------------------------------------- 展示辅助
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtTime(s) { if (!s) return '—'; var d = new Date(s); return isNaN(d) ? '—' : d.toLocaleString('zh-CN', { hour12: false }); }
  function fmtMoney(fen) { var n = Number(fen); if (!isFinite(n)) n = 0; return (n / 100).toFixed(2); }
  function badge(text, cls) { return '<span class="badge ' + (cls || 'badge-secondary') + '">' + esc(text || '—') + '</span>'; }

  var PAY_TEXT = { pending: ['待支付', 'badge-warning'], paid: ['已支付', 'badge-success'], closed: ['已关闭', 'badge-secondary'] };
  var ISSUE_TEXT = { pending: ['待发码', 'badge-secondary'], issued: ['已发码', 'badge-success'], failed: ['发码失败', 'badge-danger'] };
  var MAIL_TEXT = { pending: ['待发送', 'badge-secondary'], sent: ['已发送', 'badge-success'], failed: ['发送失败', 'badge-danger'], skipped: ['未配置邮件', 'badge-warning'] };
  var ALERT_TEXT = { none: ['无告警', 'badge-secondary'], raised: ['已告警', 'badge-danger'], acknowledged: ['已确认', 'badge-gold'] };
  function payBadge(s) { var m = PAY_TEXT[s] || [s, 'badge-secondary']; return badge(m[0], m[1]); }
  function issueBadge(s) { var m = ISSUE_TEXT[s] || [s, 'badge-secondary']; return badge(m[0], m[1]); }
  function mailBadge(s) { var m = MAIL_TEXT[s] || [s, 'badge-secondary']; return badge(m[0], m[1]); }
  function alertBadge(s) { var m = ALERT_TEXT[s] || [s, 'badge-secondary']; return badge(m[0], m[1]); }

  function qs(params) {
    var out = [];
    for (var k in params) {
      if (!Object.prototype.hasOwnProperty.call(params, k)) continue;
      var v = params[k];
      if (v === undefined || v === null || v === '') continue;
      out.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    }
    return out.join('&');
  }
  function val(id) { var el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; }

  // ---------------------------------------------------------------- 状态
  var state = { page: 1, pageSize: 20, total: 0, list: [], loading: false, detailId: null, detailData: null };

  function collectFilters() {
    return {
      payStatus: val('fPayStatus'),
      issueStatus: val('fIssueStatus'),
      mailStatus: val('fMailStatus'),
      alertStatus: val('fAlertStatus'),
      keyword: val('fKeyword'),
      dateFrom: val('fDateFrom'),
      dateTo: val('fDateTo')
    };
  }

  // ---------------------------------------------------------------- 列表
  function loadList() {
    if (state.loading) return;
    state.loading = true;
    var params = { page: state.page, pageSize: state.pageSize };
    var f = collectFilters();
    for (var k in f) { if (f[k]) params[k] = f[k]; }

    api('GET', API_BASE + '?' + qs(params)).then(function (j) {
      var d = j.data;
      var list = Array.isArray(d) ? d : ((d && d.list) || []);
      var meta = j.meta || (d && d.meta) || {};
      var total = meta.total !== undefined && meta.total !== null ? meta.total : (d && d.total);
      state.list = list;
      state.total = Number(total === undefined || total === null ? list.length : total) || 0;
      renderRows();
      renderPager();
      state.loading = false;
    }, function (e) {
      state.loading = false;
      state.list = [];
      state.total = 0;
      var tbody = document.getElementById('aiTbody');
      tbody.innerHTML = '<tr><td colspan="10" class="ai-empty">加载失败：' + esc(errText(e)) + '</td></tr>';
      renderPager();
      showToast(errText(e), 'error');
    });
  }

  function rowHtml(o) {
    var id = esc(o.id);
    var ops = '<button class="btn btn-secondary btn-sm" data-act="detail" data-id="' + id + '">详情</button>';
    if (o.payStatus === 'pending' && canFinance) {
      ops += '<button class="btn btn-primary btn-sm" data-act="confirm" data-id="' + id + '">确认收款</button>';
    }
    if ((o.issueStatus === 'failed' || o.mailStatus === 'failed' || o.alertStatus === 'raised') && canWrite) {
      ops += '<button class="btn btn-primary btn-sm" data-act="retry" data-id="' + id + '">重试</button>';
    }
    if (o.alertStatus === 'raised' && canWrite) {
      ops += '<button class="btn btn-secondary btn-sm" data-act="ack" data-id="' + id + '">标记告警已处理</button>';
    }
    if (o.payStatus === 'pending' && canWrite) {
      ops += '<button class="btn btn-danger btn-sm" data-act="close" data-id="' + id + '">关闭订单</button>';
    }

    var mailCell = mailBadge(o.mailStatus);
    if (Number(o.mailAttempts) > 0) {
      mailCell += '<span class="ai-sub">重试 ' + Number(o.mailAttempts) + '/' + MAX_MAIL_RETRY + '</span>';
    }

    return '<tr data-id="' + id + '">' +
      '<td><span class="ai-mono ai-ellipsis" title="' + esc(o.orderNo) + '">' + esc(o.orderNo) + '</span>' +
        (o.contactName ? '<span class="ai-sub">' + esc(o.contactName) + '</span>' : '') + '</td>' +
      '<td><span class="ai-mono ai-ellipsis" title="' + esc(o.machineCode) + '">' + esc(o.machineCode) + '</span></td>' +
      '<td><span class="ai-ellipsis" title="' + esc(o.contactEmail) + '">' + esc(o.contactEmail) + '</span></td>' +
      '<td>' + esc(o.editionName || ('档位 ' + (o.edition || '—'))) +
        '<span class="ai-sub">¥' + fmtMoney(o.amountFen) + '</span></td>' +
      '<td>' + payBadge(o.payStatus) + '</td>' +
      '<td>' + issueBadge(o.issueStatus) + '</td>' +
      '<td>' + mailCell + '</td>' +
      '<td>' + alertBadge(o.alertStatus) + '</td>' +
      '<td>' + fmtTime(o.createdAt) + '</td>' +
      '<td class="ai-actions-cell">' + ops + '</td>' +
      '</tr>';
  }

  function renderRows() {
    var tbody = document.getElementById('aiTbody');
    if (!state.list.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="ai-empty">暂无符合条件的订单</td></tr>';
      return;
    }
    var html = '';
    for (var i = 0; i < state.list.length; i++) html += rowHtml(state.list[i]);
    tbody.innerHTML = html;
  }

  function renderPager() {
    var pageCount = Math.max(1, Math.ceil(state.total / state.pageSize) || 1);
    document.getElementById('pgInfo').textContent = '共 ' + state.total + ' 条 · 第 ' + state.page + ' / ' + pageCount + ' 页';
    document.getElementById('pgPrev').disabled = state.page <= 1;
    document.getElementById('pgNext').disabled = state.page >= pageCount;
  }

  // ---------------------------------------------------------------- 统计卡片（全部基于列表接口 total，不新增接口）
  function countOf(params) {
    var p = { page: 1, pageSize: 1 };
    for (var k in params) { if (params[k]) p[k] = params[k]; }
    return api('GET', API_BASE + '?' + qs(p)).then(function (j) {
      var meta = j.meta || {};
      if (meta.total !== undefined && meta.total !== null) return Number(meta.total) || 0;
      var d = j.data;
      if (Array.isArray(d)) return d.length;
      return Number(d && d.total) || 0;
    }, function () { return null; });
  }
  function setStat(id, v) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = (v === null || v === undefined) ? '—' : String(v);
  }
  function loadStats() {
    setStat('stPending', '…'); setStat('stFailed', '…'); setStat('stSent', '…'); setStat('stAlerted', '…');
    Promise.all([
      countOf({ payStatus: 'pending' }),
      countOf({ issueStatus: 'failed' }),
      countOf({ mailStatus: 'failed' }),
      countOf({ issueStatus: 'failed', mailStatus: 'failed' }),
      countOf({ mailStatus: 'sent' }),
      countOf({ alertStatus: 'raised' })
    ]).then(function (r) {
      var both = r[3] === null ? 0 : r[3];
      var failed = (r[1] === null && r[2] === null) ? null : ((r[1] || 0) + (r[2] || 0) - both);
      setStat('stPending', r[0]);
      setStat('stFailed', failed);
      setStat('stSent', r[4]);
      setStat('stAlerted', r[5]);
    });
  }

  // ---------------------------------------------------------------- 操作
  function findRow(id) {
    for (var i = 0; i < state.list.length; i++) if (String(state.list[i].id) === String(id)) return state.list[i];
    return null;
  }

  function doConfirmPaid(o) {
    if (!window.confirm('确认已收到订单 ' + o.orderNo + ' 的款项？\n确认后将立即签发注册码并发送邮件。')) return;
    var payRef = window.prompt('请输入收款凭证号 / 备注（可选，留空直接点“确定”）：', '');
    if (payRef === null) return;
    var body = {};
    if (payRef && payRef.trim()) body.payRef = payRef.trim();
    api('POST', API_BASE + '/' + encodeURIComponent(o.id) + '/confirm-paid', body).then(function (j) {
      var d = j.data || {};
      if (d.mailStatus === 'sent') showToast('已确认收款，注册码邮件已发送', 'success');
      else showToast('已确认收款，发码流程已启动', 'success');
      loadAll();
    }, function (e) { showToast(errText(e), 'error'); });
  }

  function doRetry(o) {
    if (!window.confirm('确定重新执行该订单的发码 / 发信？\n订单号：' + o.orderNo)) return;
    api('POST', API_BASE + '/' + encodeURIComponent(o.id) + '/retry', {}).then(function (j) {
      var d = j.data || {};
      if (d.mailStatus === 'sent') showToast('重试成功，注册码邮件已发送', 'success');
      else if (d.issueStatus === 'issued') showToast('注册码已签发，邮件待发送，请稍后重试', 'warn');
      else showToast('重试已执行，请查看详情日志', 'info');
      loadAll();
    }, function (e) { showToast(errText(e), 'error'); });
  }

  function doAck(o) {
    if (!window.confirm('确定将该订单的告警标记为已处理？\n订单号：' + o.orderNo)) return;
    api('POST', API_BASE + '/' + encodeURIComponent(o.id) + '/ack-alert', {}).then(function () {
      showToast('告警已标记为已处理', 'success');
      loadAll();
    }, function (e) { showToast(errText(e), 'error'); });
  }

  function doClose(o) {
    if (!window.confirm('确定关闭该订单？\n关闭后客户将无法继续支付。\n订单号：' + o.orderNo)) return;
    api('POST', API_BASE + '/' + encodeURIComponent(o.id) + '/close', {}).then(function () {
      showToast('订单已关闭', 'success');
      loadAll();
    }, function (e) { showToast(errText(e), 'error'); });
  }

  // ---------------------------------------------------------------- 详情弹窗
  function openModal(id) {
    var el = document.getElementById(id);
    if (el) el.classList.add('open');
  }
  function closeModal(id) {
    var el = document.getElementById(id);
    if (el) el.classList.remove('open');
  }
  document.querySelectorAll('[data-close]').forEach(function (btn) {
    btn.addEventListener('click', function () { closeModal(btn.getAttribute('data-close')); });
  });
  document.querySelectorAll('.ai-modal-backdrop').forEach(function (bd) {
    bd.addEventListener('click', function (e) { if (e.target === bd) bd.classList.remove('open'); });
  });

  function dRow(k, v) { return '<div class="row"><span class="k">' + esc(k) + '</span><span class="v">' + (v === undefined || v === null || v === '' ? '—' : v) + '</span></div>'; }

  function renderDetail(o, logs) {
    var html = '';

    html += '<div class="ai-detail-sec"><h4>基本信息</h4><div class="ai-detail-grid">' +
      dRow('订单号', '<code>' + esc(o.orderNo) + '</code>') +
      dRow('订单状态', payBadge(o.payStatus) + ' ' + issueBadge(o.issueStatus) + ' ' + mailBadge(o.mailStatus) + ' ' + alertBadge(o.alertStatus)) +
      dRow('客户名称', esc(o.contactName)) +
      dRow('联系邮箱', esc(o.contactEmail)) +
      dRow('联系电话', esc(o.contactPhone)) +
      dRow('机器码', '<span class="ai-mono">' + esc(o.machineCode) + '</span>') +
      dRow('客户 IP', esc(o.clientIp)) +
      dRow('备注', esc(o.remark)) +
      '</div></div>';

    html += '<div class="ai-detail-sec"><h4>档位与支付</h4><div class="ai-detail-grid">' +
      dRow('授权档位', esc(o.editionName || ('档位 ' + o.edition))) +
      dRow('订单金额', '¥' + fmtMoney(o.amountFen)) +
      dRow('有效期天数', o.days ? esc(o.days) + ' 天' : '—') +
      dRow('支付渠道', esc(o.payChannel)) +
      dRow('支付状态', payBadge(o.payStatus)) +
      dRow('支付时间', fmtTime(o.paidAt)) +
      dRow('确认人', esc(o.paidConfirmBy)) +
      dRow('微信交易号', esc(o.payTxnId)) +
      dRow('收款凭证号', esc(o.payRef)) +
      dRow('客户声明时间', fmtTime(o.claimAt)) +
      dRow('创建时间', fmtTime(o.createdAt)) +
      dRow('支付截止', fmtTime(o.expiresAt)) +
      '</div></div>';

    html += '<div class="ai-detail-sec"><h4>发码与邮件</h4><div class="ai-detail-grid">' +
      dRow('发码状态', issueBadge(o.issueStatus)) +
      dRow('发码尝试', o.issueAttempts === undefined ? '—' : esc(o.issueAttempts) + ' 次') +
      dRow('注册码 ID', esc(o.licenseCodeId)) +
      dRow('邮件状态', mailBadge(o.mailStatus)) +
      dRow('邮件尝试', o.mailAttempts === undefined ? '—' : esc(o.mailAttempts) + '/' + MAX_MAIL_RETRY) +
      dRow('发送时间', fmtTime(o.mailSentAt)) +
      dRow('邮件 MessageId', esc(o.mailMessageId)) +
      dRow('下次重试', fmtTime(o.nextRetryAt)) +
      dRow('最后错误', esc(o.lastError)) +
      '</div></div>';

    html += '<div class="ai-detail-sec"><h4>告警</h4><div class="ai-detail-grid">' +
      dRow('告警状态', alertBadge(o.alertStatus)) +
      dRow('告警原因', esc(o.alertReason)) +
      '</div></div>';

    html += '<div class="ai-detail-sec"><h4>注册码</h4>';
    html += '<div class="ai-hint">明文仅后台可见，客户侧通过邮件获取；请勿通过截图、聊天等方式外发。</div>';
    if (o.licenseCode) {
      html += '<div class="ai-code-box"><code id="detailCode">' + esc(o.licenseCode) + '</code>' +
        '<button class="btn btn-primary btn-sm" id="btnCopyCode">复制注册码</button></div>';
    } else if (o.hasLicenseCode) {
      html += '<div class="ai-hint">该订单已生成注册码，但详情未回传明文，请通过邮件补发或重试。</div>';
    } else {
      html += '<div class="ai-hint">该订单尚未生成注册码。</div>';
    }
    html += '</div>';

    html += '<div class="ai-detail-sec"><h4>节点日志（最近 200 条）</h4>';
    if (!logs || !logs.length) {
      html += '<div class="ai-empty">暂无日志</div>';
    } else {
      html += '<div class="ai-timeline">';
      for (var i = 0; i < logs.length; i++) {
        var lg = logs[i] || {};
        var lv = lg.level === 'error' ? 'error' : (lg.level === 'warn' ? 'warn' : 'info');
        html += '<div class="ai-log-item ' + lv + '">' +
          '<div class="ai-log-head">' + esc(lg.message || '') + '</div>' +
          '<div class="ai-log-meta">' + fmtTime(lg.createdAt) + ' · ' + esc(lg.node || '—') +
            (lg.operator ? ' · ' + esc(lg.operator) : '') + '</div>';
        if (lg.detail !== undefined && lg.detail !== null && lg.detail !== '') {
          var dt = typeof lg.detail === 'string' ? lg.detail : JSON.stringify(lg.detail);
          html += '<div class="ai-log-detail">' + esc(dt) + '</div>';
        }
        html += '</div>';
      }
      html += '</div>';
    }
    html += '</div>';

    var body = document.getElementById('detailBody');
    body.innerHTML = html;

    var copyBtn = document.getElementById('btnCopyCode');
    if (copyBtn) copyBtn.addEventListener('click', function () { copyText(o.licenseCode, '注册码已复制'); });
  }

  function copyText(text, okMsg) {
    if (!text) { showToast('没有可复制的内容', 'warn'); return; }
    var done = function () { showToast(okMsg || '已复制', 'success'); };
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { showToast('复制失败，请手动选择复制', 'error'); }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  }

  function openDetail(id) {
    state.detailId = id;
    document.getElementById('detailTitle').textContent = '订单详情';
    document.getElementById('detailBody').innerHTML = '<div class="ai-empty">加载中…</div>';
    openModal('detailModal');
    Promise.all([
      api('GET', API_BASE + '/' + encodeURIComponent(id)),
      api('GET', API_BASE + '/' + encodeURIComponent(id) + '/logs')
    ]).then(function (res) {
      var o = (res[0] && res[0].data) || {};
      var logs = (res[1] && res[1].data) || [];
      if (!Array.isArray(logs)) logs = [];
      state.detailData = o;
      document.getElementById('detailTitle').textContent = '订单详情 · ' + (o.orderNo || '');
      renderDetail(o, logs);
    }, function (e) {
      document.getElementById('detailBody').innerHTML = '<div class="ai-empty">加载失败：' + esc(errText(e)) + '</div>';
      showToast(errText(e), 'error');
    });
  }

  // ---------------------------------------------------------------- 事件绑定
  document.getElementById('aiTbody').addEventListener('click', function (e) {
    var btn = e.target;
    while (btn && btn !== this && !(btn.tagName === 'BUTTON' && btn.getAttribute('data-act'))) btn = btn.parentNode;
    if (!btn || btn === this) return;
    var act = btn.getAttribute('data-act');
    var id = btn.getAttribute('data-id');
    if (!act || !id) return;

    if (act === 'detail') { openDetail(id); return; }
    var o = findRow(id);
    if (!o) { showToast('订单数据已刷新，请重试', 'warn'); return; }

    if (act === 'confirm') {
      if (!canFinance) { showToast('当前账号无此操作权限', 'error'); return; }
      doConfirmPaid(o);
    } else if (act === 'retry') {
      if (!canWrite) { showToast('当前账号无此操作权限', 'error'); return; }
      doRetry(o);
    } else if (act === 'ack') {
      if (!canWrite) { showToast('当前账号无此操作权限', 'error'); return; }
      doAck(o);
    } else if (act === 'close') {
      if (!canWrite) { showToast('当前账号无此操作权限', 'error'); return; }
      doClose(o);
    }
  });

  function loadAll() { loadList(); loadStats(); }

  document.getElementById('btnSearch').addEventListener('click', function () { state.page = 1; loadAll(); });
  document.getElementById('btnReset').addEventListener('click', function () {
    ['fPayStatus', 'fIssueStatus', 'fMailStatus', 'fAlertStatus', 'fKeyword', 'fDateFrom', 'fDateTo'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.value = '';
    });
    state.page = 1;
    loadAll();
  });
  document.getElementById('btnRefresh').addEventListener('click', function () { loadAll(); });
  document.getElementById('pgPrev').addEventListener('click', function () {
    if (state.page > 1) { state.page -= 1; loadList(); }
  });
  document.getElementById('pgNext').addEventListener('click', function () {
    var pageCount = Math.max(1, Math.ceil(state.total / state.pageSize) || 1);
    if (state.page < pageCount) { state.page += 1; loadList(); }
  });
  document.getElementById('fKeyword').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.keyCode === 13) { state.page = 1; loadAll(); }
  });
  ['fPayStatus', 'fIssueStatus', 'fMailStatus', 'fAlertStatus'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', function () { state.page = 1; loadAll(); });
  });

  // ---------------------------------------------------------------- 初始化
  loadAll();
})();
