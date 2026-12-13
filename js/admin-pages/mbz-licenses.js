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

  var devState = { page: 1, pageSize: 10, total: 0 };
  function loadDevices() {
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
    $('mbzBtnDevices').onclick = function () { $('mbzPaneLicenses').style.display = 'none'; $('mbzPaneDevices').style.display = 'block'; loadDevices(); };
    $('mbzBtnDevBack').onclick = function () { $('mbzPaneDevices').style.display = 'none'; $('mbzPaneLicenses').style.display = 'block'; loadList(); };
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
    bind(); loadConfig(); loadList(); guardButtons();
  });
})();
