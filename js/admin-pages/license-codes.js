/* license-codes.js -- 注册码手动生成与发放管理页（供应商侧）
 * 列表筛选（生成时间/状态/档位/关联用户/关键字）→ 生成（档位/有效期/机器码/关联客户）→
 * 多渠道发放（邮件 mailto 唤起 / QQ 唤起 / 微信复制引导 / 仅复制）→ 登记激活 / 作废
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
    var t = document.getElementById('lcToast');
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
  function fmtTime(s) { if (!s) return '—'; var d = new Date(s); return isNaN(d) ? '—' : d.toLocaleString('zh-CN', { hour12: false }); }
  function statusBadge(s, text) {
    var map = { issued: 'badge-primary', sent: 'badge-warning', activated: 'badge-success', void: 'badge-secondary' };
    return '<span class="badge ' + (map[s] || 'badge-secondary') + '">' + esc(text || s || '—') + '</span>';
  }
  function channelText(ch) { return { email: '邮件', wechat: '微信', qq: 'QQ', copy: '复制外发' }[ch] || ch || '—'; }
  function validityText(r) { return r.days > 0 ? (r.expiryDate + '（' + r.days + '天）') : '永久'; }
  function copyText(text, okMsg) {
    var done = function () { window.showToast(okMsg || '已复制', 'success'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
    } else { fallbackCopy(text, done); }
  }
  function fallbackCopy(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { window.showToast('复制失败，请手动复制', 'error'); }
    ta.remove();
  }

  // ---------------------------------------------------------------- 配置状态（厂商私钥是否就绪）
  var cfg = { keyConfigured: false, supplierPhone: '', editions: [], sendChannels: [] };
  function loadConfig() {
    api('GET', '/v1/license-codes/config').then(function (j) {
      var d = j.data || {};
      cfg.keyConfigured = !!d.keyConfigured;
      cfg.supplierPhone = d.supplierPhone || '';
      cfg.editions = d.editions || [];
      cfg.sendChannels = d.sendChannels || [];
      var bar = document.getElementById('lcKeyBar');
      if (bar) {
        if (cfg.keyConfigured) {
          bar.className = 'lc-keybar ok';
          bar.innerHTML = '✅ 厂商签名私钥已配置，可直接生成注册码' + (cfg.supplierPhone ? ' · 客服电话：' + esc(cfg.supplierPhone) : '');
        } else {
          bar.className = 'lc-keybar warn';
          bar.innerHTML = '⚠ 厂商签名私钥未配置，生成注册码将失败。请设置环境变量 <b>QAXQJT_VENDOR_KEY</b> 指向私钥文件（加密私钥同时配置 <b>QAXQJT_VENDOR_PASSPHRASE</b>）后重启服务。';
        }
      }
      var sel = document.getElementById('gEdition');
      if (sel) sel.innerHTML = cfg.editions.map(function (e) { return '<option value="' + e.value + '">' + esc(e.label) + '</option>'; }).join('');
      var fEd = document.getElementById('fEdition');
      if (fEd) fEd.innerHTML = '<option value="">全部档位</option>' + cfg.editions.map(function (e) { return '<option value="' + e.value + '">' + esc(e.label) + '</option>'; }).join('');
    }).catch(function () {});
  }

  // ---------------------------------------------------------------- 关联客户下拉（供生成弹窗选择，自动带出机器码/客户名）
  var customerOptions = [];
  function loadCustomerOptions() {
    api('GET', '/v1/software-customers?page=1&pageSize=200').then(function (j) {
      customerOptions = j.data || [];
      var sel = document.getElementById('gCustomer');
      if (!sel) return;
      sel.innerHTML = '<option value="">（不关联客户）</option>' + customerOptions.map(function (c) {
        return '<option value="' + esc(c.id) + '">' + esc(c.customerNo) + ' · ' + esc(c.customerName) + '</option>';
      }).join('');
    }).catch(function () {});
  }
  function bindCustomerAutoFill() {
    var sel = document.getElementById('gCustomer');
    if (!sel) return;
    sel.addEventListener('change', function () {
      var c = null;
      for (var i = 0; i < customerOptions.length; i++) if (customerOptions[i].id === sel.value) { c = customerOptions[i]; break; }
      if (c) {
        var mc = document.getElementById('gMachine'); if (mc && !mc.value.trim()) mc.value = c.machineCode || '';
        var nm = document.getElementById('gName'); if (nm && !nm.value.trim()) nm.value = c.customerName || '';
      }
    });
  }

  // ---------------------------------------------------------------- 列表
  var state = { page: 1, pageSize: 10, total: 0, pages: 1, keyword: '', status: '', edition: '', dateFrom: '', dateTo: '' };
  var cacheById = {};

  function loadList() {
    var q = '?page=' + state.page + '&pageSize=' + state.pageSize;
    if (state.keyword) q += '&keyword=' + encodeURIComponent(state.keyword);
    if (state.status) q += '&status=' + state.status;
    if (state.edition) q += '&edition=' + state.edition;
    if (state.dateFrom) q += '&dateFrom=' + state.dateFrom;
    if (state.dateTo) q += '&dateTo=' + state.dateTo;
    var tbody = document.getElementById('lcTbody');
    tbody.innerHTML = '<tr><td colspan="9" class="lc-empty">加载中…</td></tr>';
    api('GET', '/v1/license-codes' + q).then(function (j) {
      var list = j.data || [];
      var meta = j.meta || {};
      state.total = meta.total || list.length;
      state.pages = meta.pages || Math.max(1, Math.ceil(state.total / state.pageSize));
      cacheById = {};
      list.forEach(function (r) { cacheById[r.id] = r; });
      renderRows(list);
      renderPager();
    }).catch(function (e) {
      tbody.innerHTML = '<tr><td colspan="9" class="lc-empty">加载失败：' + esc(e.message) + '</td></tr>';
    });
  }

  function rowActions(r) {
    var h = '<button class="btn btn-outline btn-sm" data-act="detail" data-id="' + r.id + '">详情</button>';
    if (canWrite && r.status !== 'void' && r.status !== 'activated') {
      h += '<button class="btn btn-primary btn-sm" data-act="send" data-id="' + r.id + '">发放</button>';
    }
    if (canWrite && r.status !== 'activated' && r.status !== 'void') {
      h += '<button class="btn btn-success btn-sm" data-act="activate" data-id="' + r.id + '">登记激活</button>';
      h += '<button class="btn btn-danger btn-sm" data-act="void" data-id="' + r.id + '">作废</button>';
    }
    return h;
  }

  function renderRows(list) {
    var tbody = document.getElementById('lcTbody');
    if (!list.length) { tbody.innerHTML = '<tr><td colspan="9" class="lc-empty">暂无注册码记录，点击右上角「生成注册码」开始签发</td></tr>'; return; }
    tbody.innerHTML = list.map(function (r) {
      var cust = r.customerName ? (esc(r.customerName) + (r.customerNo ? '<br><span style="color:#94a3b8;font-size:.78rem;">' + esc(r.customerNo) + '</span>' : '')) : '—';
      return '<tr>' +
        '<td title="' + esc(r.codeNo) + '">' + esc(r.codeNo) + '</td>' +
        '<td>' + cust + '</td>' +
        '<td>' + esc(r.editionName) + '</td>' +
        '<td>' + esc(validityText(r)) + '</td>' +
        '<td title="' + esc(r.machineCode) + '">' + esc(r.machineCode ? (r.machineCode.slice(0, 8) + '…') : '—') + '</td>' +
        '<td>' + statusBadge(r.status, r.statusText) + '</td>' +
        '<td>' + esc(channelText(r.sentChannel)) + '</td>' +
        '<td title="' + fmtTime(r.createdAt) + '">' + fmtTime(r.createdAt) + '</td>' +
        '<td class="lc-actions-cell">' + rowActions(r) + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderPager() {
    document.getElementById('pgInfo').textContent = '共 ' + state.total + ' 条 · 第 ' + state.page + ' / ' + state.pages + ' 页';
    document.getElementById('pgPrev').disabled = state.page <= 1;
    document.getElementById('pgNext').disabled = state.page >= state.pages;
  }

  document.getElementById('lcTbody').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var id = btn.getAttribute('data-id');
    var act = btn.getAttribute('data-act');
    var r = cacheById[id];
    if (act === 'detail') return openDetail(r);
    if (act === 'send') return openSend(r);
    if (act === 'activate') {
      if (confirm('确认该注册码已在客户设备上完成激活？登记后状态流转为「已激活」。')) doActivate(id);
      return;
    }
    if (act === 'void') {
      var reason = prompt('作废原因（可选）：');
      if (reason !== null) doVoid(id, reason);
      return;
    }
  });

  function doActivate(id) {
    api('POST', '/v1/license-codes/' + id + '/mark-activated', {}).then(function () {
      window.showToast('已登记为已激活', 'success'); loadList();
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }
  function doVoid(id, reason) {
    api('POST', '/v1/license-codes/' + id + '/void', { reason: reason || undefined }).then(function () {
      window.showToast('已作废', 'success'); loadList();
    }).catch(function (e) { window.showToast(e.message, 'error'); });
  }

  // ---------------------------------------------------------------- 筛选与分页
  document.getElementById('btnSearch').addEventListener('click', function () {
    state.keyword = document.getElementById('fKeyword').value.trim();
    state.status = document.getElementById('fStatus').value;
    state.edition = document.getElementById('fEdition').value;
    state.dateFrom = document.getElementById('fDateFrom').value;
    state.dateTo = document.getElementById('fDateTo').value;
    state.page = 1;
    loadList();
  });
  document.getElementById('fKeyword').addEventListener('keydown', function (e) { if (e.key === 'Enter') document.getElementById('btnSearch').click(); });
  document.getElementById('btnReset').addEventListener('click', function () {
    document.getElementById('fKeyword').value = ''; document.getElementById('fStatus').value = '';
    document.getElementById('fEdition').value = ''; document.getElementById('fDateFrom').value = ''; document.getElementById('fDateTo').value = '';
    state.keyword = ''; state.status = ''; state.edition = ''; state.dateFrom = ''; state.dateTo = ''; state.page = 1;
    loadList();
  });
  document.getElementById('btnRefresh').addEventListener('click', function () { loadList(); loadConfig(); window.showToast('已刷新', 'info'); });
  document.getElementById('pgPrev').addEventListener('click', function () { if (state.page > 1) { state.page--; loadList(); } });
  document.getElementById('pgNext').addEventListener('click', function () { if (state.page < state.pages) { state.page++; loadList(); } });

  // ---------------------------------------------------------------- 弹窗通用
  function openModal(id) { var m = document.getElementById(id); if (m) m.classList.add('open'); }
  function closeModal(id) { var m = document.getElementById(id); if (m) m.classList.remove('open'); }
  document.querySelectorAll('[data-close]').forEach(function (btn) {
    btn.addEventListener('click', function () { closeModal(btn.getAttribute('data-close')); });
  });
  document.querySelectorAll('.lc-modal-backdrop').forEach(function (bd) {
    bd.addEventListener('click', function (e) { if (e.target === bd) bd.classList.remove('open'); });
  });

  // ---------------------------------------------------------------- 生成注册码
  document.getElementById('btnCreate').addEventListener('click', function () {
    if (!canWrite) { window.showToast('当前账号无生成权限（需运维及以上角色）', 'error'); return; }
    document.getElementById('gCustomer').value = '';
    document.getElementById('gMachine').value = '';
    document.getElementById('gName').value = '';
    document.getElementById('gLcid').value = '';
    if (cfg.editions.length) document.getElementById('gEdition').value = String(cfg.editions[cfg.editions.length - 1].value);
    document.getElementById('gDays').value = '365';
    document.getElementById('gExpiry').value = '';
    document.getElementById('gRemark').value = '';
    var err = document.getElementById('gErr'); if (err) { err.style.display = 'none'; err.textContent = ''; }
    openModal('genModal');
  });

  document.getElementById('btnGen').addEventListener('click', function () {
    var err = document.getElementById('gErr');
    function fail(msg) { if (err) { err.style.display = 'block'; err.textContent = msg; } else { window.showToast(msg, 'error'); } }
    var body = {
      customerId: document.getElementById('gCustomer').value || undefined,
      machineCode: document.getElementById('gMachine').value.trim(),
      customerName: document.getElementById('gName').value.trim(),
      licenseCustomerId: document.getElementById('gLcid').value.trim() || undefined,
      edition: Number(document.getElementById('gEdition').value),
      days: document.getElementById('gDays').value.trim() === '' ? 0 : Number(document.getElementById('gDays').value),
      expiryDate: document.getElementById('gExpiry').value || undefined,
      remark: document.getElementById('gRemark').value.trim() || undefined
    };
    if (!body.machineCode) return fail('请填写绑定机器码（客户设备激活页展示的机器码）');
    if (!body.customerName) return fail('请填写客户名称');
    if (!isFinite(body.days) || body.days < 0) return fail('有效天数必须为不小于 0 的整数（0 表示永久）');
    var btn = document.getElementById('btnGen');
    btn.disabled = true; btn.textContent = '生成中…';
    api('POST', '/v1/license-codes', body).then(function (j) {
      btn.disabled = false; btn.textContent = '生成';
      closeModal('genModal');
      var r = j.data || {};
      window.showToast('注册码已生成：' + (r.codeNo || ''), 'success');
      loadList();
      openDetail(r);
    }).catch(function (e) {
      btn.disabled = false; btn.textContent = '生成';
      fail(e.message || '生成失败');
    });
  });

  // ---------------------------------------------------------------- 详情弹窗（含注册码一键复制）
  function openDetail(r) {
    if (!r) return;
    var body = document.getElementById('detailBody');
    body.innerHTML =
      '<div class="lc-detail-sec"><h4>注册码信息</h4>' +
      '<div class="lc-code-box"><code>' + esc(r.code) + '</code>' +
      '<button class="btn btn-outline btn-sm" id="btnCopyCode">复制注册码</button></div>' +
      '<div class="lc-detail-grid">' +
      '<div class="row"><span class="k">编号</span><span class="v">' + esc(r.codeNo) + '</span></div>' +
      '<div class="row"><span class="k">状态</span><span class="v">' + statusBadge(r.status, r.statusText) + '</span></div>' +
      '<div class="row"><span class="k">授权档位</span><span class="v">' + esc(r.editionName) + '（' + r.edition + '）</span></div>' +
      '<div class="row"><span class="k">有效期</span><span class="v">' + esc(validityText(r)) + '</span></div>' +
      '<div class="row"><span class="k">绑定机器码</span><span class="v">' + esc(r.machineCode || '—') + '</span></div>' +
      '<div class="row"><span class="k">授权客户编号</span><span class="v">' + esc(String(r.licenseCustomerId || '—')) + '</span></div>' +
      '</div></div>' +
      '<div class="lc-detail-sec"><h4>关联客户</h4><div class="lc-detail-grid">' +
      '<div class="row"><span class="k">客户名称</span><span class="v">' + esc(r.customerName || '—') + '</span></div>' +
      '<div class="row"><span class="k">客户编号</span><span class="v">' + esc(r.customerNo || '—') + '</span></div>' +
      '</div></div>' +
      '<div class="lc-detail-sec"><h4>流转记录</h4><div class="lc-detail-grid">' +
      '<div class="row"><span class="k">生成时间</span><span class="v">' + fmtTime(r.createdAt) + '（' + esc(r.createdBy || '—') + '）</span></div>' +
      '<div class="row"><span class="k">发放</span><span class="v">' + (r.sentAt ? fmtTime(r.sentAt) + ' · ' + esc(channelText(r.sentChannel)) : '—') + '</span></div>' +
      '<div class="row"><span class="k">激活时间</span><span class="v">' + fmtTime(r.activatedAt) + '</span></div>' +
      '<div class="row"><span class="k">作废</span><span class="v">' + (r.voidAt ? fmtTime(r.voidAt) + ' · ' + esc(r.voidReason || '') : '—') + '</span></div>' +
      (r.remark ? '<div class="row"><span class="k">备注</span><span class="v">' + esc(r.remark) + '</span></div>' : '') +
      '</div></div>';
    document.getElementById('btnCopyCode').addEventListener('click', function () {
      copyText(r.code, '注册码已复制，可发送给客户');
    });
    openModal('detailModal');
  }

  // ---------------------------------------------------------------- 发放弹窗（多渠道唤起）
  var sendState = { id: '', message: '', mailto: '', qqLink: '', code: '' };

  function openSend(r) {
    if (!r) return;
    sendState = { id: r.id, message: '', mailto: '', qqLink: '', code: r.code };
    document.getElementById('sChannel').value = 'email';
    document.getElementById('sTarget').value = '';
    document.getElementById('sPreview').value = '';
    document.getElementById('sResult').style.display = 'none';
    document.getElementById('sResult').innerHTML = '';
    var btnGo = document.getElementById('btnSendGo');
    btnGo.disabled = false; btnGo.textContent = '确认发放';
    onSendChannelChange();
    openModal('sendModal');
  }

  function onSendChannelChange() {
    var ch = document.getElementById('sChannel').value;
    var hint = document.getElementById('sTargetHint');
    var target = document.getElementById('sTarget');
    var map = {
      email: ['接收方邮箱', 'customer@example.com（留空则自动取关联客户邮箱）'],
      qq: ['接收方 QQ 号', '客户的 QQ 号，点击发放后将唤起 QQ 会话'],
      wechat: ['微信号（仅提示）', '微信无网页唤起协议，发放后复制文案，请在微信中手动发送'],
      copy: ['接收方（备注用，可留空）', '仅生成文案并复制，由您自行选择渠道外发']
    };
    var m = map[ch] || map.copy;
    hint.textContent = m[0];
    target.placeholder = m[1];
  }
  document.getElementById('sChannel').addEventListener('change', onSendChannelChange);

  document.getElementById('btnSendGo').addEventListener('click', function () {
    var ch = document.getElementById('sChannel').value;
    var target = document.getElementById('sTarget').value.trim();
    if ((ch === 'qq') && !target) { window.showToast('QQ 渠道需填写接收方 QQ 号', 'error'); return; }
    var btn = document.getElementById('btnSendGo');
    btn.disabled = true; btn.textContent = '发放中…';
    api('POST', '/v1/license-codes/' + sendState.id + '/send', { channel: ch, target: target || undefined }).then(function (j) {
      var d = j.data || {};
      sendState.message = d.message || '';
      sendState.mailto = d.mailto || '';
      sendState.qqLink = d.qqLink || '';
      document.getElementById('sPreview').value = sendState.message;
      var res = document.getElementById('sResult');
      var hintMap = {
        email: '已唤起邮件客户端（若未弹出请检查默认邮件应用），文案已同步复制。',
        qq: '已唤起 QQ 会话窗口，文案已同步复制，请粘贴发送。',
        wechat: '文案已复制。微信无网页唤起协议，请打开微信选择联系人粘贴发送。',
        copy: '文案已复制，可通过任意渠道外发。'
      };
      res.innerHTML = '<div class="ok-line">✅ 发放已登记（' + esc(channelText(ch)) + '）</div>' +
        '<div>' + esc(hintMap[ch] || '') + '</div>';
      res.style.display = 'block';
      copyText(sendState.message, '');
      if (ch === 'email' && sendState.mailto) { try { window.location.href = sendState.mailto; } catch (_) {} }
      if (ch === 'qq' && sendState.qqLink) { try { window.open(sendState.qqLink, '_blank'); } catch (_) {} }
      window.showToast('已发放：' + channelText(ch), 'success');
      btn.textContent = '再次发放';
      btn.disabled = false;
      loadList();
    }).catch(function (e) {
      btn.disabled = false; btn.textContent = '确认发放';
      window.showToast(e.message || '发放失败', 'error');
    });
  });

  // ---------------------------------------------------------------- 启动
  loadConfig();
  loadCustomerOptions();
  bindCustomerAutoFill();
  loadList();
})();
