/**
 * js/admin-pages/message-center.js —— 后台消息提醒（角标 + 消息面板）
 * 对接：GET /v1/admin/messages/unread · GET /v1/admin/messages
 *       POST /v1/admin/messages/:id/read · POST /v1/admin/messages/read-all
 * 口径：后端运营信箱 userType='admin' / userId='ops'
 * 说明：只接管头部「通知」「消息」按钮，0 未读时不显示角标；其余页面逻辑不受影响。
 */
(function () {
  'use strict';
  if (window.__QAXQJT_MSG_CENTER_LOADED__) return;
  window.__QAXQJT_MSG_CENTER_LOADED__ = true;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (!/\/admin\//i.test(window.location.pathname || '')) return;

  var POLL_MS = 60 * 1000;
  var PAGE_SIZE = 10;
  var STYLE_ID = 'qaxqjtMsgCenterStyle';
  var state = { count: 0, open: false, loading: false, timer: null, rows: [] };

  function $(sel, root) { return (root || document).querySelector(sel); }
  // 生产页面存在两种形态：QAXQJT_API 有时是对象、有时是工厂函数，统一取客户端实例
  function api() {
    var a = window.QAXQJT_API;
    return typeof a === 'function' ? a() : a;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    var hm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    return sameDay ? hm : (d.getMonth() + 1) + '-' + d.getDate() + ' ' + hm;
  }
  function toast(msg, type) {
    try { if (typeof window.showToast === 'function') { window.showToast(msg, type || 'info'); return; } } catch (_) {}
    try { if (window.Utils && typeof window.Utils.toast === 'function') { window.Utils.toast(msg, type || 'info'); } } catch (_) {}
  }

  // 解析消息 payload，提取审批定位信息（instanceId / taskId / bizType / bizId）
  function parsePayload(m) {
    try {
      if (!m || !m.payloadJson) return {};
      return typeof m.payloadJson === 'string' ? JSON.parse(m.payloadJson) : m.payloadJson;
    } catch (_) { return {}; }
  }
  function targetOf(m) {
    if (!m) return null;
    var p = parsePayload(m);
    var type = String(m.type || '');
    var pagePath = String(m.pagePath || '');
    var isApproval = /^approval_/.test(type) || /approval\.html/i.test(pagePath) || !!p.flowCode;
    if (isApproval) {
      var target = {
        kind: 'approval',
        instanceId: p.instanceId || '',
        taskId: p.taskId || '',
        bizType: p.bizType || m.bizType || '',
        bizId: p.bizId || m.bizId || ''
      };
      return (target.instanceId || target.bizId) ? target : null;
    }
    // 预约提交待审：直达订单预约管理的「预约管理」页签并按预约号过滤
    if (m.bizType === 'appointment' || type === 'appointment_submitted' || p.appointmentNo) {
      var kw = p.appointmentNo || m.bizId || '';
      if (!kw) return null;
      return { kind: 'appointment', bizId: m.bizId || '', keyword: kw };
    }
    // 其他带后台路径的消息，按 pagePath 直达
    if (/^\/admin\//.test(pagePath)) {
      return { kind: 'page', path: pagePath };
    }
    return null;
  }
  function goTarget(target) {    if (target.kind === 'appointment') {
      var aq = ['tab=appointments', 'bizType=appointment', 'highlight=1'];
      if (target.bizId) aq.push('id=' + encodeURIComponent(target.bizId));
      if (target.keyword) aq.push('keyword=' + encodeURIComponent(target.keyword));
      window.location.href = 'orders.html?' + aq.join('&');
      return;
    }
    if (target.kind === 'page') {
      window.location.href = target.path;
      return;
    }
    var q = [];
    if (target.instanceId) q.push('instanceId=' + encodeURIComponent(target.instanceId));
    if (target.taskId) q.push('taskId=' + encodeURIComponent(target.taskId));
    if (target.bizType) q.push('bizType=' + encodeURIComponent(target.bizType));
    if (target.bizId) q.push('bizId=' + encodeURIComponent(target.bizId));
    q.push('highlight=1');
    var qs = q.join('&');
    if (/approval\.html$/i.test(window.location.pathname || '')) {
      if (typeof window.ApprovalCenterFocus === 'function') { window.ApprovalCenterFocus(target); return; }
      window.location.href = window.location.pathname + '?' + qs;
      return;
    }
    window.location.href = 'approval.html?' + qs;
  }
  // 供自动化测试与调试复用（纯函数，不触发跳转）
  window.__QAXQJT_MSG_TARGET_OF__ = targetOf;

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = ''
      + '.qaxqjt-msg-badge{position:absolute;top:-5px;right:-7px;min-width:16px;height:16px;padding:0 4px;'
      + 'border-radius:999px;background:#dc2626;color:#fff;font-size:10px;line-height:16px;font-weight:600;'
      + 'text-align:center;box-shadow:0 0 0 2px #fff;display:none;pointer-events:none;font-family:Arial,sans-serif;}'
      + '.qaxqjt-msg-badge.is-show{display:block;}'
      + '.qaxqjt-msg-panel{position:fixed;width:340px;max-width:calc(100vw - 24px);background:#fff;border:1px solid #e5e7eb;'
      + 'border-radius:12px;box-shadow:0 12px 36px rgba(15,23,42,.18);z-index:2147482000;overflow:hidden;'
      + 'font-family:"Microsoft YaHei","PingFang SC",sans-serif;color:#1f2937;}'
      + '.qaxqjt-msg-panel[hidden]{display:none;}'
      + '.qaxqjt-msg-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid #f1f5f9;background:#fffaf0;}'
      + '.qaxqjt-msg-title{flex:1;font-size:14px;font-weight:600;color:#8b0000;}'
      + '.qaxqjt-msg-act{border:none;background:none;color:#8b0000;font-size:12px;cursor:pointer;padding:2px 4px;border-radius:4px;}'
      + '.qaxqjt-msg-act:hover{background:#f5e6cc;}'
      + '.qaxqjt-msg-close{color:#94a3b8;font-size:16px;line-height:1;}'
      + '.qaxqjt-msg-list{max-height:360px;overflow-y:auto;}'
      + '.qaxqjt-msg-item{display:block;width:100%;text-align:left;border:none;border-bottom:1px solid #f8fafc;background:#fff;'
      + 'padding:11px 14px;cursor:pointer;font-family:inherit;}'
      + '.qaxqjt-msg-item:hover{background:#fff7ed;}'
      + '.qaxqjt-msg-item-top{display:flex;align-items:center;gap:6px;}'
      + '.qaxqjt-msg-dot{width:6px;height:6px;border-radius:50%;background:#dc2626;flex:0 0 auto;}'
      + '.qaxqjt-msg-item.is-read .qaxqjt-msg-dot{background:#e2e8f0;}'
      + '.qaxqjt-msg-item-title{flex:1;font-size:13px;font-weight:600;color:#1f2937;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}'
      + '.qaxqjt-msg-item.is-read .qaxqjt-msg-item-title{font-weight:400;color:#64748b;}'
      + '.qaxqjt-msg-item .qaxqjt-time{font-size:11px;color:#94a3b8;flex:0 0 auto;}'
      + '.qaxqjt-msg-item-body{margin-top:3px;font-size:12px;color:#64748b;line-height:1.5;display:-webkit-box;'
      + '-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}'
      + '.qaxqjt-msg-empty,.qaxqjt-msg-loading{padding:28px 14px;text-align:center;font-size:13px;color:#94a3b8;}'
      + '.qaxqjt-msg-foot{padding:8px 14px;border-top:1px solid #f1f5f9;font-size:11px;color:#94a3b8;background:#fafafa;}';
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = css;
    document.head.appendChild(style);
  }

  function ensureBadge(btn) {
    var badge = $('.qaxqjt-msg-badge', btn);
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'qaxqjt-msg-badge';
      btn.appendChild(badge);
    }
    if (window.getComputedStyle) {
      var pos = window.getComputedStyle(btn).position;
      if (!pos || pos === 'static') btn.style.position = 'relative';
    }
    return badge;
  }

  function setCount(n) {
    state.count = Math.max(0, Number(n) || 0);
    var badge = $('.qaxqjt-msg-badge');
    if (!badge) return;
    if (state.count > 0) {
      badge.textContent = state.count > 99 ? '99+' : String(state.count);
      badge.classList.add('is-show');
    } else {
      badge.textContent = '';
      badge.classList.remove('is-show');
    }
  }

  function panelEl() { return document.getElementById('qaxqjtMsgPanel'); }

  function buildPanel(anchor) {
    if (panelEl()) return panelEl();
    var panel = document.createElement('div');
    panel.id = 'qaxqjtMsgPanel';
    panel.className = 'qaxqjt-msg-panel';
    panel.hidden = true;
    panel.innerHTML = ''
      + '<div class="qaxqjt-msg-head">'
      + '  <span class="qaxqjt-msg-title">消息提醒</span>'
      + '  <button type="button" class="qaxqjt-msg-act" data-msg-readall>全部已读</button>'
      + '  <button type="button" class="qaxqjt-msg-act qaxqjt-msg-close" data-msg-close aria-label="关闭">×</button>'
      + '</div>'
      + '<div class="qaxqjt-msg-list" data-msg-list></div>'
      + '<div class="qaxqjt-msg-foot" data-msg-foot>运营消息 · 最近 ' + PAGE_SIZE + ' 条</div>';
    document.body.appendChild(panel);

    // 页面自带的 DeadButtonFallback 会把"无绑定痕迹"的按钮当死按钮拦截（捕获阶段吞点击），
    // 动态生成的按钮统一打 __bindDone 标记，避免被它抢走。
    function markBound(scope) {
      var list = scope.querySelectorAll('button');
      for (var i = 0; i < list.length; i += 1) {
        list[i].__bindDone = 1;
        list[i].__superPatchBound = 1;
      }
    }
    panel.addEventListener('click', function (e) {
      e.stopPropagation();
      var t = e.target;
      if (t.closest('[data-msg-close]')) { close(); return; }
      if (t.closest('[data-msg-readall]')) { markAll(); return; }
      var item = t.closest('[data-msg-id]');
      if (item) {
        var id = item.getAttribute('data-msg-id');
        var msg = null;
        for (var i = 0; i < state.rows.length; i += 1) {
          if (String(state.rows[i].id) === String(id)) { msg = state.rows[i]; break; }
        }
        markOne(id, item);
        var target = targetOf(msg);
        if (target) { close(); goTarget(target); }
      }
    });
    if (panel.__qaxqjtMarkBound !== 1) {
      panel.__qaxqjtMarkBound = 1;
      panel.__qaxqjtMarkBoundFn = markBound;
      markBound(panel);
    }
    return panel;
  }

  function positionPanel(anchor) {
    var panel = panelEl();
    if (!panel || !anchor) return;
    var r = anchor.getBoundingClientRect();
    var width = 340;
    var left = Math.min(Math.max(8, r.right - width), window.innerWidth - width - 8);
    var top = r.bottom + 10;
    var maxTop = window.innerHeight - 120;
    if (top > maxTop) top = Math.max(8, r.top - 10 - Math.min(420, window.innerHeight - 160));
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
  }

  function open(anchor) {
    injectStyle();
    var panel = buildPanel(anchor);
    positionPanel(anchor);
    panel.hidden = false;
    state.open = true;
    loadList();
  }

  function close() {
    var panel = panelEl();
    if (panel) panel.hidden = true;
    state.open = false;
  }

  function renderList(rows) {
    state.rows = rows || [];
    var box = $('[data-msg-list]');
    if (!box) return;
    if (!state.rows.length) {
      box.innerHTML = '<div class="qaxqjt-msg-empty">暂无消息</div>';
      return;
    }
    box.innerHTML = state.rows.map(function (m) {
      var read = m.read || !!m.readAt;
      return '<button type="button" class="qaxqjt-msg-item' + (read ? ' is-read' : '') + '" data-msg-id="' + esc(m.id) + '">'
        + '<span class="qaxqjt-msg-item-top">'
        + '<span class="qaxqjt-msg-dot"></span>'
        + '<span class="qaxqjt-msg-item-title">' + esc(m.title || '消息') + '</span>'
        + '<span class="qaxqjt-time">' + esc(fmtTime(m.createdAt)) + '</span>'
        + '</span>'
        + (m.body ? '<span class="qaxqjt-msg-item-body">' + esc(String(m.body).slice(0, 120)) + '</span>' : '')
        + '</button>';
    }).join('');
    // 同上：避免 DeadButtonFallback 把消息条目按死按钮拦截
    var btns = box.querySelectorAll('button');
    for (var i = 0; i < btns.length; i += 1) {
      btns[i].__bindDone = 1;
      btns[i].__superPatchBound = 1;
    }
  }

  function loadUnread() {
    if (!api()) return Promise.resolve();
    return api().get('/v1/admin/messages/unread', { showErrorToast: false })
      .then(function (r) { setCount(r && r.count); })
      .catch(function (err) {
        if (err && err.status === 401) stopPolling();
      });
  }

  function loadList() {
    if (!api()) return Promise.resolve();
    var box = $('[data-msg-list]');
    if (box && !state.rows.length) box.innerHTML = '<div class="qaxqjt-msg-loading">加载中…</div>';
    state.loading = true;
    return api().get('/v1/admin/messages', { query: { page: 1, pageSize: PAGE_SIZE }, showErrorToast: false })
      .then(function (rows) {
        renderList(Array.isArray(rows) ? rows : []);
      })
      .catch(function (err) {
        if (err && err.status === 401) { stopPolling(); return; }
        if (box) box.innerHTML = '<div class="qaxqjt-msg-empty">消息加载失败</div>';
      })
      .then(function () { state.loading = false; });
  }

  function markOne(id, node) {
    if (!api() || !id) return;
    api().post('/v1/admin/messages/' + encodeURIComponent(id) + '/read', {}, { showErrorToast: false })
      .then(function (r) {
        setCount(r && r.unread);
        if (node) {
          node.classList.add('is-read');
        }
      })
      .catch(function () {});
  }

  function markAll() {
    if (!api()) return;
    api().post('/v1/admin/messages/read-all', {}, { showErrorToast: false })
      .then(function (r) {
        setCount((r && r.unread) || 0);
        loadList();
        toast('✅ 已全部标记为已读', 'success');
      })
      .catch(function () {});
  }

  function stopPolling() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
  }

  // 旧模块 admin-notifications.js 在按钮上用捕获监听 + stopImmediatePropagation 抢占点击，
  // 元素级监听会被它截断；这里统一在 document 捕获阶段先接管（捕获顺序：document 先于目标元素）。
  function bindCapture(bell, mail, anchorBtn) {
    if (window.__QAXQJT_MSG_CAPTURE__) return;
    window.__QAXQJT_MSG_CAPTURE__ = true;
    document.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('button.admin-header-btn') : null;
      if (!t || (t !== bell && t !== mail)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (state.open) { close(); } else { open(anchorBtn); }
    }, true);
  }

  // tooltip.js 会在运行时移除 title 属性，不能只按 title 匹配；
  // 依次按 title / data-tooltip / 图标字符 识别头部「通知」「消息」按钮。
  function findHeaderBtn(word, icon) {
    var btns = document.querySelectorAll('button.admin-header-btn');
    for (var i = 0; i < btns.length; i += 1) {
      var b = btns[i];
      var t = (b.title || '') + ' ' + (b.getAttribute('data-tooltip') || '') + ' ' + (b.getAttribute('aria-label') || '');
      if (t.indexOf(word) >= 0) return b;
      if (icon && (b.textContent || '').indexOf(icon) >= 0) return b;
    }
    return null;
  }

  function init() {
    var bell = findHeaderBtn('通知', '🔔');
    var mail = findHeaderBtn('消息', '✉️');
    var anchor = bell || mail;
    if (!anchor) return false;

    injectStyle();
    if (bell) { ensureBadge(bell); bell.__bindDone = 1; bell.__superPatchBound = 1; }
    if (mail) { mail.__bindDone = 1; mail.__superPatchBound = 1; }
    bindCapture(bell, mail, anchor);
    // 头部静态红点仅作占位，真实未读由角标驱动，避免"永远有红点"
    Array.prototype.forEach.call(document.querySelectorAll('.admin-header-btn .notify-dot'), function (dot) {
      dot.style.display = 'none';
    });

    window.addEventListener('resize', function () { if (state.open) positionPanel(anchor); });
    window.addEventListener('scroll', function () { if (state.open) positionPanel(anchor); }, true);
    document.addEventListener('click', function () { if (state.open) close(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.open) close(); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) loadUnread();
    });

    loadUnread();
    state.timer = setInterval(function () {
      if (!document.hidden) loadUnread();
    }, POLL_MS);
    window.__QAXQJT_MSG_CENTER_READY__ = true;
    return true;
  }

  // 头部若被后续脚本重绘，按 500ms 间隔重试（最多 20s），避免早退后永不生效
  var bootTries = 0;
  function boot() {
    if (init()) return;
    bootTries += 1;
    if (bootTries < 40) setTimeout(boot, 500);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
