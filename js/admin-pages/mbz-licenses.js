(function () {
  'use strict';

  // 防止通用 DeadButtonFallback / 关闭弹窗补丁劫持本页按钮
  function guardButtons() {
    document.querySelectorAll('button, a.btn').forEach(function (b) {
      b.__superPatchBound = 1; b.__ts3Done = 1; b.__deadBtnChecked = 1;
    });
  }
  document.addEventListener('DOMContentLoaded', guardButtons);
  setTimeout(guardButtons, 300);
  setTimeout(guardButtons, 1200);

  var session = (function () {
    try { return JSON.parse(localStorage.getItem('qaxqjt_admin_session') || '{}'); } catch (e) { return {}; }
  })();

  function apiUrl(path) {
    if (window.QAXQJT_API_CONFIG && typeof QAXQJT_API_CONFIG.resolveUrl === 'function') return QAXQJT_API_CONFIG.resolveUrl(path);
    return path;
  }
  function token() {
    if (window.QAXQJT_API_CONFIG && typeof QAXQJT_API_CONFIG.getAccessToken === 'function') return QAXQJT_API_CONFIG.getAccessToken();
    return session.accessToken || session.token || '';
  }
  function api(method, path, body) {
    return fetch(apiUrl(path), {
      method: method,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token() },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      if (r.status === 401) { location.replace('login.html'); throw new Error('登录已过期'); }
      return r.json().then(function (j) {
        if (!j.ok) { var e = new Error((j.error && j.error.message) || '请求失败'); e.code = j.error && j.error.code; throw e; }
        return j;
      });
    });
  }
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(s) { if (!s) return '—'; var d = new Date(s); return isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false }); }
  function toast(msg, type) {
    var t = $('mbzToast');
    if (!t) { alert(msg); return; }
    t.textContent = msg; t.className = type || 'success'; t.style.display = 'block';
    clearTimeout(t._timer); t._timer = setTimeout(function () { t.style.display = 'none'; }, 2800);
  }
  function copy(text, ok) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(ok || '已复制'); }, function () { fallback(text, ok); });
    } else fallback(text, ok);
  }
  function fallback(text, ok) {
    var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast(ok || '已复制'); } catch (e) { toast('复制失败，请手动复制', 'error'); }
    ta.remove();
  }
  function openModal(id) { var m = $(id); if (m) m.classList.add('open'); }
  function closeModal(id) { var m = $(id); if (m) m.classList.remove('open'); }

  var cfg = null;
  function loadConfig() {
    api('GET', '/v1/mbz-licenses/config').then(function (j) {
      cfg = j.data || {};
      var plans = (cfg.plans || []).map(function (p) {
        return p.name + '：' + p.yearPrice + ' / ' + p.permPrice + '（最多 ' + p.deviceLimit + ' 台）';
      }).join('　｜　');
      $('mbzCfgBar').textContent = '✅ 服务端授权校验已就绪：' + (cfg.trialHours || 72) + ' 小时试用 · ' + plans;
    }).catch(function (e) {
      $('mbzCfgBar').textContent = '⚠ 配置加载失败：' + e.message;
    });
  }

  var licState = { page: 1, pageSize: 10, total: 0 };
  var licCache = {};

  function loadList() {
    var q = '?page=' + licState.page + '&pageSize=' + licState.pageSize;
    var kw = $('mbzKeyword').value.trim(); if (kw) q += '&keyword=' + encodeURIComponent(kw);
    var plan = $('mbzFilterPlan').value; if (plan) q += '&plan=' + plan;
    var st = $('mbzFilterStatus').value; if (st) q += '&status=' + st;
    $('mbzTbody').innerHTML = '<tr><td colspan="8" class="lc-empty">加载中…</td></tr>';
    api('GET', '/v1/mbz-licenses' + q).then(function (j) {
      var list = j.data || [], meta = j.meta || {};
      licState.total = meta.total || list.length;
      licCache = {}; list.forEach(function (r) { licCache[r.id] = r; });
      if (!list.length) {
        $('mbzTbody').innerHTML = '<tr><td colspan="8" class="lc-empty">暂无授权记录</td></tr>';
      } else {
        $('mbzTbody').innerHTML = list.map(function (r) {
          var badge = '<span class="badge ' + ({ issued: 'badge-primary', sent: 'badge-warning', activated: 'badge-success', revoked: 'badge-secondary', void: 'badge-secondary' }[r.status] || 'badge-secondary') + '">' + esc(r.statusText) + '</span>';
          var validity = r.validity === 'PERM' ? '永久' : esc(r.expiryDate);
          var devices = (r.devices || []).map(function (d) { return esc(d.deviceId) + '（' + esc(d.statusText) + '）'; }).join('<br>') || '—';
          var acts = '<button class="btn btn-sm btn-outline" data-act="send" data-id="' + r.id + '">发放</button>' +
            '<button class="btn btn-sm btn-outline" data-act="detail" data-id="' + r.id + '">详情</button>' +
            (r.status === 'revoked' || r.status === 'void' ? '' : '<button class="btn btn-sm btn-danger" data-act="revoke" data-id="' + r.id + '">停用</button>');
          return '<tr>' +
            '<td><code>' + esc(r.code) + '</code><br><small style="color:#94a3b8">' + esc(r.codeNo) + '</small></td>' +
            '<td>' + esc(r.planName) + '</td><td>' + validity + '</td>' +
            '<td>' + esc(r.customerName || '—') + (r.contactEmail ? '<br><small style="color:#94a3b8">' + esc(r.contactEmail) + '</small>' : '') + '</td>' +
            '<td>' + badge + '</td><td>' + devices + '</td><td>' + fmt(r.createdAt) + '</td>' +
            '<td class="lc-actions-cell">' + acts + '</td></tr>';
        }).join('');
      }
      $('mbzPageInfo').textContent = '共 ' + licState.total + ' 条 · 第 ' + licState.page + ' / ' + Math.max(1, Math.ceil(licState.total / licState.pageSize)) + ' 页';
    }).catch(function (e) {
      $('mbzTbody').innerHTML = '<tr><td colspan="8" class="lc-empty">加载失败：' + esc(e.message) + '</td></tr>';
    });
  }

  var devState = { page: 1, pageSize: 10, total: 0 };  function loadDevices() {
    var q = '?page=' + devState.page + '&pageSize=' + devState.pageSize;
    var kw = $('mbzDevKeyword').value.trim(); if (kw) q += '&keyword=' + encodeURIComponent(kw);
    var st = $('mbzDevStatus').value; if (st) q += '&status=' + st;
    $('mbzDevTbody').innerHTML = '<tr><td colspan="6" class="lc-empty">加载中…</td></tr>';
    api('GET', '/v1/mbz-devices' + q).then(function (j) {
      var list = j.data || [], meta = j.meta || {};
      devState.total = meta.total || list.length;
      if (!list.length) { $('mbzDevTbody').innerHTML = '<tr><td colspan="6" class="lc-empty">暂无设备</td></tr>'; }
      else {
        $('mbzDevTbody').innerHTML = list.map(function (d) {
          var badge = '<span class="badge ' + ({ trial: 'badge-warning', active: 'badge-success', blocked: 'badge-secondary' }[d.status] || 'badge-secondary') + '">' + esc(d.statusText) + '</span>';
          return '<tr><td><code>' + esc(d.deviceId) + '</code><br><small style="color:#94a3b8">' + esc(d.appVersion || '') + '</small></td>' +
            '<td>' + badge + '</td><td>' + fmt(d.trialStartedAt) + '</td><td>' + fmt(d.lastSeenAt) + '</td>' +
            '<td>' + (d.licenseCode ? '<code>' + esc(d.licenseCode) + '</code><br>' + esc(d.planName) : '—') + '</td>' +
            '<td><button class="btn btn-sm btn-outline" data-dev-reset="' + esc(d.deviceId) + '">重置试用</button></td></tr>';
        }).join('');
      }
      $('mbzDevPageInfo').textContent = '共 ' + devState.total + ' 条 · 第 ' + devState.page + ' / ' + Math.max(1, Math.ceil(devState.total / devState.pageSize)) + ' 页';
    }).catch(function (e) { $('mbzDevTbody').innerHTML = '<tr><td colspan="6" class="lc-empty">加载失败：' + esc(e.message) + '</td></tr>'; });
  }

  // ============ 购买申请（官网提交 → 确认收款一键自动发码）============
  var ordState = { page: 1, pageSize: 10, total: 0 };

  function loadOrderBadge() {
    api('GET', '/v1/mbz-orders?status=pending&page=1&pageSize=1').then(function (j) {
      var n = (j.meta && j.meta.total) || 0;
      var b = $('mbzOrdBadge');
      if (b) { b.style.display = n > 0 ? 'inline-block' : 'none'; b.textContent = n > 99 ? '99+' : n; }
    }).catch(function () {});
  }

  function loadOrders() {
    var q = '?page=' + ordState.page + '&pageSize=' + ordState.pageSize;
    var kw = $('mbzOrdKeyword').value.trim(); if (kw) q += '&keyword=' + encodeURIComponent(kw);
    var st = $('mbzOrdStatus').value; if (st) q += '&status=' + st;
    var pl = $('mbzOrdPlan').value; if (pl) q += '&plan=' + pl;
    $('mbzOrdTbody').innerHTML = '<tr><td colspan="7" class="lc-empty">加载中…</td></tr>';
    api('GET', '/v1/mbz-orders' + q).then(function (j) {
      var list = j.data || [], meta = j.meta || {};
      ordState.total = meta.total || list.length;
      if (!list.length) { $('mbzOrdTbody').innerHTML = '<tr><td colspan="7" class="lc-empty">暂无购买申请</td></tr>'; }
      else {
        $('mbzOrdTbody').innerHTML = list.map(function (o) {
          var badge = '<span class="badge ' + ({ pending: 'badge-warning', issued: 'badge-success', canceled: 'badge-secondary' }[o.status] || 'badge-secondary') + '">' + esc(o.statusText) + '</span>';
          var code = o.licenseCode ? '<code>' + esc(o.licenseCode) + '</code><br><button class="btn btn-sm btn-outline" data-ord-copy-code="' + esc(o.licenseCode) + '">复制</button>' : '—';
          var acts = '';
          if (o.status === 'pending') {
            acts += '<button class="btn btn-sm btn-primary" data-ord-paid="' + esc(o.id) + '">已付费·发码</button>';
            acts += '<button class="btn btn-sm btn-danger" data-ord-cancel="' + esc(o.id) + '">取消</button>';
          }
          return '<tr>' +
            '<td><code>' + esc(o.orderNo) + '</code><br><small style="color:#94a3b8">' + fmt(o.createdAt) + '</small></td>' +
            '<td>' + esc(o.planName) + ' · ' + esc(o.validityText) + '</td>' +
            '<td><b>' + esc(o.amountText) + '</b></td>' +
            '<td>' + esc(o.customerName || '—') + '<br><small style="color:#94a3b8">[' + esc(o.contactTypeText) + '] ' + esc(o.contact) + '</small>' + (o.note ? '<br><small style="color:#94a3b8">' + esc(o.note) + '</small>' : '') + '</td>' +
            '<td>' + badge + '</td><td>' + code + '</td>' +
            '<td class="lc-actions-cell">' + (acts || '—') + '</td></tr>';
        }).join('');
      }
      $('mbzOrdPageInfo').textContent = '共 ' + ordState.total + ' 条 · 第 ' + ordState.page + ' / ' + Math.max(1, Math.ceil(ordState.total / ordState.pageSize)) + ' 页';
      loadOrderBadge();
    }).catch(function (e) { $('mbzOrdTbody').innerHTML = '<tr><td colspan="7" class="lc-empty">加载失败：' + esc(e.message) + '</td></tr>'; });
  }

  function markPaid(id) {
    api('POST', '/v1/mbz-orders/' + id + '/paid', {}).then(function (j) {
      var lic = j.data.license || {}, ord = j.data.order || {};
      var msg = j.data.sendMessage || '';
      showIssued(ord, lic, msg);
      loadOrders();
    }).catch(function (e) { toast(e.message, 'error'); });
  }

  function showIssued(ord, lic, msg) {
    var modal = $('mbzIssuedModal');
    if (!modal) {
      modal = document.createElement('div'); modal.className = 'lc-modal-backdrop'; modal.id = 'mbzIssuedModal';
      modal.innerHTML = '<div class="lc-modal"><div class="lc-modal-head"><h3>已自动发码</h3><button class="lc-modal-close" data-close="mbzIssuedModal">✕</button></div><div class="lc-modal-body"><div class="lc-form-grid"><div class="full"><label>授权码</label><input id="mbzIssuedCode" readonly /></div><div class="full"><label>发放文案（已复制到剪贴板）</label><textarea id="mbzIssuedMsg" rows="8" readonly></textarea></div></div></div><div class="lc-modal-foot"><button class="btn btn-secondary btn-sm" data-close="mbzIssuedModal">关闭</button><button class="btn btn-primary btn-sm" id="mbzIssuedCopy">复制授权码</button></div></div>';
      document.body.appendChild(modal);
      modal.addEventListener('click', function (e) { if (e.target === modal || e.target.hasAttribute('data-close')) closeModal('mbzIssuedModal'); });
      modal.addEventListener('click', function (e) { if (e.target.id === 'mbzIssuedCopy' || e.target.closest('#mbzIssuedCopy')) copy($('mbzIssuedCode').value, '授权码已复制'); });
    }
    $('mbzIssuedCode').value = lic.code || '';
    $('mbzIssuedMsg').value = msg || '';
    openModal('mbzIssuedModal');
    copy(lic.code || '', '授权码已复制，可直接发送给客户');
  }

  function showDetail(id) {
    var r = licCache[id];
    if (!r) return;
    var box = $('mbzDetailBody') || document.createElement('div');
    var html = '<div class="lc-detail-sec"><h4>授权信息</h4><div class="lc-detail-grid">' +
      '<div class="row"><span class="k">授权码</span><span class="v"><code>' + esc(r.code) + '</code></span></div>' +
      '<div class="row"><span class="k">编号</span><span class="v">' + esc(r.codeNo) + '</span></div>' +
      '<div class="row"><span class="k">版本</span><span class="v">' + esc(r.planName) + '</span></div>' +
      '<div class="row"><span class="k">期限</span><span class="v">' + (r.validity === 'PERM' ? '永久' : esc(r.expiryDate)) + '</span></div>' +
      '<div class="row"><span class="k">状态</span><span class="v">' + esc(r.statusText) + '</span></div>' +
      '<div class="row"><span class="k">客户</span><span class="v">' + esc(r.customerName || '—') + '</span></div>' +
      '<div class="row"><span class="k">生成时间</span><span class="v">' + fmt(r.createdAt) + '</span></div>' +
      '<div class="row"><span class="k">激活时间</span><span class="v">' + fmt(r.activatedAt) + '</span></div>' +
      '</div></div><div class="lc-detail-sec"><h4>绑定设备</h4><div class="lc-detail-grid">' +
      ((r.devices || []).map(function (d) { return '<div class="row"><span class="k">' + esc(d.statusText) + '</span><span class="v">' + esc(d.deviceId) + ' · ' + fmt(d.lastSeenAt) + '</span></div>'; }).join('') || '<div class="row"><span class="v">尚未绑定设备</span></div>') +
      '</div></div>';
    var modal = $('mbzDetailModal');
    if (!modal) {
      modal = document.createElement('div'); modal.className = 'lc-modal-backdrop'; modal.id = 'mbzDetailModal';
      modal.innerHTML = '<div class="lc-modal"><div class="lc-modal-head"><h3>授权详情</h3><button class="lc-modal-close" data-close="mbzDetailModal">✕</button></div><div class="lc-modal-body" id="mbzDetailBody"></div><div class="lc-modal-foot"><button class="btn btn-secondary btn-sm" data-close="mbzDetailModal">关闭</button></div></div>';
      document.body.appendChild(modal);
      modal.addEventListener('click', function (e) { if (e.target === modal || e.target.hasAttribute('data-close')) closeModal('mbzDetailModal'); });
    }
    $('mbzDetailBody').innerHTML = html;
    openModal('mbzDetailModal');
  }

  var sendId = null;
  function showSend(id) {
    sendId = id;
    var r = licCache[id]; if (!r) return;
    $('mbzSendTarget').value = r.contactEmail || '';
    $('mbzSendPreview').value = '【秦安县秦剧团 · 明白账授权码】\n授权码：' + r.code + '\n版本：' + r.planName + '\n期限：' + (r.validity === 'PERM' ? '永久' : r.expiryDate) + '\n激活：打开明白账 → 顶栏「试用 / 授权」→ 粘贴授权码解锁。';
    openModal('mbzSendModal');
  }

  function bind() {
    $('mbzBtnQuery').onclick = function () { licState.page = 1; loadList(); };
    $('mbzBtnReset').onclick = function () { $('mbzKeyword').value = ''; $('mbzFilterPlan').value = ''; $('mbzFilterStatus').value = ''; licState.page = 1; loadList(); };
    $('mbzPrev').onclick = function () { if (licState.page > 1) { licState.page--; loadList(); } };
    $('mbzNext').onclick = function () { if (licState.page * licState.pageSize < licState.total) { licState.page++; loadList(); } };
    $('mbzBtnCreate').onclick = function () { openModal('mbzGenModal'); };
    $('mbzGenGo').onclick = function () {
      var err = $('mbzGenErr'); err.style.display = 'none';
      var body = {
        plan: $('mbzGenPlan').value,
        validity: $('mbzGenValidity').value,
        customerName: $('mbzGenCustomer').value.trim(),
        contactEmail: $('mbzGenEmail').value.trim(),
        remark: $('mbzGenRemark').value.trim()
      };
      if (body.validity === 'YEAR') body.expiryDate = $('mbzGenExpiry').value;
      api('POST', '/v1/mbz-licenses', body).then(function (j) {
        closeModal('mbzGenModal'); toast('授权码已生成：' + j.data.code); loadList();
      }).catch(function (e) { err.textContent = e.message; err.style.display = 'block'; });
    };
    $('mbzTbody').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]'); if (!b) return;
      var id = b.getAttribute('data-id'), act = b.getAttribute('data-act');
      if (act === 'detail') showDetail(id);
      if (act === 'send') showSend(id);
      if (act === 'revoke') {
        if (!confirm('确定停用该授权码？对应设备下次校验时将被立即拦截。')) return;
        var reason = prompt('停用原因（可选）：', '后台手动停用');
        api('POST', '/v1/mbz-licenses/' + id + '/revoke', { reason: reason || '' }).then(function () { toast('授权已停用'); loadList(); }).catch(function (er) { toast(er.message, 'error'); });
      }
    });
    $('mbzSendGo').onclick = function () {
      if (!sendId) return;
      api('POST', '/v1/mbz-licenses/' + sendId + '/send', { channel: $('mbzSendChannel').value, target: $('mbzSendTarget').value.trim() }).then(function (j) {
        copy(j.data.sendMessage, '发放文案已复制，可直接发送'); closeModal('mbzSendModal'); loadList();
      }).catch(function (e) { toast(e.message, 'error'); });
    };
    $('mbzBtnDevices').onclick = function () { $('mbzPaneLicenses').style.display = 'none'; $('mbzPaneOrders').style.display = 'none'; $('mbzPaneDevices').style.display = 'block'; loadDevices(); };
    $('mbzBtnDevBack').onclick = function () { $('mbzPaneDevices').style.display = 'none'; $('mbzPaneOrders').style.display = 'none'; $('mbzPaneLicenses').style.display = 'block'; loadList(); };
    $('mbzBtnOrders').onclick = function () { $('mbzPaneLicenses').style.display = 'none'; $('mbzPaneDevices').style.display = 'none'; $('mbzPaneOrders').style.display = 'block'; ordState.page = 1; loadOrders(); };
    $('mbzBtnOrdBack').onclick = function () { $('mbzPaneOrders').style.display = 'none'; $('mbzPaneLicenses').style.display = 'block'; loadList(); };
    $('mbzBtnOrdQuery').onclick = function () { ordState.page = 1; loadOrders(); };
    $('mbzOrdPrev').onclick = function () { if (ordState.page > 1) { ordState.page--; loadOrders(); } };
    $('mbzOrdNext').onclick = function () { if (ordState.page * ordState.pageSize < ordState.total) { ordState.page++; loadOrders(); } };
    $('mbzOrdTbody').addEventListener('click', function (e) {
      var paid = e.target.closest('button[data-ord-paid]');
      var cancel = e.target.closest('button[data-ord-cancel]');
      var copyc = e.target.closest('button[data-ord-copy-code]');
      if (paid) {
        if (!confirm('确认已收到该订单的付款？点击后将自动生成授权码并绑定本订单。')) return;
        markPaid(paid.getAttribute('data-ord-paid'));
      }
      if (cancel) {
        if (!confirm('确定取消该购买申请？')) return;
        api('POST', '/v1/mbz-orders/' + cancel.getAttribute('data-ord-cancel') + '/cancel', {}).then(function () { toast('已取消'); loadOrders(); }).catch(function (er) { toast(er.message, 'error'); });
      }
      if (copyc) copy(copyc.getAttribute('data-ord-copy-code'), '授权码已复制');
    });
    $('mbzBtnDevQuery').onclick = function () { devState.page = 1; loadDevices(); };
    $('mbzDevPrev').onclick = function () { if (devState.page > 1) { devState.page--; loadDevices(); } };
    $('mbzDevNext').onclick = function () { if (devState.page * devState.pageSize < devState.total) { devState.page++; loadDevices(); } };
    $('mbzDevTbody').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-dev-reset]'); if (!b) return;
      var id = b.getAttribute('data-dev-reset');
      if (!confirm('重置该设备的 72 小时试用起点？')) return;
      api('POST', '/v1/mbz-devices/' + encodeURIComponent(id) + '/reset-trial', {}).then(function () { toast('试用已重置'); loadDevices(); }).catch(function (er) { toast(er.message, 'error'); });
    });
    document.querySelectorAll('[data-close]').forEach(function (b) {
      b.onclick = function () { closeModal(b.getAttribute('data-close')); };
    });
    document.querySelectorAll('.lc-modal-backdrop').forEach(function (m) {
      m.addEventListener('click', function (e) { if (e.target === m) m.classList.remove('open'); });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bind(); loadConfig(); loadList(); loadOrderBadge(); guardButtons();
  });
})();
