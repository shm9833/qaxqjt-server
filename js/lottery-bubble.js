/* ==========================================================================
   签约抽奖气泡（Web 端）
   设计约束：
     - 零依赖、不侵入页面结构，脚本自动挂载
     - 动画只用 transform / opacity，不触发布局回流
     - 拖拽用 rAF 节流 + passive 监听，移动端不卡顿
     - 三档断点：≥1024 桌面 / 768–1023 平板 / <768 移动（含底部安全区避让）
     - 位置记忆 + 可折叠 + 键盘可用（Esc 关闭、Tab 可聚焦）
   ========================================================================== */

(function () {
  'use strict';
  if (window.__lotBubbleMounted) return;
  window.__lotBubbleMounted = true;

  var API = { rule: '/api/v1/lottery/rule', device: '/api/v1/security/device/register' };
  var STORE_KEY = 'qaxqjt.lottery.bubble.v1';
  var HREF = '/lottery.html';

  var state = {
    fp: '',
    rule: null,
    quota: null,
    open: false,
    pos: null,
    dragging: false,
    loaded: false
  };

  /* ----------------------------- 设备指纹 ----------------------------- */
  function fnv(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function buildFingerprint() {
    var parts = [
      navigator.userAgent || '',
      navigator.language || '',
      (screen.width || 0) + 'x' + (screen.height || 0),
      screen.colorDepth || 0,
      new Date().getTimezoneOffset(),
      navigator.hardwareConcurrency || 0,
      navigator.deviceMemory || 0
    ];
    try {
      var c = document.createElement('canvas');
      var ctx = c.getContext('2d');
      ctx.textBaseline = 'top';
      ctx.font = '14px Arial';
      ctx.fillStyle = '#f60';
      ctx.fillText('qaxqjt-lottery', 2, 2);
      ctx.fillStyle = 'rgba(102,204,0,0.7)';
      ctx.fillText('bubble', 4, 17);
      parts.push(c.toDataURL().slice(-72));
    } catch (e) { /* canvas 不可用则降级 */ }
    try {
      var gl = document.createElement('canvas').getContext('webgl');
      if (gl) {
        var dbg = gl.getExtension('WEBGL_debug_renderer_info');
        parts.push(dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'gl');
      }
    } catch (e) { /* ignore */ }
    return 'w' + fnv(parts.join('|')) + fnv(parts.join('|').split('').reverse().join(''));
  }

  function readStore() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function writeStore(patch) {
    try {
      var cur = readStore();
      for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) cur[k] = patch[k];
      localStorage.setItem(STORE_KEY, JSON.stringify(cur));
    } catch (e) { /* 隐私模式下静默失败 */ }
  }

  /* ------------------------------- 请求 ------------------------------- */
  function getJSON(url, opts) {
    var init = { method: (opts && opts.method) || 'GET', headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    if (init.method !== 'GET') {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify((opts && opts.body) || {});
    }
    return fetch(url, init).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  /* ------------------------------ 渲染 ------------------------------- */
  var css = [
    '.lot-bubble{position:fixed;z-index:2147482000;right:24px;bottom:24px;display:flex;align-items:center;gap:8px;',
    'padding:12px 18px;border-radius:999px;border:0;cursor:pointer;font:600 14px/1 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;',
    'color:#3A2A10;background:linear-gradient(135deg,#F6E3B8,#E8C97A 55%,#D9B45C);',
    'box-shadow:0 10px 28px rgba(15,76,129,.22),0 2px 6px rgba(0,0,0,.08);',
    'transform:translateZ(0);will-change:transform;transition:transform .18s cubic-bezier(.2,.8,.3,1),box-shadow .18s;',
    '-webkit-tap-highlight-color:transparent;user-select:none;touch-action:none;}',
    '.lot-bubble:hover{transform:translateY(-2px) scale(1.02);box-shadow:0 14px 34px rgba(15,76,129,.28)}',
    '.lot-bubble:focus-visible{outline:3px solid #1B4B7F;outline-offset:3px}',
    '.lot-bubble.is-dragging{transition:none;cursor:grabbing}',
    '.lot-bubble__icon{font-size:18px;line-height:1}',
    '.lot-bubble__dot{position:absolute;top:-2px;right:-2px;min-width:18px;height:18px;border-radius:9px;background:#C0392B;color:#fff;',
    'font:700 11px/18px sans-serif;text-align:center;padding:0 4px;box-shadow:0 0 0 2px #fff}',
    '.lot-card{position:fixed;z-index:2147482001;width:280px;padding:16px;border-radius:16px;background:#FFFDF8;',
    'border:1px solid rgba(232,213,163,.9);box-shadow:0 18px 50px rgba(15,76,129,.22);',
    'opacity:0;transform:translateY(8px) scale(.97);pointer-events:none;',
    'transition:opacity .18s ease,transform .18s cubic-bezier(.2,.8,.3,1);will-change:transform,opacity;',
    'font:400 13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#243B53}',
    '.lot-card.is-open{opacity:1;transform:translateY(0) scale(1);pointer-events:auto}',
    '.lot-card__hd{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:10px}',
    '.lot-card__title{font-size:15px;font-weight:700;color:#1B4B7F;line-height:1.3}',
    '.lot-card__close{border:0;background:transparent;cursor:pointer;font-size:16px;line-height:1;color:#8FA0B2;padding:2px 4px;border-radius:6px}',
    '.lot-card__close:hover{background:#F1EDE3;color:#1B4B7F}',
    '.lot-card__desc{color:#5A6B7C;font-size:12px;margin-bottom:12px}',
    '.lot-card__grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px}',
    '.lot-card__cell{background:#F8F6F1;border-radius:10px;padding:8px 10px}',
    '.lot-card__k{font-size:11px;color:#8FA0B2;margin-bottom:2px}',
    '.lot-card__v{font-size:15px;font-weight:700;color:#1B4B7F;font-variant-numeric:tabular-nums}',
    '.lot-card__cta{display:block;width:100%;text-align:center;text-decoration:none;padding:11px 0;border-radius:11px;',
    'background:linear-gradient(135deg,#1B4B7F,#2A6398);color:#fff;font-weight:700;font-size:14px;border:0;cursor:pointer}',
    '.lot-card__cta:hover{filter:brightness(1.06)}',
    '.lot-card__ft{margin-top:9px;font-size:11px;color:#93A3B3;text-align:center}',
    '.lot-card__warn{margin-top:8px;font-size:11px;color:#B45309;background:#FEF3C7;border-radius:8px;padding:6px 8px;text-align:center}',
    '@media(max-width:1023px){.lot-bubble{right:18px;bottom:18px;padding:11px 16px}}',
    '@media(max-width:767px){',
    '.lot-bubble{right:14px;bottom:calc(14px + env(safe-area-inset-bottom,0px));padding:10px 14px;font-size:13px}',
    '.lot-card{width:calc(100vw - 28px);max-width:320px;left:14px !important;right:14px !important;',
    'bottom:calc(14px + 56px + env(safe-area-inset-bottom,0px)) !important;top:auto !important}}',
    '@media(prefers-reduced-motion:reduce){.lot-bubble,.lot-card{transition:none}}'
  ].join('');

  var styleEl = document.createElement('style');
  styleEl.setAttribute('data-lot-bubble', '1');
  styleEl.textContent = css;
  document.head.appendChild(styleEl);

  var bubble = document.createElement('button');
  bubble.className = 'lot-bubble';
  bubble.type = 'button';
  bubble.setAttribute('aria-label', '打开签约抽奖面板');
  bubble.setAttribute('aria-expanded', 'false');
  bubble.innerHTML = '<span class="lot-bubble__icon" aria-hidden="true">🎁</span><span>签约抽奖</span><span class="lot-bubble__dot" hidden>1</span>';

  var card = document.createElement('div');
  card.className = 'lot-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', '签约抽奖');
  card.innerHTML = [
    '<div class="lot-card__hd">',
    '  <div><div class="lot-card__title">庙会签约抽奖</div></div>',
    '  <button class="lot-card__close" type="button" aria-label="关闭">✕</button>',
    '</div>',
    '<div class="lot-card__desc">签约即抽，奖金池按订单总价 2%–5% 生成，抽完即时到账 20%</div>',
    '<div class="lot-card__grid">',
    '  <div class="lot-card__cell"><div class="lot-card__k">今日可抽</div><div class="lot-card__v" data-k="remain">—</div></div>',
    '  <div class="lot-card__cell"><div class="lot-card__k">已抽次数</div><div class="lot-card__v" data-k="used">—</div></div>',
    '</div>',
    '<a class="lot-card__cta" href="' + HREF + '">立即抽奖</a>',
    '<div class="lot-card__ft">一单一次 · 结果随机留痕 · 可溯源</div>',
    '<div class="lot-card__warn" data-k="warn" hidden></div>'
  ].join('');

  document.body.appendChild(bubble);
  document.body.appendChild(card);

  var $remain = card.querySelector('[data-k="remain"]');
  var $used = card.querySelector('[data-k="used"]');
  var $warn = card.querySelector('[data-k="warn"]');
  var $dot = bubble.querySelector('.lot-bubble__dot');

  /* ------------------------------ 定位 ------------------------------- */
  function clamp(v, min, max) { return v < min ? min : v > max ? max : v; }

  function applyPos() {
    var w = window.innerWidth;
    var h = window.innerHeight;
    if (!state.pos) {
      bubble.style.left = 'auto';
      bubble.style.top = 'auto';
      return;
    }
    if (w < 768) return; // 移动端固定右下，避免遮挡
    var bw = bubble.offsetWidth || 120;
    var bh = bubble.offsetHeight || 44;
    var left = clamp(state.pos.x, 8, w - bw - 8);
    var top = clamp(state.pos.y, 8, h - bh - 8);
    bubble.style.left = left + 'px';
    bubble.style.top = top + 'px';
    bubble.style.right = 'auto';
    bubble.style.bottom = 'auto';
    state.pos = { x: left, y: top };
  }

  function positionCard() {
    if (window.innerWidth < 768) return; // 移动端由 CSS 固定在底部
    var r = bubble.getBoundingClientRect();
    var cw = card.offsetWidth || 280;
    var ch = card.offsetHeight || 220;
    var left = r.left + r.width - cw;
    var top = r.top - ch - 10;
    if (top < 8) top = r.bottom + 10;
    left = clamp(left, 8, window.innerWidth - cw - 8);
    top = clamp(top, 8, window.innerHeight - ch - 8);
    card.style.left = left + 'px';
    card.style.top = top + 'px';
    card.style.right = 'auto';
    card.style.bottom = 'auto';
  }

  /* ---------------------------- 交互逻辑 ---------------------------- */
  function setOpen(v) {
    state.open = v;
    card.classList.toggle('is-open', v);
    bubble.setAttribute('aria-expanded', v ? 'true' : 'false');
    if (v) {
      positionCard();
      $dot.hidden = true;
      writeStore({ seen: true });
      loadData();
    }
  }

  function loadData() {
    if (state.loaded) return;
    state.loaded = true;
    state.fp = state.fp || buildFingerprint();
    getJSON(API.rule).then(function (res) {
      state.rule = (res && res.data) || null;
      if ($remain && $remain.textContent === '—') $remain.textContent = state.rule ? (state.rule.minDays || 4) + '天' + (state.rule.minShows || 8) + '场' : '—';
      renderQuota();
    }).catch(function () { state.loaded = false; });

    getJSON(API.device, { method: 'POST', body: { fingerprint: state.fp, platform: 'web-' + (navigator.platform || 'unknown'), screen: screen.width + 'x' + screen.height } })
      .then(function (res) {
        state.quota = (res && res.data) || null;
        renderQuota();
      })
      .catch(function () { /* 上报失败不阻塞展示 */ });
  }

  function renderQuota() {
    var q = state.quota;
    if (!q) return;
    $used.textContent = String(q.used || 0);
    var remain = typeof q.remaining === 'number' ? q.remaining : Math.max(0, (q.limit || 1) - (q.used || 0));
    $remain.textContent = String(remain);
    if (!q.allowed) {
      $warn.hidden = false;
      $warn.textContent = q.reason === 'DEVICE_BLOCKED'
        ? '该设备已被限制参与抽奖，如有异议请联系剧团'
        : '该设备今日抽奖次数已达上限，明日可继续';
    }
  }

  bubble.addEventListener('click', function (e) {
    if (state.dragging) return;
    e.preventDefault();
    setOpen(!state.open);
  });

  card.querySelector('.lot-card__close').addEventListener('click', function () { setOpen(false); });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.open) setOpen(false);
  });

  document.addEventListener('click', function (e) {
    if (!state.open) return;
    if (card.contains(e.target) || bubble.contains(e.target)) return;
    setOpen(false);
  });

  /* ------------------------------ 拖拽 ------------------------------ */
  var start = null;
  var raf = 0;
  var pending = null;

  bubble.addEventListener('pointerdown', function (e) {
    if (e.button != null && e.button !== 0) return;
    if (window.innerWidth < 768) return;
    var r = bubble.getBoundingClientRect();
    start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false };
    state.dragging = false;
    bubble.setPointerCapture && bubble.setPointerCapture(e.pointerId);
  });

  bubble.addEventListener('pointermove', function (e) {
    if (!start) return;
    var dx = e.clientX - start.x;
    var dy = e.clientY - start.y;
    if (!state.dragging && Math.abs(dx) + Math.abs(dy) < 6) return;
    if (!state.dragging) {
      state.dragging = true;
      bubble.classList.add('is-dragging');
    }
    pending = { x: start.left + dx, y: start.top + dy };
    if (!raf) {
      raf = requestAnimationFrame(function () {
        raf = 0;
        if (!pending) return;
        state.pos = pending;
        pending = null;
        applyPos();
        if (state.open) positionCard();
      });
    }
    e.preventDefault();
  }, { passive: false });

  function endDrag(e) {
    if (!start) return;
    var wasDragging = state.dragging;
    start = null;
    bubble.classList.remove('is-dragging');
    if (wasDragging) {
      writeStore({ pos: state.pos });
      setTimeout(function () { state.dragging = false; }, 60);
    }
    try { bubble.releasePointerCapture && e && bubble.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }

  bubble.addEventListener('pointerup', endDrag);
  bubble.addEventListener('pointercancel', endDrag);

  window.addEventListener('resize', function () {
    applyPos();
    if (state.open) positionCard();
  }, { passive: true });

  /* ------------------------------ 启动 ------------------------------ */
  var saved = readStore();
  if (saved && saved.pos) state.pos = saved.pos;
  applyPos();
  if (!saved || !saved.seen) {
    setTimeout(function () { if (!state.open) { $dot.hidden = false; } }, 2500);
  } else {
    $dot.hidden = true;
  }

  if (navigator.connection && navigator.connection.saveData) {
    state.loaded = true; // 省流模式不主动请求，用户点击时再取
    state.loaded = false;
  }
})();
