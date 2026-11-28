/* system-config.js v20261109a — 系统参数配置中心（仅超级管理员）
 * 对接：GET /v1/admin/config · PUT /v1/admin/config · GET /v1/admin/config/logs
 * 特性：分组表单 / 敏感项脱敏留空不改 / 保存即热生效 / 修改日志分页查询 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function toast(msg, type) {
    try { if (typeof window.showToast === 'function') { window.showToast(msg, type || 'info'); return; } } catch (e) {}
    alert(msg);
  }
  function fmt(dt) {
    if (!dt) return '—';
    var d = new Date(dt);
    return isNaN(d.getTime()) ? String(dt) : d.toLocaleString('zh-CN', { hour12: false });
  }
  function dataOf(r) { return (r && r.data) || r || {}; }
  function api() { return window.QAXQJT_API; }

  var state = {
    schema: null,          // GET /v1/admin/config 的 data
    activeGroup: 'business',
    dirty: {},             // key -> { value, clear }
    logPage: 1,
    logPageSize: 10,
    logTotal: 0,
    saving: false
  };

  /* ---------------- 加载与渲染 ---------------- */

  async function loadSchema(keepGroup) {
    var box = $('cfgFormBox');
    try {
      var r = await api().get('/v1/admin/config', { showErrorToast: false });
      state.schema = dataOf(r);
      if (!keepGroup || !hasGroup(keepGroup)) {
        state.activeGroup = (state.schema.groups[0] || {}).key || 'business';
      } else {
        state.activeGroup = keepGroup;
      }
      state.dirty = {};
      renderTabs();
      renderForm();
      updateDirtyBar();
      var meta = $('cfgMeta');
      if (meta) meta.textContent = '共 ' + state.schema.total + ' 项 · 已后台覆盖 ' + state.schema.loaded + ' 项';
    } catch (e) {
      var msg = (e && e.message) || '加载失败';
      if (e && (e.status === 401 || e.status === 403)) msg = '当前账号无权访问配置中心（仅系统管理员）';
      if (box) box.innerHTML = '<div class="cfg-empty">⚠️ ' + esc(msg) + '</div>';
    }
  }

  function hasGroup(key) {
    return !!(state.schema && state.schema.groups.some(function (g) { return g.key === key; }));
  }

  function renderTabs() {
    var tabs = $('cfgTabs');
    if (!tabs || !state.schema) return;
    tabs.innerHTML = state.schema.groups.map(function (g) {
      var cnt = g.items.length;
      var on = g.key === state.activeGroup ? ' active' : '';
      return '<button type="button" class="cfg-tab' + on + '" data-group="' + esc(g.key) + '">' +
        esc(g.label) + '<span class="cfg-tab-cnt">' + cnt + '</span></button>';
    }).join('');
    tabs.querySelectorAll('.cfg-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.activeGroup = btn.getAttribute('data-group');
        renderTabs();
        renderForm();
      });
    });
    var desc = $('cfgGroupDesc');
    var g = state.schema.groups.find(function (x) { return x.key === state.activeGroup; });
    if (desc) desc.textContent = g ? (g.desc || '') : '';
  }

  function sourceBadge(src) {
    if (src === 'db') return '<span class="cfg-src cfg-src-db">后台已覆盖</span>';
    return '<span class="cfg-src">默认(.env)</span>';
  }

  function fieldHtml(item) {
    var id = 'cfg_' + item.key;
    var ctrl = '';
    if (item.secret) {
      var ph = item.configured ? ('已配置 ' + (item.masked || '')) : '未配置（留空不修改）';
      if (item.type === 'textarea') {
        ctrl = '<textarea id="' + id + '" class="cfg-input cfg-textarea" data-key="' + esc(item.key) + '" placeholder="' + esc(item.placeholder || ph) + '" autocomplete="off" spellcheck="false"></textarea>';
      } else {
        ctrl = '<input type="password" id="' + id + '" class="cfg-input" data-key="' + esc(item.key) + '" placeholder="' + esc(ph) + '" autocomplete="new-password">';
      }
      ctrl += '<label class="cfg-clear"><input type="checkbox" id="' + id + '_clear" data-clear-for="' + esc(item.key) + '"> 清空该项</label>';
    } else if (item.type === 'boolean') {
      var on = item.value === true || item.value === 'true';
      ctrl = '<label class="toggle-switch"><input type="checkbox" id="' + id + '" data-key="' + esc(item.key) + '"' + (on ? ' checked' : '') + '><span class="toggle-slider"></span></label>';
    } else if (item.type === 'number') {
      ctrl = '<input type="number" id="' + id + '" class="cfg-input cfg-input-num" data-key="' + esc(item.key) + '" value="' + esc(item.value) + '"' +
        (item.min != null ? ' min="' + item.min + '"' : '') + (item.max != null ? ' max="' + item.max + '"' : '') + ' step="1">';
    } else if (item.type === 'money') {
      ctrl = '<input type="number" id="' + id + '" class="cfg-input cfg-input-num" data-key="' + esc(item.key) + '" value="' + esc(item.value) + '" min="0" step="0.01" placeholder="0.00"><span class="cfg-unit">元</span>';
    } else if (item.type === 'textarea') {
      ctrl = '<textarea id="' + id + '" class="cfg-input cfg-textarea" data-key="' + esc(item.key) + '" placeholder="' + esc(item.placeholder || '') + '" spellcheck="false">' + esc(item.value) + '</textarea>';
    } else {
      var tp = item.type === 'url' ? 'url' : 'text';
      ctrl = '<input type="' + tp + '" id="' + id + '" class="cfg-input" data-key="' + esc(item.key) + '" value="' + esc(item.value) + '" placeholder="' + esc(item.placeholder || '') + '">';
    }
    var lock = item.secret ? '<span class="cfg-lock" title="加密入库 · 页面脱敏">🔒</span>' : '';
    return '<div class="cfg-field" data-field="' + esc(item.key) + '">' +
      '<div class="cfg-field-head"><span class="cfg-field-label">' + esc(item.label) + lock + '</span>' + sourceBadge(item.source) + '</div>' +
      '<div class="cfg-field-ctrl">' + ctrl + '</div>' +
      (item.desc ? '<div class="cfg-field-desc">' + esc(item.desc) + '</div>' : '') +
      '</div>';
  }

  function renderForm() {
    var box = $('cfgFormBox');
    if (!box || !state.schema) return;
    var g = state.schema.groups.find(function (x) { return x.key === state.activeGroup; });
    if (!g) { box.innerHTML = '<div class="cfg-empty">无配置项</div>'; return; }
    box.innerHTML = g.items.map(fieldHtml).join('');
    // 绑定变更监听
    box.querySelectorAll('[data-key]').forEach(function (el) {
      var key = el.getAttribute('data-key');
      var item = g.items.find(function (x) { return x.key === key; });
      var evt = el.type === 'checkbox' ? 'change' : 'input';
      el.addEventListener(evt, function () { markDirty(item, el); });
    });
    box.querySelectorAll('[data-clear-for]').forEach(function (el) {
      el.addEventListener('change', function () {
        var key = el.getAttribute('data-clear-for');
        var item = g.items.find(function (x) { return x.key === key; });
        if (el.checked) {
          state.dirty[key] = { clear: true };
          var wrap = box.querySelector('[data-field="' + key + '"]');
          if (wrap) wrap.classList.add('cfg-dirty');
        } else {
          delete state.dirty[key];
          var wrap2 = box.querySelector('[data-field="' + key + '"]');
          if (wrap2) wrap2.classList.remove('cfg-dirty');
        }
        updateDirtyBar();
      });
    });
  }

  function readFieldValue(item, el) {
    if (item.type === 'boolean') return el.checked;
    return el.value;
  }

  function markDirty(item, el) {
    var key = item.key;
    var wrap = document.querySelector('[data-field="' + key + '"]');
    var original = item.value;
    var val = readFieldValue(item, el);

    if (item.secret) {
      // 敏感项：非空才算修改（留空 = 不改）
      if (String(val).trim() === '') {
        delete state.dirty[key];
        if (wrap && !$('cfg_' + key + '_clear').checked) wrap.classList.remove('cfg-dirty');
      } else {
        state.dirty[key] = { value: String(val) };
        if (wrap) wrap.classList.add('cfg-dirty');
        // 输入新值时自动取消"清空"
        var clr = $('cfg_' + key + '_clear');
        if (clr && clr.checked) clr.checked = false;
      }
      updateDirtyBar();
      return;
    }

    var same;
    if (item.type === 'boolean') same = (val === (original === true || original === 'true'));
    else same = String(val) === String(original == null ? '' : original);
    if (same) {
      delete state.dirty[key];
      if (wrap) wrap.classList.remove('cfg-dirty');
    } else {
      state.dirty[key] = { value: val };
      if (wrap) wrap.classList.add('cfg-dirty');
    }
    updateDirtyBar();
  }

  function updateDirtyBar() {
    var n = Object.keys(state.dirty).length;
    var bar = $('cfgDirtyBar');
    var btn = $('cfgSaveBtn');
    if (bar) bar.textContent = n > 0 ? ('有 ' + n + ' 项未保存的修改') : '所有修改已保存';
    if (bar) bar.className = 'cfg-dirty-bar' + (n > 0 ? ' has-dirty' : '');
    if (btn) btn.disabled = n === 0 || state.saving;
  }

  /* ---------------- 保存 ---------------- */

  async function save() {
    if (state.saving) return;
    var keys = Object.keys(state.dirty);
    if (!keys.length) return;
    var items = keys.map(function (k) {
      var d = state.dirty[k];
      var it = { key: k };
      if (d.clear) it.clear = true;
      else it.value = d.value;
      return it;
    });
    state.saving = true;
    updateDirtyBar();
    try {
      var r = await api().put('/v1/admin/config', { items: items });
      var d = dataOf(r);
      toast('✅ 已保存 ' + (d.changed || 0) + ' 项配置，即时生效（无需重启）', 'success');
      await loadSchema(state.activeGroup);
      loadLogs(1);
    } catch (e) {
      toast('❌ 保存失败：' + ((e && e.message) || '未知错误'), 'error');
    } finally {
      state.saving = false;
      updateDirtyBar();
    }
  }

  /* ---------------- 修改日志 ---------------- */

  async function loadLogs(page) {
    var tb = $('cfgLogTbody');
    if (!tb) return;
    state.logPage = page || state.logPage || 1;
    tb.innerHTML = '<tr><td colspan="4" style="padding:22px;text-align:center;color:#999;">正在加载…</td></tr>';
    try {
      var r = await api().get('/v1/admin/config/logs?page=' + state.logPage + '&pageSize=' + state.logPageSize, { showErrorToast: false });
      var rows = dataOf(r) || [];
      var meta = (r && r.meta) || {};
      state.logTotal = meta.total || rows.length || 0;
      if (!Array.isArray(rows) || !rows.length) {
        tb.innerHTML = '<tr><td colspan="4" style="padding:22px;text-align:center;color:#999;">暂无配置修改记录</td></tr>';
      } else {
        tb.innerHTML = rows.map(function (row) {
          var detail = (row.changes || []).map(function (c) {
            if (c.secret) return esc(c.label) + '：' + esc(c.before || '未配置') + ' → ' + esc(c.after || '已清空');
            return esc(c.label) + '：' + esc(c.before === '' ? '（空）' : c.before) + ' → ' + esc(c.after === '' ? '（空）' : c.after);
          }).join('<br>');
          return '<tr>' +
            '<td style="padding:10px 12px;border-bottom:1px solid #eee;">' + esc(fmt(row.actionTs)) + '</td>' +
            '<td style="padding:10px 12px;border-bottom:1px solid #eee;">' + esc(row.username || '—') + '</td>' +
            '<td style="padding:10px 12px;border-bottom:1px solid #eee;font-size:.84rem;line-height:1.6;">' + (detail || '—') + '</td>' +
            '<td style="padding:10px 12px;border-bottom:1px solid #eee;">' + esc(row.ipAddress || '—') + '</td>' +
            '</tr>';
        }).join('');
      }
      renderLogPager();
    } catch (e) {
      tb.innerHTML = '<tr><td colspan="4" style="padding:22px;text-align:center;color:#b91c1c;">加载失败：' + esc((e && e.message) || '') + '</td></tr>';
    }
  }

  function renderLogPager() {
    var box = $('cfgLogPager');
    if (!box) return;
    var totalPages = Math.max(1, Math.ceil(state.logTotal / state.logPageSize));
    box.innerHTML =
      '<button type="button" class="btn-action btn-action-outline btn-action-sm" id="cfgLogPrev"' + (state.logPage <= 1 ? ' disabled' : '') + '>‹ 上一页</button>' +
      '<span style="font-size:.84rem;color:var(--text-light);">第 ' + state.logPage + ' / ' + totalPages + ' 页 · 共 ' + state.logTotal + ' 条</span>' +
      '<button type="button" class="btn-action btn-action-outline btn-action-sm" id="cfgLogNext"' + (state.logPage >= totalPages ? ' disabled' : '') + '>下一页 ›</button>';
    var prev = $('cfgLogPrev');
    var next = $('cfgLogNext');
    if (prev) prev.addEventListener('click', function () { if (state.logPage > 1) loadLogs(state.logPage - 1); });
    if (next) next.addEventListener('click', function () { if (state.logPage < totalPages) loadLogs(state.logPage + 1); });
  }

  /* ---------------- 初始化 ---------------- */

  function init() {
    if (!$('cfgFormBox')) return;
    loadSchema();
    loadLogs(1);
    var saveBtn = $('cfgSaveBtn');
    if (saveBtn) saveBtn.addEventListener('click', save);
    var reloadBtn = $('cfgReloadBtn');
    if (reloadBtn) reloadBtn.addEventListener('click', function () { loadSchema(state.activeGroup); loadLogs(1); toast('已刷新', 'info'); });
    var logRefresh = $('cfgLogRefresh');
    if (logRefresh) logRefresh.addEventListener('click', function () { loadLogs(1); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
