/* ============================================================
 * admin-schedule-real.js  v20260922
 * 排期管理页真实数据接线：
 *  - 月历 / 周视图 / 列表卡片 / 档期表 全部来自 GET /v1/schedules
 *  - 同步写入 qaxqjt_schedules_v2（覆盖旧演示种子）
 *  - 冲突预警 / 月度提示 / 素材上传关联下拉 均真实生成
 * ============================================================ */
(function () {
  'use strict';
  if (window.__schedReal) return;
  window.__schedReal = true;

  /* 页面内原有内联脚本渲染月历前，清掉历史演示种子，避免假数据闪现 */
  try { localStorage.removeItem('qaxqjt_schedules_v2'); } catch (_) {}

  var API = window.QAXQJT_API;
  var ROWS = [];                 // 真实排期（已规范化）
  var weekOffset = 0;
  var calWrap = null;            // 包装后的 __renderCalendar
  var inited = false;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function unwrap(resp) {
    return Array.isArray(resp) ? resp : (resp && (resp.items || resp.list || resp.rows)) || [];
  }
  function norm(s) {
    s = s || {};
    var d = String(s.scheduleDateStart || s.date || '').slice(0, 10);
    return {
      id: s.id || s.scheduleNo || '',
      no: s.scheduleNo || s.id || '',
      date: d,
      title: s.playTitle || s.title || s.plays || '未命名演出',
      venue: s.venueAddress || s.venueDistrict || s.venue || (s.venueCity ? (s.venueCity + (s.venueDistrict || '')) : '') || '',
      type: s.type || s.orderType || '',
      status: s.status || 'draft',
      time: s.time || '',
      remark: s.remark || ''
    };
  }
  function typeClass(t) {
    t = String(t || '');
    if (t.indexOf('庙会') >= 0) return 'type-miaohui';
    if (t.indexOf('惠民') >= 0) return 'type-huimin';
    if (t.indexOf('节庆') >= 0 || t.indexOf('文旅') >= 0) return 'type-jieqing';
    if (t.indexOf('商演') >= 0 || t.indexOf('企业') >= 0) return 'type-shangyan';
    return '';
  }
  function statusBadge(st) {
    var map = {
      draft: { cls: 'badge-warning', text: '⏳ 待确认' },
      scheduled: { cls: 'badge-warning', text: '⏳ 待确认' },
      confirmed: { cls: 'badge-success', text: '✓ 已确认' },
      completed: { cls: 'badge-success', text: '✓ 已完成' },
      performance: { cls: 'badge-success', text: '🎬 已演出' },
      cancelled: { cls: 'badge-danger', text: '✕ 已取消' },
      canceled: { cls: 'badge-danger', text: '✕ 已取消' }
    };
    return map[st] || { cls: 'badge-info', text: esc(st || '—') };
  }
  function selectedYM() {
    var sels = document.querySelectorAll('.admin-filter-bar select');
    var y = sels[0] ? (parseInt(sels[0].value, 10) || new Date().getFullYear()) : new Date().getFullYear();
    var m = sels[1] ? (parseInt(sels[1].value, 10) || (new Date().getMonth() + 1)) : (new Date().getMonth() + 1);
    return { y: y, m: m };
  }

  /* ---------- OBS-1 修复：筛选器默认当前年月、日期框默认今天、清理 {year} 占位文案 ---------- */
  function pad2(n) { return String(n).padStart ? String(n).padStart(2, '0') : (n < 10 ? '0' + n : '' + n); }
  function syncFilterToToday() {
    var now = new Date();
    var y = now.getFullYear();
    var m = now.getMonth() + 1;
    var sels = document.querySelectorAll('.admin-filter-bar select');
    if (sels[0]) {
      var yv = String(sels[0].value);
      var hasYear = false;
      Array.prototype.forEach.call(sels[0].options, function (o) { if (o.value === String(y)) hasYear = true; });
      if (!hasYear) {
        var op = document.createElement('option');
        op.value = String(y);
        op.textContent = y + '年';
        sels[0].insertBefore(op, sels[0].firstChild);
      }
      sels[0].value = String(y);
    }
    if (sels[1]) sels[1].value = String(m);
    // 新增排期弹窗日期默认今天（仅当为空或非法值，如历史 {year}-07-20 占位符）
    var dEl = document.getElementById('schedDate');
    if (dEl) {
      var v = (dEl.value || '').trim();
      var d = v ? new Date(v + 'T00:00:00') : null;
      if (!v || !d || isNaN(d.getTime())) dEl.value = y + '-' + pad2(m) + '-' + pad2(now.getDate());
    }
    return { y: y, m: m };
  }
  function initDefaults() {
    var ym = syncFilterToToday();
    // 清理静态标题里的 {year}/7月 占位文案（真实渲染不再覆盖这些节点）
    [
      ['calendarTitleText', ym.y + '年 ' + ym.m + '月 演出排期日历'],
      ['weekTitleText', ym.y + '年 ' + ym.m + '月 本周排期一览'],
      ['listTitleText', ym.y + '年 ' + ym.m + '月 全量排期清单（按日期升序）']
    ].forEach(function (pair) {
      var el = document.getElementById(pair[0]);
      if (el && (el.textContent || '').indexOf('{year}') >= 0) el.textContent = pair[1];
    });
  }

  /* ---------- 数据拉取：按月拉取（替代 pageSize:500 全量拉取） ---------- */
  function refresh() {
    if (!API || typeof API.get !== 'function') return Promise.resolve([]);
    var ym = selectedYM();
    // 重构：只拉当前选中月份的数据，大幅减少传输量
    return API.get('/v1/schedules', { query: { year: ym.y, month: ym.m, page: 1, pageSize: 200 } })
      .then(function (resp) {
        ROWS = unwrap(resp).map(norm).filter(function (r) { return !!r.date; });
        try {
          localStorage.setItem('qaxqjt_schedules_v2', JSON.stringify(ROWS.map(function (r) {
            return { id: r.id, date: r.date, title: r.title, plays: r.title, venue: r.venue, type: r.type, status: r.status };
          })));
        } catch (_) {}
        renderAll();
        return ROWS;
      })
      .catch(function (e) {
        try { console.warn('[schedReal] 拉取真实排期失败', e); } catch (_) {}
        var box = document.getElementById('listCardsReal');
        if (box) box.innerHTML = '<div style="padding:30px 12px;text-align:center;color:#b91c1c;">真实排期加载失败（未登录或网络异常）</div>';
      });
  }

  /* ---------- 月度提示 + 冲突预警（冲突改走后端 /schedules/conflicts） ---------- */
  function renderAlerts(y, m) {
    var prefix = y + '-' + pad(m);
    var monthRows = ROWS.filter(function (r) { return r.date.slice(0, 7) === prefix; });
    var info = document.getElementById('schedInfoAlert');
    var infoBox = document.getElementById('schedInfoContent');
    if (info && infoBox) {
      if (monthRows.length) {
        info.style.display = '';
        infoBox.innerHTML = '<strong>排期提示：</strong>' + y + '年' + m + '月已排 <strong>' + monthRows.length +
          '</strong> 场真实演出。请合理安排演职人员轮休，避免高强度连台演出。';
      } else {
        info.style.display = 'none';
      }
    }
    // 冲突检测：调用后端接口，前端不再全量扫描
    var dateFrom = y + '-' + pad(m) + '-01';
    var lastDay = new Date(y, m, 0).getDate();
    var dateTo = y + '-' + pad(m) + '-' + pad(lastDay);
    if (API && typeof API.get === 'function') {
      API.get('/v1/schedules/conflicts', { query: { dateFrom: dateFrom, dateTo: dateTo } })
        .then(function (resp) {
          var data = resp && resp.data ? resp.data : resp;
          var conflicts = (data && data.conflicts) || [];
          var exist = document.getElementById('schedConflictAlert');
          if (exist) exist.parentNode.removeChild(exist);
          if (conflicts.length && info && info.parentNode) {
            var div = document.createElement('div');
            div.className = 'schedule-alert danger';
            div.id = 'schedConflictAlert';
            var names = conflicts.slice(0, 5).map(function (c) {
              return c.date + '（' + c.items.map(function (it) { return it.playTitle; }).join(' / ') + '）';
            }).join('；');
            div.innerHTML =
              '<div class="alert-icon">⚠️</div>' +
              '<div class="alert-content"><strong>档期冲突预警：</strong>检测到 ' + conflicts.length +
              ' 个日期存在多场连台排期 —— ' + esc(names) + '，请注意演职人员是否重叠。</div>' +
              '<div class="alert-actions"><button class="btn btn-sm" style="background:#b91c1c;color:#fff;" type="button" id="schedConflictBtn">🚨 查看清单</button></div>';
            info.parentNode.insertBefore(div, info);
            var btn = document.getElementById('schedConflictBtn');
            if (btn) btn.addEventListener('click', function () { try { window.__switchView && window.__switchView('list'); } catch (_) {} });
          }
        })
        .catch(function () { /* 接口不可用时静默降级，不影响页面 */ });
    }
  }

  /* ---------- 周视图真实渲染 ---------- */
  function renderWeekGrid(offset) {
    weekOffset = offset || 0;
    var grid = document.getElementById('weekGridReal');
    if (!grid) return;
    var today = new Date();
    var base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    var dow = base.getDay(); if (dow === 0) dow = 7;
    var monday = new Date(base); monday.setDate(base.getDate() - dow + 1 + weekOffset * 7);
    var cells = '';
    var hasAny = false;
    for (var i = 0; i < 7; i++) {
      var dt = new Date(monday); dt.setDate(monday.getDate() + i);
      var ds = dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate());
      var evts = ROWS.filter(function (r) { return r.date === ds; });
      var conflict = evts.length >= 2;
      var isToday = dt.getFullYear() === today.getFullYear() && dt.getMonth() === today.getMonth() && dt.getDate() === today.getDate();
      if (evts.length) hasAny = true;
      var inner = '<div style="font-size:0.78rem;font-weight:700;margin-bottom:8px;color:' + (isToday ? '#7c3aed' : 'var(--primary-dark)') + ';">' +
        (dt.getMonth() + 1) + '/' + dt.getDate() + (isToday ? ' ⭐' : '') + (conflict ? ' ⚠️' : '') + '</div>';
      evts.slice(0, 4).forEach(function (r) {
        inner += '<div class="mini-event ' + typeClass(r.type) + (conflict ? ' conflict' : '') + '" style="font-size:0.7rem;margin-bottom:4px;" title="' +
          esc(r.title + ' · ' + r.venue) + '">' + esc(r.title) + '</div>';
      });
      if (evts.length > 4) inner += '<div style="font-size:0.68rem;opacity:.7;">+' + (evts.length - 4) + '</div>';
      cells += '<div style="padding:10px;border:1px solid ' + (conflict ? '#fca5a5' : 'var(--border-light,#e5e7eb)') +
        ';border-radius:10px;background:' + (conflict ? 'rgba(220,53,69,0.03)' : '#fff') + ';">' + inner + '</div>';
    }
    grid.innerHTML = cells;
    if (!hasAny && !ROWS.length) {
      grid.innerHTML = '<div style="grid-column:1/-1;padding:40px 12px;text-align:center;color:var(--text-light,#888);">本周暂无真实排期</div>';
    }
  }

  /* ---------- 列表卡片真实渲染 ---------- */
  function renderListCards() {
    var box = document.getElementById('listCardsReal');
    if (!box) return;
    var ym = selectedYM();
    var sels = document.querySelectorAll('.admin-filter-bar select');
    var typeKw = sels[2] ? (sels[2].value || '') : '';
    var statusKw = sels[3] ? (sels[3].value || '') : '';
    // 【Fix-20260929 M1】下拉值与后端真实状态枚举对齐：
    //   pending（待确认）=> draft + scheduled；其余按同组状态匹配。
    var STATUS_GROUPS = {
      pending: ['draft', 'scheduled'],
      confirmed: ['confirmed'],
      cancelled: ['cancelled', 'canceled']
    };
    // 【Fix-20260929 M1】"档期冲突"不是存储状态，而是"同日 ≥2 场未取消排期"的派生结果
    var conflictDates = {};
    if (statusKw === 'conflict') {
      ROWS.forEach(function (r) {
        if (r.status === 'cancelled' || r.status === 'canceled') return;
        conflictDates[r.date] = (conflictDates[r.date] || 0) + 1;
      });
    }
    var rows = ROWS.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; }).filter(function (r) {
      if (r.date.slice(0, 4) !== String(ym.y)) return false;
      if (ym.m && r.date.slice(5, 7) !== pad(ym.m)) return false;
      // 【Fix-20260929 M2】类型下拉值(miaohui/huimin/jieqing/shangyan) 经 typeClass
      //   与真实中文存储（如"庙会 / 节庆专场"或空串）做语义匹配，替代 indexOf 原值比较
      if (typeKw) {
        var typeKey = typeClass(r.type).replace('type-', '');
        if (typeKey !== typeKw) return false;
      }
      if (statusKw) {
        if (statusKw === 'conflict') {
          if (!(conflictDates[r.date] >= 2)) return false;
        } else {
          var group = STATUS_GROUPS[statusKw] || [statusKw];
          if (group.indexOf(r.status) < 0) return false;
        }
      }
      return true;
    });
    var colorMap = {
      miaohui: '#8B0000', huimin: '#28a745', jieqing: '#D4AF37', shangyan: '#17a2b8', other: '#6b7280'
    };
    if (!rows.length) {
      box.innerHTML = '<div style="padding:30px 12px;text-align:center;color:var(--text-light,#888);">📭 当前筛选条件下暂无真实排期</div>';
      try { applyCardSearch(); } catch (_) {}
      return;
    }
    box.innerHTML = rows.map(function (r) {
      var tc = typeClass(r.type);
      var key = tc.replace('type-', '') || 'other';
      var color = colorMap[key] || colorMap.other;
      var md = r.date.slice(5).replace('-', '-');
      var b = statusBadge(r.status);
      var typeText = r.type ? '<span class="badge ' + b.cls + '">' + esc(r.type) + '</span>' : '';
      var venueText = r.venue ? '<span style="color:var(--text-light,#888);font-size:0.82rem;">' + esc(r.venue) + '</span>' : '';
      return '<div style="padding:14px 16px;border-left:4px solid ' + color +
        ';border-radius:8px;background:linear-gradient(90deg,' + color + '0A,#fff);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">' +
        '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">' +
          '<span style="display:inline-block;padding:4px 10px;background:' + color + ';color:#fff;border-radius:6px;font-size:0.8rem;font-weight:600;">' + md + '</span>' +
          typeText +
          '<strong style="font-size:0.95rem;">' + esc(r.title) + '</strong>' +
          venueText +
          (r.no ? '<span style="color:#aaa;font-size:0.75rem;">' + esc(r.no) + '</span>' : '') +
        '</div>' +
        '<div style="display:flex;gap:6px;align-items:center;"><span class="badge ' + b.cls + '">' + b.text + '</span></div>' +
      '</div>';
    }).join('');
    // 【Fix-20260929 L5】卡片重渲染后重放顶部搜索关键字
    try { applyCardSearch(); } catch (_) {}
  }

  /* ---------- 【Fix-20260929 L5】顶部搜索：过滤列表视图卡片（表格行由 pagination.js 过滤） ---------- */
  function applyCardSearch() {
    var box = document.getElementById('listCardsReal');
    if (!box) return;
    var kw = String(window.__schedSearchKw || '').trim().toLowerCase();
    var visible = 0;
    Array.prototype.forEach.call(box.children, function (card) {
      if (card.id === 'listCardsSearchEmpty') { card.style.display = 'none'; return; }
      var hit = !kw || (card.textContent || '').toLowerCase().indexOf(kw) >= 0;
      card.style.display = hit ? '' : 'none';
      if (hit) visible++;
    });
    var note = document.getElementById('listCardsSearchEmpty');
    if (kw && visible === 0) {
      if (!note) {
        note = document.createElement('div');
        note.id = 'listCardsSearchEmpty';
        note.style.cssText = 'padding:30px 12px;text-align:center;color:var(--text-light,#888);';
        box.appendChild(note);
      }
      note.textContent = '🔍 没有找到包含「' + kw + '」的档期 / 地点 / 剧目';
      note.style.display = '';
    } else if (note) {
      note.style.display = 'none';
    }
  }
  window.__schedApplyCardSearch = applyCardSearch;

  function bindHeaderSearch() {
    var input = document.querySelector('.admin-search input[type="text"]');
    if (!input || input.__schedSearchBound) return;
    input.__schedSearchBound = true;
    input.setAttribute('aria-label', '搜索档期、地点、剧目');
    var t = null;
    input.addEventListener('input', function () {
      if (t) clearTimeout(t);
      t = setTimeout(function () {
        window.__schedSearchKw = input.value || '';
        try { applyCardSearch(); } catch (_) {}
      }, 200);
    });
    // 【Fix-20260930】铃铛/消息已由 js/admin-notifications.js 提供真实待办面板
    // （capture + stopImmediatePropagation 拦截），此处不再绑定占位提示 toast
  }

  /* ---------- 素材上传下拉 ---------- */
  function renderUploadSelect() {
    var sel = document.getElementById('schedUploadSelect');
    if (!sel) return;
    var html = '<option value="">请选择要补充素材的排期</option>';
    ROWS.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 100).forEach(function (r) {
      html += '<option value="' + esc(r.id) + '">' + esc(r.no || r.id) + ' · ' + (/[《》]/.test(String(r.title || '')) ? esc(r.title) : ('《' + esc(r.title) + '》')) + (r.venue ? ' ' + esc(r.venue) : '') + '（' + r.date + '）</option>';
    });
    sel.innerHTML = html;
  }

  function renderAll() {
    var ym = selectedYM();
    renderAlerts(ym.y, ym.m);
    renderWeekGrid(weekOffset);
    renderListCards();
    renderUploadSelect();
    try { if (window.__renderCalendar) window.__renderCalendar(ym.y, ym.m); } catch (_) {}
  }

  /* ---------- 安装视图/导航钩子 ---------- */
  function installHooks() {
    // 包装月历渲染：任意触发（导航/查询/重置）后同步提示条
    if (window.__renderCalendar && !window.__renderCalendar.__schedRealWrapped) {
      var orig = window.__renderCalendar;
      calWrap = function (y, m) {
        var r = orig.apply(this, arguments);
        try { renderAlerts(parseInt(y, 10), parseInt(m, 10)); } catch (_) {}
        return r;
      };
      calWrap.__schedRealWrapped = true;
      window.__renderCalendar = calWrap;
    }
    // 周导航
    [['weekNavPrev', -1], ['weekNavNext', 1], ['weekNavToday', 0]].forEach(function (pair) {
      var btn = document.getElementById(pair[0]);
      if (btn && !btn.__schedRealBound) {
        btn.__schedRealBound = true;
        btn.addEventListener('click', function () {
          weekOffset += pair[1];
          setTimeout(function () { renderWeekGrid(pair[1] === 0 ? 0 : weekOffset); }, 60);
        });
      }
    });
    // 视图切换：切到周/列表时重渲染
    document.querySelectorAll('.view-toggle button').forEach(function (btn) {
      if (btn.__schedRealBound) return;
      btn.__schedRealBound = true;
      btn.addEventListener('click', function () {
        var v = btn.getAttribute('data-view') || 'month';
        setTimeout(function () {
          if (v === 'week') renderWeekGrid(weekOffset);
          else if (v === 'list') renderListCards();
        }, 60);
      });
    });
    // 查询栏按钮：查询=按所选年月重新拉数；今日=筛选器回到今天并重拉；重置=清空类型/状态+回到今天
    document.querySelectorAll('.admin-filter-bar .btn, .admin-filter-bar button').forEach(function (b) {
      if (b.__schedRealBound2) return;
      var txt = (b.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.indexOf('查询') >= 0 || txt.indexOf('重置') >= 0 || txt.indexOf('今日') >= 0) {
        b.__schedRealBound2 = true;
        b.addEventListener('click', function () {
          if (txt.indexOf('今日') >= 0) {
            syncFilterToToday();
            weekOffset = 0;
          } else if (txt.indexOf('重置') >= 0) {
            var rs = document.querySelectorAll('.admin-filter-bar select');
            if (rs[2]) rs[2].value = '';
            if (rs[3]) rs[3].value = '';
            syncFilterToToday();
          }
          // 查询/重置/今日均需按当前筛选年月重新拉取（原先只本地过滤，切换月份后看不到新月数据）
          setTimeout(function () {
            refresh().then(function () {
              var ym = selectedYM();
              renderAlerts(ym.y, ym.m);
              renderWeekGrid(0);
            });
          }, 60);
        }, true);
      }
    });
    // 年/月下拉直接 change 即重新拉数，无需再点查询
    var ymSels = document.querySelectorAll('.admin-filter-bar select');
    [ymSels[0], ymSels[1]].forEach(function (sel) {
      if (!sel || sel.__schedYmBound) return;
      sel.__schedYmBound = true;
      sel.addEventListener('change', function () {
        refresh().then(function () {
          var ym = selectedYM();
          renderAlerts(ym.y, ym.m);
          weekOffset = 0;
          renderWeekGrid(0);
        });
      });
    });
    // 月历导航“今天”按钮：真实回到今天（拦截内联脚本的 {year}年7月15日 假 toast）
    var calToday = document.getElementById('calNavToday');
    if (calToday && !calToday.__schedTodayBound) {
      calToday.__schedTodayBound = true;
      calToday.addEventListener('click', function (ev) {
        ev.stopPropagation();
        syncFilterToToday();
        weekOffset = 0;
        refresh().then(function () {
          var ym = selectedYM();
          renderAlerts(ym.y, ym.m);
          renderWeekGrid(0);
        });
      }, true);
    }
  }

  function boot() {
    installHooks();
    bindHeaderSearch();
    initDefaults();
    refresh();
    // 内联脚本可能在稍后才挂载 __renderCalendar，再补一次包装
    setTimeout(installHooks, 300);
    setTimeout(installHooks, 1200);
    setTimeout(bindHeaderSearch, 300);
  }
  // 【Fix-20260929 L4】对外暴露真实重载入口（新增/删除/改状态后由内联脚本调用，
  // 替代手工往表格插"临时假行"）；refresh 内部会 renderAll 同步月历/周视图/列表卡片/预警
  window.__schedRealReload = function () { return refresh(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
