/* wx-users.js —— 小程序用户管理（后台）
 * 列表筛选（关键字/状态/平台/注册时间）→ 详情（聚合预约、票务订单、电子票）→ 禁用/启用 → 备注 → 导出 CSV
 * 依赖：api-config.js（QAXQJT_API_CONFIG），会话存于 localStorage.qaxqjt_admin_session
 */
(function () {
  'use strict';

  var ADMIN_STORAGE_KEY = 'qaxqjt_admin_session';
  var LOGOUT_BLACKLIST_KEY = 'qaxqjt_admin_logout_blacklist';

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
  if (userLevel < 700) { try { window.location.replace('index.html'); } catch (e) {} return; }
  var canWrite = userLevel >= 800;
  // 只读角色（如团长 700）直接隐藏导出按钮，避免点了才提示无权限
  if (!canWrite) {
    var exportBtnEl = document.getElementById('btnExport');
    if (exportBtnEl) exportBtnEl.style.display = 'none';
  }

  // 菜单权限过滤
  try {
    document.querySelectorAll('.admin-menu-item[data-role-level]').forEach(function (el) {
      var need = parseInt(el.getAttribute('data-role-level'), 10) || 100;
      if (userLevel < need) el.style.display = 'none';
    });
  } catch (e) {}

  // ---------------------------------------------------------------- 顶栏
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
  window.showToast = function (msg, type) {
    var t = document.getElementById('wxToast');
    if (!t) { alert(msg); return; }
    t.textContent = msg;
    t.className = type || 'info';
    t.style.display = 'block';
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.style.display = 'none'; }, 2600);
  };

  // ---------------------------------------------------------------- API
  function apiUrl(path) {
    if (window.QAXQJT_API_CONFIG && typeof QAXQJT_API_CONFIG.resolveUrl === 'function') return QAXQJT_API_CONFIG.resolveUrl(path);
    return path;
  }
  function getToken() {
    if (window.QAXQJT_API_CONFIG && typeof QAXQJT_API_CONFIG.getAccessToken === 'function') return QAXQJT_API_CONFIG.getAccessToken();
    return currentSession.accessToken || currentSession.token || '';
  }
  function api(method, path, body) {
    return fetch(apiUrl(path), {
      method: method,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getToken() },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      if (r.status === 401) { try { window.location.replace('login.html'); } catch (_) {} throw new Error('登录已过期'); }
      return r.json().then(function (j) {
        if (!j.ok) {
          var msg = (j.error && j.error.message) || '请求失败';
          if (j.error && j.error.code === 'WX_USER_DISABLED') msg = '该用户已被禁用';
          var e = new Error(msg); e.code = j.error && j.error.code; throw e;
        }
        return j;
      });
    });
  }

  // ---------------------------------------------------------------- 工具
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtTime(s) { if (!s) return '—'; var d = new Date(s); return isNaN(d) ? '—' : d.toLocaleString('zh-CN', { hour12: false }); }
  function fmtMoney(v) { var n = Number(v || 0); return '¥' + n.toFixed(2); }
  function platformText(p) { return { miniapp: '小程序', h5: '公众号H5', app: 'App' }[p] || (p || '—'); }
  function userStatusBadge(s) {
    return s === 'disabled'
      ? '<span class="wx-badge disabled">已禁用</span>'
      : '<span class="wx-badge active">正常</span>';
  }
  var APPT_STATUS = { pending: '待处理', contacted: '已联系', confirmed: '已确认', converted: '已转订单', cancelled: '已取消', rejected: '已拒绝', completed: '已完成' };
  var ORDER_STATUS = { pending_payment: '待支付', pending: '待支付', paid: '已支付', issued: '已出票', checked_in: '已核销', cancelled: '已取消', refunded: '已退款', expired: '已过期', partial_refunded: '部分退款' };
  var TICKET_STATUS = { valid: '有效', unused: '未使用', used: '已核销', refunded: '已退款', void: '已作废', cancelled: '已取消' };
  var CHANNEL = { miniapp: '小程序', website: '官网', manual: '人工', offline: '线下', h5: '公众号', app: 'App', cashier: '窗口' };
  function textOf(map, v) { return map[v] || (v || '—'); }

  // ---------------------------------------------------------------- 状态
  var state = { page: 1, pageSize: 20, total: 0, pages: 1, keyword: '', status: '', platform: '', fromDate: '', toDate: '' };
  var detailCache = null;

  function buildQuery(includePaging) {
    var q = [];
    if (includePaging) { q.push('page=' + state.page); q.push('pageSize=' + state.pageSize); }
    if (state.keyword) q.push('keyword=' + encodeURIComponent(state.keyword));
    if (state.status) q.push('status=' + encodeURIComponent(state.status));
    if (state.platform) q.push('platform=' + encodeURIComponent(state.platform));
    if (state.fromDate) q.push('fromDate=' + encodeURIComponent(state.fromDate));
    if (state.toDate) q.push('toDate=' + encodeURIComponent(state.toDate));
    return q.length ? '?' + q.join('&') : '';
  }

  function readFilters() {
    state.keyword = (document.getElementById('fKeyword').value || '').trim();
    state.status = document.getElementById('fStatus').value || '';
    state.platform = document.getElementById('fPlatform').value || '';
    state.fromDate = document.getElementById('fFromDate').value || '';
    state.toDate = document.getElementById('fToDate').value || '';
  }

  // ---------------------------------------------------------------- 列表
  function loadList() {
    var tbody = document.getElementById('wxTbody');
    tbody.innerHTML = '<tr><td colspan="8" class="wx-empty">加载中…</td></tr>';
    api('GET', '/v1/wx-users' + buildQuery(true)).then(function (j) {
      var list = j.data || [];
      var meta = j.meta || {};
      state.total = meta.total || 0;
      state.pages = meta.pageCount || Math.max(1, Math.ceil(state.total / state.pageSize));
      renderList(list);
      renderPager();
    }).catch(function (e) {
      tbody.innerHTML = '<tr><td colspan="8" class="wx-empty">加载失败：' + esc(e.message) + '</td></tr>';
    });
  }

  function renderList(list) {
    var tbody = document.getElementById('wxTbody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="wx-empty">暂无匹配的小程序用户</td></tr>';
      return;
    }
    var html = list.map(function (u) {
      var avatar = u.avatarUrl
        ? '<img class="wx-avatar" src="' + esc(u.avatarUrl) + '" alt="" onerror="this.style.display=\'none\'">'
        : '<div class="wx-avatar" style="display:flex;align-items:center;justify-content:center;color:#64748b;font-size:.8rem;">' + esc((u.nickname || '微').charAt(0)) + '</div>';
      var actions = '<button class="btn btn-secondary btn-sm" data-act="detail" data-id="' + esc(u.id) + '">详情</button>';
      if (canWrite) {
        actions += '<button class="btn btn-secondary btn-sm" data-act="remark" data-id="' + esc(u.id) + '">备注</button>';
        actions += u.status === 'disabled'
          ? '<button class="btn btn-primary btn-sm" data-act="enable" data-id="' + esc(u.id) + '">启用</button>'
          : '<button class="btn btn-secondary btn-sm" data-act="disable" data-id="' + esc(u.id) + '" style="color:#b91c1c;border-color:#fecaca;">禁用</button>';
      }
      return '<tr>'
        + '<td><div class="wx-name">' + avatar + '<div><div style="font-weight:600;">' + esc(u.nickname || '微信用户') + '</div><div style="font-size:.72rem;color:#94a3b8;">' + esc(u.openid || '') + '</div></div></div></td>'
        + '<td>' + esc(u.phone || '—') + '</td>'
        + '<td><span class="wx-badge platform">' + esc(platformText(u.platform)) + '</span></td>'
        + '<td>' + userStatusBadge(u.status) + '</td>'
        + '<td>' + fmtTime(u.lastLoginAt) + '</td>'
        + '<td>' + fmtTime(u.createdAt) + '</td>'
        + '<td title="' + esc(u.remark || '') + '">' + esc(u.remark || '—') + '</td>'
        + '<td class="wx-actions-cell">' + actions + '</td>'
        + '</tr>';
    }).join('');
    tbody.innerHTML = html;
  }

  function renderPager() {
    document.getElementById('pgInfo').textContent = '共 ' + state.total + ' 条 · 第 ' + state.page + ' / ' + state.pages + ' 页';
    document.getElementById('pgPrev').disabled = state.page <= 1;
    document.getElementById('pgNext').disabled = state.page >= state.pages;
  }

  // ---------------------------------------------------------------- 详情
  function resetDetailTabs() {
    document.querySelectorAll('#detailTabs button').forEach(function (x) {
      x.classList.toggle('active', x.getAttribute('data-tab') === 'appointments');
    });
    ['tabAppointments', 'tabOrders', 'tabTickets'].forEach(function (pid) {
      var el = document.getElementById(pid);
      if (el) el.classList.toggle('active', pid === 'tabAppointments');
    });
  }

  function openDetail(id) {
    resetDetailTabs();
    api('GET', '/v1/wx-users/' + encodeURIComponent(id)).then(function (j) {
      detailCache = j.data;
      renderDetail(detailCache);
      document.getElementById('detailModal').classList.add('open');
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  function renderDetail(d) {
    var u = d.user || {};
    var s = d.summary || {};
    document.getElementById('detailTitle').textContent = '用户详情 · ' + (u.nickname || '微信用户');

    document.getElementById('detailSummary').innerHTML = [
      card('预约总数', s.appointmentCount || 0),
      card('票务订单', s.orderCount || 0),
      card('电子票', s.ticketCount || 0),
      card('已支付金额', fmtMoney(s.paidAmount))
    ].join('');

    document.getElementById('detailUser').innerHTML = [
      kv('用户 ID', u.id),
      kv('手机号', u.phone || '—'),
      kv('昵称', u.nickname || '—'),
      kv('平台', platformText(u.platform)),
      kv('状态', u.status === 'disabled' ? '已禁用' : '正常'),
      kv('最近登录', fmtTime(u.lastLoginAt)),
      kv('注册时间', fmtTime(u.createdAt)),
      kv('禁用时间', u.disabledAt ? fmtTime(u.disabledAt) : '—'),
      kv('禁用操作人', u.disabledBy || '—'),
      '<div><div class="k">openid</div><div class="v">' + esc(u.openid || '—') + '</div></div>',
      '<div><div class="k">unionid</div><div class="v">' + esc(u.unionid || '—') + '</div></div>',
      '<div><div class="k">内部备注</div><div class="v">' + esc(u.remark || '—') + '</div></div>'
    ].join('');

    // 预约
    var appts = d.appointments || [];
    document.getElementById('tabAppointments').innerHTML = appts.length ? table(
      ['预约单号', '联系人', '首选日期', '场次/票数', '来源', '状态', '创建时间'],
      appts.map(function (a) {
        return [esc(a.appointmentNo || '—'), esc(a.customerName || '—'), esc(a.preferredStartDate || '—'),
          esc((a.performanceCount || 0) + ' 场 / ' + (a.ticketCount || 0) + ' 张'),
          esc(CHANNEL[a.sourceChannel] || a.sourceChannel || '—'),
          esc(textOf(APPT_STATUS, a.status)), fmtTime(a.createdAt)];
      })
    ) : '<div class="wx-empty">暂无预约记录</div>';

    // 订单
    var orders = d.orders || [];
    document.getElementById('tabOrders').innerHTML = orders.length ? table(
      ['订单号', '演出', '场次时间', '类型', '渠道', '状态', '金额', '创建时间'],
      orders.map(function (o) {
        return [esc(o.orderNo || '—'), esc(o.eventTitle || '—'), fmtTime(o.sessionStartAt),
          esc(o.orderType || '—'), esc(CHANNEL[o.channel] || o.channel || '—'),
          esc(textOf(ORDER_STATUS, o.status)), fmtMoney(o.paidAmount || o.totalAmount), fmtTime(o.createdAt)];
      })
    ) : '<div class="wx-empty">暂无票务订单</div>';

    // 电子票
    var tickets = d.tickets || [];
    document.getElementById('tabTickets').innerHTML = tickets.length ? table(
      ['票号', '座位', '状态', '出票时间', '核销时间'],
      tickets.map(function (t) {
        return [esc(t.ticketNo || '—'), esc(t.seatLabel || '—'), esc(textOf(TICKET_STATUS, t.status)), fmtTime(t.issuedAt), fmtTime(t.usedAt)];
      })
    ) : '<div class="wx-empty">暂无电子票</div>';

    var btn = document.getElementById('btnToggleStatus');
    if (!canWrite) { btn.style.display = 'none'; document.getElementById('btnEditRemark').style.display = 'none'; }
    else {
      btn.style.display = '';
      btn.textContent = u.status === 'disabled' ? '启用用户' : '禁用用户';
      btn.className = u.status === 'disabled' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
      btn.style.color = u.status === 'disabled' ? '' : '#b91c1c';
      btn.style.borderColor = u.status === 'disabled' ? '' : '#fecaca';
    }
  }

  function card(k, v) { return '<div class="card"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>'; }
  function kv(k, v) { return '<div><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>'; }
  function table(headers, rows) {
    return '<table class="wx-table"><thead><tr>' + headers.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>'
      + rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>'; }).join('')
      + '</tbody></table>';
  }

  // ---------------------------------------------------------------- 写操作
  function setStatus(id, status) {
    var tip = status === 'disabled'
      ? '禁用后该用户将无法登录小程序（已登录会话到期后失效），确定继续？'
      : '确定要恢复该用户的登录权限吗？';
    if (!window.confirm(tip)) return Promise.resolve();
    return api('PATCH', '/v1/wx-users/' + encodeURIComponent(id), { status: status }).then(function () {
      window.showToast(status === 'disabled' ? '已禁用该用户' : '已恢复该用户', 'success');
      loadList();
      if (detailCache && detailCache.user && detailCache.user.id === id) openDetail(id);
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  var remarkTargetId = null;
  function openRemark(id) {
    var target = null;
    if (detailCache && detailCache.user && detailCache.user.id === id) target = detailCache.user;
    api('GET', '/v1/wx-users/' + encodeURIComponent(id)).then(function (j) {
      var u = (j.data && j.data.user) || target || {};
      remarkTargetId = id;
      document.getElementById('remarkInput').value = u.remark || '';
      document.getElementById('remarkModal').classList.add('open');
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  function saveRemark() {
    if (!remarkTargetId) return;
    var val = (document.getElementById('remarkInput').value || '').trim();
    api('PATCH', '/v1/wx-users/' + encodeURIComponent(remarkTargetId), { remark: val }).then(function () {
      window.showToast('备注已保存', 'success');
      document.getElementById('remarkModal').classList.remove('open');
      loadList();
      if (detailCache && detailCache.user && detailCache.user.id === remarkTargetId) openDetail(remarkTargetId);
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  // ---------------------------------------------------------------- 导出
  function exportCsv() {
    var url = apiUrl('/v1/wx-users/export' + buildQuery(false));
    window.showToast('正在导出，请稍候…', 'info');
    fetch(url, { headers: { 'Authorization': 'Bearer ' + getToken() } }).then(function (r) {
      if (r.status === 401) { window.location.replace('login.html'); throw new Error('登录已过期'); }
      if (!r.ok) throw new Error('导出失败（HTTP ' + r.status + '）');
      var cd = r.headers.get('Content-Disposition') || '';
      var m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
      var name = m ? decodeURIComponent(m[1]) : ('wx-users-' + new Date().toISOString().slice(0, 10) + '.csv');
      return r.blob().then(function (blob) {
        var a = document.createElement('a');
        var objUrl = URL.createObjectURL(blob);
        a.href = objUrl; a.download = name;
        document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(objUrl); a.remove(); }, 500);
        window.showToast('导出完成（最多 5000 条）', 'success');
      });
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  // ---------------------------------------------------------------- 事件绑定
  function bind() {
    document.getElementById('btnSearch').addEventListener('click', function () {
      readFilters(); state.page = 1; loadList();
    });
    document.getElementById('btnReset').addEventListener('click', function () {
      ['fKeyword', 'fFromDate', 'fToDate'].forEach(function (id) { document.getElementById(id).value = ''; });
      document.getElementById('fStatus').value = '';
      document.getElementById('fPlatform').value = '';
      readFilters(); state.page = 1; loadList();
    });
    document.getElementById('fKeyword').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { readFilters(); state.page = 1; loadList(); }
    });
    document.getElementById('btnRefresh').addEventListener('click', function () { loadList(); });
    document.getElementById('btnExport').addEventListener('click', function () {
      if (!canWrite) { window.showToast('当前角色无导出权限', 'error'); return; }
      readFilters(); exportCsv();
    });
    document.getElementById('pgPrev').addEventListener('click', function () {
      if (state.page > 1) { state.page--; loadList(); }
    });
    document.getElementById('pgNext').addEventListener('click', function () {
      if (state.page < state.pages) { state.page++; loadList(); }
    });

    document.getElementById('wxTbody').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn) return;
      var id = btn.getAttribute('data-id');
      var act = btn.getAttribute('data-act');
      if (act === 'detail') openDetail(id);
      else if (act === 'remark') openRemark(id);
      else if (act === 'disable') setStatus(id, 'disabled');
      else if (act === 'enable') setStatus(id, 'active');
    });

    document.getElementById('btnToggleStatus').addEventListener('click', function () {
      if (!detailCache || !detailCache.user) return;
      setStatus(detailCache.user.id, detailCache.user.status === 'disabled' ? 'active' : 'disabled');
    });
    document.getElementById('btnEditRemark').addEventListener('click', function () {
      if (detailCache && detailCache.user) openRemark(detailCache.user.id);
    });
    document.getElementById('btnSaveRemark').addEventListener('click', saveRemark);

    document.getElementById('detailTabs').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-tab]');
      if (!b) return;
      document.querySelectorAll('#detailTabs button').forEach(function (x) { x.classList.toggle('active', x === b); });
      var key = b.getAttribute('data-tab');
      var map = { appointments: 'tabAppointments', orders: 'tabOrders', tickets: 'tabTickets' };
      Object.keys(map).forEach(function (k) { document.getElementById(map[k]).classList.toggle('active', k === key); });
    });

    document.querySelectorAll('[data-close]').forEach(function (el) {
      el.addEventListener('click', function () {
        var id = el.getAttribute('data-close');
        var m = document.getElementById(id); if (m) m.classList.remove('open');
      });
    });
    document.querySelectorAll('.wx-modal-backdrop').forEach(function (m) {
      m.addEventListener('click', function (e) { if (e.target === m) m.classList.remove('open'); });
    });
  }

  // ---------------------------------------------------------------- 启动
  bind();
  loadList();
})();
