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
  var state = { page: 1, pageSize: 20, total: 0, pages: 1, keyword: '', status: '', platform: '', tag: '', group: '', fromDate: '', toDate: '' };
  var detailCache = null;
  var profileTargetId = null;
  var lastChangeTs = Date.now();
  var changeTimer = null;

  function buildQuery(includePaging) {
    var q = [];
    if (includePaging) { q.push('page=' + state.page); q.push('pageSize=' + state.pageSize); }
    if (state.keyword) q.push('keyword=' + encodeURIComponent(state.keyword));
    if (state.status) q.push('status=' + encodeURIComponent(state.status));
    if (state.platform) q.push('platform=' + encodeURIComponent(state.platform));
    if (state.tag) q.push('tag=' + encodeURIComponent(state.tag));
    if (state.group) q.push('group=' + encodeURIComponent(state.group));
    if (state.fromDate) q.push('fromDate=' + encodeURIComponent(state.fromDate));
    if (state.toDate) q.push('toDate=' + encodeURIComponent(state.toDate));
    return q.length ? '?' + q.join('&') : '';
  }

  function readFilters() {
    state.keyword = (document.getElementById('fKeyword').value || '').trim();
    state.status = document.getElementById('fStatus').value || '';
    state.platform = document.getElementById('fPlatform').value || '';
    state.tag = (document.getElementById('fTag').value || '').trim();
    state.group = (document.getElementById('fGroup').value || '').trim();
    state.fromDate = document.getElementById('fFromDate').value || '';
    state.toDate = document.getElementById('fToDate').value || '';
  }

  // ---------------------------------------------------------------- 列表
  function loadList() {
    var tbody = document.getElementById('wxTbody');
    tbody.innerHTML = '<tr><td colspan="9" class="wx-empty">加载中…</td></tr>';
    api('GET', '/v1/wx-users' + buildQuery(true)).then(function (j) {
      var list = j.data || [];
      var meta = j.meta || {};
      state.total = meta.total || 0;
      state.pages = meta.pageCount || Math.max(1, Math.ceil(state.total / state.pageSize));
      renderList(list);
      renderPager();
    }).catch(function (e) {
      tbody.innerHTML = '<tr><td colspan="9" class="wx-empty">加载失败：' + esc(e.message) + '</td></tr>';
    });
  }

  function renderList(list) {
    var tbody = document.getElementById('wxTbody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="wx-empty">暂无匹配的小程序用户</td></tr>';
      return;
    }
    var html = list.map(function (u) {
      var avatar = u.avatarUrl
        ? '<img class="wx-avatar" src="' + esc(u.avatarUrl) + '" alt="" onerror="this.style.display=\'none\'">'
        : '<div class="wx-avatar" style="display:flex;align-items:center;justify-content:center;color:#64748b;font-size:.8rem;">' + esc((u.nickname || '微').charAt(0)) + '</div>';
      var tags = (u.tags && u.tags.length)
        ? u.tags.map(function (t) { return '<span class="wx-tag">' + esc(t) + '</span>'; }).join('')
        : '<span class="wx-tag-empty">—</span>';
      if (u.groupName) tags += '<div class="wx-group">分组：' + esc(u.groupName) + '</div>';
      var actions = '<button class="btn btn-secondary btn-sm" data-act="detail" data-id="' + esc(u.id) + '">详情</button>';
      if (canWrite) {
        actions += '<button class="btn btn-secondary btn-sm" data-act="profile" data-id="' + esc(u.id) + '">编辑</button>';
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
        + '<td>' + tags + '</td>'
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
      kv('标签', (u.tags && u.tags.length) ? u.tags.join(' / ') : '—'),
      kv('分组', u.groupName || '—'),
      kv('身份证', u.idCardMasked || '—'),
      kv('数据版本', 'v' + (u.version || 0)),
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
    var btnProfile = document.getElementById('btnEditProfile');
    if (!canWrite) {
      btn.style.display = 'none';
      document.getElementById('btnEditRemark').style.display = 'none';
      if (btnProfile) btnProfile.style.display = 'none';
    }
    else {
      if (btnProfile) btnProfile.style.display = '';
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

  // ---------------------------------------------------------------- 编辑资料
  function openProfile(id) {
    profileTargetId = id;
    api('GET', '/v1/wx-users/' + encodeURIComponent(id)).then(function (j) {
      var u = (j.data && j.data.user) || {};
      document.getElementById('pfNickname').value = u.nickname || '';
      document.getElementById('pfPhone').value = u.phone || '';
      document.getElementById('pfIdCard').value = '';
      document.getElementById('pfIdCard').placeholder = u.idCardMasked ? ('当前：' + u.idCardMasked + '，留空不修改') : '留空表示不修改（加密存储）';
      document.getElementById('pfGroup').value = u.groupName || '';
      document.getElementById('pfTags').value = (u.tags || []).join(', ');
      document.getElementById('profileModal').classList.add('open');
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  function saveProfile() {
    if (!profileTargetId) return;
    var payload = {
      nickname: (document.getElementById('pfNickname').value || '').trim(),
      phone: (document.getElementById('pfPhone').value || '').trim(),
      groupName: (document.getElementById('pfGroup').value || '').trim(),
      tags: (document.getElementById('pfTags').value || '').split(/[,，;；]/).map(function (s) { return s.trim(); }).filter(Boolean)
    };
    var idCard = (document.getElementById('pfIdCard').value || '').trim();
    if (idCard) payload.idCard = idCard;
    api('PATCH', '/v1/wx-users/' + encodeURIComponent(profileTargetId), payload).then(function () {
      window.showToast('资料已保存并进入同步队列', 'success');
      document.getElementById('profileModal').classList.remove('open');
      loadList();
      if (detailCache && detailCache.user && detailCache.user.id === profileTargetId) openDetail(profileTargetId);
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  // ---------------------------------------------------------------- 同步监控
  function bucketHtml(buckets, max) {
    return (buckets || []).map(function (b) {
      var pct = max ? Math.round((b.count / max) * 100) : 0;
      return '<div class="sync-bucket"><span style="width:92px;">' + esc(b.label) + '</span>'
        + '<div class="bar"><i style="width:' + pct + '%;"></i></div>'
        + '<span style="width:52px;text-align:right;">' + b.count + ' 次</span></div>';
    }).join('');
  }

  function openSyncPanel() {
    document.getElementById('syncModal').classList.add('open');
    loadSyncPanel();
  }

  function loadSyncPanel() {
    api('GET', '/v1/wx-users/sync/metrics').then(function (j) {
      var m = j.data || {};
      var alert = document.getElementById('syncAlert');
      if (m.alerting) {
        alert.className = 'sync-alert show';
        alert.textContent = '⚠️ 存在 ' + ((m.alerts && m.alerts.length) || 0) + ' 个同步失败任务，请检查失败原因并重试。';
      } else {
        alert.className = 'sync-alert';
        alert.textContent = '';
      }
      document.getElementById('syncStats').innerHTML = [
        card('同步成功率', (m.successRate || 0) + '%'),
        card('待同步队列', (m.pending || 0) + ' 个'),
        card('异常失败', (m.failed || 0) + ' 个'),
        card('冲突记录', (m.conflicts || 0) + ' 条')
      ].join('');
      var lat = m.latency || {};
      document.getElementById('syncLatencyHint').textContent = '平均 ' + (lat.avg || 0) + 'ms · P50 ' + (lat.p50 || 0) + 'ms · P90 ' + (lat.p90 || 0) + 'ms';
      var maxCount = (lat.buckets || []).reduce(function (max, b) { return Math.max(max, b.count); }, 1);
      document.getElementById('syncBuckets').innerHTML = bucketHtml(lat.buckets, maxCount);
      var alerts = m.alerts || [];
      document.getElementById('syncFailed').innerHTML = alerts.length ? table(
        ['任务', '用户', '失败原因', '尝试次数', '时间', '操作'],
        alerts.map(function (a) {
          return [
            esc(a.taskId),
            esc(a.userId),
            esc(a.error),
            esc(a.attempts),
            fmtTime(a.createdAt),
            '<button class="btn btn-secondary btn-sm" data-act="retry-task" data-id="' + esc(a.taskId) + '">重试</button>'
          ];
        })
      ) : '<div class="wx-empty">暂无失败任务</div>';
    }).catch(function (e) { window.showToast(e.message, 'error'); });

    api('GET', '/v1/wx-users/sync/conflicts?page=1&pageSize=10').then(function (j) {
      var items = (j.data && j.data.items) || [];
      document.getElementById('syncConflicts').innerHTML = items.length ? table(
        ['用户', '字段', '服务端值', '同步值', '胜出', '时间'],
        items.map(function (c) {
          return [esc(c.nickname || c.openid || c.userId), esc(c.field), esc(c.localValue || '—'), esc(c.remoteValue || '—'),
            esc(c.winner === 'local' ? '服务端' : '同步值'), fmtTime(c.createdAt)];
        })
      ) : '<div class="wx-empty">暂无冲突记录</div>';
    }).catch(function () {});
  }

  function retryTask(taskId) {
    api('POST', '/v1/wx-users/sync/retry', { taskId: taskId }).then(function () {
      window.showToast('已重新加入同步队列', 'success');
      loadSyncPanel();
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  function retryAll() {
    api('POST', '/v1/wx-users/sync/retry', {}).then(function (j) {
      var n = (j.data && j.data.retried) || 0;
      window.showToast('已重试 ' + n + ' 个失败任务', 'success');
      loadSyncPanel();
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  function fullSync() {
    if (!window.confirm('全量同步将以服务端快照覆盖全部用户数据，确定继续？')) return;
    window.showToast('全量同步任务已提交…', 'info');
    api('POST', '/v1/wx-users/sync/full', {}).then(function (j) {
      var d = j.data || {};
      window.showToast('已排队 ' + (d.queued || 0) + ' 个用户（共 ' + (d.users || 0) + ' 个）', 'success');
      loadSyncPanel();
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  // ---------------------------------------------------------------- 变更监听（≤3 秒）
  function startChangeWatcher() {
    if (changeTimer) return;
    changeTimer = setInterval(function () {
      if (document.hidden) return;
      api('GET', '/v1/wx-users/sync/changes-since?since=' + lastChangeTs).then(function (j) {
        var items = (j.data && j.data.items) || [];
        if (!items.length) return;
        var latest = lastChangeTs;
        var changed = false;
        items.forEach(function (item) {
          latest = Math.max(latest, Number(item.changeTs) || 0);
          if (item.source !== 'admin' || item.action === 'full_sync') changed = true;
        });
        lastChangeTs = latest;
        if (changed) {
          loadList();
          if (document.getElementById('detailModal').classList.contains('open') && detailCache && detailCache.user) {
            openDetail(detailCache.user.id);
          }
        }
      }).catch(function () { /* 网络抖动静默 */ });
    }, 2500);
  }

  // ---------------------------------------------------------------- 导出 Excel
  function exportExcel() {
    if (typeof window.__qaEnsureXlsx !== 'function') {
      window.showToast('导出组件未加载，请刷新页面后重试', 'error');
      return;
    }
    window.showToast('正在准备导出…', 'info');
    api('GET', '/v1/wx-users/export-data' + buildQuery(false)).then(function (j) {
      var items = (j.data && j.data.items) || [];
      if (!items.length) {
        window.showToast('当前筛选无数据可导出', 'error');
        return;
      }
      return window.__qaEnsureXlsx().then(function (XLSX) {
        var rows = items.map(function (u) {
          return {
            '用户ID': u.id,
            '昵称': u.nickname || '',
            '手机号': u.phone || '',
            'openid': u.openid || '',
            'unionid': u.unionid || '',
            '平台': platformText(u.platform),
            '状态': u.status === 'disabled' ? '已禁用' : '正常',
            '标签': (u.tags || []).join(','),
            '分组': u.groupName || '',
            '最近登录': fmtTime(u.lastLoginAt),
            '注册时间': fmtTime(u.createdAt),
            '备注': u.remark || ''
          };
        });
        var sheet = XLSX.utils.json_to_sheet(rows);
        var book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, '小程序用户');
        var stamp = new Date().toISOString().slice(0, 10);
        XLSX.writeFile(book, '小程序用户-' + stamp + '.xlsx');
        window.showToast('已导出 ' + rows.length + ' 条', 'success');
      });
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  // ---------------------------------------------------------------- 事件绑定
  function bind() {
    document.getElementById('btnSearch').addEventListener('click', function () {
      readFilters(); state.page = 1; loadList();
    });
    document.getElementById('btnReset').addEventListener('click', function () {
      ['fKeyword', 'fTag', 'fGroup', 'fFromDate', 'fToDate'].forEach(function (id) { document.getElementById(id).value = ''; });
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
      readFilters(); exportExcel();
    });
    document.getElementById('btnSyncPanel').addEventListener('click', openSyncPanel);
    document.getElementById('btnFullSync').addEventListener('click', function () {
      if (!canWrite) { window.showToast('当前角色无全量同步权限', 'error'); return; }
      fullSync();
    });
    document.getElementById('btnSyncFullFromPanel').addEventListener('click', function () {
      if (!canWrite) { window.showToast('当前角色无全量同步权限', 'error'); return; }
      fullSync();
    });
    document.getElementById('btnRetryAll').addEventListener('click', function () {
      if (!canWrite) { window.showToast('当前角色无重试权限', 'error'); return; }
      retryAll();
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
      else if (act === 'profile') openProfile(id);
      else if (act === 'remark') openRemark(id);
      else if (act === 'disable') setStatus(id, 'disabled');
      else if (act === 'enable') setStatus(id, 'active');
      else if (act === 'retry-task') retryTask(id);
    });

    document.getElementById('syncFailed').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act="retry-task"]');
      if (!btn) return;
      if (!canWrite) { window.showToast('当前角色无重试权限', 'error'); return; }
      retryTask(btn.getAttribute('data-id'));
    });

    document.getElementById('btnToggleStatus').addEventListener('click', function () {
      if (!detailCache || !detailCache.user) return;
      setStatus(detailCache.user.id, detailCache.user.status === 'disabled' ? 'active' : 'disabled');
    });
    document.getElementById('btnEditRemark').addEventListener('click', function () {
      if (detailCache && detailCache.user) openRemark(detailCache.user.id);
    });
    document.getElementById('btnEditProfile').addEventListener('click', function () {
      if (detailCache && detailCache.user) openProfile(detailCache.user.id);
    });
    document.getElementById('btnSaveProfile').addEventListener('click', saveProfile);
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
  window.__qaxAdminRefreshBound = true;
  window.addEventListener('qax:admin-refresh', function () {
    loadList();
    if (document.getElementById('syncModal').classList.contains('open')) loadSyncPanel();
  });
  bind();
  loadList();
  startChangeWatcher();
})();
