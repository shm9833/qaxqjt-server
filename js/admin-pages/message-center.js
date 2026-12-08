/**
 * js/admin-pages/message-center.js —— 后台消息提醒（角标 + 消息面板 + 消息详情/状态单）
 * 对接：GET /v1/admin/messages/unread · GET /v1/admin/messages
 *       POST /v1/admin/messages/:id/read · POST /v1/admin/messages/read-all
 *       GET /v1/appointments · GET /v1/ticket/orders（状态单取数，失败自动降级到消息 payload）
 * 口径：后端运营信箱 userType='admin' / userId='ops'
 * 修复要点：
 *   1. 演出预约 / 订座 两类消息严格分流，互不串页；
 *   2. 点击条目先打开完整消息详情，再加载对应类型专属状态单；
 *   3. 自动回复状态走枚举归一，未知值显式标「状态未知」，不再冒充「自动答复」；
 *   4. 类型/条目/接口返回值全链路校验，异常有友好降级与重试，不抛未捕获错误。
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
  var DETAIL_ID = 'qaxqjtMsgDetail';
  var state = { count: 0, open: false, loading: false, timer: null, rows: [], current: null };
  var Guard = window.MsgGuard || null;

  function $(sel, root) { return (root || document).querySelector(sel); }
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
  function kindLabel(kind) {
    return ({
      appointment: '演出预约', seat: '订座', approval: '审批提醒', page: '后台消息', unknown: '未知类型', invalid: '异常消息'
    })[kind] || '消息';
  }

  /* ---------- 类型识别与跳转（兼容旧测试钩子） ---------- */
  function fallbackClassify(m) {
    var p = (window.MsgGuard && window.MsgGuard.parsePayload(m)) || {};
    var hay = [m && m.type, m && m.category, m && m.bizType, m && m.pagePath, p.type, p.bizType].join(' ').toLowerCase();
    if (/订座|seat|ticket/.test(hay)) return { kind: 'seat', valid: true, payload: p };
    if (/appointment|演出预约|预约受理/.test(hay)) return { kind: 'appointment', valid: true, payload: p };
    return { kind: 'unknown', valid: false, reason: '消息类型未定义', payload: p };
  }
  function classify(m) {
    if (Guard && typeof Guard.classify === 'function') return Guard.classify(m);
    return fallbackClassify(m);
  }
  function targetOf(m) {
    if (!m) return null;
    var c = classify(m);
    var p = c.payload || {};
    if (c.kind === 'appointment' || c.kind === 'seat') {
      var kw = (Guard && Guard.relationOf) ? Guard.relationOf(m) : {};
      return {
        kind: c.kind,
        bizId: String(m.bizId || p.bizId || ''),
        keyword: String(kw.appointmentNo || kw.orderNo || m.bizId || p.bizId || ''),
        valid: !!c.valid
      };
    }
    if (c.kind === 'approval') {
      return {
        kind: 'approval',
        instanceId: p.instanceId || '', taskId: p.taskId || '',
        bizType: p.bizType || m.bizType || '', bizId: p.bizId || m.bizId || ''
      };
    }
    if (c.kind === 'page') return { kind: 'page', path: String(m.pagePath) };
    return { kind: 'unknown', reason: c.reason || '消息类型未定义' };
  }
  window.__QAXQJT_MSG_TARGET_OF__ = targetOf;
  window.__QAXQJT_MSG_CLASSIFY__ = classify;
  window.__QAXQJT_MSG_GUARD__ = function () { return Guard; };

  function goTarget(target) {
    if (!target) return;
    if (target.kind === 'appointment') {
      var aq = ['tab=appointments', 'bizType=appointment', 'highlight=1'];
      if (target.bizId) aq.push('id=' + encodeURIComponent(target.bizId));
      if (target.keyword) aq.push('keyword=' + encodeURIComponent(target.keyword));
      window.location.href = 'orders.html?' + aq.join('&');
      return;
    }
    if (target.kind === 'seat') {
      var sq = ['tab=orders', 'highlight=1'];
      if (target.keyword) sq.push('orderNo=' + encodeURIComponent(target.keyword));
      if (target.bizId) sq.push('id=' + encodeURIComponent(target.bizId));
      window.location.href = 'tickets.html?' + sq.join('&');
      return;
    }
    if (target.kind === 'page') {
      window.location.href = target.path;
      return;
    }
    if (target.kind === 'approval') {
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
  }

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
      + '.qaxqjt-msg-foot{padding:8px 14px;border-top:1px solid #f1f5f9;font-size:11px;color:#94a3b8;background:#fafafa;display:flex;align-items:center;gap:8px;}'
      // 详情弹层
      + '.qaxqjt-msg-detail{position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:2147482100;display:flex;'
      + 'align-items:center;justify-content:center;padding:24px;font-family:"Microsoft YaHei","PingFang SC",sans-serif;}'
      + '.qaxqjt-msg-detail[hidden]{display:none;}'
      + '.qaxqjt-msg-detail-card{width:min(760px,100%);max-height:88vh;overflow:auto;background:#fff;border-radius:14px;'
      + 'box-shadow:0 24px 70px rgba(15,23,42,.3);color:#1f2937;}'
      + '.qaxqjt-msg-detail-head{position:sticky;top:0;background:linear-gradient(135deg,#8b0000,#a81414);color:#fff;'
      + 'padding:16px 20px;display:flex;align-items:center;gap:12px;z-index:2;}'
      + '.qaxqjt-msg-detail-head .t{flex:1;font-size:16px;font-weight:600;}'
      + '.qaxqjt-msg-detail-head .k{background:rgba(255,255,255,.16);border:1px solid rgba(212,175,55,.7);'
      + 'color:#ffe27a;border-radius:999px;padding:2px 10px;font-size:12px;}'
      + '.qaxqjt-msg-detail-body{padding:18px 20px;}'
      + '.qaxqjt-msg-sec{margin-bottom:18px;}'
      + '.qaxqjt-msg-sec h3{font-size:13px;color:#8b0000;margin:0 0 8px;padding-bottom:6px;border-bottom:1px solid #f1e7d8;}'
      + '.qaxqjt-msg-full{white-space:pre-wrap;word-break:break-word;font-size:13.5px;line-height:1.8;background:#fdfaf4;'
      + 'border:1px solid #f1e7d8;border-radius:8px;padding:12px 14px;}'
      + '.qaxqjt-msg-kv{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 16px;font-size:12.5px;}'
      + '.qaxqjt-msg-kv b{color:#7a6a52;font-weight:500;display:block;font-size:11.5px;}'
      + '.qaxqjt-msg-kv span{word-break:break-word;}'
      + '.qaxqjt-msg-reply{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:4px 12px;'
      + 'font-size:12px;font-weight:600;background:#eef2ff;color:#4338ca;}'
      + '.qaxqjt-msg-reply.replied{background:#eaf6ee;color:#1f7a44;}'
      + '.qaxqjt-msg-reply.pending{background:#fff7e6;color:#9a6a00;}'
      + '.qaxqjt-msg-reply.none{background:#f0f0f0;color:#777;}'
      + '.qaxqjt-msg-reply.unknown{background:#fbe9e6;color:#a33a2c;}'
      + '.qaxqjt-msg-sheet{border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;}'
      + '.qaxqjt-msg-sheet .sh-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;'
      + 'background:#fdfaf4;font-size:13px;font-weight:600;color:#7a6a52;}'
      + '.qaxqjt-msg-sheet .sh-body{padding:12px 14px;font-size:12.5px;line-height:1.8;}'
      + '.qaxqjt-msg-sheet .sh-status{font-size:16px;font-weight:700;color:#8b0000;}'
      + '.qaxqjt-msg-sheet .sh-warn{color:#a33a2c;background:#fbe9e6;border-radius:6px;padding:8px 10px;margin:6px 0;}'
      + '.qaxqjt-msg-sheet .sh-note{color:#9a6a00;background:#fff7e6;border-radius:6px;padding:8px 10px;margin:6px 0;}'
      + '.qaxqjt-msg-detail-foot{position:sticky;bottom:0;background:#fff;border-top:1px solid #f1f5f9;padding:12px 20px;'
      + 'display:flex;gap:8px;justify-content:flex-end;}'
      + '.qaxqjt-msg-detail-foot button{border:1px solid #e5e7eb;background:#fff;border-radius:7px;padding:7px 13px;'
      + 'font-size:12.5px;cursor:pointer;font-family:inherit;color:#4a4235;}'
      + '.qaxqjt-msg-detail-foot button.pri{background:#8b0000;color:#fff;border-color:#8b0000;}'
      + '.qaxqjt-msg-raw{margin-top:6px;font-size:11.5px;color:#94a3b8;}'
      + '.qaxqjt-msg-raw pre{max-height:180px;overflow:auto;background:#f8fafc;padding:8px;border-radius:6px;white-space:pre-wrap;word-break:break-all;}';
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
      + '<div class="qaxqjt-msg-foot" data-msg-foot><span>运营消息 · 最近 ' + PAGE_SIZE + ' 条</span>'
      + '  <button type="button" class="qaxqjt-msg-act" data-msg-reload>重试加载</button></div>';
    document.body.appendChild(panel);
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
      if (t.closest('[data-msg-reload]')) { loadList(); return; }
      var item = t.closest('[data-msg-id]');
      if (item) {
        var id = item.getAttribute('data-msg-id');
        var msg = null;
        for (var i = 0; i < state.rows.length; i += 1) {
          if (String(state.rows[i].id) === String(id)) { msg = state.rows[i]; break; }
        }
        markOne(id, item);
        if (!msg) { toast('消息数据已失效，请重试加载', 'warning'); return; }
        openDetail(msg);
      }
    });
    markBound(panel);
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

  /* ---------- 列表渲染（异常条目也保留，可点开看详情） ---------- */
  function extractRows(res) {
    if (Array.isArray(res)) return res;
    if (!res || typeof res !== 'object') return [];
    if (Array.isArray(res.items)) return res.items;
    if (Array.isArray(res.rows)) return res.rows;
    if (Array.isArray(res.data)) return res.data;
    return [];
  }
  function renderList(rows) {
    state.rows = [];
    var box = $('[data-msg-list]');
    if (!box) return;
    if (!rows.length) {
      box.innerHTML = '<div class="qaxqjt-msg-empty">暂无消息</div>';
      return;
    }
    box.innerHTML = rows.map(function (m) {
      var v = (Guard && Guard.validateMessage) ? Guard.validateMessage(m) : { valid: true, issues: [], normalized: m };
      var n = v.normalized || m;
      n._issues = v.issues || [];
      state.rows.push(n);
      var read = !!n.read;
      var warn = v.issues.length ? ' ⚠' : '';
      return '<button type="button" class="qaxqjt-msg-item' + (read ? ' is-read' : '') + '" data-msg-id="' + esc(n.id) + '">'
        + '<span class="qaxqjt-msg-item-top">'
        + '<span class="qaxqjt-msg-dot"></span>'
        + '<span class="qaxqjt-msg-item-title">[' + esc(kindLabel(n.kind)) + '] ' + esc(n.title) + warn + '</span>'
        + '<span class="qaxqjt-time">' + esc(fmtTime(n.createdAt)) + '</span>'
        + '</span>'
        + (n.body ? '<span class="qaxqjt-msg-item-body">' + esc(String(n.body)) + '</span>' : '')
        + '</button>';
    }).join('');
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
      .catch(function (err) { if (err && err.status === 401) stopPolling(); });
  }
  function loadList() {
    if (!api()) return Promise.resolve();
    var box = $('[data-msg-list]');
    if (box && !state.rows.length) box.innerHTML = '<div class="qaxqjt-msg-loading">加载中…</div>';
    state.loading = true;
    return api().get('/v1/admin/messages', { query: { page: 1, pageSize: PAGE_SIZE }, showErrorToast: false })
      .then(function (res) {
        var rows = extractRows(res);
        renderList(rows);
        if (!rows.length && box) box.innerHTML = '<div class="qaxqjt-msg-empty">暂无消息</div>';
      })
      .catch(function (err) {
        if (err && err.status === 401) { stopPolling(); return; }
        if (box) box.innerHTML = '<div class="qaxqjt-msg-empty">消息加载失败：' + esc((err && err.message) || '未知错误')
          + '<br><button type="button" class="qaxqjt-msg-act" data-msg-reload>重试</button></div>';
      })
      .then(function () { state.loading = false; });
  }
  function markOne(id, node) {
    if (!api() || !id) return;
    api().post('/v1/admin/messages/' + encodeURIComponent(id) + '/read', {}, { showErrorToast: false })
      .then(function (r) { setCount(r && r.unread); if (node) node.classList.add('is-read'); })
      .catch(function () { /* 标记失败不影响查看详情 */ });
  }
  function markAll() {
    if (!api()) return;
    api().post('/v1/admin/messages/read-all', {}, { showErrorToast: false })
      .then(function () { setCount(0); loadList(); toast('✅ 已全部标记为已读', 'success'); })
      .catch(function () { toast('标记已读失败，请重试', 'warning'); });
  }

  /* ---------- 完整消息详情 + 专属状态单 ---------- */
  function replyStatusOf(n) {
    var p = n.payload || {};
    var raw = p.autoReplyStatus !== undefined ? p.autoReplyStatus
      : p.replyStatus !== undefined ? p.replyStatus
      : p.autoReply !== undefined ? p.autoReply
      : p.matched !== undefined ? p.matched
      : null;
    if (Guard && Guard.normalizeReplyStatus) return Guard.normalizeReplyStatus(raw);
    return { code: raw ? 'auto' : 'unknown', label: raw ? '自动回复' : '状态未知', raw: raw };
  }
  function relationRows(n) {
    var r = (Guard && Guard.relationOf) ? Guard.relationOf(n) : {};
    var rows = [
      ['消息类型', kindLabel(n.kind)],
      ['业务类型', n.bizType || '—'],
      ['业务 ID', n.bizId || '—'],
      ['预约单号', r.appointmentNo || '—'],
      ['订座订单号', r.orderNo || '—'],
      ['联系人', r.customerName || '—'],
      ['联系电话', r.phone || '—'],
      ['关联页面', n.pagePath || '—']
    ];
    return rows.map(function (x) {
      return '<div><b>' + esc(x[0]) + '</b><span>' + esc(x[1]) + '</span></div>';
    }).join('');
  }
  function attachmentRows(n) {
    var files = (Guard && Guard.attachmentsOf) ? Guard.attachmentsOf(n) : [];
    if (!files.length) return '<div class="qaxqjt-msg-kv"><div><b>附件</b><span>无附件</span></div></div>';
    return '<div class="qaxqjt-msg-kv">' + files.map(function (f) {
      return '<div><b>附件</b><span>' + (f.url ? '<a href="' + esc(f.url) + '" target="_blank" rel="noopener">' + esc(f.name) + '</a>' : esc(f.name)) + '</span></div>';
    }).join('') + '</div>';
  }
  function fallbackStatus(n) {
    var r = (Guard && Guard.relationOf) ? Guard.relationOf(n) : {};
    var p = n.payload || {};
    return {
      id: n.kind === 'seat' ? r.orderNo : r.appointmentNo,
      status: r.status || p.status || '',
      customerName: r.customerName, phone: r.phone,
      eventTitle: r.eventTitle,
      appointmentNo: r.appointmentNo, orderNo: r.orderNo,
      raw: p
    };
  }
  var APPT_LABEL = { pending: '待受理', confirmed: '已确认', rejected: '已驳回', cancelled: '已取消', converted: '已转订单' };
  var SEAT_LABEL = { pending_payment: '待支付', paid: '已支付·待出票', issued: '已出票', checked_in: '已核销', cancelled: '已取消', expired: '已过期', refunded: '已退款' };

  function renderAppointmentSheet(result, note) {
    var d = result.data || {};
    var s = String(d.status || '').toLowerCase();
    var label = APPT_LABEL[s] || (d.status ? esc(d.status) : '状态未知');
    return '<div class="qaxqjt-msg-sheet"><div class="sh-head"><span>演出预约 · 受理状态单</span><span>' + esc(d.appointmentNo || d.id || '—') + '</span></div>'
      + '<div class="sh-body">'
      + (note ? '<div class="sh-note">' + esc(note) + '</div>' : '')
      + (result.issues && result.issues.length ? '<div class="sh-warn">' + result.issues.map(esc).join('<br>') + '</div>' : '')
      + '<div class="sh-status">受理状态：' + label + '</div>'
      + '<div class="qaxqjt-msg-kv">'
      + '<div><b>预约单号</b><span>' + esc(d.appointmentNo || d.id || '—') + '</span></div>'
      + '<div><b>联系人</b><span>' + esc(d.customerName || '—') + '</span></div>'
      + '<div><b>联系电话</b><span>' + esc(d.phone || '—') + '</span></div>'
      + '<div><b>剧目 / 事由</b><span>' + esc(d.eventTitle || '—') + '</span></div>'
      + '<div><b>创建时间</b><span>' + esc(d.createdAt || '—') + '</span></div>'
      + '</div></div></div>';
  }
  function renderSeatSheet(result, note) {
    var d = result.data || {};
    var s = String(d.status || '').toLowerCase();
    var label = SEAT_LABEL[s] || (d.status ? esc(d.status) : '状态未知');
    return '<div class="qaxqjt-msg-sheet"><div class="sh-head"><span>订座 · 受理状态单</span><span>' + esc(d.orderNo || d.id || '—') + '</span></div>'
      + '<div class="sh-body">'
      + (note ? '<div class="sh-note">' + esc(note) + '</div>' : '')
      + (result.issues && result.issues.length ? '<div class="sh-warn">' + result.issues.map(esc).join('<br>') + '</div>' : '')
      + '<div class="sh-status">受理状态：' + label + '</div>'
      + '<div class="qaxqjt-msg-kv">'
      + '<div><b>订座订单号</b><span>' + esc(d.orderNo || d.id || '—') + '</span></div>'
      + '<div><b>联系人</b><span>' + esc(d.customerName || '—') + '</span></div>'
      + '<div><b>联系电话</b><span>' + esc(d.phone || '—') + '</span></div>'
      + '<div><b>演出 / 场次</b><span>' + esc(d.eventTitle || '—') + '</span></div>'
      + '<div><b>创建时间</b><span>' + esc(d.createdAt || '—') + '</span></div>'
      + '</div></div></div>';
  }
  function writeSheet(html) {
    var box = $('#qaxqjt-msg-sheet');
    if (box) box.innerHTML = html;
  }
  function loadStatusSheet(n) {
    writeSheet('<div class="qaxqjt-msg-sheet"><div class="sh-body">状态单加载中…</div></div>');
    var rel = (Guard && Guard.relationOf) ? Guard.relationOf(n) : {};
    var fallback = fallbackStatus(n);
    var request;
    if (n.kind === 'appointment') {
      var kw = rel.appointmentNo || n.bizId || '';
      request = api() && kw
        ? api().get('/v1/appointments', { query: { keyword: kw, page: 1, pageSize: 5 }, showErrorToast: false })
        : Promise.reject(new Error('消息未携带预约单号'));
    } else if (n.kind === 'seat') {
      var ono = rel.orderNo || n.bizId || '';
      request = api() && ono
        ? api().get('/v1/ticket/orders', { query: { page: 1, pageSize: 200 }, showErrorToast: false })
          .then(function (res) {
            var rows = (Guard && Guard.unwrap) ? Guard.unwrap(res) : extractRows(res);
            var hit = rows.find(function (r) {
              return String(r.orderNo || r.id || '') === String(ono);
            });
            if (!hit) throw new Error('未找到对应订座订单');
            return hit;
          })
        : Promise.reject(new Error('消息未携带订座订单号'));
    } else {
      writeSheet('<div class="qaxqjt-msg-sheet"><div class="sh-body">该消息类型没有专属状态单，已展示完整消息内容。</div></div>');
      return Promise.resolve();
    }

    return request.then(function (res) {
      var v = (Guard && Guard.validateStatus) ? Guard.validateStatus(n.kind, res) : { valid: false, issues: ['校验模块未加载'], data: fallback };
      if (!v.valid || !v.data) v = { valid: false, issues: v.issues || [], data: fallback };
      writeSheet(n.kind === 'appointment' ? renderAppointmentSheet(v) : renderSeatSheet(v));
      return v;
    }).catch(function (e) {
      var v = (Guard && Guard.validateStatus) ? Guard.validateStatus(n.kind, { data: [fallback] }) : { valid: false, issues: [], data: fallback };
      if (!v.data) v.data = fallback;
      v.issues.push('状态单接口不可用：' + ((e && e.message) || '未知错误'));
      var note = '已降级为消息内嵌信息；可点击「重试状态单」再次加载。';
      writeSheet(n.kind === 'appointment' ? renderAppointmentSheet(v, note) : renderSeatSheet(v, note));
      return v;
    });
  }

  function detailEl() {
    var el = document.getElementById(DETAIL_ID);
    if (el) return el;
    el = document.createElement('div');
    el.id = DETAIL_ID;
    el.className = 'qaxqjt-msg-detail';
    el.hidden = true;
    el.innerHTML = ''
      + '<div class="qaxqjt-msg-detail-card" role="dialog" aria-modal="true">'
      + '  <div class="qaxqjt-msg-detail-head"><span class="k" id="qd-kind">消息</span><span class="t" id="qd-title">消息详情</span>'
      + '    <button type="button" class="qaxqjt-msg-act" data-detail-close style="color:#fff">×</button></div>'
      + '  <div class="qaxqjt-msg-detail-body">'
      + '    <div class="qaxqjt-msg-sec"><h3>消息正文</h3><div class="qaxqjt-msg-full" id="qd-body"></div></div>'
      + '    <div class="qaxqjt-msg-sec"><h3>自动回复状态</h3><div id="qd-reply"></div></div>'
      + '    <div class="qaxqjt-msg-sec"><h3>关联信息</h3><div class="qaxqjt-msg-kv" id="qd-related"></div></div>'
      + '    <div class="qaxqjt-msg-sec"><h3>附件</h3><div id="qd-attach"></div></div>'
      + '    <div class="qaxqjt-msg-sec"><h3>受理状态单</h3><div id="qaxqjt-msg-sheet"></div></div>'
      + '    <details class="qaxqjt-msg-raw"><summary>原始消息数据（排查用）</summary><pre id="qd-raw"></pre></details>'
      + '  </div>'
      + '  <div class="qaxqjt-msg-detail-foot">'
      + '    <button type="button" data-detail-retry>重试状态单</button>'
      + '    <button type="button" data-detail-open class="pri">打开专属管理页</button>'
      + '    <button type="button" data-detail-close>关闭</button>'
      + '  </div>'
      + '</div>';
    document.body.appendChild(el);
    var btns = el.querySelectorAll('button');
    for (var i = 0; i < btns.length; i += 1) { btns[i].__bindDone = 1; btns[i].__superPatchBound = 1; }
    el.addEventListener('click', function (e) {
      if (e.target === el || e.target.closest('[data-detail-close]')) { el.hidden = true; state.current = null; return; }
      if (e.target.closest('[data-detail-retry]')) { if (state.current) loadStatusSheet(state.current); return; }
      if (e.target.closest('[data-detail-open]')) {
        if (state.current) { var t = targetOf(state.current); if (t && t.kind !== 'unknown') { el.hidden = true; goTarget(t); } }
        return;
      }
    });
    return el;
  }
  function openDetail(m) {
    injectStyle();
    var el = detailEl();
    var v = (Guard && Guard.validateMessage) ? Guard.validateMessage(m) : { valid: true, issues: [], normalized: m };
    var n = v.normalized || m;
    state.current = n;
    $('#qd-kind').textContent = kindLabel(n.kind);
    $('#qd-title').textContent = n.title || '消息详情';
    $('#qd-body').textContent = n.body || '（消息正文为空）';
    if (v.issues && v.issues.length) {
      $('#qd-body').textContent = '⚠ 数据完整性提示：' + v.issues.join('；') + '\n\n' + (n.body || '（消息正文为空）');
    }
    var reply = replyStatusOf(n);
    $('#qd-reply').innerHTML = '<span class="qaxqjt-msg-reply ' + esc(reply.code) + '">' + esc(reply.label) + '</span>'
      + (reply.valid === false ? ' <span style="font-size:11.5px;color:#94a3b8">（原值：' + esc(reply.raw) + '）</span>' : '');
    $('#qd-related').innerHTML = relationRows(n);
    $('#qd-attach').innerHTML = attachmentRows(n);
    try { $('#qd-raw').textContent = JSON.stringify(n.raw || n.payload || m, null, 2); } catch (_) { $('#qd-raw').textContent = String(m); }
    var openBtn = $('[data-detail-open]', el);
    var target = targetOf(n);
    if (openBtn) openBtn.style.display = (target && target.kind !== 'unknown') ? '' : 'none';
    el.hidden = false;
    loadStatusSheet(n);
  }
  window.__QAXQJT_MSG_DETAIL__ = openDetail;
  window.__QAXQJT_MSG_SHEET__ = loadStatusSheet;

  function stopPolling() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
  }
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
    Array.prototype.forEach.call(document.querySelectorAll('.admin-header-btn .notify-dot'), function (dot) { dot.style.display = 'none'; });
    window.addEventListener('resize', function () { if (state.open) positionPanel(anchor); });
    window.addEventListener('scroll', function () { if (state.open) positionPanel(anchor); }, true);
    document.addEventListener('click', function () { if (state.open) close(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var d = document.getElementById(DETAIL_ID);
        if (d && !d.hidden) { d.hidden = true; state.current = null; }
        else if (state.open) close();
      }
    });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) loadUnread(); });
    loadUnread();
    state.timer = setInterval(function () { if (!document.hidden) loadUnread(); }, POLL_MS);
    window.__QAXQJT_MSG_CENTER_READY__ = true;
    return true;
  }
  var bootTries = 0;
  function boot() {
    if (init()) return;
    bootTries += 1;
    if (bootTries < 40) setTimeout(boot, 500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
