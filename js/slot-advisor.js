/**
 * js/slot-advisor.js —— 预约页档期实时校验 + 空闲档期智能推荐 + 农历日期转换
 *
 * 功能（后端 /v1/appointments/public/slot-check | slot-suggest | lunar-convert）：
 *   1. 客户选择档期时段后 ≤200ms 实时冲突检测：命中演出任务 → 明确提示
 *      「您所选的时段已被占用，请您更改时间」；
 *   2. 占用时自动扫描空闲档期（接近度 + 时长匹配度评分），展示推荐列表，
 *      提供「一键选用推荐档期」按钮快速回填；
 *   3. 农历日期输入（如 2027正月初八）一键转公历并回填，支持跨年档期；
 *   4. 接口异常时静默降级，绝不阻塞预约表单提交。
 *
 * 自包含：无第三方依赖；仅监听 #preferredStartDate / #shows，找不到字段时自动退出。
 */
(function () {
  'use strict';

  var $date = document.getElementById('preferredStartDate');
  var $shows = document.getElementById('shows');
  if (!$date) return;

  var API = (window.QAXQJT_API_CONFIG && typeof QAXQJT_API_CONFIG.resolveUrl === 'function')
    ? QAXQJT_API_CONFIG.resolveUrl('/v1')
    : '/api/v1';

  /* ---------------- 样式（一次性注入，前缀 sa- 防冲突） ---------------- */
  var css = [
    '.sa-box{margin-top:8px;font-size:13px;line-height:1.7;border-radius:10px;padding:10px 12px;display:none;}',
    '.sa-box.sa-busy{display:block;background:#FEF2F2;border:1px solid #FCA5A5;color:#B91C1C;}',
    '.sa-box.sa-ok{display:block;background:#F0FDF4;border:1px solid #86EFAC;color:#166534;}',
    '.sa-box.sa-loading{display:block;background:#F8FAFC;border:1px dashed #CBD5E1;color:#64748B;}',
    '.sa-title{font-weight:700;margin-bottom:4px;}',
    '.sa-suggest{margin-top:10px;background:#FFFBEB;border:1px solid #FDE68A;border-radius:10px;padding:10px 12px;color:#78350F;display:none;}',
    '.sa-suggest .sa-s-title{font-weight:700;margin-bottom:6px;}',
    '.sa-item{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;background:#fff;border:1px solid #FDE68A;margin-bottom:6px;}',
    '.sa-item:hover{border-color:#F59E0B;}',
    '.sa-item .sa-dates{font-weight:700;white-space:nowrap;}',
    '.sa-item .sa-reason{flex:1;font-size:12px;color:#92400E;}',
    '.sa-item .sa-score{font-size:11px;color:#B45309;white-space:nowrap;}',
    '.sa-btn{cursor:pointer;border:none;border-radius:8px;padding:6px 12px;font-size:12.5px;font-weight:600;white-space:nowrap;}',
    '.sa-btn-pri{background:#D97706;color:#fff;}',
    '.sa-btn-pri:hover{background:#B45309;}',
    '.sa-btn-ghost{background:#F1F5F9;color:#334155;}',
    '.sa-lunar{margin-top:6px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;}',
    '.sa-lunar input{flex:1;min-width:150px;border:1px solid #CBD5E1;border-radius:8px;padding:6px 10px;font-size:12.5px;}',
    '.sa-hint{font-size:11.5px;color:#6B7280;margin-top:4px;}',
    '@media (max-width:640px){.sa-item{flex-wrap:wrap;}.sa-item .sa-reason{flex-basis:100%;}}'
  ].join('\n');
  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  /* ---------------- UI 容器 ---------------- */
  var host = $date.closest('.form-group') || $date.parentNode;
  var box = document.createElement('div');
  box.className = 'sa-box';
  host.appendChild(box);

  var suggestBox = document.createElement('div');
  suggestBox.className = 'sa-suggest';
  host.appendChild(suggestBox);

  // 农历辅助行
  var lunarRow = document.createElement('div');
  lunarRow.className = 'sa-lunar';
  lunarRow.innerHTML =
    '<input type="text" id="saLunarInput" placeholder="按农历填入，如：2027正月初八 / 2025年闰六月初五" maxlength="30">' +
    '<button type="button" class="sa-btn sa-btn-ghost" id="saLunarBtn">转为公历并填入</button>';
  host.appendChild(lunarRow);
  var lunarHint = document.createElement('div');
  lunarHint.className = 'sa-hint';
  lunarHint.textContent = '支持农历/公历跨年档期（如 2026-12-28 至 2027-01-05 的跨年演出），以公历参与冲突校验。';
  host.appendChild(lunarHint);

  function setBox(cls, html) {
    box.className = 'sa-box ' + cls;
    box.innerHTML = html;
  }
  function hideBox() {
    box.className = 'sa-box';
    box.innerHTML = '';
  }
  function hideSuggest() {
    suggestBox.style.display = 'none';
    suggestBox.innerHTML = '';
  }

  /* ---------------- 请求 ---------------- */
  async function apiGet(path) {
    var res = await fetch(API + path, { headers: { Accept: 'application/json' } });
    var j = await res.json().catch(function () { return null; });
    if (!j || j.ok !== true) {
      throw new Error((j && j.error && j.error.message) || ('HTTP ' + res.status));
    }
    return j.data;
  }

  function readDays() {
    if ($shows) {
      var n = parseInt($shows.value, 10);
      if (!isNaN(n) && n >= 1) return Math.min(n, 180);
    }
    return 1;
  }
  function readStart() {
    return ($date.value || '').trim();
  }

  /* ---------------- 实时校验（120ms 防抖 + 毫秒级接口，整体 <200ms） ---------------- */
  var timer = 0;
  var seq = 0;
  var suppressOnce = false;

  function scheduleCheck() {
    clearTimeout(timer);
    timer = setTimeout(runCheck, 120);
  }

  async function runCheck() {
    if (suppressOnce) { suppressOnce = false; return; }
    var start = readStart();
    var mySeq = ++seq;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) {
      hideBox();
      hideSuggest();
      return;
    }
    var days = readDays();
    setBox('sa-loading', '正在校验档期占用…');
    hideSuggest();
    try {
      var d = await apiGet('/appointments/public/slot-check?start=' + start + '&days=' + days);
      if (mySeq !== seq) return; // 已有更新的选择
      if (d && d.occupied) {
        var conflictLines = (d.conflicts || []).slice(0, 3).map(function (c) {
          return '· ' + (c.playTitle || '演出任务') + '：' + c.startDate + ' ~ ' + c.endDate;
        }).join('<br>');
        setBox(
          'sa-busy',
          '<div class="sa-title">⚠️ 您所选的时段已被占用，请您更改时间</div>' +
          (conflictLines || '') +
          '<div class="sa-hint">正在为您寻找最接近的空闲档期…</div>'
        );
        loadSuggestions(start, days, mySeq);
      } else {
        setBox('sa-ok', '<div class="sa-title">✅ 您所选的时段空闲，可以直接预约</div>');
        hideSuggest();
      }
    } catch (e) {
      if (mySeq !== seq) return;
      hideBox(); // 接口异常静默降级，不阻塞提交
    }
  }

  /* ---------------- 空闲档期推荐 ---------------- */
  async function loadSuggestions(start, days, mySeq) {
    try {
      var d = await apiGet('/appointments/public/slot-suggest?start=' + start + '&days=' + days);
      if (mySeq !== seq) return;
      var list = (d && d.suggestions) || [];
      if (!list.length) {
        suggestBox.style.display = 'block';
        suggestBox.innerHTML = '<div class="sa-s-title">暂未找到 ' + days + ' 天的连续空闲档期，请更换时段或致电客服协助。</div>';
        return;
      }
      var rows = list.map(function (s, i) {
        return (
          '<div class="sa-item">' +
          '<span class="sa-dates">' + s.startDate + ' ~ ' + s.endDate + '</span>' +
          '<span class="sa-reason">' + escapeHtml(s.reasons || '') + '</span>' +
          '<span class="sa-score">匹配度 ' + (i === 0 ? '★★★ 最优' : '★★') + '</span>' +
          '<button type="button" class="sa-btn sa-btn-pri" data-sa-start="' + s.startDate + '">一键选用推荐档期</button>' +
          '</div>'
        );
      }).join('');
      suggestBox.style.display = 'block';
      suggestBox.innerHTML =
        '<div class="sa-s-title">💡 已为您找到 ' + list.length + ' 个空闲档期推荐（按接近度与可用时长匹配度排序）：</div>' + rows;
      var btns = suggestBox.querySelectorAll('[data-sa-start]');
      for (var i = 0; i < btns.length; i++) {
        btns[i].addEventListener('click', function () {
          applySuggestion(this.getAttribute('data-sa-start'));
        });
      }
    } catch (e) {
      if (mySeq !== seq) return;
      hideSuggest();
    }
  }

  function applySuggestion(startDate) {
    // 一次性抑制：change 触发的自动校验不覆盖「已选用」提示（推荐档期本身已通过占用校验）
    suppressOnce = true;
    $date.value = startDate;
    try { $date.dispatchEvent(new Event('change', { bubbles: true })); } catch (_e) {}
    setBox('sa-ok', '<div class="sa-title">✅ 已选用推荐档期：' + startDate + '（请核对后提交预约）</div>');
    hideSuggest();
  }

  /* ---------------- 农历 → 公历 ---------------- */
  var lunarInput = document.getElementById('saLunarInput');
  var lunarBtn = document.getElementById('saLunarBtn');
  if (lunarBtn && lunarInput) {
    lunarBtn.addEventListener('click', async function () {
      var text = lunarInput.value.trim();
      if (!text) {
        lunarHint.textContent = '请先输入农历日期，例如：2027正月初八';
        return;
      }
      lunarBtn.disabled = true;
      try {
        var d = await apiGet('/appointments/public/lunar-convert?text=' + encodeURIComponent(text));
        $date.value = d.solar;
        try { $date.dispatchEvent(new Event('change', { bubbles: true })); } catch (_e) {}
        lunarHint.textContent = '已转换：' + text + ' → 公历 ' + d.solar + '（已填入演出日期，正在校验占用…）';
        scheduleCheck();
      } catch (e) {
        lunarHint.textContent = '转换失败：' + (e.message || '无法识别该农历日期') + '。示例：2027正月初八、2025年闰六月初五';
      } finally {
        lunarBtn.disabled = false;
      }
    });
    lunarInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        lunarBtn.click();
      }
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- 绑定 ---------------- */
  $date.addEventListener('change', scheduleCheck);
  $date.addEventListener('input', scheduleCheck);
  if ($shows) {
    $shows.addEventListener('change', scheduleCheck);
    $shows.addEventListener('input', scheduleCheck);
  }
  // 表单重置后清空提示
  var form = document.getElementById('appointmentForm');
  if (form) {
    form.addEventListener('reset', function () {
      setTimeout(function () {
        hideBox();
        hideSuggest();
        if (lunarInput) lunarInput.value = '';
      }, 50);
    });
  }
})();
