/* software-customers.js -- 软件购买客户管理页（列表/新增/编辑/流程操作/详情/删除）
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
  if (userLevel < 500) { try { window.location.replace('index.html'); } catch (e) {} return; }
  var canWrite = userLevel >= 800;
  var canDelete = userLevel >= 999;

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
  window.showToast = function (msg, type) {
    var t = document.getElementById('swToast');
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
        if (!j.ok) { var e = new Error((j.error && j.error.message) || '请求失败'); e.code = j.error && j.error.code; throw e; }
        return j;
      });
    });
  }

  // ---------------------------------------------------------------- 展示辅助
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtMoney(v) { var n = Number(v); return isFinite(n) && n > 0 ? '¥' + n.toLocaleString('zh-CN') : '—'; }
  function fmtTime(s) { if (!s) return '—'; var d = new Date(s); return isNaN(d) ? '—' : d.toLocaleString('zh-CN', { hour12: false }); }
  function typeName(t) { return t === 'personal' ? '个人' : '机构'; }
  function editionName(e) { return { basic: '基础版', standard: '标准版', flagship: '旗舰版' }[e] || (e || '—'); }
  function payBadge(s) {
    var map = { unpaid: ['badge-warning', '待付款'], submitted: ['badge-status-pending', '回单待确认'], confirmed: ['badge-success', '已到账'] };
    var m = map[s] || ['badge-secondary', s || '—'];
    return '<span class="badge ' + m[0] + '">' + m[1] + '</span>';
  }
  function mcBadge(c) {
    if (c.machineCode) return '<span class="badge badge-success">已关联</span>';
    var st = c.machineCodeStatus;
    var map = { pending: ['badge-secondary', '未收到'], received: ['badge-primary', '待确认归属'], linked: ['badge-success', '已关联'], mismatch: ['badge-danger', '不匹配'] };
    var m = map[st] || ['badge-secondary', '未收到'];
    return '<span class="badge ' + m[0] + '">' + m[1] + '</span>';
  }
  function dlvBadge(s) {
    return s === 'delivered' ? '<span class="badge badge-status-completed">已交付</span>' : '<span class="badge badge-secondary">待交付</span>';
  }

  // ---------------------------------------------------------------- 列表
  var state = { page: 1, pageSize: 10, total: 0, pages: 1, keyword: '', customerType: '', paymentStatus: '', deliveryStatus: '', machineCodeStatus: '' };
  var cacheById = {};

  // 统计卡 → 一键筛选映射（点击卡片即按对应条件筛选，再点一次取消）
  var CARD_FILTERS = [
    { id: 'stTotal', key: '', value: '' },
    { id: 'stUnpaid', key: 'paymentStatus', value: 'unpaid' },
    { id: 'stSubmitted', key: 'paymentStatus', value: 'submitted' },
    { id: 'stConfirmed', key: 'paymentStatus', value: 'confirmed' },
    { id: 'stLinked', key: 'machineCodeStatus', value: 'linked' },
    { id: 'stDelivered', key: 'deliveryStatus', value: 'delivered' }
  ];

  function loadStats() {
    api('GET', '/v1/software-customers/stats').then(function (j) {
      var d = j.data || {};
      var payment = d.payment || {};
      var mc = d.machineCode || {};
      function set(id, v) { var el = document.getElementById(id); if (el) el.textContent = (typeof v === 'number' ? v : '—'); }
      set('stTotal', d.total);
      set('stUnpaid', payment.unpaid);
      set('stSubmitted', payment.submitted);
      set('stConfirmed', payment.confirmed);
      set('stLinked', mc.linked);
      set('stDelivered', d.delivered);
    }).catch(function () {});
  }

  // 统计卡点击：按卡片条件筛选；重复点击同一张卡取消该条件
  function bindStatCards() {
    CARD_FILTERS.forEach(function (cfg) {
      var valEl = document.getElementById(cfg.id);
      var card = valEl && valEl.closest ? valEl.closest('.stat-card') : null;
      if (!card) return;
      card.setAttribute('title', '点击筛选');
      card.addEventListener('click', function () {
        var already = cfg.key
          ? state[cfg.key] === cfg.value
          : (!state.paymentStatus && !state.machineCodeStatus && !state.deliveryStatus);
        // 先清空三组快捷筛选，再按卡片条件设置（再点同一张卡 = 取消筛选）
        state.paymentStatus = ''; state.machineCodeStatus = ''; state.deliveryStatus = '';
        if (!already && cfg.key) state[cfg.key] = cfg.value;
        syncFilterInputs();
        state.page = 1;
        loadList();
        highlightCards();
      });
    });
  }

  function highlightCards() {
    CARD_FILTERS.forEach(function (cfg) {
      var valEl = document.getElementById(cfg.id);
      var card = valEl && valEl.closest ? valEl.closest('.stat-card') : null;
      if (!card) return;
      var active = cfg.key
        ? state[cfg.key] === cfg.value
        : (state.countQuick === true && !state.paymentStatus && !state.machineCodeStatus && !state.deliveryStatus);
      card.classList.toggle('active', !!active);
    });
  }

  function syncFilterInputs() {
    var map = { fPay: state.paymentStatus, fMc: state.machineCodeStatus, fDelivery: state.deliveryStatus, fType: state.customerType, fKeyword: state.keyword };
    Object.keys(map).forEach(function (id) { var el = document.getElementById(id); if (el) el.value = map[id] || ''; });
  }

  function loadList() {
    var q = '?page=' + state.page + '&pageSize=' + state.pageSize;
    if (state.keyword) q += '&keyword=' + encodeURIComponent(state.keyword);
    if (state.customerType) q += '&customerType=' + state.customerType;
    if (state.paymentStatus) q += '&paymentStatus=' + state.paymentStatus;
    if (state.machineCodeStatus) q += '&machineCodeStatus=' + state.machineCodeStatus;
    if (state.deliveryStatus) q += '&deliveryStatus=' + state.deliveryStatus;
    var tbody = document.getElementById('swTbody');
    tbody.innerHTML = '<tr><td colspan="11" class="sw-empty">加载中…</td></tr>';
    api('GET', '/v1/software-customers' + q).then(function (j) {
      var list = j.data || [];
      var meta = j.meta || {};
      state.total = meta.total || list.length;
      state.pages = meta.pages || Math.max(1, Math.ceil(state.total / state.pageSize));
      cacheById = {};
      list.forEach(function (c) { cacheById[c.id] = c; });
      renderRows(list);
      renderPager();
    }).catch(function (e) {
      tbody.innerHTML = '<tr><td colspan="11" class="sw-empty">加载失败：' + esc(e.message) + '</td></tr>';
    });
  }

  function rowActions(c) {
    var h = '<button class="btn btn-outline btn-sm" data-act="detail" data-id="' + c.id + '">详情</button>';
    if (canWrite) {
      h += '<button class="btn btn-secondary btn-sm" data-act="edit" data-id="' + c.id + '">编辑</button>';
      if (c.paymentStatus === 'unpaid') h += '<button class="btn btn-primary btn-sm" data-act="pay-submit" data-id="' + c.id + '">提交回单</button>';
      if (c.paymentStatus === 'submitted') {
        h += '<button class="btn btn-success btn-sm" data-act="pay-confirm" data-id="' + c.id + '">确认到账</button>';
        h += '<button class="btn btn-warning btn-sm" data-act="pay-reject" data-id="' + c.id + '">退回</button>';
      }
      if (c.paymentStatus === 'confirmed' && !c.machineCode) h += '<button class="btn btn-primary btn-sm" data-act="machine" data-id="' + c.id + '">录入机器码</button>';
      if (c.paymentStatus === 'confirmed' && c.machineCode && c.deliveryStatus !== 'delivered') h += '<button class="btn btn-success btn-sm" data-act="deliver" data-id="' + c.id + '">登记交付</button>';
    }
    if (canDelete) h += '<button class="btn btn-danger btn-sm" data-act="del" data-id="' + c.id + '">删除</button>';
    return h;
  }

  function renderRows(list) {
    var tbody = document.getElementById('swTbody');
    if (!list.length) { tbody.innerHTML = '<tr><td colspan="11" class="sw-empty">暂无客户数据</td></tr>'; return; }
    tbody.innerHTML = list.map(function (c) {
      var r = c.reminder || {};
      var rowCls = r.level === 'danger' ? ' class="sw-row-danger"' : (r.level === 'warn' ? ' class="sw-row-warn"' : '');
      var rowTitle = r.message ? ' title="' + esc(r.message) + '"' : '';
      return '<tr' + rowCls + rowTitle + '>' +
        '<td>' + esc(c.customerNo) + '</td>' +
        '<td title="' + esc(c.customerName) + '">' + esc(c.customerName) + '</td>' +
        '<td>' + typeName(c.customerType) + '</td>' +
        '<td>' + esc(c.contactPerson || '—') + '</td>' +
        '<td>' + esc(c.phone || '—') + '</td>' +
        '<td>' + editionName(c.licenseEdition) + (c.licenseYears ? ' / ' + c.licenseYears + '年' : '') + '</td>' +
        '<td>' + fmtMoney(c.orderAmount) + '</td>' +
        '<td>' + payBadge(c.paymentStatus) + '</td>' +
        '<td>' + mcBadge(c) + '</td>' +
        '<td>' + dlvBadge(c.deliveryStatus) + '</td>' +
        '<td class="sw-actions-cell">' + rowActions(c) + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderPager() {
    document.getElementById('pgInfo').textContent = '共 ' + state.total + ' 条 · 第 ' + state.page + ' / ' + state.pages + ' 页';
    document.getElementById('pgPrev').disabled = state.page <= 1;
    document.getElementById('pgNext').disabled = state.page >= state.pages;
  }

  document.getElementById('swTbody').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var id = btn.getAttribute('data-id');
    var act = btn.getAttribute('data-act');
    var c = cacheById[id];
    if (act === 'detail') return openDetail(id);
    if (act === 'edit') return openEdit(c);
    if (act === 'pay-submit') return doAction(id, '/payment', { action: 'submit' }, '回单已提交，等待财务确认');
    if (act === 'pay-confirm') { if (confirm('确认该客户款项已到账？')) doAction(id, '/payment', { action: 'confirm' }, '已确认到账'); return; }
    if (act === 'pay-reject') { var r = prompt('退回原因（可选）：'); if (r !== null) doAction(id, '/payment', { action: 'reject', remark: r || undefined }, '已退回'); return; }
    if (act === 'machine') { var mc = prompt('请输入客户机器码：'); if (mc && mc.trim()) doAction(id, '/machine-code', { machineCode: mc.trim() }, '机器码已关联'); return; }
    if (act === 'deliver') { var note = prompt('交付说明（可选）：'); if (note !== null) doAction(id, '/deliver', { deliveryNote: note || undefined }, '交付已登记'); return; }
    if (act === 'del') { if (confirm('确定删除客户「' + (c ? c.customerName : id) + '」？此操作为软删除。')) doDelete(id); return; }
  });

  function doAction(id, suffix, body, okMsg) {
    api('POST', '/v1/software-customers/' + id + suffix, body).then(function () {
      window.showToast(okMsg, 'success'); loadList(); loadStats();
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }
  function doDelete(id) {
    api('DELETE', '/v1/software-customers/' + id).then(function () {
      window.showToast('已删除', 'success'); loadList(); loadStats();
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  // ---------------------------------------------------------------- 筛选与分页
  document.getElementById('btnSearch').addEventListener('click', function () {
    state.keyword = document.getElementById('fKeyword').value.trim();
    state.customerType = document.getElementById('fType').value;
    state.paymentStatus = document.getElementById('fPay').value;
    state.machineCodeStatus = document.getElementById('fMc').value;
    state.deliveryStatus = document.getElementById('fDelivery').value;
    state.page = 1;
    loadList();
    highlightCards();
  });
  document.getElementById('fKeyword').addEventListener('keydown', function (e) { if (e.key === 'Enter') document.getElementById('btnSearch').click(); });
  document.getElementById('btnReset').addEventListener('click', function () {
    document.getElementById('fKeyword').value = ''; document.getElementById('fType').value = '';
    document.getElementById('fPay').value = ''; document.getElementById('fMc').value = '';
    document.getElementById('fDelivery').value = '';
    state.keyword = ''; state.customerType = ''; state.paymentStatus = '';
    state.machineCodeStatus = ''; state.deliveryStatus = ''; state.page = 1;
    loadList();
    highlightCards();
  });
  document.getElementById('btnRefresh').addEventListener('click', function () {
    loadList(); loadStats(); loadReminders(); window.showToast('已刷新', 'info');
  });
  document.getElementById('pgPrev').addEventListener('click', function () { if (state.page > 1) { state.page--; loadList(); } });
  document.getElementById('pgNext').addEventListener('click', function () { if (state.page < state.pages) { state.page++; loadList(); } });

  document.getElementById('btnExport').addEventListener('click', function () {
    fetch(apiUrl('/v1/software-customers/export'), { headers: { 'Authorization': 'Bearer ' + getToken() } })
      .then(function (r) { if (!r.ok) throw new Error('导出失败 HTTP ' + r.status); return r.blob(); })
      .then(function (blob) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'software-customers-' + new Date().toISOString().slice(0, 10) + '.csv';
        document.body.appendChild(a); a.click(); a.remove();
        window.showToast('已导出', 'success');
      }).catch(function (e) { window.showToast(e.message, 'error'); });
  });

  // ---------------------------------------------------------------- 超时提醒条
  function loadReminders() {
    api('GET', '/v1/software-customers/reminders').then(function (j) {
      var items = j.data || [];
      var box = document.getElementById('swRemind');
      var title = document.getElementById('swRemindTitle');
      var listEl = document.getElementById('swRemindList');
      if (!box || !title || !listEl) return;
      if (!items.length) { box.style.display = 'none'; listEl.innerHTML = ''; return; }
      var danger = items.filter(function (i) { return i.reminder && i.reminder.level === 'danger'; }).length;
      title.textContent = '⚠ 有 ' + items.length + ' 条待处理提醒' + (danger ? '（其中 ' + danger + ' 条严重）' : '');
      listEl.innerHTML = items.slice(0, 20).map(function (i) {
        var r = i.reminder || {};
        return '<li data-id="' + esc(i.customerId) + '"><span>' + esc(i.customerNo || '') + ' · ' + esc(i.customerName || '') +
          ' · ' + esc(r.title || '') + '</span><span class="d">' + (r.ageDays ? r.ageDays + ' 天' : '') + '</span></li>';
      }).join('');
      box.style.display = 'block';
    }).catch(function () {});
  }
  (function bindRemind() {
    var box = document.getElementById('swRemind');
    var listEl = document.getElementById('swRemindList');
    var toggle = document.getElementById('swRemindToggle');
    if (!box || !listEl || !toggle) return;
    toggle.addEventListener('click', function () {
      var open = listEl.style.display === 'block';
      listEl.style.display = open ? 'none' : 'block';
      toggle.textContent = open ? '查看明细' : '收起明细';
    });
    listEl.addEventListener('click', function (e) {
      var li = e.target.closest('li[data-id]');
      if (li) openDetail(li.getAttribute('data-id'));
    });
  })();

  // ---------------------------------------------------------------- 机器码收件箱
  var inboxState = { page: 1, pageSize: 10, total: 0, pages: 1 };
  var INBOX_STATUS = { pending: '待解析', parsed: '已解析', linked: '已关联', unmatched: '未匹配', mismatch: '不匹配', duplicate: '重复', failed: '解析失败', ignored: '已忽略' };
  var INBOX_BADGE = { linked: 'badge-success', parsed: 'badge-primary', pending: 'badge-warning', unmatched: 'badge-status-pending', mismatch: 'badge-danger', failed: 'badge-danger', duplicate: 'badge-secondary', ignored: 'badge-secondary' };

  function loadMailboxMeta() {
    var el = document.getElementById('inboxMeta');
    if (!el) return;
    api('GET', '/v1/software-customers/machine-code/mailboxes').then(function (j) {
      var d = j.data || {};
      var accounts = d.accounts || [];
      var configured = accounts.filter(function (a) { return a.configured; });
      el.innerHTML = '共 ' + (d.total || 0) + ' 个邮箱账号，已配置授权码 ' + (d.configured || 0) + ' 个' +
        (configured.length ? '（' + configured.map(function (a) { return esc(a.mailbox); }).join('、') + '）' : '') +
        ' · 自动轮询：' + (d.pollEnabled ? '<span class="ok">已开启</span>' : '<span class="bad">未开启</span>');
    }).catch(function () { el.textContent = '邮箱状态获取失败'; });
  }

  function loadInbox(page) {
    inboxState.page = page || 1;
    var tbody = document.getElementById('inboxTbody');
    tbody.innerHTML = '<tr><td colspan="5"><div class="sw-empty">加载中…</div></td></tr>';
    var q = '?page=' + inboxState.page + '&pageSize=' + inboxState.pageSize;
    api('GET', '/v1/software-customers/machine-code/inbox' + q).then(function (j) {
      var list = j.data || [];
      var meta = j.meta || {};
      inboxState.total = meta.total || list.length;
      inboxState.pages = meta.pageCount || meta.pages || Math.max(1, Math.ceil(inboxState.total / inboxState.pageSize));
      if (!list.length) { tbody.innerHTML = '<tr><td colspan="5"><div class="sw-empty">暂无邮件记录</div></td></tr>'; }
      else {
        tbody.innerHTML = list.map(function (m) {
          var st = m.parseStatus || 'pending';
          return '<tr>' +
            '<td>' + fmtTime(m.receivedAt || m.createdAt) + '</td>' +
            '<td title="' + esc(m.fromAddress || '') + '">' + esc(m.fromAddress || '—') + '</td>' +
            '<td title="' + esc(m.subject || '') + '">' + esc(m.subject || '(无主题)') + '</td>' +
            '<td>' + esc(m.parsedCode || '—') + '</td>' +
            '<td><span class="badge ' + (INBOX_BADGE[st] || 'badge-secondary') + '">' + (INBOX_STATUS[st] || st) + '</span></td>' +
            '</tr>';
        }).join('');
      }
      var pager = document.getElementById('inboxPager');
      pager.style.display = inboxState.total > inboxState.pageSize ? 'flex' : 'none';
      document.getElementById('inboxPgInfo').textContent = '共 ' + inboxState.total + ' 条 · 第 ' + inboxState.page + ' / ' + inboxState.pages + ' 页';
      document.getElementById('inboxPgPrev').disabled = inboxState.page <= 1;
      document.getElementById('inboxPgNext').disabled = inboxState.page >= inboxState.pages;
    }).catch(function (e) {
      tbody.innerHTML = '<tr><td colspan="5"><div class="sw-empty">加载失败：' + esc(e.message) + '</div></td></tr>';
    });
  }

  var btnInbox = document.getElementById('btnInbox');
  if (btnInbox) btnInbox.addEventListener('click', function () {
    openModal('inboxModal');
    loadMailboxMeta();
    loadInbox(1);
  });
  document.getElementById('inboxPgPrev').addEventListener('click', function () { if (inboxState.page > 1) loadInbox(inboxState.page - 1); });
  document.getElementById('inboxPgNext').addEventListener('click', function () { if (inboxState.page < inboxState.pages) loadInbox(inboxState.page + 1); });

  var btnPoll = document.getElementById('btnPoll');
  if (btnPoll) btnPoll.addEventListener('click', function () {
    btnPoll.disabled = true; btnPoll.textContent = '收信中…';
    api('POST', '/v1/software-customers/machine-code/poll', {}).then(function (j) {
      var d = j.data || {};
      window.showToast('收信完成：拉取 ' + (d.fetched || 0) + ' 封，关联 ' + (d.linked || 0) + ' 条', 'success');
      loadInbox(1); loadList(); loadStats(); loadReminders();
    }).catch(function (e) {
      window.showToast(e.code === 'UNPROCESSABLE' ? 'IMAP 未配置，无法自动收信' : e.message, 'error');
    }).then(function () { btnPoll.disabled = false; btnPoll.textContent = '立即收信'; });
  });


  var editingId = null;
  function openModal(id) { document.getElementById(id).classList.add('open'); }
  function closeModal(id) { document.getElementById(id).classList.remove('open'); }
  document.querySelectorAll('[data-close]').forEach(function (b) {
    b.addEventListener('click', function () { closeModal(b.getAttribute('data-close')); });
  });
  document.querySelectorAll('.sw-modal-backdrop').forEach(function (bd) {
    bd.addEventListener('click', function (e) { if (e.target === bd) bd.classList.remove('open'); });
  });

  function setV(id, v) { document.getElementById(id).value = (v == null ? '' : v); }
  function getV(id) { var v = document.getElementById(id).value; return v == null ? '' : v.trim(); }

  function openCreate() {
    editingId = null;
    document.getElementById('editTitle').textContent = '新增客户';
    ['eName', 'eContact', 'ePhone', 'eEmail', 'eRegion', 'eAddress', 'eAmount', 'eReceiptNo', 'eReceiptAccount', 'eReceiptQrUrl', 'ePayerUnit', 'eSerialNo', 'eRemark'].forEach(function (id) { setV(id, ''); });
    setV('eType', 'organization'); setV('eEdition', 'standard'); setV('eYears', 1);
    openModal('editModal');
  }
  function openEdit(c) {
    if (!c) return;
    editingId = c.id;
    document.getElementById('editTitle').textContent = '编辑客户 ' + (c.customerNo || '');
    setV('eType', c.customerType || 'organization'); setV('eName', c.customerName);
    setV('eContact', c.contactPerson); setV('ePhone', c.phone); setV('eEmail', c.email);
    setV('eRegion', c.region); setV('eAddress', c.address);
    setV('eEdition', c.licenseEdition || 'standard'); setV('eYears', c.licenseYears || 1);
    setV('eAmount', c.orderAmount); setV('eReceiptNo', c.receiptNo);
    setV('eReceiptAccount', c.receiptAccount); setV('eReceiptQrUrl', c.receiptQrUrl);
    setV('ePayerUnit', c.payerUnit); setV('eSerialNo', c.serialNo); setV('eRemark', c.remark);
    openModal('editModal');
  }
  document.getElementById('btnCreate').addEventListener('click', openCreate);

  document.getElementById('btnSave').addEventListener('click', function () {
    var name = getV('eName');
    if (!name) { window.showToast('请填写客户名称', 'error'); return; }
    var qr = getV('eReceiptQrUrl');
    if (!editingId && !qr) { window.showToast('请填写收款码地址 URL', 'error'); return; }
    var body = {
      customerType: getV('eType'), customerName: name,
      contactPerson: getV('eContact') || undefined, phone: getV('ePhone') || undefined,
      email: getV('eEmail') || undefined, region: getV('eRegion') || undefined, address: getV('eAddress') || undefined,
      licenseEdition: getV('eEdition'), licenseYears: parseInt(getV('eYears'), 10) || 1,
      orderAmount: getV('eAmount') ? Number(getV('eAmount')) : undefined,
      receiptNo: getV('eReceiptNo') || undefined, receiptAccount: getV('eReceiptAccount') || undefined,
      receiptQrUrl: qr || undefined, payerUnit: getV('ePayerUnit') || undefined,
      serialNo: getV('eSerialNo') || undefined, remark: getV('eRemark') || undefined
    };
    var req = editingId
      ? api('PATCH', '/v1/software-customers/' + editingId, body)
      : api('POST', '/v1/software-customers', body);
    req.then(function () {
      window.showToast(editingId ? '已保存修改' : '客户创建成功', 'success');
      closeModal('editModal'); loadList(); loadStats();
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  });

  // ---------------------------------------------------------------- 详情弹窗
  function kv(k, v) { return '<div class="row"><span class="k">' + k + '</span><span class="v">' + v + '</span></div>'; }
  function openDetail(id) {
    document.getElementById('detailBody').innerHTML = '<div class="sw-empty">加载中…</div>';
    openModal('detailModal');
    api('GET', '/v1/software-customers/' + id).then(function (j) {
      var d = j.data || {};
      var c = d.customer || d;
      document.getElementById('detailTitle').textContent = '客户详情 · ' + (c.customerNo || '');
      var h = '<div class="sw-detail-sec"><h4>基本信息</h4><div class="sw-detail-grid">' +
        kv('客户编号', esc(c.customerNo)) + kv('客户名称', esc(c.customerName)) +
        kv('客户类型', typeName(c.customerType)) + kv('联系人', esc(c.contactPerson || '—')) +
        kv('联系电话', esc(c.phone || '—')) + kv('邮箱', esc(c.email || '—')) +
        kv('所在地区', esc(c.region || '—')) + kv('详细地址', esc(c.address || '—')) +
        kv('备注', esc(c.remark || '—')) + kv('创建时间', fmtTime(c.createdAt)) +
        '</div></div>';
      h += '<div class="sw-detail-sec"><h4>许可与金额</h4><div class="sw-detail-grid">' +
        kv('授权版本', editionName(c.licenseEdition)) + kv('授权年限', (c.licenseYears || '—') + (c.licenseYears ? ' 年' : '')) +
        kv('成交金额', fmtMoney(c.orderAmount)) + kv('软件序列号', esc(c.serialNo || '—')) +
        kv('款项状态', payBadge(c.paymentStatus)) + kv('交付状态', dlvBadge(c.deliveryStatus)) +
        (c.deliveredAt ? kv('交付时间', fmtTime(c.deliveredAt)) : '') +
        (c.deliveryNote ? kv('交付说明', esc(c.deliveryNote)) : '') +
        '</div></div>';
      h += '<div class="sw-detail-sec"><h4>回单信息</h4><div class="sw-detail-grid">' +
        kv('回单编号', esc(c.receiptNo || '—')) + kv('付款单位', esc(c.payerUnit || '—')) +
        kv('收款账户', esc(c.receiptAccount || '—')) + kv('收款码', esc(c.receiptQrUrl || '—')) +
        '</div></div>';
      h += '<div class="sw-detail-sec"><h4>机器码</h4><div class="sw-detail-grid">' +
        kv('状态', mcBadge(c)) + kv('机器码', esc(c.machineCode || c.machineCodeDisplay || '—')) +
        '</div></div>';
      var logs = d.flowLogs || [];
      if (logs.length) {
        h += '<div class="sw-detail-sec"><h4>流程日志</h4><ul class="sw-flow-list">' +
          logs.map(function (l) {
            return '<li>' + esc(l.message || l.node || '') + '<span class="ft">' + fmtTime(l.createdAt) + (l.actorName ? ' · ' + esc(l.actorName) : '') + '</span></li>';
          }).join('') + '</ul></div>';
      }
      document.getElementById('detailBody').innerHTML = h;
    }).catch(function (e) {
      document.getElementById('detailBody').innerHTML = '<div class="sw-empty">加载失败：' + esc(e.message) + '</div>';
    });
  }

  // ---------------------------------------------------------------- 启动
  bindStatCards();
  highlightCards();
  loadStats();
  loadList();
  loadReminders();
})();
