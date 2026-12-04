/* admin-top-actions.js —— 后台顶部固定入口：个人资料 / 全局设置 / 退出登录 / 刷新
 * 通过共享脚本注入，避免逐页改 HTML。
 * 依赖：QAXQJT_API_CONFIG（可选）；会话存于 localStorage.qaxqjt_admin_session
 */
(function () {
  'use strict';

  if (typeof document === 'undefined') return;
  if (/login\.html/i.test(location.pathname)) return;

  var SESSION_KEY = 'qaxqjt_admin_session';
  var LOGOUT_BLACKLIST_KEY = 'qaxqjt_admin_logout_blacklist';

  function session() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null') || {};
    } catch (_) {
      return {};
    }
  }
  function apiBase() {
    var cfg = window.QAXQJT_API_CONFIG || {};
    if (typeof cfg.resolveUrl === 'function') {
      try { return cfg.resolveUrl('/v1/accounts/me/profile'); } catch (_) {}
    }
    if (typeof cfg.BASE === 'string' && cfg.BASE) return cfg.BASE.replace(/\/+$/, '') + '/v1/accounts/me/profile';
    return '/v1/accounts/me/profile';
  }
  function token() {
    var cfg = window.QAXQJT_API_CONFIG || {};
    if (typeof cfg.getAccessToken === 'function') {
      try {
        var t = cfg.getAccessToken();
        if (t) return t;
      } catch (_) {}
    }
    var s = session();
    return s.accessToken || s.token || '';
  }
  function api(method, body) {
    return fetch(apiBase(), {
      method: method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token() },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok || !j.ok) {
          var e = new Error((j.error && j.error.message) || ('请求失败 HTTP ' + r.status));
          e.code = j.error && j.error.code;
          throw e;
        }
        return j;
      });
    });
  }

  function toast(msg, type) {
    try {
      if (window.QinApp && QinApp.Utils && QinApp.Utils.toast) {
        QinApp.Utils.toast(msg, type || 'info');
        return;
      }
    } catch (_) {}
    var el = document.createElement('div');
    el.textContent = msg;
    el.style.cssText = 'position:fixed;top:20px;left:50%;transform:translateX(-50%);z-index:9999;padding:10px 20px;border-radius:10px;color:#fff;font-size:14px;background:' +
      (type === 'error' ? '#dc2626' : type === 'success' ? '#16a34a' : '#2563eb');
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 2400);
  }

  function logout() {
    if (!window.confirm('确定要退出登录吗？')) return;
    try {
      var s = session();
      if (s && s.id) {
        var list = [];
        try { list = JSON.parse(localStorage.getItem(LOGOUT_BLACKLIST_KEY) || '[]'); } catch (_) {}
        list.push({ id: s.id, ts: Date.now() });
        if (list.length > 100) list = list.slice(-100);
        localStorage.setItem(LOGOUT_BLACKLIST_KEY, JSON.stringify(list));
      }
    } catch (_) {}
    localStorage.removeItem(SESSION_KEY);
    try {
      if (window.QAXQJT_API_CONFIG && typeof QAXQJT_API_CONFIG.clearAuth === 'function') QAXQJT_API_CONFIG.clearAuth();
    } catch (_) {}
    location.replace('login.html');
  }

  function ensureProfileModal() {
    var old = document.getElementById('qaxTopProfileModal');
    if (old) return old;
    var wrap = document.createElement('div');
    wrap.id = 'qaxTopProfileModal';
    wrap.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);display:none;align-items:center;justify-content:center;z-index:2200;padding:20px;';
    wrap.innerHTML =
      '<div style="background:#fff;border-radius:14px;width:100%;max-width:520px;overflow:hidden;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid #e5e7eb;">' +
      '<h3 style="margin:0;font-size:1.02rem;">个人资料</h3>' +
      '<button type="button" data-close-top-profile style="border:0;background:transparent;font-size:1.15rem;cursor:pointer;color:#64748b;">✕</button></div>' +
      '<div style="padding:18px 20px;display:grid;grid-template-columns:1fr 1fr;gap:12px 16px;font-size:.85rem;">' +
      '<div style="grid-column:1/-1;"><label style="display:block;color:#64748b;margin-bottom:5px;">姓名</label>' +
      '<input id="qaxTopRealName" maxlength="50" style="width:100%;box-sizing:border-box;height:36px;padding:0 10px;border:1px solid #d1d5db;border-radius:8px;" /></div>' +
      '<div><label style="display:block;color:#64748b;margin-bottom:5px;">手机号</label>' +
      '<input id="qaxTopPhone" maxlength="20" style="width:100%;box-sizing:border-box;height:36px;padding:0 10px;border:1px solid #d1d5db;border-radius:8px;" /></div>' +
      '<div><label style="display:block;color:#64748b;margin-bottom:5px;">邮箱</label>' +
      '<input id="qaxTopEmail" maxlength="120" style="width:100%;box-sizing:border-box;height:36px;padding:0 10px;border:1px solid #d1d5db;border-radius:8px;" /></div>' +
      '</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:10px;padding:14px 20px;border-top:1px solid #e5e7eb;background:#f8fafc;">' +
      '<button type="button" class="btn btn-secondary btn-sm" data-close-top-profile>取消</button>' +
      '<button type="button" class="btn btn-primary btn-sm" id="qaxTopProfileSave">保存</button></div></div>';
    document.body.appendChild(wrap);
    wrap.addEventListener('click', function (e) {
      if (e.target === wrap) wrap.style.display = 'none';
    });
    wrap.querySelectorAll('[data-close-top-profile]').forEach(function (b) {
      b.addEventListener('click', function () { wrap.style.display = 'none'; });
    });
    var saveBtn = wrap.querySelector('#qaxTopProfileSave');
    if (saveBtn) saveBtn.addEventListener('click', saveProfile);
    return wrap;
  }

  function openProfile() {
    var wrap = ensureProfileModal();
    wrap.style.display = 'flex';
    api('GET').then(function (j) {
      var d = j.data || {};
      document.getElementById('qaxTopRealName').value = d.realName || '';
      document.getElementById('qaxTopPhone').value = d.phone || '';
      document.getElementById('qaxTopEmail').value = d.email || '';
    }).catch(function (e) {
      wrap.style.display = 'none';
      toast(e.code === 'UNAUTHORIZED' ? '登录已过期，请重新登录' : e.message, 'error');
    });
  }

  function saveProfile() {
    var body = {
      realName: (document.getElementById('qaxTopRealName').value || '').trim(),
      phone: (document.getElementById('qaxTopPhone').value || '').trim(),
      email: (document.getElementById('qaxTopEmail').value || '').trim()
    };
    api('PATCH', body).then(function (j) {
      var d = j.data || {};
      var s = session();
      if (s) {
        s.name = d.realName || s.name;
        try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (_) {}
      }
      document.getElementById('qaxTopProfileModal').style.display = 'none';
      toast('个人资料已更新', 'success');
      var nameEl = document.getElementById('userName');
      if (nameEl && d.realName) nameEl.textContent = d.realName;
    }).catch(function (e) { toast(e.message, 'error'); });
  }

  function refreshPage() {
    if (window.__qaxAdminRefreshBound) {
      window.dispatchEvent(new CustomEvent('qax:admin-refresh'));
      return;
    }
    location.reload();
  }

  function inject() {
    var host = document.querySelector('.admin-header-right');
    if (!host || document.getElementById('qaxTopActions')) return;
    var box = document.createElement('div');
    box.id = 'qaxTopActions';
    box.style.cssText = 'display:flex;align-items:center;gap:8px;margin-left:8px;';
    box.innerHTML =
      '<button type="button" class="admin-header-btn" id="qaxTopRefresh" title="刷新数据" style="width:auto;padding:0 12px;">🔄 刷新</button>' +
      '<button type="button" class="admin-header-btn" id="qaxTopProfile" title="个人资料" style="width:auto;padding:0 12px;">👤 个人资料</button>' +
      '<button type="button" class="admin-header-btn" id="qaxTopSettings" title="全局设置" style="width:auto;padding:0 12px;">⚙️ 全局设置</button>' +
      '<button type="button" class="admin-header-btn" id="qaxTopLogout" title="退出登录" style="width:auto;padding:0 12px;">🚪 退出</button>';
    host.appendChild(box);
    document.getElementById('qaxTopRefresh').addEventListener('click', refreshPage);
    document.getElementById('qaxTopProfile').addEventListener('click', openProfile);
    document.getElementById('qaxTopSettings').addEventListener('click', function () {
      location.href = 'system-config.html';
    });
    document.getElementById('qaxTopLogout').addEventListener('click', logout);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inject);
  } else {
    inject();
  }
})();
