/* tickets.js -- 演出票务管理
 * 场馆信息 → 演出（庙会/商业/公益）→ 场次票种与票池座位 → 订单 → 验票核销 → 票务收入对账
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
  var roleCode = currentSession.role || '';
  var canWrite = ['super_admin', 'ops', 'director'].indexOf(roleCode) >= 0;
  var canEditSplit = roleCode === 'super_admin';
  // 检票员（staff）只能使用核销台，其余角色按后端 READ_ROLES 放开只读视图
  var isStaffOnly = roleCode === 'staff' || roleCode === 'employee';
  if (isStaffOnly) {
    try {
      document.querySelectorAll('.tk-tab').forEach(function (b) {
        if (b.getAttribute('data-tab') !== 'checkin') b.style.display = 'none';
      });
    } catch (e) {}
  }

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
  var toastTimer = null;
  window.showToast = function (msg, type) {
    var t = document.getElementById('lcToast');
    if (!t) { window.alert(msg); return; }
    t.textContent = msg;
    t.className = 'lc-toast ' + (type || 'info');
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.style.display = 'none'; }, 2800);
  };
  function toast(msg, type) { window.showToast(msg, type); }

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
  function fmtTime(s) { if (!s) return '—'; var d = new Date(s); return isNaN(d) ? '—' : d.toLocaleString('zh-CN', { hour12: false }); }
  function money(v) { return Number(v || 0).toFixed(2); }
  var TYPE_LABEL = { temple_fair: '庙会演出', commercial: '商业演出', public_welfare: '公益性演出' };
  var EVENT_STATUS = { draft: '草稿', published: '已发布', closed: '已关闭' };
  var SESSION_STATUS = { onsale: '售票中', closed: '已停售', cancelled: '已取消', finished: '已结束' };
  var ORDER_STATUS = { pending_payment: '待支付', paid: '已支付', issued: '已出票', checked_in: '已核销', cancelled: '已取消', expired: '已过期', refunded: '已退款' };
  var ENTRY_LABEL = { ticket_sale: '售票收入', ticket_refund: '退票冲减', commission: '平台手续费' };

  function badge(text, tone) { return '<span class="tk-badge ' + (tone || 'gray') + '">' + esc(text) + '</span>'; }
  function statusTone(status) {
    if (status === 'issued' || status === 'checked_in' || status === 'published' || status === 'onsale') return 'green';
    if (status === 'pending_payment' || status === 'draft') return 'orange';
    if (status === 'cancelled' || status === 'expired' || status === 'closed' || status === 'refunded') return 'gray';
    return 'blue';
  }

  var state = { venues: [], events: [], sessions: [], orderPage: 1, orderPageSize: 20, orderTotal: 0, orders: [], period: '' };

  // ---------------------------------------------------------------- Tab
  document.querySelectorAll('.tk-tab').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var tab = btn.getAttribute('data-tab');
      document.querySelectorAll('.tk-tab').forEach(function (b) { b.classList.toggle('active', b === btn); });
      document.querySelectorAll('.tk-panel').forEach(function (p) { p.classList.toggle('active', p.id === 'panel-' + tab); });
      if (tab === 'orders') loadOrders(1);
      if (tab === 'checkin') loadCheckinLogs();
      if (tab === 'finance') loadFinance();
      if (tab === 'split') loadSplitSchemes();
    });
  });

  // ---------------------------------------------------------------- 场馆
  function loadVenues() {
    return api('GET', '/v1/ticket/venues').then(function (j) {
      state.venues = j.data || [];
      renderVenues();
      fillVenueSelects();
    }).catch(function (e) { toast('场馆加载失败：' + e.message, 'error'); });
  }
  function renderVenues() {
    var tb = document.getElementById('venueTbody');
    if (!tb) return;
    if (!state.venues.length) { tb.innerHTML = '<tr><td colspan="7" class="lc-empty">暂无场馆，请先新增场馆</td></tr>'; return; }
    tb.innerHTML = state.venues.map(function (v) {
      var layoutText = v.layout && Array.isArray(v.layout.areas) && v.layout.areas.length
        ? (v.layout.areas.length + ' 区 / ' + v.layout.areas.reduce(function (n, a) {
          return n + (Array.isArray(a.rows) ? a.rows.reduce(function (m, r) { return m + (Number(r.count) || 0); }, 0) : 0);
        }, 0) + ' 座')
        : '<span class="tk-sub">未配置</span>';
      return '<tr>' +
        '<td>' + esc(v.name) + '</td>' +
        '<td>' + esc([v.province, v.city, v.district, v.address].filter(Boolean).join(' ')) + '</td>' +
        '<td>' + esc(v.contactName || '—') + ' / ' + esc(v.contactPhone || '—') + '</td>' +
        '<td>' + esc(v.capacity || 0) + '</td>' +
        '<td>' + layoutText + '</td>' +
        '<td>' + badge(v.status === 'active' ? '启用' : '停用', v.status === 'active' ? 'green' : 'gray') + '</td>' +
        '<td><button class="btn btn-secondary btn-sm" data-venue-edit="' + esc(v.id) + '">编辑</button></td>' +
        '</tr>';
    }).join('');
    tb.querySelectorAll('[data-venue-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () { openVenueModal(btn.getAttribute('data-venue-edit')); });
    });
  }
  function fillVenueSelects() {
    var sel = document.getElementById('sVenue');
    if (!sel) return;
    sel.innerHTML = '<option value="">（不指定场馆）</option>' + state.venues.map(function (v) {
      return '<option value="' + esc(v.id) + '">' + esc(v.name) + '</option>';
    }).join('');
  }
  var venueLayoutSeq = 0;
  function layoutAreaHtml(a) {
    venueLayoutSeq += 1;
    a = a || {};
    var rows = Array.isArray(a.rows) ? a.rows : [];
    var rowCount = Number(a.rowCount) || rows.length || 4;
    var perRow = rows.length ? (Number(rows[0].count) || 10) : 10;
    return '<div class="tk-type-row" data-layout-area="' + venueLayoutSeq + '">' +
      '<input class="tk-input" data-lf="code" placeholder="区域编码 A" value="' + esc(a.code || '') + '" />' +
      '<input class="tk-input" data-lf="name" placeholder="区域名称 A区" value="' + esc(a.name || '') + '" />' +
      '<input class="tk-input" data-lf="ticketTypeName" placeholder="绑定票种名称" value="' + esc(a.ticketTypeName || '') + '" />' +
      '<input class="tk-input" data-lf="rowCount" type="number" min="1" max="60" placeholder="排数" value="' + rowCount + '" />' +
      '<input class="tk-input" data-lf="perRow" type="number" min="1" max="60" placeholder="每排座位" value="' + perRow + '" />' +
      '<span class="tk-type-stock" data-layout-sum>' + (rowCount * perRow) + ' 座</span>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-del-layout-area>删除</button>' +
      '</div>';
  }
  function refreshLayoutSums() {
    var wrap = document.getElementById('vLayoutAreas');
    if (!wrap) return;
    wrap.querySelectorAll('[data-layout-area]').forEach(function (row) {
      var rc = Number(row.querySelector('[data-lf="rowCount"]').value) || 0;
      var pr = Number(row.querySelector('[data-lf="perRow"]').value) || 0;
      var sum = row.querySelector('[data-layout-sum]');
      if (sum) sum.textContent = (rc * pr) + ' 座';
    });
  }
  function collectVenueLayout() {
    var areas = [];
    document.querySelectorAll('#vLayoutAreas [data-layout-area]').forEach(function (row) {
      var code = row.querySelector('[data-lf="code"]').value.trim();
      var name = row.querySelector('[data-lf="name"]').value.trim();
      var typeName = row.querySelector('[data-lf="ticketTypeName"]').value.trim();
      var rc = Number(row.querySelector('[data-lf="rowCount"]').value) || 0;
      var pr = Number(row.querySelector('[data-lf="perRow"]').value) || 0;
      if (!code && !name) return;
      areas.push({
        code: code || name,
        name: name || code,
        ticketTypeName: typeName,
        rows: Array.from({ length: Math.max(0, rc) }, function (_, r) { return { label: String(r + 1), count: Math.max(0, pr) }; })
      });
    });
    return areas.length ? { stage: '舞台', areas: areas } : null;
  }

  function openVenueModal(id) {
    var v = null;
    for (var i = 0; i < state.venues.length; i += 1) if (state.venues[i].id === id) v = state.venues[i];
    document.getElementById('venueModalTitle').textContent = v ? '编辑场馆' : '新增场馆';
    document.getElementById('vId').value = v ? v.id : '';
    document.getElementById('vName').value = v ? v.name || '' : '';
    document.getElementById('vProvince').value = v ? v.province || '甘肃省' : '甘肃省';
    document.getElementById('vCity').value = v ? v.city || '天水市' : '天水市';
    document.getElementById('vDistrict').value = v ? v.district || '秦安县' : '秦安县';
    document.getElementById('vAddress').value = v ? v.address || '' : '';
    document.getElementById('vContactName').value = v ? v.contactName || '' : '';
    document.getElementById('vContactPhone').value = v ? v.contactPhone || '' : '';
    document.getElementById('vCapacity').value = v ? v.capacity || 0 : 0;
    document.getElementById('vLat').value = v ? v.latitude || '' : '';
    document.getElementById('vLng').value = v ? v.longitude || '' : '';
    document.getElementById('vArrival').value = v ? v.arrivalGuide || '' : '';
    document.getElementById('vFacilities').value = (v && Array.isArray(v.facilities) ? v.facilities : []).map(function (f) { return f.name + '|' + (f.desc || ''); }).join('\n');
    document.getElementById('vTransport').value = (v && Array.isArray(v.transport) ? v.transport : []).map(function (t) { return (t.type || '') + '|' + t.line + '|' + (t.tip || ''); }).join('\n');
    var areas = (v && v.layout && Array.isArray(v.layout.areas)) ? v.layout.areas : [];
    document.getElementById('vLayoutAreas').innerHTML = areas.length ? areas.map(layoutAreaHtml).join('') : '';
    refreshLayoutSums();
    document.getElementById('vErr').style.display = 'none';
    openModal('venueModal');
  }
  function parseLines(text) {
    return String(text || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function submitVenue() {
    var errEl = document.getElementById('vErr');
    function showErr(msg) { errEl.textContent = msg; errEl.style.display = 'block'; }
    var name = document.getElementById('vName').value.trim();
    var address = document.getElementById('vAddress').value.trim();
    if (!name) return showErr('请填写场馆名称');
    if (!address) return showErr('请填写详细地址');
    var body = {
      name: name,
      province: document.getElementById('vProvince').value.trim(),
      city: document.getElementById('vCity').value.trim(),
      district: document.getElementById('vDistrict').value.trim(),
      address: address,
      contactName: document.getElementById('vContactName').value.trim(),
      contactPhone: document.getElementById('vContactPhone').value.trim(),
      capacity: Number(document.getElementById('vCapacity').value) || 0,
      arrivalGuide: document.getElementById('vArrival').value.trim(),
      facilities: parseLines(document.getElementById('vFacilities').value).map(function (line) {
        var p = line.split('|');
        return { name: p[0], desc: p[1] || '' };
      }),
      transport: parseLines(document.getElementById('vTransport').value).map(function (line) {
        var p = line.split('|');
        return { type: p[0] || '', line: p[1] || p[0], tip: p[2] || '' };
      })
    };
    body.layout = collectVenueLayout();
    var lat = document.getElementById('vLat').value.trim();
    var lng = document.getElementById('vLng').value.trim();
    if (lat !== '') body.latitude = Number(lat);
    if (lng !== '') body.longitude = Number(lng);
    var id = document.getElementById('vId').value;
    if (id) body.id = id;
    var btn = document.getElementById('btnVenueSave');
    btn.disabled = true;
    api('POST', '/v1/ticket/venues', body).then(function () {
      toast(id ? '场馆已更新' : '场馆已创建', 'success');
      closeModal('venueModal');
      loadVenues();
    }).catch(function (e) { showErr(e.message); }).then(function () { btn.disabled = false; });
  }

  // ---------------------------------------------------------------- 演出
  function loadEvents() {
    var type = document.getElementById('evType').value;
    var status = document.getElementById('evStatus').value;
    var qs = [];
    if (type) qs.push('type=' + encodeURIComponent(type));
    if (status) qs.push('status=' + encodeURIComponent(status));
    return api('GET', '/v1/ticket/events' + (qs.length ? '?' + qs.join('&') : '')).then(function (j) {
      state.events = j.data || [];
      renderEvents();
      loadSessions();
      fillEventSelects();
    }).catch(function (e) { toast('演出加载失败：' + e.message, 'error'); });
  }
  function renderEvents() {
    var tb = document.getElementById('evTbody');
    if (!tb) return;
    if (!state.events.length) { tb.innerHTML = '<tr><td colspan="7" class="lc-empty">暂无演出，请新建演出</td></tr>'; return; }
    tb.innerHTML = state.events.map(function (ev) {
      var published = ev.status === 'published';
      var ops = '<button class="btn btn-secondary btn-sm" data-ev-edit="' + esc(ev.id) + '">编辑</button> ';
      ops += '<button class="btn btn-secondary btn-sm" data-ev-session="' + esc(ev.id) + '">建场次</button> ';
      if (canWrite) {
        ops += published
          ? '<button class="btn btn-secondary btn-sm" data-ev-status="' + esc(ev.id) + '" data-to="closed">下架</button>'
          : '<button class="btn btn-primary btn-sm" data-ev-status="' + esc(ev.id) + '" data-to="published">发布</button>';
      }
      return '<tr>' +
        '<td>' + esc(ev.title) + (ev.subtitle ? '<div class="tk-sub">' + esc(ev.subtitle) + '</div>' : '') + '</td>' +
        '<td>' + badge(TYPE_LABEL[ev.type] || ev.type, ev.type === 'public_welfare' ? 'green' : ev.type === 'temple_fair' ? 'orange' : 'blue') + '</td>' +
        '<td>' + (ev.freeFlag ? badge('免费', 'green') : (ev.minPrice == null ? '—' : money(ev.minPrice) + ' 起')) + '</td>' +
        '<td>' + (ev.identityRequired ? badge('实名', 'orange') : '—') + '</td>' +
        '<td>' + badge(EVENT_STATUS[ev.status] || ev.status, statusTone(ev.status)) + '</td>' +
        '<td>' + ((ev.sessions || []).length) + '</td>' +
        '<td>' + ops + '</td>' +
        '</tr>';
    }).join('');
    tb.querySelectorAll('[data-ev-status]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var to = btn.getAttribute('data-to');
        if (!window.confirm(to === 'published' ? '确认发布该演出？发布后小程序可见并可预约' : '确认下架该演出？下架后小程序不再展示')) return;
        api('POST', '/v1/ticket/events/' + btn.getAttribute('data-ev-status') + '/status', { status: to })
          .then(function () { toast('状态已更新', 'success'); loadEvents(); })
          .catch(function (e) { toast(e.message, 'error'); });
      });
    });
    tb.querySelectorAll('[data-ev-session]').forEach(function (btn) {
      btn.addEventListener('click', function () { openSessionModal(btn.getAttribute('data-ev-session')); });
    });
    tb.querySelectorAll('[data-ev-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-ev-edit');
        var ev = null;
        state.events.forEach(function (x) { if (x.id === id) ev = x; });
        openEventModal(ev);
      });
    });
  }
  function fillEventSelects() {
    var sel = document.getElementById('sEvent');
    if (!sel) return;
    sel.innerHTML = '<option value="">请选择演出</option>' + state.events.map(function (ev) {
      return '<option value="' + esc(ev.id) + '">' + esc(ev.title) + '（' + esc(TYPE_LABEL[ev.type] || ev.type) + '）</option>';
    }).join('');
  }
  var editingEventId = null;
  function openEventModal(ev) {
    var editing = !!(ev && ev.id);
    editingEventId = editing ? ev.id : null;
    var titleEl = document.getElementById('eventModalTitle');
    if (titleEl) titleEl.textContent = editing ? '编辑演出信息' : '新建演出';
    var saveEl = document.getElementById('btnEventSave');
    if (saveEl) saveEl.textContent = editing ? '保存修改' : '创建演出';
    document.getElementById('eType').value = editing && ev.type ? ev.type : 'temple_fair';
    document.getElementById('eTitle').value = editing ? (ev.title || '') : '';
    document.getElementById('eSubtitle').value = editing ? (ev.subtitle || '') : '';
    document.getElementById('eOrganizer').value = editing ? (ev.organizer || '') : '秦安县秦剧团文化演出有限公司';
    document.getElementById('eContact').value = editing ? (ev.contactPhone || '') : '';
    document.getElementById('eFeeRate').value = editing ? (ev.feeRate == null ? '0.006' : String(ev.feeRate)) : '0.006';
    document.getElementById('eSplitRate').value = editing ? (ev.splitRate == null ? '0.9' : String(ev.splitRate)) : '0.9';
    document.getElementById('eDesc').value = editing ? (ev.description || '') : '';
    document.getElementById('eFree').checked = editing ? !!ev.freeFlag : false;
    document.getElementById('eIdentity').checked = editing ? !!ev.identityRequired : false;
    document.getElementById('eStatus').value = editing ? (ev.status || 'draft') : 'draft';
    document.getElementById('eErr').style.display = 'none';
    openModal('eventModal');
  }
  function submitEvent() {
    var errEl = document.getElementById('eErr');
    function showErr(msg) { errEl.textContent = msg; errEl.style.display = 'block'; }
    var title = document.getElementById('eTitle').value.trim();
    if (!title) return showErr('请填写演出名称');
    var type = document.getElementById('eType').value;
    var freeEl = document.getElementById('eFree');
    var identityEl = document.getElementById('eIdentity');
    if (type === 'public_welfare') { freeEl.checked = true; identityEl.checked = true; }
    var feeText = document.getElementById('eFeeRate').value.trim();
    var splitText = document.getElementById('eSplitRate').value.trim();
    var feeRate = feeText === '' ? 0 : Number(feeText);
    var splitRate = splitText === '' ? 0 : Number(splitText);
    if (!isFinite(feeRate) || feeRate < 0 || feeRate > 0.2) {
      return showErr('平台手续费率需在 0 ~ 0.2 之间（0.006 表示 0.6%）');
    }
    if (!isFinite(splitRate) || splitRate < 0 || splitRate > 1) {
      return showErr('剧团分成比例需在 0 ~ 1 之间（0.9 表示 90%）');
    }
    var desc = document.getElementById('eDesc').value.trim();
    if (desc.length > 5000) {
      return showErr('演出简介不能超过 5000 字（当前 ' + desc.length + ' 字）');
    }
    var body = {
      type: type,
      title: title,
      subtitle: document.getElementById('eSubtitle').value.trim(),
      organizer: document.getElementById('eOrganizer').value.trim(),
      contactPhone: document.getElementById('eContact').value.trim(),
      description: desc,
      freeFlag: freeEl.checked,
      identityRequired: identityEl.checked,
      feeRate: feeRate,
      splitRate: splitRate,
      status: document.getElementById('eStatus').value
    };
    var btn = document.getElementById('btnEventSave');
    btn.disabled = true;
    var path = editingEventId ? ('/v1/ticket/events/' + editingEventId) : '/v1/ticket/events';
    api('POST', path, body).then(function () {
      toast(editingEventId ? '演出信息已保存' : '演出已创建', 'success');
      closeModal('eventModal');
      loadEvents();
    }).catch(function (e) {
      var extra = '';
      if (e.detail && e.detail.length) {
        extra = '：' + e.detail.map(function (d) { return (d.field || '') + ' ' + (d.message || ''); }).join('；');
      } else if (e.code === 'VALIDATION_ERROR') {
        extra = '（请检查费率范围 0~0.2、分成范围 0~1、简介不超过 5000 字）';
      }
      showErr((e.message || '保存失败') + extra);
    }).then(function () { btn.disabled = false; });
  }

  // ---------------------------------------------------------------- 场次与票种
  function loadSessions() {
    return api('GET', '/v1/ticket/sessions').then(function (j) {
      state.sessions = j.data || [];
      renderSessions();
    }).catch(function (e) { toast('场次加载失败：' + e.message, 'error'); });
  }
  function eventTitleOf(id) {
    for (var i = 0; i < state.events.length; i += 1) if (state.events[i].id === id) return state.events[i].title;
    return id;
  }
  function renderSessions() {
    var tb = document.getElementById('ssTbody');
    if (!tb) return;
    if (!state.sessions.length) { tb.innerHTML = '<tr><td colspan="7" class="lc-empty">暂无场次，请先新建场次</td></tr>'; return; }
    tb.innerHTML = state.sessions.map(function (s) {
      var types = (s.ticketTypes || []).map(function (t) {
        return '<div class="tk-sub">' + esc(t.name) + ' ¥' + money(t.price) + ' 余 ' + t.remaining + '/' + t.inventory + '</div>';
      }).join('');
      var ops = '<button class="btn btn-secondary btn-sm" data-seatmap="' + esc(s.id) + '">票池</button> ';
      if (canWrite) {
        ops += '<button class="btn btn-secondary btn-sm" data-gen-seats="' + esc(s.id) + '">补座</button> ';
        ops += '<button class="btn btn-secondary btn-sm" data-ss-edit="' + esc(s.id) + '">编辑</button> ';
        ops += s.status === 'onsale'
          ? '<button class="btn btn-secondary btn-sm" data-ss-status="' + esc(s.id) + '" data-to="closed">停售</button>'
          : '<button class="btn btn-primary btn-sm" data-ss-status="' + esc(s.id) + '" data-to="onsale">开售</button>';
      }
      return '<tr>' +
        '<td>' + esc(s.sessionNo) + '</td>' +
        '<td>' + esc(eventTitleOf(s.eventId)) + '</td>' +
        '<td>' + fmtTime(s.startAt) + '<div class="tk-sub">至 ' + fmtTime(s.endAt) + '</div></td>' +
        '<td>' + badge(SESSION_STATUS[s.status] || s.status, statusTone(s.status)) + '</td>' +
        '<td>' + s.totalSeats + ' / 售 ' + s.soldSeats + ' / 锁 ' + s.heldSeats + '</td>' +
        '<td>' + (types || '—') + '</td>' +
        '<td>' + ops + '</td>' +
        '</tr>';
    }).join('');
    tb.querySelectorAll('[data-ss-status]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var to = btn.getAttribute('data-to');
        api('POST', '/v1/ticket/sessions/' + btn.getAttribute('data-ss-status') + '/status', { status: to })
          .then(function () { toast(to === 'onsale' ? '场次已开售' : '场次已停售', 'success'); loadSessions(); })
          .catch(function (e) { toast(e.message, 'error'); });
      });
    });
    tb.querySelectorAll('[data-seatmap]').forEach(function (btn) {
      btn.addEventListener('click', function () { openSeatMap(btn.getAttribute('data-seatmap')); });
    });
    tb.querySelectorAll('[data-ss-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () { openSessionEditModal(btn.getAttribute('data-ss-edit')); });
    });
    tb.querySelectorAll('[data-gen-seats]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        api('POST', '/v1/ticket/sessions/' + btn.getAttribute('data-gen-seats') + '/generate-seats', {})
          .then(function (j) {
            var d = j.data || {};
            toast('座位池已补齐：新增 ' + (d.created || 0) + ' 座，共 ' + (d.total || 0) + ' 座', 'success');
            loadSessions();
          })
          .catch(function (e) { toast(e.message, 'error'); });
      });
    });
  }

  var typeRowSeq = 0;
  function typeRowHtml(t) {
    typeRowSeq += 1;
    var id = 'tt' + typeRowSeq;
    t = t || {};
    return '<div class="tk-type-row" id="' + id + '">' +
      '<input class="tk-input" data-f="name" placeholder="票种名称，如 A区甲等票" value="' + esc(t.name || '') + '" />' +
      '<input class="tk-input" data-f="price" type="number" min="0" step="0.01" placeholder="单价" value="' + (t.price == null ? '' : t.price) + '" />' +
      '<input class="tk-input" data-f="rows" type="number" min="1" max="60" placeholder="排数" value="' + (t.rows || 4) + '" />' +
      '<input class="tk-input" data-f="perRow" type="number" min="1" max="60" placeholder="每排座位" value="' + (t.perRow || 10) + '" />' +
      '<input class="tk-input" data-f="max" type="number" min="1" max="20" placeholder="单笔上限" value="' + (t.maxPerOrder || 6) + '" />' +
      '<span class="tk-type-stock" data-stock>库存 0</span>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-del-type>删除</button>' +
      '</div>';
  }
  function refreshTypeStock() {
    var wrap = document.getElementById('sTypes');
    if (!wrap) return;
    wrap.querySelectorAll('.tk-type-row').forEach(function (row) {
      var rows = Number(row.querySelector('[data-f="rows"]').value) || 0;
      var perRow = Number(row.querySelector('[data-f="perRow"]').value) || 0;
      var stock = row.querySelector('[data-stock]');
      if (stock) stock.textContent = '库存 ' + (rows * perRow);
    });
  }
  function bindTypeRows() {
    var wrap = document.getElementById('sTypes');
    if (!wrap) return;
    wrap.addEventListener('input', function (e) {
      if (e.target && e.target.getAttribute('data-f')) refreshTypeStock();
    });
    wrap.addEventListener('click', function (e) {
      var del = e.target.closest ? e.target.closest('[data-del-type]') : null;
      if (!del) return;
      var rows = wrap.querySelectorAll('.tk-type-row');
      if (rows.length <= 1) { toast('至少保留一个票种', 'info'); return; }
      del.closest('.tk-type-row').remove();
      refreshTypeStock();
    });
  }
  function openSessionModal(eventId) {
    document.getElementById('ssErr').style.display = 'none';
    document.getElementById('sEvent').value = eventId || '';
    document.getElementById('sVenue').value = '';
    document.getElementById('sStatus').value = 'onsale';
    document.getElementById('sSessionRemark').value = '';
    var start = new Date(Date.now() + 24 * 3600 * 1000);
    start.setMinutes(0, 0, 0);
    function local(d) {
      var p = function (n) { return String(n).padStart(2, '0'); };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    document.getElementById('sStart').value = local(start);
    document.getElementById('sEnd').value = local(new Date(start.getTime() + 2 * 3600 * 1000));
    document.getElementById('sTypes').innerHTML = typeRowHtml({ name: 'A区甲等票', price: '', rows: 4, perRow: 10, maxPerOrder: 6 });
    refreshTypeStock();
    openModal('sessionModal');
  }
  function collectTicketTypes() {
    var rows = [];
    document.querySelectorAll('#sTypes .tk-type-row').forEach(function (row) {
      var name = row.querySelector('[data-f="name"]').value.trim();
      var price = row.querySelector('[data-f="price"]').value;
      var rowsN = Number(row.querySelector('[data-f="rows"]').value) || 0;
      var perRow = Number(row.querySelector('[data-f="perRow"]').value) || 0;
      var max = Number(row.querySelector('[data-f="max"]').value) || 6;
      rows.push({ name: name, price: price === '' ? 0 : Number(price), rows: rowsN, perRow: perRow, maxPerOrder: max });
    });
    return rows;
  }
  function submitSession() {
    var errEl = document.getElementById('ssErr');
    function showErr(msg) { errEl.textContent = msg; errEl.style.display = 'block'; }
    var eventId = document.getElementById('sEvent').value;
    if (!eventId) return showErr('请选择演出');
    var startAt = document.getElementById('sStart').value;
    var endAt = document.getElementById('sEnd').value;
    if (!startAt || !endAt) return showErr('请填写场次起止时间');
    if (new Date(endAt) <= new Date(startAt)) return showErr('结束时间必须晚于开始时间');
    var types = collectTicketTypes();
    for (var i = 0; i < types.length; i += 1) {
      if (!types[i].name) return showErr('第 ' + (i + 1) + ' 个票种缺少名称');
      if (types[i].rows < 1 || types[i].perRow < 1) return showErr('第 ' + (i + 1) + ' 个票种的排数/每排座位必须大于 0');
    }
    var letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    var layout = {
      stage: '舞台',
      areas: types.map(function (t, idx) {
        return {
          code: letters[idx] || String(idx + 1),
          name: t.name,
          ticketTypeName: t.name,
          rows: Array.from({ length: t.rows }, function (_, r) { return { label: String(r + 1), count: t.perRow }; })
        };
      })
    };
    var body = {
      eventId: eventId,
      venueId: document.getElementById('sVenue').value || '',
      startAt: startAt,
      endAt: endAt,
      status: document.getElementById('sStatus').value,
      remark: document.getElementById('sSessionRemark').value.trim(),
      ticketTypes: types.map(function (t) {
        return {
          name: t.name,
          price: t.price,
          inventory: t.rows * t.perRow,
          maxPerOrder: t.maxPerOrder,
          minPerOrder: 1,
          saleStatus: 'onsale'
        };
      }),
      layout: layout
    };
    var btn = document.getElementById('btnSessionSave');
    btn.disabled = true;
    api('POST', '/v1/ticket/sessions', body).then(function () {
      toast('场次与票池已创建', 'success');
      closeModal('sessionModal');
      loadEvents();
    }).catch(function (e) { showErr(e.message); }).then(function () { btn.disabled = false; });
  }

  // ---------------------------------------------------------------- 编辑场次 / 票价
  var editingSessionId = null;
  var esTypeSeq = 0;
  function toLocalInput(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function esTypeRowHtml(t) {
    esTypeSeq += 1;
    t = t || {};
    return '<div class="tk-type-row" id="est' + esTypeSeq + '" data-type-id="' + esc(t.id || '') + '" data-sold="' + (Number(t.sold) || 0) + '">' +
      '<input class="tk-input" data-ef="name" placeholder="票种名称" value="' + esc(t.name || '') + '" />' +
      '<input class="tk-input" data-ef="price" type="number" min="0" step="0.01" placeholder="单价" value="' + (t.price == null ? '' : t.price) + '" />' +
      '<input class="tk-input" data-ef="inventory" type="number" min="0" placeholder="库存" value="' + (t.inventory == null ? '' : t.inventory) + '" />' +
      '<input class="tk-input" data-ef="max" type="number" min="1" max="20" placeholder="单笔上限" value="' + (t.maxPerOrder || 6) + '" />' +
      '<select class="tk-input" data-ef="saleStatus">' +
      '<option value="onsale"' + (t.saleStatus === 'stopped' ? '' : ' selected') + '>在售</option>' +
      '<option value="stopped"' + (t.saleStatus === 'stopped' ? ' selected' : '') + '>停售</option>' +
      '</select>' +
      '<span class="tk-type-stock">已售 ' + (Number(t.sold) || 0) + '</span>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-del-estype>删除</button>' +
      '</div>';
  }
  function esAreaRowHtml(area, types) {
    var opts = types.map(function (t) {
      var selected = (area.ticketTypeId && area.ticketTypeId === t.id) ||
        (!area.ticketTypeId && area.ticketTypeName && area.ticketTypeName === t.name);
      return '<option value="' + esc(t.id) + '"' + (selected ? ' selected' : '') + '>' + esc(t.name) + ' ¥' + money(t.price) + '</option>';
    }).join('');
    return '<div class="tk-type-row" data-area-code="' + esc(area.code) + '" style="grid-template-columns:1.4fr 2fr;">' +
      '<span class="tk-input" style="border:none;background:transparent;padding-left:0;">' +
      esc(area.name || area.code) + '（' + esc(area.code) + '）</span>' +
      '<select class="tk-input" data-ef="areaType">' + opts + '</select>' +
      '</div>';
  }
  function renderEsAreas(areas, types) {
    var wrap = document.getElementById('esAreas');
    if (!wrap) return;
    if (!areas.length) { wrap.innerHTML = '<div class="lc-empty">该场次暂无区域布局信息</div>'; return; }
    wrap.innerHTML = areas.map(function (a) { return esAreaRowHtml(a, types); }).join('');
  }
  function openSessionEditModal(sessionId) {
    var s = null;
    for (var i = 0; i < state.sessions.length; i += 1) if (state.sessions[i].id === sessionId) s = state.sessions[i];
    if (!s) return;
    editingSessionId = s.id;
    document.getElementById('esErr').style.display = 'none';
    document.getElementById('sessionEditModalTitle').textContent = '编辑场次 · ' + (s.sessionNo || s.id);
    document.getElementById('esEvent').value = eventTitleOf(s.eventId);
    var venueSel = document.getElementById('esVenue');
    venueSel.innerHTML = '<option value="">（不指定场馆）</option>' + state.venues.map(function (v) {
      return '<option value="' + esc(v.id) + '">' + esc(v.name) + '</option>';
    }).join('');
    venueSel.value = s.venueId || '';
    document.getElementById('esStatus').value = s.status || 'onsale';
    document.getElementById('esStart').value = toLocalInput(s.startAt);
    document.getElementById('esEnd').value = toLocalInput(s.endAt);
    document.getElementById('esRemark').value = s.remark || '';
    var types = s.ticketTypes || [];
    document.getElementById('esTypes').innerHTML = types.length ? types.map(esTypeRowHtml).join('') : esTypeRowHtml({});
    var areas = (s.layout && Array.isArray(s.layout.areas)) ? s.layout.areas : [];
    if (!areas.length) {
      // 旧场次可能没有布局快照，退化为从座位图推断区域
      api('GET', '/v1/ticket/public/sessions/' + s.id + '/seats').then(function (j) {
        var map = {};
        ((j.data && j.data.seats) || []).forEach(function (seat) {
          if (!map[seat.areaCode]) map[seat.areaCode] = { code: seat.areaCode, name: seat.areaName || seat.areaCode, ticketTypeId: seat.ticketTypeId };
        });
        renderEsAreas(Object.keys(map).map(function (k) { return map[k]; }), types);
      }).catch(function () { renderEsAreas([], types); });
    } else {
      renderEsAreas(areas, types);
    }
    openModal('sessionEditModal');
  }
  function submitSessionEdit() {
    var errEl = document.getElementById('esErr');
    function showErr(msg) { errEl.textContent = msg; errEl.style.display = 'block'; }
    errEl.style.display = 'none';
    if (!editingSessionId) return showErr('场次信息缺失，请刷新后重试');
    var startAt = document.getElementById('esStart').value;
    var endAt = document.getElementById('esEnd').value;
    if (!startAt || !endAt) return showErr('请填写场次起止时间');
    if (new Date(endAt) <= new Date(startAt)) return showErr('结束时间必须晚于开始时间');
    var types = [];
    var bad = '';
    document.querySelectorAll('#esTypes .tk-type-row').forEach(function (row) {
      var name = row.querySelector('[data-ef="name"]').value.trim();
      var price = row.querySelector('[data-ef="price"]').value;
      var inv = row.querySelector('[data-ef="inventory"]').value;
      var max = Number(row.querySelector('[data-ef="max"]').value) || 6;
      var saleStatus = row.querySelector('[data-ef="saleStatus"]').value;
      var sold = Number(row.getAttribute('data-sold')) || 0;
      if (!name) bad = '票种名称不能为空';
      else if (inv !== '' && Number(inv) < sold) bad = '「' + name + '」库存不能小于已售 ' + sold + ' 张';
      else if (price !== '' && Number(price) < 0) bad = '「' + name + '」价格不合法';
      types.push({
        id: row.getAttribute('data-type-id') || '',
        name: name,
        price: price === '' ? 0 : Number(price),
        inventory: inv === '' ? undefined : Number(inv),
        maxPerOrder: max,
        saleStatus: saleStatus
      });
    });
    if (bad) return showErr(bad);
    var areas = [];
    document.querySelectorAll('#esAreas [data-area-code]').forEach(function (row) {
      var sel = row.querySelector('[data-ef="areaType"]');
      if (sel && sel.value) areas.push({ areaCode: row.getAttribute('data-area-code'), ticketTypeId: sel.value });
    });
    var btn = document.getElementById('btnSessionEditSave');
    btn.disabled = true;
    api('POST', '/v1/ticket/sessions/' + editingSessionId, {
      venueId: document.getElementById('esVenue').value || '',
      startAt: startAt,
      endAt: endAt,
      status: document.getElementById('esStatus').value,
      remark: document.getElementById('esRemark').value.trim()
    }).then(function () {
      return api('POST', '/v1/ticket/sessions/' + editingSessionId + '/pricing', { ticketTypes: types, areas: areas });
    }).then(function () {
      toast('场次与票价已更新，小程序实时生效', 'success');
      closeModal('sessionEditModal');
      loadSessions();
    }).catch(function (e) { showErr(e.message); }).then(function () { btn.disabled = false; });
  }

  // 票池座位图：VenueSeatMap 场馆组件 + 5 秒轮询同步座位状态
  var seatMapInstance = null;
  var seatPollTimer = null;
  var seatPollBusy = false;
  var seatSessionId = null;
  var seatSignature = '';

  function seatNaturalCompare(a, b) {
    return String(a).localeCompare(String(b), 'zh-CN', { numeric: true });
  }
  function rowHeightOf(sec) {
    return (Number(sec.rowCount) - 1) * (sec.seatH + sec.rowGap) + sec.seatH;
  }

  /** 扁平座位数据 → VenueSeatMap 场馆结构（按区域自动排布舞台/通道/台阶） */
  function buildSeatMapData(d) {
    var seats = (d.seats || []).slice();
    var layout = (d.session && d.session.layout) || null;
    var groups = {};
    var groupOrder = [];
    seats.forEach(function (s) {
      var code = s.areaCode || 'A';
      if (!groups[code]) {
        groups[code] = { code: code, name: s.areaName || code, seats: [] };
        groupOrder.push(code);
      }
      groups[code].seats.push(s);
    });
    var orderedCodes = [];
    if (layout && Array.isArray(layout.areas)) {
      layout.areas.forEach(function (a) {
        var code = a.code || a.name;
        if (groups[code] && orderedCodes.indexOf(code) < 0) orderedCodes.push(code);
      });
    }
    groupOrder.forEach(function (code) {
      if (orderedCodes.indexOf(code) < 0) orderedCodes.push(code);
    });

    var statusMap = {};
    var orderMap = {};
    var priceMap = {};
    var sections = orderedCodes.map(function (code) {
      var g = groups[code];
      var rowMap = {};
      var rowOrder = [];
      g.seats.forEach(function (s) {
        var rowKey = String(s.row == null ? '1' : s.row);
        if (!rowMap[rowKey]) { rowMap[rowKey] = []; rowOrder.push(rowKey); }
        rowMap[rowKey].push(s);
      });
      rowOrder.sort(seatNaturalCompare);
      var rowLabels = [];
      var seatNoRows = [];
      var maxSeats = 1;
      var firstPrice = null;
      rowOrder.forEach(function (rowKey, rowIndex) {
        var list = rowMap[rowKey].slice().sort(function (a, b) { return seatNaturalCompare(a.no, b.no); });
        rowLabels.push(rowKey);
        var seatNos = [];
        list.forEach(function (s, colIndex) {
          var id = code + '-r' + rowIndex + '-c' + colIndex;
          statusMap[id] = s.status === 'blocked' ? 'disabled' : (s.status || 'available');
          if (s.order) orderMap[id] = s.order;
          if (s.price != null) {
            priceMap[id] = Number(s.price);
            if (firstPrice == null) firstPrice = Number(s.price);
          }
          seatNos.push(s.no);
        });
        seatNoRows.push(seatNos);
        maxSeats = Math.max(maxSeats, list.length);
      });
      var kind = /贵宾|vip/i.test(g.name + code) ? 'vip' : (/楼座|包厢|二层/.test(g.name) ? 'balcony' : 'normal');
      return {
        id: code,
        name: g.name,
        kind: kind,
        color: kind === 'vip' ? '#d97706' : kind === 'balcony' ? '#7c3aed' : '#2563eb',
        price: firstPrice == null ? 0 : firstPrice,
        rowCount: rowOrder.length,
        seatsPerRow: maxSeats,
        rowLabels: rowLabels,
        seatNoRows: seatNoRows,
        seatW: 30, seatH: 24, seatGap: 6, rowGap: 42,
        numbering: 'seq', rowLabelType: 'number'
      };
    });
    if (!sections.length) return null;

    var PITCH = 36;
    var CENTER_GAP = 110;
    var MARGIN = 90;
    var secWidth = function (sec) { return sec.seatsPerRow * PITCH - 6; };
    var vip = null;
    var others = [];
    sections.forEach(function (sec) {
      if (!vip && sec.kind === 'vip') vip = sec;
      else others.push(sec);
    });
    var front = others.slice(0, 2);
    var rear = others.slice(2);
    var frontLeft = front[0] || null;
    var frontRight = front[1] || null;
    var needWidth = (frontLeft ? secWidth(frontLeft) : 0) + (frontRight ? secWidth(frontRight) : 0) + CENTER_GAP + MARGIN * 2;
    var hallWidth = Math.max(2400, needWidth, vip ? secWidth(vip) + MARGIN * 2 : 0);
    var centerX = hallWidth / 2;

    var stage = {
      x: centerX - 750, y: 60, width: 1500, height: 300,
      label: (layout && layout.stage) || '舞　台'
    };
    var y = 430;
    var vipBottom = y;
    if (vip) {
      vip.x = centerX - secWidth(vip) / 2;
      vip.y = y;
      vipBottom = y + rowHeightOf(vip);
      y = vipBottom + 90;
    }
    var frontY = vip ? y : 430;
    if (frontLeft && frontRight) {
      frontLeft.x = centerX - CENTER_GAP / 2 - secWidth(frontLeft);
      frontRight.x = centerX + CENTER_GAP / 2;
    } else if (frontLeft) {
      frontLeft.x = centerX - secWidth(frontLeft) / 2;
    }
    if (frontLeft) frontLeft.y = frontY;
    if (frontRight) frontRight.y = frontY;
    var frontHeight = Math.max(frontLeft ? rowHeightOf(frontLeft) : 0, frontRight ? rowHeightOf(frontRight) : 0);
    var bottom = frontY + frontHeight;

    var aisles = [];
    var steps = [];
    if (frontLeft && frontRight) {
      aisles.push({
        x: centerX - CENTER_GAP / 2, y: frontY - 16, width: CENTER_GAP, height: frontHeight + 32,
        label: '通道', vertical: true
      });
    }
    if (rear.length) {
      var rearY = bottom + 80;
      aisles.push({ x: MARGIN - 30, y: bottom + 22, width: hallWidth - MARGIN * 2 + 60, height: 36, label: '通道' });
      rear.forEach(function (sec) {
        sec.x = centerX - secWidth(sec) / 2;
        sec.y = rearY;
        rearY += rowHeightOf(sec) + 46;
      });
      bottom = rearY - 46;
    }
    var stepHeight = Math.max(160, bottom - frontY);
    steps.push({ x: 30, y: frontY, width: 54, height: stepHeight, label: '台阶', count: Math.min(16, Math.max(6, Math.round(stepHeight / 70))) });
    steps.push({ x: hallWidth - 84, y: frontY, width: 54, height: stepHeight, label: '台阶', count: Math.min(16, Math.max(6, Math.round(stepHeight / 70))) });

    return {
      meta: {
        name: '场次座位图' + (d.session && d.session.sessionNo ? ' · ' + d.session.sessionNo : ''),
        width: hallWidth,
        depth: Math.ceil(bottom + 130),
        unit: 'cm'
      },
      stage: stage,
      aisles: aisles,
      steps: steps,
      sections: sections,
      statusMap: statusMap,
      orderMap: orderMap,
      priceMap: priceMap
    };
  }

  function seatMapSignature(d) {
    var seats = d.seats || [];
    var areas = {};
    seats.forEach(function (s) {
      areas[s.areaCode] = (areas[s.areaCode] || 0) + 1;
    });
    return seats.length + '|' + Object.keys(areas).sort().map(function (k) { return k + ':' + areas[k]; }).join(',');
  }

  function renderSeatStats(d) {
    var elStats = document.getElementById('seatDetail');
    if (!elStats) return;
    var stats = d.stats || {};
    elStats.textContent = '总 ' + (stats.total || 0) + ' 座 · 可售 ' + (stats.available || 0) +
      ' · 锁定 ' + (stats.held || 0) + ' · 已售 ' + (stats.sold || 0) + ' · 停售 ' + (stats.blocked || 0) +
      ' · 版本 v' + ((d.session && d.session.rowVersion) || 0) + ' · 每 5 秒自动同步';
  }

  function fetchSeatMap(initial) {
    var sessionId = seatSessionId;
    if (!sessionId || seatPollBusy) return;
    var modal = document.getElementById('seatMapModal');
    if (!modal || !modal.classList.contains('open')) { stopSeatPoll(); return; }
    seatPollBusy = true;
    api('GET', '/v1/ticket/sessions/' + sessionId + '/seat-map').then(function (j) {
      if (seatSessionId !== sessionId) return;
      var d = j.data || {};
      var signature = seatMapSignature(d);
      var data = buildSeatMapData(d);
      if (!data) {
        document.getElementById('seatMapBody').innerHTML = '<div class="lc-empty">该场次暂无座位，请先在场次列表执行「补座」</div>';
        return;
      }
      if (!seatMapInstance || signature !== seatSignature) {
        if (seatMapInstance) seatMapInstance.destroy();
        seatMapInstance = new VenueSeatMap(document.getElementById('seatMapBody'), data, { viewMode: true });
        seatSignature = signature;
      } else {
        seatMapInstance.updateSeatData(data.statusMap, data.orderMap, data.priceMap);
      }
      renderSeatStats(d);
    }).catch(function (e) {
      if (initial) {
        document.getElementById('seatMapBody').innerHTML = '<div class="lc-empty">加载失败：' + esc(e.message) + '</div>';
      }
    }).then(function () { seatPollBusy = false; });
  }

  function stopSeatPoll() {
    if (seatPollTimer) { clearInterval(seatPollTimer); seatPollTimer = null; }
  }

  function openSeatMap(sessionId) {
    var body = document.getElementById('seatMapBody');
    stopSeatPoll();
    if (seatMapInstance) { seatMapInstance.destroy(); seatMapInstance = null; }
    seatSessionId = sessionId;
    seatSignature = '';
    body.innerHTML = '<div class="lc-empty">加载中…</div>';
    var detail = document.getElementById('seatDetail');
    if (detail) detail.textContent = '正在加载座位池…';
    openModal('seatMapModal');
    fetchSeatMap(true);
    seatPollTimer = setInterval(function () { fetchSeatMap(false); }, 5000);
  }

  // ---------------------------------------------------------------- 订单
  function loadOrders(page) {
    state.orderPage = page || 1;
    var qs = ['page=' + state.orderPage, 'pageSize=' + state.orderPageSize];
    var status = document.getElementById('oStatus').value;
    var phone = document.getElementById('oPhone').value.trim();
    if (status) qs.push('status=' + encodeURIComponent(status));
    if (phone) qs.push('phone=' + encodeURIComponent(phone));
    api('GET', '/v1/ticket/orders?' + qs.join('&')).then(function (j) {
      state.orders = j.data || [];
      state.orderTotal = (j.meta && j.meta.total) || state.orders.length;
      renderOrders();
    }).catch(function (e) { toast('订单加载失败：' + e.message, 'error'); });
  }
  function renderOrders() {
    var tb = document.getElementById('orderTbody');
    if (!tb) return;
    if (!state.orders.length) { tb.innerHTML = '<tr><td colspan="9" class="lc-empty">暂无订单</td></tr>'; }
    else {
      tb.innerHTML = state.orders.map(function (o) {
        var payLabel = o.paymentMethod === 'offline' ? '线下收款' : o.paymentMethod === 'wxpay' ? '微信支付' : '';
        var actions = o.status === 'pending_payment'
          ? '<button class="btn btn-primary btn-sm" data-order-confirm="' + esc(o.orderNo) + '">确认收款</button>' +
            ' <button class="btn btn-secondary btn-sm" data-order-cancel="' + esc(o.orderNo) + '">取消</button>'
          : (o.status === 'issued' || o.status === 'paid')
            ? '<button class="btn btn-secondary btn-sm" data-order-refund="' + esc(o.orderNo) + '">退款</button>'
            : '—';
        return '<tr data-order-no="' + esc(o.orderNo) + '">' +
          '<td>' + esc(o.orderNo) + '</td>' +
          '<td>' + badge(TYPE_LABEL[o.orderType] || o.orderType, o.orderType === 'public_welfare' ? 'green' : o.orderType === 'temple_fair' ? 'orange' : 'blue') + '</td>' +
          '<td>' + esc(o.customerName) + '<div class="tk-sub">' + esc(o.phone) + (o.idCardMasked ? ' · ' + esc(o.idCardMasked) : '') + '</div></td>' +
          '<td>¥' + money(o.paidAmount) + '<div class="tk-sub">应付 ¥' + money(o.payableAmount) + '</div>' +
            (o.status === 'refunded' ? '<div class="tk-sub">已退 ¥' + money(o.refundAmount || 0) + '</div>' : '') + '</td>' +
          '<td>¥' + money(o.feeAmount) + '<div class="tk-sub">分成 ¥' + money(o.splitAmount) + '</div></td>' +
          '<td>' + badge(ORDER_STATUS[o.status] || o.status, statusTone(o.status)) + (payLabel ? '<div class="tk-sub">' + payLabel + '</div>' : '') + '</td>' +
          '<td>' + fmtTime(o.createdAt) + '</td>' +
          '<td>' + fmtTime(o.paidAt) + '</td>' +
          '<td>' + actions + '</td>' +
          '</tr>';
      }).join('');
    }
    var info = document.getElementById('orderPageInfo');
    if (info) info.textContent = '第 ' + state.orderPage + ' 页 · 共 ' + state.orderTotal + ' 条';
    var prev = document.getElementById('orderPrev'); if (prev) prev.disabled = state.orderPage <= 1;
    var next = document.getElementById('orderNext');
    if (next) next.disabled = state.orderPage * state.orderPageSize >= state.orderTotal;
  }
  function confirmOrderPayment(orderNo) {
    if (!window.confirm('确认已收到订单 ' + orderNo + ' 的款项？确认后将立即出票。')) return;
    api('POST', '/v1/ticket/orders/' + encodeURIComponent(orderNo) + '/confirm-payment', {}).then(function (j) {
      var n = ((j.data && j.data.tickets) || []).length;
      toast('已确认收款并出票 ' + n + ' 张', 'success');
      loadOrders(state.orderPage);
    }).catch(function (e) { toast('确认收款失败：' + e.message, 'error'); });
  }
  function cancelPendingOrder(orderNo) {
    if (!window.confirm('确认取消订单 ' + orderNo + '？取消后座位立即释放。')) return;
    api('POST', '/v1/ticket/orders/' + encodeURIComponent(orderNo) + '/cancel', {}).then(function () {
      toast('订单已取消，座位已释放', 'success');
      loadOrders(state.orderPage);
    }).catch(function (e) { toast('取消失败：' + e.message, 'error'); });
  }
  function refundOrder(orderNo) {
    var reason = window.prompt('退款原因（必填，将留痕）：', '');
    if (!reason || !reason.trim()) { return; }
    if (!window.confirm('确认退款订单 ' + orderNo + '？\n\n规则：已核销不可退；未开演释放座位，已开演仅做财务冲正。')) return;
    api('POST', '/v1/ticket/orders/' + encodeURIComponent(orderNo) + '/refund', { reason: reason.trim() }).then(function (j) {
      var d = j.data || {};
      toast('退款完成：¥' + money(d.amount) + '，释放座位 ' + (d.seatsReleased || 0) + ' 个', 'success');
      loadOrders(state.orderPage);
    }).catch(function (e) { toast('退款失败：' + e.message, 'error'); });
  }

  // ---------------------------------------------------------------- 分账配置
  var splitState = { rows: [], active: null, editingId: null };
  var SPLIT_STATUS = { draft: '草稿', active: '已生效', archived: '已归档' };
  function splitPctText(ratio) {
    return (Number(ratio) * 100).toFixed(2) + '%';
  }
  function loadSplitSchemes() {
    return api('GET', '/v1/ticket/split-schemes?page=1&pageSize=50').then(function (j) {
      var d = j.data || {};
      splitState.rows = d.rows || [];
      splitState.active = d.active || null;
      renderSplitSchemes();
    }).catch(function (e) { toast('分账方案加载失败：' + e.message, 'error'); });
  }
  function renderSplitSchemes() {
    var activeEl = document.getElementById('splitActive');
    if (activeEl) {
      var a = splitState.active;
      activeEl.textContent = a
        ? '当前生效：' + a.name + '（v' + a.version + '）｜手续费 ' + splitPctText(a.feeRatio) +
          '｜平台 ' + splitPctText(a.platformRatio) + '｜剧院 ' + splitPctText(a.theatreRatio) +
          (a.effectiveAt ? '｜生效于 ' + fmtTime(a.effectiveAt) : '')
        : '当前无生效分账方案，新订单按演出自身费率结算';
    }
    var tb = document.getElementById('splitTbody');
    if (!tb) return;
    if (!splitState.rows.length) {
      tb.innerHTML = '<tr><td colspan="8" class="lc-empty">暂无分账方案</td></tr>';
      return;
    }
    tb.innerHTML = splitState.rows.map(function (s) {
      var roleMap = {};
      (s.roles || []).forEach(function (r) { roleMap[r.key] = r; });
      var fee = roleMap.fee || { name: '', ratio: s.feeRatio };
      var platform = roleMap.platform || { name: '', ratio: s.platformRatio };
      var theatre = roleMap.theatre || { name: '', ratio: s.theatreRatio };
      var actions = canEditSplit && s.status === 'draft'
        ? '<button class="btn btn-secondary btn-sm" data-split-edit="' + esc(s.id) + '">编辑</button> ' +
          '<button class="btn btn-primary btn-sm" data-split-publish="' + esc(s.id) + '">发布生效</button> ' +
          '<button class="btn btn-secondary btn-sm" data-split-archive="' + esc(s.id) + '">归档</button>'
        : '—';
      return '<tr>' +
        '<td>' + esc(s.name) + '<div class="tk-sub">' + esc(s.schemeNo) + '</div></td>' +
        '<td>' + esc(fee.name) + '<div class="tk-sub">' + splitPctText(fee.ratio) + '</div></td>' +
        '<td>' + esc(platform.name) + '<div class="tk-sub">' + splitPctText(platform.ratio) + '</div></td>' +
        '<td>' + esc(theatre.name) + '<div class="tk-sub">' + splitPctText(theatre.ratio) + '</div></td>' +
        '<td>' + badge(SPLIT_STATUS[s.status] || s.status, s.status === 'active' ? 'green' : s.status === 'draft' ? 'orange' : '') + '</td>' +
        '<td>v' + (s.version || 1) + '</td>' +
        '<td>' + (s.effectiveAt ? fmtTime(s.effectiveAt) : '—') + '</td>' +
        '<td>' + actions + '</td>' +
        '</tr>';
    }).join('');
  }
  function openSplitModal(id) {
    var row = null;
    for (var i = 0; i < splitState.rows.length; i += 1) {
      if (splitState.rows[i].id === id) row = splitState.rows[i];
    }
    splitState.editingId = row ? row.id : null;
    document.getElementById('splitModalTitle').textContent = row ? '编辑分账方案（草稿）' : '新建分账方案';
    var defaults = {
      fee: { name: 'XX手续费', ratio: 0.006 },
      platform: { name: 'XX平台', ratio: 0.0994 },
      theatre: { name: '剧院', ratio: 0.8946 }
    };
    var map = {};
    if (row && row.roles) row.roles.forEach(function (r) { map[r.key] = r; });
    document.getElementById('sName').value = row ? row.name : '';
    document.getElementById('sFeeName').value = (map.fee && map.fee.name) || defaults.fee.name;
    document.getElementById('sFeeRate').value = ((map.fee ? map.fee.ratio : defaults.fee.ratio) * 100).toFixed(2);
    document.getElementById('sPlatformName').value = (map.platform && map.platform.name) || defaults.platform.name;
    document.getElementById('sPlatformRate').value = ((map.platform ? map.platform.ratio : defaults.platform.ratio) * 100).toFixed(2);
    document.getElementById('sTheatreName').value = (map.theatre && map.theatre.name) || defaults.theatre.name;
    document.getElementById('sTheatreRate').value = ((map.theatre ? map.theatre.ratio : defaults.theatre.ratio) * 100).toFixed(2);
    document.getElementById('sRemark').value = row && row.remark ? row.remark : '';
    document.getElementById('sErr').style.display = 'none';
    updateSplitSum();
    openModal('splitModal');
  }
  function updateSplitSum() {
    var fee = Number(document.getElementById('sFeeRate').value) || 0;
    var platform = Number(document.getElementById('sPlatformRate').value) || 0;
    var theatre = Number(document.getElementById('sTheatreRate').value) || 0;
    var sum = Math.round((fee + platform + theatre) * 100) / 100;
    var el = document.getElementById('sSum');
    el.textContent = '合计 ' + sum.toFixed(2) + '%（需等于 100.00%）';
    el.style.color = Math.abs(sum - 100) < 0.001 ? '#2e7d32' : '#c62828';
  }
  function submitSplitScheme() {
    var errEl = document.getElementById('sErr');
    function showErr(msg) { errEl.textContent = msg; errEl.style.display = 'block'; }
    var name = document.getElementById('sName').value.trim();
    if (!name) return showErr('请填写方案名称');
    function readRole(key, label, nameId, rateId) {
      var roleName = document.getElementById(nameId).value.trim();
      var pct = Number(document.getElementById(rateId).value);
      if (!roleName) throw new Error('请填写' + label + '角色名称');
      if (!isFinite(pct) || pct < 0 || pct > 100) throw new Error(roleName + ' 比例需在 0% ~ 100% 之间');
      return { key: key, name: roleName, ratio: Math.round(pct * 100) / 10000 };
    }
    var roles;
    try {
      roles = [
        readRole('fee', '手续费', 'sFeeName', 'sFeeRate'),
        readRole('platform', '平台', 'sPlatformName', 'sPlatformRate'),
        readRole('theatre', '剧院', 'sTheatreName', 'sTheatreRate')
      ];
    } catch (e) {
      return showErr(e.message);
    }
    var sumBp = roles.reduce(function (s, r) { return s + Math.round(r.ratio * 10000); }, 0);
    if (sumBp !== 10000) {
      return showErr('手续费、平台、剧院三方比例合计必须为 100%（当前 ' + (sumBp / 100).toFixed(2) + '%）');
    }
    var body = { name: name, roles: roles, remark: document.getElementById('sRemark').value.trim() };
    var path = splitState.editingId ? ('/v1/ticket/split-schemes/' + splitState.editingId) : '/v1/ticket/split-schemes';
    api('POST', path, body).then(function () {
      toast('分账方案已保存为草稿', 'success');
      closeModal('splitModal');
      loadSplitSchemes();
    }).catch(function (e) { showErr(e.message); });
  }
  function publishSplitScheme(id) {
    if (!window.confirm('发布后立即对新支付订单生效，并自动归档当前生效方案。确认发布？')) return;
    api('POST', '/v1/ticket/split-schemes/' + encodeURIComponent(id) + '/publish', {}).then(function () {
      toast('分账方案已生效', 'success');
      loadSplitSchemes();
    }).catch(function (e) { toast('发布失败：' + e.message, 'error'); });
  }
  function archiveSplitScheme(id) {
    if (!window.confirm('确认归档该草稿方案？')) return;
    api('POST', '/v1/ticket/split-schemes/' + encodeURIComponent(id) + '/archive', {}).then(function () {
      toast('方案已归档', 'success');
      loadSplitSchemes();
    }).catch(function (e) { toast('归档失败：' + e.message, 'error'); });
  }

  // ---------------------------------------------------------------- 核销
  var CHECKIN_RESULT = { success: '成功', duplicate: '重复核销', invalid: '状态异常', revoked: '已撤销' };
  function loadCheckinLogs() {
    var filter = document.getElementById('ciResultFilter');
    var result = filter ? filter.value : '';
    api('GET', '/v1/ticket/check-in/logs' + (result ? '?result=' + encodeURIComponent(result) : '')).then(function (j) {
      var rows = j.data || [];
      var tb = document.getElementById('checkinLogTbody');
      if (!tb) return;
      if (!rows.length) { tb.innerHTML = '<tr><td colspan="6" class="lc-empty">暂无核销记录</td></tr>'; return; }
      tb.innerHTML = rows.map(function (r) {
        var op = r.result === 'success' && canWrite
          ? '<button class="btn btn-secondary btn-sm" data-revoke="' + esc(r.id) + '">撤销</button>'
          : '—';
        return '<tr><td>' + esc(r.ticketNo) + '</td><td>' + esc(r.sessionId) + '</td>' +
          '<td>' + badge(CHECKIN_RESULT[r.result] || r.result, r.result === 'success' ? 'green' : (r.result === 'revoked' ? 'gray' : 'orange')) + '</td>' +
          '<td>' + esc(r.operator || '—') + '</td><td>' + fmtTime(r.checkedAt) + '</td><td>' + op + '</td></tr>';
      }).join('');
      tb.querySelectorAll('[data-revoke]').forEach(function (btn) {
        btn.addEventListener('click', function () { revokeCheckin(btn.getAttribute('data-revoke')); });
      });
    }).catch(function (e) { toast('核销记录加载失败：' + e.message, 'error'); });
  }
  function revokeCheckin(id) {
    if (!window.confirm('确认撤销该次核销？撤销后电子票恢复为有效状态，并写入撤销记录。')) return;
    api('POST', '/v1/ticket/check-in/' + encodeURIComponent(id) + '/revoke', { reason: '后台撤销核销' })
      .then(function () { toast('核销已撤销', 'success'); loadCheckinLogs(); })
      .catch(function (e) { toast('撤销失败：' + e.message, 'error'); });
  }
  function doCheckIn() {
    var payload = document.getElementById('ciPayload').value.trim();
    if (!payload) { toast('请粘贴电子票核销码', 'info'); return; }
    var result = document.getElementById('ciResult');
    var btn = document.getElementById('btnCheckin');
    btn.disabled = true;
    api('POST', '/v1/ticket/check-in', { qrPayload: payload, gate: document.getElementById('ciGate').value.trim() }).then(function (j) {
      var d = j.data || {};
      result.className = 'lc-keybar ok';
      result.textContent = '核销成功：' + d.ticketNo + ' · ' + (d.seatLabel || '—') + ' · ' + fmtTime(d.usedAt);
      document.getElementById('ciPayload').value = '';
      loadCheckinLogs();
    }).catch(function (e) {
      result.className = 'lc-keybar warn';
      result.textContent = '核销失败：' + e.message + (e.code ? '（' + e.code + '）' : '');
    }).then(function () { btn.disabled = false; });
  }

  // ---------------------------------------------------------------- 财务
  function currentPeriod() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1);
  }
  var lastFinance = null;
  function loadFinance() {
    var periodInput = document.getElementById('fPeriod');
    var dateInput = document.getElementById('fDate');
    var dimInput = document.getElementById('fDimension');
    if (periodInput && !periodInput.value) periodInput.value = currentPeriod();
    var dimension = dimInput ? dimInput.value : 'month';
    var qs = ['dimension=' + encodeURIComponent(dimension)];
    if (dimension === 'month') {
      qs.push('period=' + encodeURIComponent(periodInput ? periodInput.value : ''));
    } else {
      if (dateInput && !dateInput.value) {
        var now = new Date(Date.now() + 8 * 3600 * 1000);
        dateInput.value = now.toISOString().slice(0, 10);
      }
      qs.push('date=' + encodeURIComponent(dateInput ? dateInput.value : ''));
    }
    api('GET', '/v1/ticket/finance/summary?' + qs.join('&')).then(function (j) {
      var d = j.data || {};
      lastFinance = d;
      document.getElementById('fGross').textContent = '¥' + money(d.grossAmount);
      document.getElementById('fFee').textContent = '¥' + money(d.feeAmount);
      document.getElementById('fSplit').textContent = '¥' + money(d.splitAmount);
      document.getElementById('fNet').textContent = '¥' + money(d.netAmount);
      document.getElementById('fCount').textContent = d.orderCount || 0;
      document.getElementById('fLedger').textContent = '¥' + money(d.ledgerAmount) + '（差额 ' + money(d.diffAmount) + '）';
      var byTb = document.getElementById('fTypeTbody');
      var byType = d.byType || [];
      byTb.innerHTML = byType.length ? byType.map(function (t) {
        return '<tr><td>' + esc(ENTRY_LABEL[t.entryType] || t.entryType) + '</td><td>' + t.count + '</td><td>¥' + money(t.amount) + '</td><td>¥' + money(t.feeAmount) + '</td><td>¥' + money(t.splitAmount) + '</td></tr>';
      }).join('') : '<tr><td colspan="5" class="lc-empty">该周期暂无票务收入</td></tr>';
      var eTb = document.getElementById('fEntryTbody');
      var entries = d.entries || [];
      eTb.innerHTML = entries.length ? entries.map(function (e) {
        return '<tr><td>' + esc(e.orderNo) + '</td><td>' + esc(ENTRY_LABEL[e.entryType] || e.entryType) + '</td><td>¥' + money(e.amount) + '</td><td>¥' + money(e.feeAmount) + '</td><td>' + (Number(e.splitRate) * 100).toFixed(1) + '%</td><td>¥' + money(e.splitAmount) + '</td><td>' + esc(e.voucherNo || '—') + '</td><td>' + esc(e.status) + '</td></tr>';
      }).join('') : '<tr><td colspan="8" class="lc-empty">暂无分录</td></tr>';
    }).catch(function (e) { toast('财务汇总加载失败：' + e.message, 'error'); });
    api('GET', '/v1/ticket/finance/status').then(function (j) {
      var d = j.data || {};
      var latest = d.latestReconcile;
      var box = document.getElementById('fReconcileState');
      if (!box) return;
      box.textContent = latest
        ? '最近对账：' + latest.period + ' · ' + (latest.status === 'matched' ? '一致' : '不一致') + ' · 差额 ¥' + money(latest.diffAmount) + ' · ' + fmtTime(latest.checkedAt) + '；待同步分录 ' + (d.pending || 0) + ' 条'
        : '尚未执行月度对账；待同步分录 ' + (d.pending || 0) + ' 条';
    }).catch(function () {});
  }
  function exportFinance() {
    if (!lastFinance) { toast('请先查询汇总', 'info'); return; }
    if (typeof window.__qaEnsureXlsx !== 'function') { toast('导出组件未加载，请刷新页面', 'error'); return; }
    var dimLabel = { day: '日', week: '周', month: '月', all: '全部' }[lastFinance.dimension || 'month'] || '月';
    var d = lastFinance;
    window.__qaEnsureXlsx().then(function (XLSX) {
      var summary = [
        { 项目: '统计维度', 值: dimLabel },
        { 项目: '时间范围起', 值: d.rangeFrom ? fmtTime(d.rangeFrom) : '不限' },
        { 项目: '时间范围止', 值: d.rangeTo ? fmtTime(d.rangeTo) : '不限' },
        { 项目: '订单实收合计', 值: money(d.grossAmount) },
        { 项目: '平台手续费', 值: money(d.feeAmount) },
        { 项目: '剧团分成', 值: money(d.splitAmount) },
        { 项目: '净收入', 值: money(d.netAmount) },
        { 项目: '已入账分录', 值: d.orderCount || 0 },
        { 项目: '台账凭证合计', 值: money(d.ledgerAmount) },
        { 项目: '差额', 值: money(d.diffAmount) }
      ];
      var entries = (d.entries || []).map(function (e) {
        return {
          订单号: e.orderNo,
          分录类型: ENTRY_LABEL[e.entryType] || e.entryType,
          金额: e.amount,
          手续费: e.feeAmount,
          分成比例: (Number(e.splitRate) * 100).toFixed(1) + '%',
          分成额: e.splitAmount,
          凭证号: e.voucherNo || '',
          状态: e.status,
          同步时间: e.syncedAt ? fmtTime(e.syncedAt) : ''
        };
      });
      var book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(summary), '汇总');
      XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(entries), '分录明细');
      XLSX.writeFile(book, '票务对账-' + dimLabel + '-' + new Date().toISOString().slice(0, 10) + '.xlsx');
      toast('对账报表已导出', 'success');
    }).catch(function (e) { toast('导出失败：' + e.message, 'error'); });
  }
  function doReconcile() {
    var period = document.getElementById('fPeriod').value;
    if (!/^\d{4}-\d{2}$/.test(period)) { toast('请填写对账周期（YYYY-MM）', 'info'); return; }
    var btn = document.getElementById('btnReconcile');
    btn.disabled = true;
    api('POST', '/v1/ticket/finance/reconcile', { period: period }).then(function (j) {
      var d = j.data || {};
      var box = document.getElementById('fReconcileState');
      box.className = 'lc-keybar ' + (d.status === 'matched' ? 'ok' : 'warn');
      box.textContent = '对账完成：' + d.period + ' · ' + (d.status === 'matched' ? '账实一致' : '存在差异') +
        ' · 订单实收 ¥' + money(d.grossAmount) + ' · 台账凭证 ¥' + money(d.ledgerAmount) + ' · 差额 ¥' + money(d.diffAmount);
      loadFinance();
    }).catch(function (e) { toast(e.message, 'error'); }).then(function () { btn.disabled = false; });
  }

  // ---------------------------------------------------------------- 弹窗
  function openModal(id) { var el = document.getElementById(id); if (el) el.classList.add('open'); }
  function closeModal(id) {
    var el = document.getElementById(id);
    if (el) el.classList.remove('open');
    if (id === 'seatMapModal') stopSeatPoll();
  }
  document.querySelectorAll('[data-close]').forEach(function (btn) {
    btn.addEventListener('click', function () { closeModal(btn.getAttribute('data-close')); });
  });
  document.querySelectorAll('.lc-modal-backdrop').forEach(function (mask) {
    mask.addEventListener('click', function (e) { if (e.target === mask) mask.classList.remove('open'); });
  });
  document.querySelectorAll('[data-tab-jump]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var tab = btn.getAttribute('data-tab-jump');
      var target = document.querySelector('.tk-tab[data-tab="' + tab + '"]');
      if (target) target.click();
    });
  });

  // ---------------------------------------------------------------- 场馆布局
  function useVenueLayout() {
    var venueId = document.getElementById('sVenue').value;
    var venue = null;
    for (var i = 0; i < state.venues.length; i += 1) if (state.venues[i].id === venueId) venue = state.venues[i];
    if (!venue || !venue.layout || !Array.isArray(venue.layout.areas) || !venue.layout.areas.length) {
      toast('所选场馆尚未配置座位布局，请先到「场馆信息」配置', 'info');
      return;
    }
    var html = venue.layout.areas.map(function (a) {
      var rows = Array.isArray(a.rows) ? a.rows : [];
      var perRow = rows.length ? (Number(rows[0].count) || 10) : 10;
      return typeRowHtml({ name: a.ticketTypeName || a.name, price: '', rows: rows.length || 1, perRow: perRow, maxPerOrder: 6 });
    }).join('');
    document.getElementById('sTypes').innerHTML = html;
    refreshTypeStock();
    toast('已载入场馆布局，请补充各票种价格', 'success');
  }

  // ---------------------------------------------------------------- 绑定
  document.getElementById('btnUseVenueLayout').addEventListener('click', useVenueLayout);
  document.getElementById('btnAddLayoutArea').addEventListener('click', function () {
    document.getElementById('vLayoutAreas').insertAdjacentHTML('beforeend', layoutAreaHtml({}));
    refreshLayoutSums();
  });
  document.getElementById('vLayoutAreas').addEventListener('input', refreshLayoutSums);
  document.getElementById('vLayoutAreas').addEventListener('click', function (e) {
    var del = e.target.closest ? e.target.closest('[data-del-layout-area]') : null;
    if (!del) return;
    var rows = document.querySelectorAll('#vLayoutAreas [data-layout-area]');
    if (rows.length <= 1) { toast('至少保留一个区域', 'info'); return; }
    del.closest('[data-layout-area]').remove();
    refreshLayoutSums();
  });
  document.getElementById('ciResultFilter').addEventListener('change', loadCheckinLogs);
  document.getElementById('btnFinanceExport').addEventListener('click', exportFinance);
  document.getElementById('fDimension').addEventListener('change', function () {
    var dim = this.value;
    document.getElementById('fDate').style.display = dim === 'month' ? 'none' : '';
    document.getElementById('fPeriod').style.display = dim === 'month' ? '' : 'none';
  });
  // 全局刷新：由顶部工具条派发，避免整页 reload
  window.__qaxAdminRefreshBound = true;
  window.addEventListener('qax:admin-refresh', function () {
    loadVenues().then(loadEvents);
    loadSessions();
    loadFinance();
    loadCheckinLogs();
    toast('数据已刷新', 'success');
  });
  document.getElementById('btnRefreshAll').addEventListener('click', function () {
    loadVenues().then(loadEvents);
    toast('已刷新', 'success');
  });
  document.getElementById('evType').addEventListener('change', loadEvents);
  document.getElementById('evStatus').addEventListener('change', loadEvents);
  document.getElementById('btnNewEvent').addEventListener('click', openEventModal);
  document.getElementById('eType').addEventListener('change', function () {
    var welfare = this.value === 'public_welfare';
    var freeEl = document.getElementById('eFree');
    var identityEl = document.getElementById('eIdentity');
    if (welfare) { freeEl.checked = true; freeEl.disabled = true; identityEl.checked = true; identityEl.disabled = true; }
    else { freeEl.disabled = false; identityEl.disabled = false; }
  });
  document.getElementById('btnEventSave').addEventListener('click', submitEvent);
  document.getElementById('btnNewSession').addEventListener('click', function () { openSessionModal(''); });
  document.getElementById('btnAddType').addEventListener('click', function () {
    var wrap = document.getElementById('sTypes');
    wrap.insertAdjacentHTML('beforeend', typeRowHtml({}));
    refreshTypeStock();
  });
  document.getElementById('btnSessionSave').addEventListener('click', submitSession);
  document.getElementById('btnSessionEditSave').addEventListener('click', submitSessionEdit);
  document.getElementById('btnEsAddType').addEventListener('click', function () {
    document.getElementById('esTypes').insertAdjacentHTML('beforeend', esTypeRowHtml({}));
  });
  document.getElementById('esTypes').addEventListener('click', function (e) {
    var del = e.target.closest ? e.target.closest('[data-del-estype]') : null;
    if (!del) return;
    var rows = document.querySelectorAll('#esTypes .tk-type-row');
    if (rows.length <= 1) { toast('至少保留一个票种', 'info'); return; }
    del.closest('.tk-type-row').remove();
  });
  document.getElementById('btnNewVenue').addEventListener('click', function () { openVenueModal(''); });
  document.getElementById('btnVenueSave').addEventListener('click', submitVenue);
  document.getElementById('orderTbody').addEventListener('click', function (e) {
    var c = e.target.closest ? e.target.closest('[data-order-confirm]') : null;
    if (c) { confirmOrderPayment(c.getAttribute('data-order-confirm')); return; }
    var x = e.target.closest ? e.target.closest('[data-order-cancel]') : null;
    if (x) { cancelPendingOrder(x.getAttribute('data-order-cancel')); return; }
    var r = e.target.closest ? e.target.closest('[data-order-refund]') : null;
    if (r) refundOrder(r.getAttribute('data-order-refund'));
  });
  document.getElementById('oStatus').addEventListener('change', function () { loadOrders(1); });
  document.getElementById('btnOrderSearch').addEventListener('click', function () { loadOrders(1); });
  document.getElementById('orderPrev').addEventListener('click', function () { if (state.orderPage > 1) loadOrders(state.orderPage - 1); });
  document.getElementById('orderNext').addEventListener('click', function () { loadOrders(state.orderPage + 1); });
  document.getElementById('btnCheckin').addEventListener('click', doCheckIn);
  document.getElementById('btnRefreshLogs').addEventListener('click', loadCheckinLogs);
  document.getElementById('btnFinanceLoad').addEventListener('click', loadFinance);
  document.getElementById('btnReconcile').addEventListener('click', doReconcile);
  document.getElementById('btnNewSplit').addEventListener('click', function () { openSplitModal(''); });
  document.getElementById('btnSplitRefresh').addEventListener('click', function () { loadSplitSchemes(); });
  document.getElementById('btnSplitSave').addEventListener('click', submitSplitScheme);
  ['sFeeRate', 'sPlatformRate', 'sTheatreRate'].forEach(function (id) {
    document.getElementById(id).addEventListener('input', updateSplitSum);
  });
  document.getElementById('splitTbody').addEventListener('click', function (e) {
    var ed = e.target.closest ? e.target.closest('[data-split-edit]') : null;
    if (ed) { openSplitModal(ed.getAttribute('data-split-edit')); return; }
    var pb = e.target.closest ? e.target.closest('[data-split-publish]') : null;
    if (pb) { publishSplitScheme(pb.getAttribute('data-split-publish')); return; }
    var ar = e.target.closest ? e.target.closest('[data-split-archive]') : null;
    if (ar) archiveSplitScheme(ar.getAttribute('data-split-archive'));
  });
  if (!canEditSplit) {
    var newSplitBtn = document.getElementById('btnNewSplit');
    if (newSplitBtn) newSplitBtn.style.display = 'none';
  }
  loadSplitSchemes();
  bindTypeRows();
  // 初始化财务维度控件显隐（默认按月）
  var dimInit = document.getElementById('fDimension');
  if (dimInit && dimInit.value === 'month') {
    document.getElementById('fDate').style.display = 'none';
  }

  if (!canWrite) {
    ['btnNewEvent', 'btnNewSession', 'btnNewVenue', 'btnAddType', 'btnUseVenueLayout', 'btnAddLayoutArea'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
  }

  // ---------------------------------------------------------------- 全局委托隔离
  // app.js「超级补丁」用 document 级 click 委托劫持「新增/新建」等按钮弹出假表单，
  // 会叠加生成 qaxqjt-gen-create-记录 遮罩并盖住本页真实弹窗，导致「保存」点不到。
  // 本页按钮全部由 tickets.js 真实接线，打标后该委托会早退（btn.__superPatchBound）。
  function markRealButtons() {
    var nodes = document.querySelectorAll('.admin-content button, .admin-content a, .lc-modal-backdrop button, .lc-modal-backdrop a');
    for (var i = 0; i < nodes.length; i++) nodes[i].__superPatchBound = true;
  }
  markRealButtons();
  if (window.MutationObserver) {
    new MutationObserver(markRealButtons).observe(document.querySelector('.admin-content') || document.body, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------- 消息直达：订座消息
  // tickets.html?tab=orders&orderNo=<订单号>&highlight=1
  try {
    var _mq = new URLSearchParams(window.location.search || '');
    if (_mq.get('tab') === 'orders') {
      var _ordersTab = document.querySelector('.tk-tab[data-tab="orders"]');
      if (_ordersTab) _ordersTab.click();
      var _ono = _mq.get('orderNo') || _mq.get('keyword') || '';
      if (_ono) {
        var _phone = document.getElementById('oPhone');
        var _st = document.getElementById('oStatus');
        if (_phone) _phone.value = '';
        if (_st) _st.value = '';
        loadOrders(1);
        var _tries = 0;
        (function _scanOrder() {
          _tries += 1;
          var _rows = document.querySelectorAll('#orderTbody tr[data-order-no]');
          var _hit = null;
          for (var _i = 0; _i < _rows.length; _i += 1) {
            if (_rows[_i].getAttribute('data-order-no') === _ono) { _hit = _rows[_i]; break; }
          }
          if (_hit) {
            _hit.style.outline = '2px solid #d4af37';
            _hit.style.background = '#fff8e1';
            try { _hit.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) { try { _hit.scrollIntoView(); } catch (__) {} }
            return;
          }
          if (_tries < 20) setTimeout(_scanOrder, 400);
        })();
      }
    }
  } catch (_err) { /* 参数异常不影响页面正常初始化 */ }

  // ---------------------------------------------------------------- 初始化
  if (isStaffOnly) {
    var checkinTab = document.querySelector('.tk-tab[data-tab="checkin"]');
    if (checkinTab) checkinTab.click();
    var refreshAll = document.getElementById('btnRefreshAll');
    if (refreshAll) refreshAll.style.display = 'none';
  } else {
    loadVenues().then(loadEvents).then(function () { loadFinance(); });
  }
})();
