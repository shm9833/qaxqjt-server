/* ==========================================================================
 * js/admin-global-search.js —— 后台全局搜索（跨模块）
 * ----------------------------------------------------------------------------
 * 依赖：js/api-request.js（QAXQJT_API）
 * 用法：引入本文件即可，自动接管所有 .admin-search 搜索框：
 *   - 关键词 / 正则 / 模糊 三种模式
 *   - 分组展示多模块命中结果（剧目/订单/客户/库存/财务/票务…）
 *   - 结果高亮、命中计数、耗时统计、键盘上下选择 + 回车跳转
 *   - Ctrl/Cmd + K 快速聚焦，Esc 关闭
 * ========================================================================== */
(function (global) {
  'use strict';
  if (global.__QAXQJT_GLOBAL_SEARCH__) return;
  global.__QAXQJT_GLOBAL_SEARCH__ = true;

  var DEBOUNCE_MS = 260;
  var MIN_LEN = 1;

  var state = {
    mode: 'keyword',
    timer: null,
    seq: 0,
    last: null,
    activeIndex: -1,
    items: [],
    panel: null,
    input: null,
    wrap: null
  };

  /* ------------------------------ 样式 ------------------------------ */
  function injectCss() {
    if (document.getElementById('qaxqjt-gs-style')) return;
    var css = [
      '.gs-wrap{position:relative;display:flex;align-items:center;gap:6px;}',
      '.admin-search{position:relative;}',
      '.gs-mode{height:30px;border:1px solid #e5e7eb;border-radius:6px;background:#fff;color:#4b5563;font-size:12px;padding:0 4px;outline:none;cursor:pointer;}',
      '.gs-mode:focus{border-color:#c0392b;box-shadow:0 0 0 2px rgba(192,57,43,.12);}',
      '.gs-panel{position:absolute;top:calc(100% + 8px);right:0;width:640px;max-width:calc(100vw - 32px);max-height:72vh;overflow:auto;background:#fff;border:1px solid #e5e7eb;border-radius:10px;box-shadow:0 18px 48px rgba(17,24,39,.18);z-index:9999;display:none;}',
      '.gs-panel.gs-open{display:block;}',
      '.gs-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;border-bottom:1px solid #f1f3f5;font-size:12px;color:#6b7280;position:sticky;top:0;background:#fff;z-index:1;}',
      '.gs-head b{color:#111827;font-size:13px;}',
      '.gs-body{padding:6px 0;}',
      '.gs-group{padding:4px 0 6px;}',
      '.gs-group-title{display:flex;align-items:center;gap:6px;padding:6px 14px;font-size:12px;font-weight:600;color:#374151;}',
      '.gs-badge{display:inline-block;min-width:18px;height:18px;line-height:18px;padding:0 5px;border-radius:9px;background:#fdecea;color:#c0392b;font-size:11px;text-align:center;font-weight:600;}',
      '.gs-item{display:block;padding:8px 14px;border-left:3px solid transparent;cursor:pointer;text-decoration:none;color:inherit;}',
      '.gs-item:hover,.gs-item.gs-active{background:#fdf6f5;border-left-color:#c0392b;}',
      '.gs-item-title{font-size:13px;color:#111827;font-weight:600;line-height:1.5;word-break:break-all;}',
      '.gs-item-sub{font-size:12px;color:#6b7280;margin-top:2px;line-height:1.5;word-break:break-all;}',
      '.gs-item-match{font-size:12px;color:#4b5563;margin-top:4px;line-height:1.6;word-break:break-all;}',
      '.gs-item-match .gs-field{color:#9ca3af;margin-right:4px;}',
      '.gs-item mark{background:#fde68a;color:#92400e;padding:0 1px;border-radius:2px;}',
      '.gs-empty,.gs-loading{padding:26px 14px;text-align:center;color:#9ca3af;font-size:13px;}',
      '.gs-foot{padding:9px 14px;border-top:1px solid #f1f3f5;font-size:12px;color:#9ca3af;display:flex;justify-content:space-between;gap:8px;position:sticky;bottom:0;background:#fff;}',
      '.gs-hint{font-size:11px;color:#b0b4ba;}',
      '@media(max-width:768px){.gs-mode{display:none;}.gs-panel{right:-8px;width:calc(100vw - 20px);}}'
    ].join('');
    var style = document.createElement('style');
    style.id = 'qaxqjt-gs-style';
    style.textContent = css;
    document.head.appendChild(style);
  }

  /* ------------------------------ 工具 ------------------------------ */
  function esc(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // 返回第一个高亮区间 [start, end)，仅用于标题/片段的二次高亮
  function firstHit(text, q, mode) {
    var src = String(text === null || text === undefined ? '' : text);
    if (!src || !q) return null;
    if (mode === 'regex') {
      try {
        var re = new RegExp(q, 'i');
        var m = re.exec(src);
        return m && m[0].length ? [m.index, m.index + m[0].length] : null;
      } catch (_e) {
        return null;
      }
    }
    if (mode === 'fuzzy') {
      var tokens = String(q).toLowerCase().split(/\s+/).filter(Boolean);
      var lower = src.toLowerCase();
      for (var i = 0; i < tokens.length; i++) {
        var idx = lower.indexOf(tokens[i]);
        if (idx >= 0) return [idx, idx + tokens[i].length];
      }
      return null;
    }
    var pos = src.toLowerCase().indexOf(String(q).toLowerCase());
    return pos < 0 ? null : [pos, pos + String(q).length];
  }

  function markText(text, q, mode, knownRange) {
    var src = String(text === null || text === undefined ? '' : text);
    var range = knownRange || firstHit(src, q, mode);
    if (!range) return esc(src);
    var s = Math.max(0, Math.min(range[0], src.length));
    var e = Math.max(s, Math.min(range[1], src.length));
    if (e <= s) return esc(src);
    return esc(src.slice(0, s)) + '<mark>' + esc(src.slice(s, e)) + '</mark>' + esc(src.slice(e));
  }

  function snippetHtml(match, q, mode) {
    var raw = String(match.snippet || '');
    var html;
    if (typeof match.matchStart === 'number' && match.matchLength > 0) {
      var s = match.matchStart;
      var e = s + match.matchLength;
      html = esc(raw.slice(0, s)) + '<mark>' + esc(raw.slice(s, e)) + '</mark>' + esc(raw.slice(e));
    } else {
      html = markText(raw, q, mode);
    }
    return '<span class="gs-field">' + esc(match.label || match.field || '') + '：</span>' + html;
  }

  /* ------------------------------ 请求 ------------------------------ */
  function apiRequest(q, mode) {
    if (!global.QAXQJT_API || typeof global.QAXQJT_API.request !== 'function') {
      return Promise.reject(new Error('请求组件未加载（api-request.js）'));
    }
    return global.QAXQJT_API.request('GET', '/v1/admin/search', {
      query: { q: q, mode: mode, limit: 6 },
      timeoutMs: 12000,
      showErrorToast: false
    }).then(function (res) {
      return res && res.data !== undefined ? res.data : res;
    });
  }

  /* ------------------------------ 渲染 ------------------------------ */
  function renderLoading() {
    renderBody('<div class="gs-loading">搜索中…</div>');
    renderFoot('', '');
    state.items = [];
    state.activeIndex = -1;
  }

  function renderMessage(msg) {
    renderBody('<div class="gs-empty">' + esc(msg) + '</div>');
    renderFoot('', '');
    state.items = [];
    state.activeIndex = -1;
  }

  function renderBody(html) {
    var body = state.panel.querySelector('.gs-body');
    if (body) body.innerHTML = html;
  }

  function renderFoot(left, right) {
    var foot = state.panel.querySelector('.gs-foot');
    if (!foot) return;
    foot.innerHTML = '<span>' + esc(left) + '</span><span class="gs-hint">' + esc(right) + '</span>';
  }

  function renderResult(data, q, mode) {
    state.last = data;
    state.items = [];
    state.activeIndex = -1;

    var groups = (data && data.groups) || [];
    if (!groups.length) {
      renderBody('<div class="gs-empty">未找到与「' + esc(q) + '」相关的内容</div>');
      renderFoot('共 0 条', modeLabel(mode) + '模式');
      return;
    }

    var html = '';
    groups.forEach(function (group) {
      html += '<div class="gs-group">';
      html += '<div class="gs-group-title"><span>' + esc(group.icon || '📄') + '</span><span>' + esc(group.label) + '</span><span class="gs-badge">' + esc(group.count) + '</span>';
      if (group.capped) html += '<span class="gs-hint">（仅显示前 ' + esc(group.count) + ' 条）</span>';
      html += '</div>';
      (group.items || []).forEach(function (item) {
        var idx = state.items.length;
        state.items.push(item);
        html += '<a class="gs-item" href="' + esc(item.url || '#') + '" data-gs-index="' + idx + '">';
        html += '<div class="gs-item-title">' + markText(item.title, q, mode) + '</div>';
        if (item.subtitle) html += '<div class="gs-item-sub">' + esc(item.subtitle) + '</div>';
        if (item.matches && item.matches.length) {
          item.matches.forEach(function (m) {
            html += '<div class="gs-item-match">' + snippetHtml(m, q, mode) + '</div>';
          });
        }
        html += '</a>';
      });
      html += '</div>';
    });
    renderBody(html);

    var total = data.totalMatches || 0;
    var footLeft = '共 ' + total + ' 条 · ' + groups.length + ' 个模块';
    var footRight = '耗时 ' + (data.tookMs || 0) + 'ms · ' + modeLabel(mode) + ' · ↑↓ 选择 / 回车跳转';
    renderFoot(footLeft, footRight);

    var anchor = state.panel.querySelector('.gs-item');
    if (anchor) {
      state.activeIndex = 0;
      anchor.classList.add('gs-active');
    }
  }

  function modeLabel(mode) {
    if (mode === 'regex') return '正则';
    if (mode === 'fuzzy') return '模糊';
    return '关键词';
  }

  /* ------------------------------ 交互 ------------------------------ */
  function openPanel() {
    if (!state.panel) return;
    state.panel.classList.add('gs-open');
  }

  function closePanel() {
    if (!state.panel) return;
    state.panel.classList.remove('gs-open');
    state.activeIndex = -1;
  }

  function moveActive(delta) {
    var nodes = state.panel.querySelectorAll('.gs-item');
    if (!nodes.length) return;
    var next = state.activeIndex + delta;
    if (next < 0) next = nodes.length - 1;
    if (next >= nodes.length) next = 0;
    if (nodes[state.activeIndex]) nodes[state.activeIndex].classList.remove('gs-active');
    nodes[next].classList.add('gs-active');
    state.activeIndex = next;
    if (nodes[next].scrollIntoView) nodes[next].scrollIntoView({ block: 'nearest' });
  }

  function jumpActive() {
    var nodes = state.panel.querySelectorAll('.gs-item');
    var node = nodes[state.activeIndex] || nodes[0];
    if (!node) return;
    var href = node.getAttribute('href');
    if (href && href !== '#') global.location.href = href;
  }

  function runSearch(q) {
    var seq = ++state.seq;
    state.lastQuery = q;
    renderLoading();
    openPanel();
    apiRequest(q, state.mode).then(function (data) {
      if (seq !== state.seq) return;
      renderResult(data, q, state.mode);
    }).catch(function (err) {
      if (seq !== state.seq) return;
      var msg = (err && (err.message || (err.data && err.data.message))) || '搜索失败，请稍后重试';
      if (err && (err.status === 401 || err.statusCode === 401)) msg = '登录状态已失效，请重新登录';
      renderMessage(msg);
      openPanel();
    });
  }

  function scheduleSearch() {
    var q = String(state.input.value || '').trim();
    if (state.timer) clearTimeout(state.timer);
    if (q.length < MIN_LEN) {
      closePanel();
      state.items = [];
      return;
    }
    state.timer = setTimeout(function () { runSearch(q); }, DEBOUNCE_MS);
  }

  function setupModeSelect(container) {
    var select = document.createElement('select');
    select.className = 'gs-mode';
    select.title = '匹配模式';
    [['keyword', '关键词'], ['regex', '正则'], ['fuzzy', '模糊']].forEach(function (pair) {
      var opt = document.createElement('option');
      opt.value = pair[0];
      opt.textContent = pair[1];
      select.appendChild(opt);
    });
    select.value = state.mode;
    select.addEventListener('change', function () {
      state.mode = select.value;
      var q = String(state.input.value || '').trim();
      if (q) runSearch(q);
    });
    container.appendChild(select);
  }

  function buildPanel() {
    var panel = document.createElement('div');
    panel.className = 'gs-panel';
    panel.innerHTML =
      '<div class="gs-head"><b>全局搜索</b><span>跨模块检索 · 关键词 / 正则 / 模糊</span></div>' +
      '<div class="gs-body"></div>' +
      '<div class="gs-foot"></div>';
    panel.addEventListener('mousedown', function (e) {
      // 防止点击面板时输入框失焦导致面板被收起
      if (e.target && e.target.tagName !== 'A') e.preventDefault();
    });
    return panel;
  }

  function initOne(root) {
    var input = root.querySelector('input');
    if (!input || input.dataset.gsBound === '1') return;
    input.dataset.gsBound = '1';

    injectCss();
    input.setAttribute('placeholder', '全局搜索：订单 / 剧目 / 客户 / 库存…');
    input.setAttribute('autocomplete', 'off');

    var wrap = document.createElement('div');
    wrap.className = 'gs-wrap';
    root.appendChild(wrap);
    setupModeSelect(wrap);

    var panel = buildPanel();
    root.appendChild(panel);

    state.input = input;
    state.panel = panel;
    state.wrap = wrap;

    input.addEventListener('input', scheduleSearch);
    input.addEventListener('focus', function () {
      if (input.value.trim() && state.last) openPanel();
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveActive(1); openPanel(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveActive(-1); openPanel(); }
      else if (e.key === 'Enter') { e.preventDefault(); jumpActive(); }
      else if (e.key === 'Escape') { closePanel(); }
    });

    panel.addEventListener('click', function (e) {
      var item = e.target && e.target.closest ? e.target.closest('.gs-item') : null;
      if (!item) return;
      var href = item.getAttribute('href');
      if (href && href !== '#') global.location.href = href;
    });

    document.addEventListener('mousedown', function (e) {
      if (!root.contains(e.target)) closePanel();
    });
  }

  function init() {
    var boxes = document.querySelectorAll('.admin-search');
    if (!boxes.length) return;
    Array.prototype.forEach.call(boxes, initOne);

    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
        e.preventDefault();
        var first = document.querySelector('.admin-search input');
        if (first) { first.focus(); first.select(); }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
