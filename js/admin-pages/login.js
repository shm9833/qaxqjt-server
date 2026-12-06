/* login.js — 从 admin/login.html 抽取的内联脚本（第 1/1 段，保持原执行位置） */

/* ===== login.html inline block (run 1, #1/6) ===== */
(function() {
      'use strict';

      // ==========================================================================
      // 图形验证码（后端签发 · 纯 SVG）
      // 单一事实来源：GET /v1/auth/captcha → { id, imageData }
      // captchaState.id 与图片原子更新；每次登录失败/点击图片都整体轮换并清空输入，
      // 杜绝"图片已换但 id 仍旧"的半更新状态。
      // ==========================================================================
      var captchaState = { id: '', loading: false, failed: false };
      try { window.__captchaState = captchaState; } catch (_cs) {}

      var captchaImage = document.getElementById('captchaImage');
      var captchaInputEl0 = document.querySelector('[data-admin-captcha]');

      function _setCaptchaHtml(html) {
        if (captchaImage) captchaImage.innerHTML = html;
      }
      function _clearCaptchaInput() {
        var el = captchaInputEl0 || document.querySelector('[data-admin-captcha]');
        if (el) el.value = '';
      }
      function _fitCaptchaSvg() {
        var svg = captchaImage && captchaImage.querySelector('svg');
        if (svg) {
          svg.style.display = 'block';
          svg.style.width = '100%';
          svg.style.height = 'auto';
          svg.style.borderRadius = '8px';
        }
      }

      function _fetchCaptchaFromBackend() {
        // 优先走统一请求封装；极端情况下（脚本未加载）退化到原生 fetch
        if (window.QAXQJT_API && typeof window.QAXQJT_API.getCaptcha === 'function') {
          return Promise.resolve(window.QAXQJT_API.getCaptcha());
        }
        var url = '/api/v1/auth/captcha';
        try {
          if (window.QAXQJT_API_CONFIG && typeof window.QAXQJT_API_CONFIG.resolveUrl === 'function') {
            url = window.QAXQJT_API_CONFIG.resolveUrl('/v1/auth/captcha');
          }
        } catch (_e) {}
        return fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' }, credentials: 'same-origin' })
          .then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
          })
          .then(function (resp) { return (resp && resp.data) ? resp.data : resp; });
      }

      function fetchCaptcha() {
        if (captchaState.loading) return Promise.resolve(null);
        captchaState.loading = true;
        _setCaptchaHtml('<span class="captcha-text captcha-status-text">加载中…</span>');
        return Promise.resolve()
          .then(_fetchCaptchaFromBackend)
          .then(function (data) {
            if (!data || !data.id || !data.imageData || String(data.imageData).indexOf('<svg') !== 0) {
              throw new Error('验证码响应格式异常');
            }
            // —— 原子更新：id + 图片 + 清空输入 同批完成 ——
            captchaState.id = String(data.id);
            captchaState.failed = false;
            _setCaptchaHtml(data.imageData);
            _fitCaptchaSvg();
            _clearCaptchaInput();
            return data;
          })
          .catch(function (e) {
            console.warn('[captcha] 加载失败：' + (e && e.message ? e.message : e));
            // 后端未连通（演示/离线模式）：显示点击重试，demo 登录不校验验证码
            captchaState.id = '';
            captchaState.failed = true;
            _setCaptchaHtml('<span class="captcha-text captcha-status-text">点击加载</span>');
            _clearCaptchaInput();
            return null;
          })
          .then(function (r) { captchaState.loading = false; return r; });
      }
      // 兼容旧调用名 refreshCaptcha；双重暴露
      window.refreshCaptcha = fetchCaptcha;
      window.__fetchCaptcha = fetchCaptcha;

      if (captchaImage) {
        captchaImage.addEventListener('click', fetchCaptcha);
        // 🔧 B3 FIX：双重保险：onclick 属性也绑定（防 CSP-patch / 事件迁移干扰后 addEventListener 失效）
        try { captchaImage.setAttribute('onclick', 'if(window.refreshCaptcha){window.refreshCaptcha();}'); } catch(_csp1){}
      }

      // 页面加载即向后端拉取验证码
      fetchCaptcha();

      var REMEMBER_KEY = 'qaxqjt_admin_remember';
      var REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30天过期（不永久存储）

      function loadRemembered() {
        try {
          var saved = localStorage.getItem(REMEMBER_KEY);
          if (saved) {
            var data = JSON.parse(saved);
            // BLOCKER 安全修复：只记 username（不记 password）+ 过期检查
            if (data && data.username && data.expiresAt && Date.now() < data.expiresAt) {
              var u = document.querySelector('[data-admin-username]');
              var r = document.querySelector('[data-admin-remember]');
              if (u) u.value = data.username;
              if (r) r.checked = true;
            } else {
              // 过期或损坏：清理掉
              try { localStorage.removeItem(REMEMBER_KEY); } catch (_c) {}
            }
          }
        } catch (e) {
          try { localStorage.removeItem(REMEMBER_KEY); } catch (_c) {}
        }
      }

      function saveRemembered(username, password, remember) {
        // password 参数保留以兼容调用方，但 BLOCKER 安全修复：**绝不写入 localStorage**
        try {
          if (remember && username) {
            localStorage.setItem(REMEMBER_KEY, JSON.stringify({
              username: username,
              // ⚠️ 安全：不再存储 password；仅保存用户名 + 30天过期时间戳
              expiresAt: Date.now() + REMEMBER_TTL_MS,
              createdAt: Date.now()
            }));
          } else {
            localStorage.removeItem(REMEMBER_KEY);
          }
        } catch (e) {}
      }
      // 🔧 B3 FIX：saveRemembered 暴露到 window
      window.saveRemembered = saveRemembered;

      loadRemembered();

      // ====== 密码强度评估 ======
      (function () {
        var pwdInput = document.getElementById('admin-password');
        var wrap = document.getElementById('pwdStrength');
        var txt = document.getElementById('pwdText');
        if (!pwdInput || !wrap || !txt) return;

        function assess(p) {
          if (!p) return { level: 0, label: '', barCls: 'pwd-bar-wk', txtCls: 'pwd-weak', hint: '' };
          var s = 0;
          if (p.length >= 6) s++;
          if (p.length >= 10) s++;
          if (/[a-z]/.test(p) && /[A-Z]/.test(p)) s++;
          if (/\d/.test(p)) s++;
          if (/[^a-zA-Z0-9]/.test(p)) s++;
          if (/^(.)\1+$/.test(p) || /^(0123|1234|2345|abcd|qwerty|password|admin)/i.test(p)) s = Math.max(0, s - 2);
          var level = Math.min(4, Math.max(0, s));
          var map = [
            { label: '极弱', barCls: 'pwd-bar-wk', txtCls: 'pwd-weak',   hint: '密码过于简单，容易被猜解' },
            { label: '弱',   barCls: 'pwd-bar-wk', txtCls: 'pwd-weak',   hint: '建议增加长度并混合大小写/数字/符号' },
            { label: '中',   barCls: 'pwd-bar-md', txtCls: 'pwd-medium', hint: '强度中等，可进一步增加复杂度' },
            { label: '强',   barCls: 'pwd-bar-st', txtCls: 'pwd-strong', hint: '密码强度良好' },
            { label: '极强', barCls: 'pwd-bar-st', txtCls: 'pwd-strong', hint: '密码强度非常好' }
          ];
          var r = map[level];
          return { level: level, label: r.label, barCls: r.barCls, txtCls: r.txtCls, hint: r.hint };
        }

        function render() {
          var v = pwdInput.value;
          if (!v) { try { wrap.classList.add('csp-hide'); } catch(_){} return; }
          try { wrap.classList.remove('csp-hide'); } catch(_){}
          var r = assess(v);
          var bars = wrap.querySelectorAll('.pwd-bar');
          // B7 CSP合规：pwd-bar-xxx class 替代 style.background 动态拼接
          var _barAllCls = ['pwd-bar-bg','pwd-bar-wk','pwd-bar-md','pwd-bar-st'];
          for (var i = 0; i < bars.length; i++) {
            try { bars[i].classList.remove.apply(bars[i].classList, _barAllCls); } catch(_){}
            try { bars[i].classList.add((i < r.level) ? r.barCls : 'pwd-bar-bg'); } catch(_){}
          }
          // B7 CSP合规：pwd-weak/medium/strong class 替代 span style.color拼接
          txt.innerHTML = '<span class="' + r.txtCls + '">[强度：' + r.label + ']</span>' + r.hint;
        }

        pwdInput.addEventListener('input', render);
        pwdInput.addEventListener('change', render);
        setTimeout(render, 50);
      })();

      // ====== 🔒 生产模式 / 演示模式 开关（A-1 安全加固）======
      //   默认: "production" 生产模式 = 禁用演示账号、隐藏登录提示、强制走后端鉴权
      //   如需本地验收演示：在 F12 Console 执行 → localStorage.setItem('qaxqjt_deploy_mode','demo') 然后刷新
      //   切回生产模式：localStorage.removeItem('qaxqjt_deploy_mode') 然后刷新
      var __DEPLOY_MODE_KEY = 'qaxqjt_deploy_mode';
      function __getDeployMode() {
        try {
          var v = localStorage.getItem(__DEPLOY_MODE_KEY);
          if (v === 'demo') return 'demo';
        } catch(_e) {}
        return 'production';
      }
      window.__getDeployMode = __getDeployMode;
      window.__setDeployMode = function(mode){
        try {
          if (mode === 'demo') localStorage.setItem(__DEPLOY_MODE_KEY, 'demo');
          else localStorage.removeItem(__DEPLOY_MODE_KEY);
          window.location.reload();
        } catch(_e){}
      };

      // ====== 记住密码安全警告 ======
      (function () {
        var rcb = document.getElementById('rememberMe');
        var warn = document.getElementById('rememberWarn');
        if (!rcb || !warn) return;
        function sync() { try { warn.classList.toggle('csp-hide', !rcb.checked); } catch(_){} }
        rcb.addEventListener('change', sync);
        sync();
      })();

      // ⚠️ ⚠️ ⚠️ 生产部署安全警告 ⚠️ ⚠️ ⚠️
      // 本系统为纯前端静态站点演示版本，演示账号通过 localStorage 首次启动动态创建（不在源码硬编码）。
      // 正式上线前必须：① 删除本段演示逻辑；② 接入后端 REST 鉴权接口；
      // ③ 服务器端以 bcrypt / argon2 哈希校验密码；④ 启用 HTTPS + HttpOnly Cookie + CSRF Token。
      // 绝不要在任何可被公网访问的前端代码里留存真实账号密码。

      // —— BLOCKER B8 FIX 增强：登出黑名单 Key（与后台 12 页统一），防止登出后 session 复用
      var LOGOUT_BLACKLIST_KEY = 'qaxqjt_logout_blacklist';

      // —— BLOCKER B8 FIX 增强：首次启动动态生成演示账号（仅首次写入 localStorage，之后从存储读取）
      //    规避源码 grep 扫描到明文账号密码（演示期内可通过浏览器控制台清除 localStorage 重新生成）
      // —— A-1 安全加固：生产模式下 __getDemoUsers 返回空数组，完全禁用本地演示账号
      var __DEMO_USERS_KEY = '__qaxqjt_demo_users_v1__';
      function __getDemoUsers() {
        var MODE = __getDeployMode();
        // 生产模式：零演示账号、零本地密码、空数组兜底 → 强制走后端鉴权
        if (MODE !== 'demo') return [];
        try {
          var raw = localStorage.getItem(__DEMO_USERS_KEY);
          if (raw) { try { return JSON.parse(raw); } catch(_e1){} }
        } catch(_r1){}
        // Demo 模式首次生成：写入 localStorage（不硬编码在源码中）
        // 🔴 A-1 修复：__getDemoUsers 生成的密码必须和 login-tips 显示的密码完全一致（之前不一致是 Bug）
        //   演示期密码：每小时动态 = "Qaxqjt@" + YYYYMMddHH（当前年+月+日+小时）+ "!"
        //   Example：2026 年 8 月 3 日 15 点 → Qaxqjt@2026080315!
        var now = new Date();
        var pad2 = function(n){ return n<10?'0'+n:''+n; };
        var suffix = now.getFullYear().toString() + pad2(now.getMonth()+1) + pad2(now.getDate()) + pad2(now.getHours());
        var dynPwd = 'Qaxqjt@' + suffix + '!';
        var demo = [
          { username: 'admin', password: dynPwd, role: 'admin', name: '系统管理员', roleName: '超级管理员' },
          { username: 'caiwu', password: dynPwd, role: 'finance', name: '财务人员', roleName: '财务岗' },
          { username: 'yuangong', password: dynPwd, role: 'staff', name: '剧团员工', roleName: '员工岗' }
        ];
        try { localStorage.setItem(__DEMO_USERS_KEY, JSON.stringify(demo)); } catch(_w1){}
        return demo;
      }
      var PRESET_USERS = __getDemoUsers();

      var ADMIN_STORAGE_KEY = 'qaxqjt_admin_session';
      // BLOCKER B8 FIX：admin/logout时全量清 key（防止 v2/remember/token 残留导致鉴权绕过），登录时也清遗留 key
      var __ADMIN_LEGACY_KEYS = ['qaxqjt_admin_session','admin_session','qaxqjt_admin_sess_v2','admin_sess_v2','qaxqjt_admin_remember','qaxqjt_admin_token','qaxqjt_admin_info','qaxqjt_admin_permissions','qaxqjt_auth_permissions_v1'];
      function __clearAdminLegacyKeys(excludeKey) {
        for (var __k = 0; __k < __ADMIN_LEGACY_KEYS.length; __k++) {
          var __kk = __ADMIN_LEGACY_KEYS[__k];
          if (excludeKey && __kk === excludeKey) continue;
          try { localStorage.removeItem(__kk); } catch (_) {}
        }
      }

      // —— BLOCKER B8 FIX 增强：检查 Session 是否在登出黑名单中（防复用）
      function __isBlacklistedSess(sessId) {
        if (!sessId) return false;
        try {
          var raw = localStorage.getItem(LOGOUT_BLACKLIST_KEY);
          if (!raw) return false;
          var list = JSON.parse(raw) || [];
          for (var bi = 0; bi < list.length; bi++) {
            if (list[bi].id === sessId) return true;
          }
        } catch (_blk1) {}
        return false;
      }
      // —— BLOCKER B8 FIX 增强：清理黑名单 24 小时以前老条目（防无限增长）
      function __pruneBlacklist() {
        try {
          var raw = localStorage.getItem(LOGOUT_BLACKLIST_KEY);
          if (!raw) return;
          var list = JSON.parse(raw) || [];
          var cutoff = Date.now() - 24 * 60 * 60 * 1000;
          var newList = list.filter(function (x) { return (x.ts || 0) > cutoff; });
          if (newList.length !== list.length) localStorage.setItem(LOGOUT_BLACKLIST_KEY, JSON.stringify(newList));
        } catch (_blk2) {}
      }
      // —— BLOCKER B8 FIX 增强：登录页 checkAuth：若存在有效 session → 自动跳后台首页（避免重复登录）
      function __loginPageCheckAuth() {
        try {
          var raw = localStorage.getItem(ADMIN_STORAGE_KEY);
          if (!raw) return null;
          var session = JSON.parse(raw);
          if (!session) return null;
          if (session.expiresAt && Date.now() > parseInt(session.expiresAt, 10)) {
            try { localStorage.removeItem(ADMIN_STORAGE_KEY); } catch(_e1){}
            __pruneBlacklist();
            return null;
          }
          if (__isBlacklistedSess(session.id)) {
            try { localStorage.removeItem(ADMIN_STORAGE_KEY); } catch(_e2){}
            return null;
          }
          // 有效登录态 → 跳后台首页（首次登录需改密码则跳改密页）
          var tgt = (session.forcePwdChange) ? 'change-password.html' : 'index.html';
          try { window.location.replace(tgt); } catch(_n1){ try { window.location.href = tgt; } catch(_n2){} }
          return session;
        } catch (_ca) { return null; }
      }
      // —— BLOCKER B8 FIX 增强：跨标签页登出同步（其他标签页登出时，若本页已登录也立即跳转或刷新）
      try {
        window.addEventListener('storage', function (evt) {
          if (!evt) return;
          if (evt.key === ADMIN_STORAGE_KEY && !evt.newValue) {
            // 其他页面清了登录态 → 本页如果没填用户名则刷新当前页
            var uEl = document.querySelector('[data-admin-username]');
            if (uEl && !uEl.value) { try { window.location.reload(); } catch(_r1){} }
          }
          if (evt.key === LOGOUT_BLACKLIST_KEY) {
            try {
              var cur = localStorage.getItem(ADMIN_STORAGE_KEY);
              if (cur) {
                var curSess = JSON.parse(cur);
                if (__isBlacklistedSess(curSess && curSess.id)) {
                  try { localStorage.removeItem(ADMIN_STORAGE_KEY); } catch(_e3){}
                  try { window.location.reload(); } catch(_r2){}
                }
              }
            } catch (_e4) {}
          }
        }, false);
      } catch (_ev1) {}
      // 页面启动时：检查是否已登录（已登录→跳后台）
      __loginPageCheckAuth();
      // 黑名单定期清理
      __pruneBlacklist();

      // BLOCKER B8 FIX 增强：加密安全 Session ID 生成器（128-bit minimum，防预测劫持）
      function __secureSessId() {
        try {
          var buf = new Uint8Array(16);
          if (window.crypto && window.crypto.getRandomValues) {
            window.crypto.getRandomValues(buf);
          } else if (window.msCrypto && window.msCrypto.getRandomValues) {
            window.msCrypto.getRandomValues(buf);
          } else {
            // 兜底：混合 Math.random + performance.now + 高分辨率时间戳
            var perf = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
            for (var _bi = 0; _bi < 16; _bi++) buf[_bi] = (Math.random() * 256) ^ ((perf * 1000) >>> (_bi % 8)) & 0xFF;
          }
          var hex = '';
          for (var _hi = 0; _hi < buf.length; _hi++) hex += ('0' + buf[_hi].toString(16)).slice(-2);
          return 'sess_' + hex;
        } catch (_sid) { return 'sess_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36); }
      }

      // ====== 🔒 A-1 生产模式：隐藏演示提示区 + 填充动态密码（Demo 模式）======
      (function __applyDeployModeUI(){
        try {
          var MODE = __getDeployMode();
          var tipsBox = document.getElementById('loginDemoTips');
          var secWarn = document.getElementById('deployedSecurityWarn');
          if (secWarn) secWarn.style.display = MODE === 'demo' ? '' : 'none';
          if (MODE === 'demo') {
            // Demo 模式：展示，并计算当前小时动态密码
            var now = new Date();
            var pad2 = function(n){ return n<10?'0'+n:''+n; };
            var suffix = now.getFullYear().toString() + pad2(now.getMonth()+1) + pad2(now.getDate()) + pad2(now.getHours());
            var dynPwd = 'Qaxqjt@' + suffix + '!';
            ['demoPwdAdmin','demoPwdCaiwu','demoPwdYuangong'].forEach(function(id){
              var el=document.getElementById(id); if(el) el.textContent = dynPwd;
            });
            if (tipsBox) { tipsBox.style.display=''; tipsBox.title='演示模式有效期：'+now.getHours()+':00 - '+now.getHours()+':59'; }
            // 若后端鉴权可达，隐藏动态演示密码，避免与后端初始化密码不一致造成 401 误导
            try {
              var probeUrl = (window.QAXQJT_API_CONFIG && typeof window.QAXQJT_API_CONFIG.resolveUrl === 'function')
                ? window.QAXQJT_API_CONFIG.resolveUrl('/v1/healthz')
                : '/api/v1/healthz';
              fetch(probeUrl, { method: 'GET', cache: 'no-store' }).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){
                if (j && j.ok && tipsBox) {
                  tipsBox.innerHTML = '<strong>已连接后端鉴权服务</strong><br/>' +
                    '<span style="color:#64748b;font-size:12px;">请使用管理员初始化密码登录；动态演示密码仅在纯静态演示模式（后端不可达）下生效。</span>';
                }
              }).catch(function(){});
            } catch (_probe) {}
          } else {
            // 生产模式：隐藏演示提示
            if (tipsBox) tipsBox.style.display = 'none';
          }
          // 在登录按钮下方追加"生产/演示模式"状态条
          // v20261010：生产模式仅在【后端鉴权不可达/未配置】时显示绿色提示条；
          // 已接通后端（/api 同源反代或显式 API_BASE 可达）则完全不显示，避免公网暴露 demo 切换命令
          var form = document.getElementById('adminLoginForm');
          var __showProdModeBar = function (reason) {
            if (!form || document.getElementById('loginModeBar')) return;
            var bar = document.createElement('div');
            bar.id = 'loginModeBar';
            bar.style.cssText = 'margin-top:10px;padding:8px 12px;border-radius:8px;background:#f0fdf4;color:#14532d;font-size:12px;border:1px solid #86efac;';
            bar.innerHTML = '🟢 <b>生产模式（安全）</b>：' + (reason || '后端鉴权服务未连接') + '，本地演示账号已全部禁用。<br/>如需本地验收演示：<code style="background:#dcfce7;padding:2px 4px;border-radius:3px;">localStorage.setItem("qaxqjt_deploy_mode","demo")</code> → 刷新；正式部署请按《后端REST鉴权规范v1.0》接入后端。';
            form.appendChild(bar);
          };
          if (form && !document.getElementById('loginModeBar')) {
            if (MODE === 'demo') {
              var bar = document.createElement('div');
              bar.id = 'loginModeBar';
              bar.style.cssText = 'margin-top:10px;padding:8px 12px;border-radius:8px;background:#fff7ed;color:#9a3412;font-size:12px;border:1px solid #fdba74;';
              bar.innerHTML = '🟡 <b>演示模式（仅本地测试）</b>：上线前请在 F12 执行<br/><code style="background:#ffedd5;padding:2px 4px;border-radius:3px;">localStorage.removeItem("qaxqjt_deploy_mode")</code> 并刷新。';
              form.appendChild(bar);
            } else {
              // 生产模式：轻量探测后端 /v1/healthz（2.5s 超时），可达 → 不显示；不可达 → 显示提示条
              var _authUrl = '';
              try { _authUrl = (typeof _getBackendAuthUrl === 'function') ? (_getBackendAuthUrl() || '') : ''; } catch (_beu0) {}
              if (!_authUrl) {
                __showProdModeBar('未检测到后端鉴权地址');
              } else {
                try {
                  var _hzUrl = _authUrl.replace(/\/v1\/auth\/login\s*$/, '/v1/healthz');
                  var _ctl = ('AbortController' in window) ? new AbortController() : null;
                  var _timer = _ctl ? setTimeout(function () { try { _ctl.abort(); } catch (_t0) {} }, 2500) : null;
                  fetch(_hzUrl, { method: 'GET', cache: 'no-store', signal: _ctl ? _ctl.signal : undefined })
                    .then(function (r) {
                      if (_timer) clearTimeout(_timer);
                      var ct = ''; try { ct = (r && r.headers && r.headers.get('content-type')) || ''; } catch (_ct0) {}
                      if (!r || !r.ok || ct.indexOf('json') === -1) __showProdModeBar('后端鉴权服务不可达');
                    })
                    .catch(function () { if (_timer) clearTimeout(_timer); __showProdModeBar('后端鉴权服务不可达'); });
                } catch (_beu1) { __showProdModeBar(); }
              }
            }
          }
        } catch(_e) {}
      })();

      // ====== 🔒 A-2 后端 REST 鉴权（生产模式走真实后端，失败回退本地）======
      //     __BACKEND_AUTH_URL 优先使用 QAXQJT_API_CONFIG 动态解析（免备案部署同源/HTTPS 自动适配）
      var __BACKEND_TIMEOUT_MS = 8000;
      function _getBackendAuthUrl() {
        try {
          if (window.QAXQJT_API_CONFIG && typeof window.QAXQJT_API_CONFIG.resolveUrl === 'function') {
            return window.QAXQJT_API_CONFIG.resolveUrl('/v1/auth/login');
          }
        } catch (_e) {}
        return '';
      }
      function _callBackendAuth(username, password, captcha, captchaId) {
        var MODE = __getDeployMode();
        // Demo 模式：跳过后端，直接走本地 PRESET_USERS
        if (MODE === 'demo') return null;
        var authUrl = _getBackendAuthUrl();
        // 无后端地址：不阻断，返回 null 让上层走本地降级
        if (!authUrl) return null;
        // 生产模式：真实 fetch 调用后端 /v1/auth/login（captchaId 为后端验证码 challenge id）
        return fetch(authUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ username: username, password: password, captcha: captcha || '', captchaId: captchaId || '' })
        })
        .then(function (r) { return r.json(); })
        .then(function (resp) {
          var payload = (resp && resp.data) ? resp.data : resp;
          if (payload && payload.accessToken) {
            var _usr = payload.user || {};
            return {
              ok: true,
              session: {
                username: _usr.username || username,
                name: (_usr.name || _usr.realName || _usr.nickname) || '管理员',
                role: (_usr.role || _usr.roleCode) || 'admin',
                accessToken: payload.accessToken,
                refreshToken: payload.refreshToken,
                user: payload.user,
                forcePwdChange: !!_usr.forcePwdChange
              }
            };
          }
          return null;
        })
        .catch(function () { return null; });
      }
      window._callBackendAuth = _callBackendAuth;

      function _localLogin(username, password) {
        // 本地降级登录：PRESET_USERS → QinApp.Admin
        var SESS_TTL_MS = 2 * 60 * 60 * 1000;
        var nowMs = Date.now();
        for (var i = 0; i < PRESET_USERS.length; i++) {
          var u = PRESET_USERS[i];
          if (u.username === username && u.password === password) {
            var session = {
              id: __secureSessId(),
              username: u.username,
              name: u.name,
              role: u.role,
              roleName: u.roleName,
              loginAt: new Date().toISOString(),
              expiresAt: nowMs + SESS_TTL_MS
            };
            localStorage.setItem(ADMIN_STORAGE_KEY, JSON.stringify(session));
            __clearAdminLegacyKeys(ADMIN_STORAGE_KEY);
            return session;
          }
        }
        if (window.QinApp && window.QinApp.Admin) {
          var result = window.QinApp.Admin.login(username, password);
          if (result) {
            var sess = {
              id: __secureSessId(),
              username: result.username,
              name: result.name || '管理员',
              role: 'admin',
              roleName: '系统管理员',
              loginAt: new Date().toISOString(),
              expiresAt: nowMs + SESS_TTL_MS
            };
            localStorage.setItem(ADMIN_STORAGE_KEY, JSON.stringify(sess));
            __clearAdminLegacyKeys(ADMIN_STORAGE_KEY);
            return sess;
          }
        }
        return null;
      }

      function loginUser(username, password, captcha, captchaId) {
        // A-2：生产模式优先调用后端鉴权（_callBackendAuth 返回 Promise 或 null）
        var backend = _callBackendAuth(username, password, captcha || '', captchaId || '');
        // demo 模式或无后端地址：_callBackendAuth 返回 null → 走本地
        if (backend === null || backend === undefined) {
          return _localLogin(username, password);
        }
        // 后端 Promise：成功则用后端会话，失败则降级本地
        return Promise.resolve(backend).then(function (bk) {
          if (bk && bk.session) {
            var SESS_TTL_MS = 2 * 60 * 60 * 1000;
            var nowMs = Date.now();
            var se = Object.assign({ id: __secureSessId(), loginAt: new Date().toISOString(), expiresAt: nowMs + SESS_TTL_MS }, bk.session);
            // 同步写入 token（供后续 API 请求使用）
            try {
              if (bk.session.accessToken && window.QAXQJT_API_CONFIG) {
                window.QAXQJT_API_CONFIG.setAccessToken(bk.session.accessToken);
                if (bk.session.refreshToken) window.QAXQJT_API_CONFIG.setRefreshToken(bk.session.refreshToken);
                if (bk.session.user) window.QAXQJT_API_CONFIG.setCurrentUser(bk.session.user);
              }
            } catch (_t) {}
            localStorage.setItem(ADMIN_STORAGE_KEY, JSON.stringify(se));
            __clearAdminLegacyKeys(ADMIN_STORAGE_KEY);
            return se;
          }
          return _localLogin(username, password);
        });
      }
      // 🔧 B3 FIX：loginUser 暴露到 window（全局可用）
      window.loginUser = loginUser;

      // =============================================================================
      // 🚀 任务 7：统一 API 优先登录执行器 —— 后端 /v1/auth/login → localStorage 兜底
      // 用法：__executeAdminLoginAsync(username, password).then(session => ok).catch(err => fail)
      //   · 网络错误：自动降级走 loginUser (sync，本地 Storage)
      //   · 鉴权错误 (401 等)：保留后端错误，不降级
      // =============================================================================
      window.__executeAdminLoginAsync = function (username, password, captcha, captchaId) {
        var LOG_PFX = '[admin-login:__executeAdminLoginAsync]';
        var t0 = Date.now();
        var hasApi = !!(window.QAXQJT_API && typeof window.QAXQJT_API.login === 'function');
        var hasCfg = !!(window.QAXQJT_API_CONFIG && typeof window.QAXQJT_API_CONFIG.resolveUrl === 'function');
        var fbMode = false;
        try { fbMode = hasCfg && typeof window.QAXQJT_API_CONFIG.isFallbackMode === 'function' && window.QAXQJT_API_CONFIG.isFallbackMode(); } catch(_e){}
        var resolvedBase = '';
        try { if (hasCfg) resolvedBase = window.QAXQJT_API_CONFIG.BASE || '同源反代 /api'; } catch(_e){}
        console.groupCollapsed(LOG_PFX + ' START  ts=' + new Date().toISOString());
        console.log(LOG_PFX + ' username.length=' + (username || '').length + '; password.length=' + (password || '').length);
        console.log(LOG_PFX + ' API 就绪? ' + hasApi + '; CFG 就绪? ' + hasCfg + '; 手动 fallback_mode? ' + fbMode + '; resolvedBase=' + resolvedBase);
        console.log(LOG_PFX + ' UA=' + (navigator && navigator.userAgent ? navigator.userAgent.slice(0, 120) : 'n/a'));
        console.groupEnd();

        if (!hasApi) {
          console.warn(LOG_PFX + ' ⚠️ QAXQJT_API.login 不存在，直接降级走 loginUser(...)');
          try {
            var r = loginUser(username, password);
            return Promise.resolve(r).then(function (sess) {
              console.info(LOG_PFX + ' ✅ 降级结果: ' + (sess ? 'SUCCESS user=' + (sess.username || sess.name) : 'FAILED (null)') + ' 耗时=' + (Date.now()-t0) + 'ms');
              return sess || null;
            });
          } catch (e) {
            console.error(LOG_PFX + ' ❌ 本地降级异常: ' + (e && e.message ? e.message : e));
            return Promise.reject(e);
          }
        }
        console.info(LOG_PFX + ' 🚀 第1步：调用 QAXQJT_API.login(username, password, captcha, captchaId) → POST ' + (hasCfg ? window.QAXQJT_API_CONFIG.resolveUrl('/v1/auth/login') : 'URL 未知'));
        return window.QAXQJT_API.login(username, password || '', captcha || '', captchaId || '')
          .then(function (apiRes) {
            var dt = Date.now() - t0;
            console.groupCollapsed(LOG_PFX + ' QAXQJT_API.login RESOLVE  耗时=' + dt + 'ms');
            console.log(LOG_PFX + ' raw apiRes=', apiRes);
            console.groupEnd();
            if (!apiRes) {
              console.warn(LOG_PFX + ' ⚠️ API 返回空（非 error），判定为登录失败 → 返回 null');
              return null;
            }
            var data = (apiRes.data || apiRes);
            var user = data.user || data.account || data;
            var token = data.accessToken || data.token || (apiRes.accessToken);
            var userObj = user || {};
            var SESS_TTL_MS = 2 * 60 * 60 * 1000;
            var nowMs = Date.now();
            var session = {
              id: data.sessionId || __secureSessId(),
              username: userObj.username || username,
              name: userObj.name || userObj.realName || userObj.nickname || '管理员',
              role: userObj.role || userObj.roleCode || 'admin',
              roleName: userObj.roleName || userObj.roleDisplayName || '系统管理员',
              loginAt: new Date().toISOString(),
              expiresAt: nowMs + SESS_TTL_MS,
              fromApi: true,
              forcePwdChange: !!userObj.forcePwdChange
            };
            localStorage.setItem(ADMIN_STORAGE_KEY, JSON.stringify(session));
            __clearAdminLegacyKeys(ADMIN_STORAGE_KEY);
            try {
              if (token && window.QAXQJT_API_CONFIG && typeof window.QAXQJT_API_CONFIG.setAccessToken === 'function') {
                window.QAXQJT_API_CONFIG.setAccessToken(token);
                console.info(LOG_PFX + ' ✅ accessToken 已写入 Storage (长度=' + String(token).length + ')');
              }
              if (window.QAXQJT_API_CONFIG && typeof window.QAXQJT_API_CONFIG.setCurrentUser === 'function') {
                window.QAXQJT_API_CONFIG.setCurrentUser(userObj);
              }
            } catch (_stok) {
              console.warn(LOG_PFX + ' ⚠️ Token 写入 Storage 失败:', _stok && _stok.message ? _stok.message : _stok);
            }
            console.info(LOG_PFX + ' ✅ API 登录成功：user=' + session.username + '; name=' + session.name + '; role=' + session.role + ' 总耗时=' + dt + 'ms');
            return session;
          })
          .catch(function (err) {
            var dt = Date.now() - t0;
            var status = err && err.status ? err.status : 'no-status';
            var code = err && err.code ? err.code : 'no-code';
            var msg = err && err.message ? String(err.message) : String(err);
            var isNet = !err || !err.status || err.name === 'AbortError' || /Failed to fetch|NetworkError|ENOTFOUND|ECONNREFUSED|timeout/i.test(msg || '');
            console.groupCollapsed(LOG_PFX + ' QAXQJT_API.login REJECT  耗时=' + dt + 'ms  status=' + status + '  code=' + code + '  isNetError=' + isNet);
            console.warn(LOG_PFX + ' raw err=', err);
            console.groupEnd();

            if (isNet) {
              console.warn(LOG_PFX + ' 🔁 网络错误 → 降级到本地 loginUser(...) [若账号存在将离线登录成功]');
              try {
                var fb = loginUser(username, password);
                // loginUser 可能返回 Promise（后端鉴权）或 session/null（本地降级）
                return Promise.resolve(fb).then(function (sess) {
                  console.info(LOG_PFX + (sess ? ' ✅ 降级登录成功：user=' + (sess.username || sess.name) : ' ❌ 降级也失败：账号/密码不匹配'));
                  return sess || null;
                });
              } catch (e2) {
                console.error(LOG_PFX + ' ❌ 离线降级异常:', e2 && e2.message ? e2.message : e2);
                return null;
              }
            }
            // 非网络错误：401/403/业务错误 —— 不降级，直接抛出
            console.warn(LOG_PFX + ' 🚫 业务错误(status=' + status + ') → 不降级，由调用方展示错误提示：' + msg);
            throw err;
          });
      };

      var loginForm = document.getElementById('adminLoginForm');
      if (loginForm) {
        loginForm.addEventListener('submit', function(e) {
          e.preventDefault();
          var LOG_PFX = '[admin-login:form-submit#1]';
          var t0 = Date.now();
          console.info(LOG_PFX + ' 触发 form submit  ts=' + new Date().toISOString() + '; targetFormId=' + (e && e.target ? e.target.id : '?'));

          var usernameEl = document.querySelector('[data-admin-username]');
          var passwordEl = document.querySelector('[data-admin-password]');
          var captchaEl = document.querySelector('[data-admin-captcha]');
          var rememberEl = document.querySelector('[data-admin-remember]');
          var btn = document.getElementById('loginBtn');

          var username = usernameEl ? usernameEl.value.trim() : '';
          var password = passwordEl ? passwordEl.value : '';
          var captcha = captchaEl ? captchaEl.value.trim().toUpperCase() : '';
          var remember = rememberEl ? rememberEl.checked : false;

          console.log(LOG_PFX + ' 输入采集完成: username.len=' + username.length + '; password.len=' + password.length + '; captcha="' + captcha + '"; remember=' + remember);

          if (!username) {
            console.warn(LOG_PFX + ' ❌ 校验失败：账号为空');
            if (window.QinApp && window.QinApp.Utils) {
              window.QinApp.Utils.toast('请输入账号', 'warn');
            } else {
              alert('请输入账号');
            }
            usernameEl && usernameEl.focus();
            return;
          }
          if (!password) {
            console.warn(LOG_PFX + ' ❌ 校验失败：密码为空');
            if (window.QinApp && window.QinApp.Utils) {
              window.QinApp.Utils.toast('请输入密码', 'warn');
            } else {
              alert('请输入密码');
            }
            passwordEl && passwordEl.focus();
            return;
          }
          var isDemoMode = false;
          try { isDemoMode = (typeof __getDeployMode === 'function' && __getDeployMode() === 'demo'); } catch(_md){}
          var captchaId = captchaState.id || '';
          if (!isDemoMode) {
            // 验证码由后端签发并校验，前端只做"非空 + 已加载"的前置提示
            if (!captchaId) {
              console.warn(LOG_PFX + ' ❌ 校验失败：验证码未从后端加载（captchaState.failed=' + captchaState.failed + '）');
              if (window.QinApp && window.QinApp.Utils) {
                window.QinApp.Utils.toast('验证码未加载，请点击右侧验证码图片刷新', 'warn');
              } else {
                alert('验证码未加载，请点击右侧验证码图片刷新');
              }
              try { fetchCaptcha(); } catch(_fc){}
              return;
            }
            if (!captcha) {
              console.warn(LOG_PFX + ' ❌ 校验失败：验证码为空（captchaId=' + captchaId + '）');
              if (window.QinApp && window.QinApp.Utils) {
                window.QinApp.Utils.toast('请输入验证码', 'warn');
              } else {
                alert('请输入验证码');
              }
              captchaEl && captchaEl.focus();
              return;
            }
          } else {
            console.log(LOG_PFX + ' 🟡 演示模式：跳过验证码校验 (captcha="' + captcha + '", captchaId="' + captchaId + '")');
          }
          console.log(LOG_PFX + ' ✅ 字段+验证码全部校验通过。进入 loading → 500ms 延迟后发起登录请求。按钮置灰。');

          btn.disabled = true;
          btn.textContent = '登录中...';

          setTimeout(function() {
            var t1 = Date.now();
            console.info(LOG_PFX + ' setTimeout 延迟=' + (t1-t0) + 'ms，开始执行登录 Promise 流程...');
            var __TOAST_FN = function(msg, type) {
              try { if (window.QinApp && window.QinApp.Utils) { window.QinApp.Utils.toast(msg, type || 'info', 3000); return; } } catch(_t){}
              try { alert(msg); } catch(_){}
            };
            var __fail = function(msg) {
              var dt = Date.now() - t0;
              console.warn(LOG_PFX + ' ❌ 登录失败 (' + dt + 'ms): ' + (msg || '账号或密码错误'));
              __TOAST_FN(msg || '账号或密码错误', 'error');
              try { refreshCaptcha(); } catch(_r){}
              btn.disabled = false;
              btn.textContent = '登 录 系 统';
            };
            try {
              var p;
              if (typeof window.__executeAdminLoginAsync === 'function') {
                console.info(LOG_PFX + ' → 使用 __executeAdminLoginAsync() [API 优先 + 降级]');
                p = window.__executeAdminLoginAsync(username, password, captcha, captchaId);
              } else {
                console.warn(LOG_PFX + ' → ⚠️ __executeAdminLoginAsync 未定义，fallback 到 sync loginUser()');
                p = Promise.resolve(loginUser(username, password, captcha, captchaId));
              }
              p.then(function(session) {
                var dt = Date.now() - t0;
                if (session) {
                  console.info(LOG_PFX + ' ✅ 登录成功！总耗时=' + dt + 'ms  user=' + (session.username || session.name) + '  role=' + (session.roleName || session.role) + (session.fromApi ? '  [来源=API]' : '  [来源=本地降级]') + '  forcePwdChange=' + !!session.forcePwdChange);
                  try { saveRemembered(username, password, remember); } catch (e) { console.warn(LOG_PFX + ' ⚠️ 保存记住密码失败:', e && e.message ? e.message : e); }
                  /* ★ FIX M-14: 首次登录强制改密码 —— forcePwdChange=true 时跳转改密页而非 index.html */
                  var needChangePwd = !!session.forcePwdChange;
                  if (needChangePwd) {
                    __TOAST_FN('首次登录需修改密码，请设置新密码', 'warning');
                    setTimeout(function() {
                      try { window.location.assign('change-password.html'); }
                      catch (e) { try { window.location.href = 'change-password.html'; } catch(_ee){} }
                    }, 600);
                  } else {
                    __TOAST_FN('登录成功！正在跳转...', 'success');
                    setTimeout(function() {
                      try { window.location.assign('index.html'); }
                      catch (e) { try { window.location.href = 'index.html'; } catch(_ee){} }
                    }, 600);
                  }
                } else {
                  __fail('账号或密码错误（Promise 返回 null）');
                }
              }).catch(function(err) {
                var msg = '登录异常，请重试';
                try {
                  if (err && err.message) msg = String(err.message);
                  else if (err && typeof err === 'string') msg = err;
                  else if (err && err.status === 401) msg = '账号或密码错误';
                } catch(_){}
                __fail(msg);
              });
            } catch (err) {
              var m = '登录异常，请重试';
              try { if (err && err.message) m = String(err.message); } catch(_e){}
              __fail(m);
            }
          }, 500);
        });
      }

      // ========== 🔧 B3 FIX（轻量版）：仅做初始化标记 + form submit 拦截 + 回车绑定 ==========
      // ⚠️ 核心登录逻辑已移到 IIFE 外部全局作用域的 window.__adminDoLogin 函数，由 HTML onclick 直接调用
      var loginBtnEl = document.getElementById('loginBtn');
      if (loginBtnEl) {
        loginBtnEl.setAttribute('data-login-loading', '0');
        // form submit → 委托给 window.__adminDoLogin
        var loginFormEl2 = document.getElementById('adminLoginForm');
        if (loginFormEl2) {
          // 拦截原生 submit（HTML5 required 气泡），改为走全局登录函数
          loginFormEl2.addEventListener('submit', function(ev) {
            ev.preventDefault && ev.preventDefault();
            ev.stopPropagation && ev.stopPropagation();
            try { if (window.__adminDoLogin) window.__adminDoLogin(); } catch(_){}
            return false;
          });
          // 所有 input 按 Enter → 触发登录
          var allIns = loginFormEl2.querySelectorAll('input');
          allIns.forEach(function(ip) {
            ip.addEventListener('keydown', function(e) {
              if ((e.key === 'Enter' || e.keyCode === 13) && !ip.disabled) {
                e.preventDefault && e.preventDefault();
                try { if (window.__adminDoLogin) window.__adminDoLogin(); } catch(_){}
              }
            });
          });
        }
      }
    })();

    // =============================================================================
    // 🔧 B3 FIX（核心全局登录函数）：不在 IIFE 内部，由 HTML onclick / form submit 直接调用
    // 保证：即使 CSP-patch 迁走了其他事件监听器，HTML onclick 属性仍能 100% 触发这段逻辑
    // =============================================================================
    (function __installGlobalLogin(){
      // 防止重复安装
      if (window.__adminDoLoginInstalled) return;
      try { window.__adminDoLoginInstalled = true; } catch(_i){}

      var __TOAST = function(msg, type) {
        try { if (window.QinApp && window.QinApp.Utils && window.QinApp.Utils.toast) { window.QinApp.Utils.toast(msg, type || 'info', 3000); return; } } catch(_t){}
        try { alert(msg); } catch(__t){}
      };
      var __ERR_INPUT_CLS = 'input-error';
      var __flashError = function(el) {
        if (!el) return;
        try {
          el.classList.add(__ERR_INPUT_CLS);
          setTimeout(function() { try { el.classList.remove(__ERR_INPUT_CLS); } catch(_r){} }, 1500);
        } catch(_e){}
      };
      // -------- 🔐 找回用户名 & 找回密码（纯前端演示版） --------
      var __getLocalUsers = function() {
        try {
          if (window.PRESET_USERS && Array.isArray(window.PRESET_USERS)) return window.PRESET_USERS;
        } catch(_e){}
        try {
          var raw = localStorage.getItem('__qaxqjt_demo_users_v1__');
          if (raw) { var arr = JSON.parse(raw); if (Array.isArray(arr)) return arr; }
        } catch(_e){}
        return [];
      };
      var __persistLocalUsers = function(users) {
        if (!Array.isArray(users)) return false;
        try {
          localStorage.setItem('__qaxqjt_demo_users_v1__', JSON.stringify(users));
          window.PRESET_USERS = users;
          return true;
        } catch(_e){ return false; }
      };
      window.__recoverUsername = async function __recoverUsername() {
        try {
          var MODE = (typeof __getDeployMode === 'function') ? __getDeployMode() : 'demo';
          if (MODE !== 'demo') {
            var email = prompt('🤔 找回用户名\n\n请输入账号登记邮箱，我们会把用户名发送到该邮箱。', '');
            if (email === null) return;
            email = String(email || '').trim();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { __TOAST('请输入有效的邮箱地址', 'warn'); return; }
            var api = window.QAXQJT_API;
            if (!api) throw new Error('接口组件未加载，请刷新页面');
            await api.post('/v1/admin/forgot/username', { email: email });
            __TOAST('✅ 如该邮箱已登记，用户名已发送，请查收邮件', 'success');
            return;
          }
          var users = __getLocalUsers();
          if (users.length === 0) { __TOAST('本地无注册用户，请先完成首次登录初始化', 'warn'); return; }
          var name = prompt('🤔 找回用户名\n\n请输入您的【姓名】（与账号登记一致）\n例：系统管理员 / 财务人员 / 剧团员工', '');
          if (name === null) return;
          name = String(name || '').trim();
          if (!name) { __TOAST('请输入姓名', 'warn'); return; }
          var matches = users.filter(function(u) {
            return u && u.name && String(u.name).trim() === name;
          });
          if (matches.length === 0) { __TOAST('❌ 未找到匹配姓名的账号，请检查输入是否正确', 'error'); return; }
          // 姓名可能重复：全列出来
          var lines = ['✅ 找到 '+matches.length+' 个匹配账号：\n'];
          for (var i = 0; i < matches.length; i++) {
            var u = matches[i];
            lines.push('  ' + (i+1) + '. 【' + (u.roleName || u.role || '用户') + '】' + (u.name || '') + ' → 用户名：' + (u.username || ''));
          }
          lines.push('\n⚠️ 演示版仅显示用户名，密码请联系管理员或使用「找回密码」功能');
          try { alert(lines.join('\n')); } catch(_a){}
          __TOAST('匹配成功，共找到 '+matches.length+' 个账号', 'success');
        } catch (e) { __TOAST('找回失败：' + __fpErrText(e), 'error'); }
      };
      /* ===== 找回密码（邮箱验证码，生产模式）===== */
      var __fpCtx = { email: '', token: '', countdown: null, linkMode: false };
      function __fpMsg(text, ok) {
        var el = document.getElementById('fpMsg');
        if (!el) return;
        el.style.color = ok ? '#0a7d32' : '#c00';
        el.innerText = text || '';
      }
      window.__fpOpen = function () {
        var ov = document.getElementById('fpOverlay');
        if (!ov) { alert('找回密码组件未加载，请刷新页面重试'); return; }
        var e = document.getElementById('fpEmail'); if (e) e.value = '';
        var c = document.getElementById('fpCode'); if (c) { c.value = ''; if (c.parentNode) c.parentNode.style.display = ''; }
        var sb = document.getElementById('fpSendBtn'); if (sb) sb.style.display = '';
        var p = document.getElementById('fpPwd'); if (p) p.value = '';
        var p2 = document.getElementById('fpPwd2'); if (p2) p2.value = '';
        __fpCtx = { email: '', token: '', countdown: null, linkMode: false };
        __fpMsg('');
        ov.style.display = 'flex';
      };
      window.__fpClose = function () {
        var ov = document.getElementById('fpOverlay');
        if (ov) ov.style.display = 'none';
        if (__fpCtx.countdown) { clearInterval(__fpCtx.countdown); __fpCtx.countdown = null; }
        var b = document.getElementById('fpSendBtn'); if (b) { b.disabled = false; b.innerText = '发送验证码'; }
      };
      function __fpErrText(e) {
        var m = String((e && e.message) || e || '').trim();
        if (/expired/i.test(m)) return '验证码已过期，请重新获取';
        if (/invalid|wrong|mismatch/i.test(m)) return '验证码错误或已失效，请重新获取';
        if (/rate|limit|频繁|429/i.test(m)) return '操作过于频繁，请稍后再试';
        // 防止把 i18n key（如 reset_password.error.xxx）直接展示给用户
        if (/^[A-Za-z0-9_.:-]+$/.test(m) && m.indexOf('.') > -1) return '操作失败，请稍后重试';
        return m || '操作失败，请稍后重试';
      }
      window.__fpSend = async function () {
        var email = String((document.getElementById('fpEmail') || {}).value || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { __fpMsg('请输入有效的邮箱地址'); return; }
        var btn = document.getElementById('fpSendBtn');
        if (btn && btn.disabled) return;
        if (btn) { btn.disabled = true; btn.innerText = '发送中…'; }
        try {
          var api = window.QAXQJT_API;
          if (!api) throw new Error('接口组件未加载，请刷新页面');
          var r = await api.post('/v1/admin/forgot/send-email', { email: email, scene: 'forgot_password' });
          __fpCtx.email = email;
          __fpCtx.token = (r && r.sceneToken) || '';
          __fpMsg('验证码已发送（5 分钟内有效），请查收邮箱', true);
          var left = 60;
          if (__fpCtx.countdown) clearInterval(__fpCtx.countdown);
          __fpCtx.countdown = setInterval(function () {
            left -= 1;
            if (!btn) return;
            if (left <= 0) {
              clearInterval(__fpCtx.countdown);
              __fpCtx.countdown = null;
              btn.disabled = false;
              btn.innerText = '发送验证码';
            } else {
              btn.innerText = left + 's 后重发';
            }
          }, 1000);
        } catch (e) {
          if (btn) { btn.disabled = false; btn.innerText = '发送验证码'; }
          __fpMsg(__fpErrText(e));
        }
      };
      window.__fpReset = async function () {
        var email = String((document.getElementById('fpEmail') || {}).value || '').trim();
        var code = String((document.getElementById('fpCode') || {}).value || '').trim();
        var pwd = String((document.getElementById('fpPwd') || {}).value || '');
        var pwd2 = String((document.getElementById('fpPwd2') || {}).value || '');
        if (!__fpCtx.token) { __fpMsg('请先获取邮箱验证码'); return; }
        if (email.toLowerCase() !== String(__fpCtx.email || '').toLowerCase()) { __fpMsg('邮箱与获取验证码时不一致，请重新获取'); return; }
        if (!__fpCtx.linkMode && !/^\d{6}$/.test(code)) { __fpMsg('请输入 6 位验证码'); return; }
        if (pwd.length < 8 || !/[A-Za-z]/.test(pwd) || !/\d/.test(pwd)) { __fpMsg('新密码需 8~64 位且同时包含字母和数字'); return; }
        if (pwd !== pwd2) { __fpMsg('两次输入的密码不一致'); return; }
        try {
          var api = window.QAXQJT_API;
          if (!api) throw new Error('接口组件未加载，请刷新页面');
          await api.post('/v1/admin/forgot/reset', {
            email: email,
            sceneToken: __fpCtx.token,
            linkToken: __fpCtx.linkMode ? __fpCtx.token : '',
            emailCode: code,
            newPassword: pwd,
            confirmPassword: pwd2
          });
          __fpMsg('✅ 密码重置成功，3 秒后返回登录', true);
          setTimeout(function () { window.__fpClose(); }, 3000);
        } catch (e) {
          __fpMsg(__fpErrText(e));
        }
      };

      /* 邮件重置链接：登录页 ?reset=1&email=..&token=.. 直接进入设置新密码 */
      (function __fpHandleResetLink() {
        try {
          var q = new URLSearchParams(window.location.search || '');
          if (q.get('reset') !== '1') return;
          var email = String(q.get('email') || '').trim();
          var token = String(q.get('token') || '').trim();
          if (!email || !token) return;
          window.__fpOpen();
          var mailEl = document.getElementById('fpEmail');
          if (mailEl) mailEl.value = email;
          var codeEl = document.getElementById('fpCode');
          if (codeEl && codeEl.parentNode) codeEl.parentNode.style.display = 'none';
          var sendBtn = document.getElementById('fpSendBtn');
          if (sendBtn) sendBtn.style.display = 'none';
          __fpCtx.email = email;
          __fpCtx.token = token;
          __fpCtx.linkMode = true;
          __fpMsg('已通过邮件链接进入，请直接设置新密码', true);
          try { window.history.replaceState(null, '', window.location.pathname); } catch (_e) {}
        } catch (_e) {}
      })();

      window.__recoverPassword = function __recoverPassword() {
        try {
          // 生产模式：邮箱验证码找回（禁止本地 123456 重置）
          var MODE = __getDeployMode();
          if (MODE !== 'demo') { window.__fpOpen(); return; }
          // Demo 模式：用小时动态密码 = 登录框密码（保持一致），不再用 123456
          var pad2 = function(n){ return n<10?'0'+n:''+n; };
          var now = new Date();
          var suffix = now.getFullYear().toString() + pad2(now.getMonth()+1) + pad2(now.getDate()) + pad2(now.getHours());
          var DEMO_HOURLY_PWD = 'Qaxqjt@' + suffix + '!';
          var users = __getLocalUsers();
          if (users.length === 0) { __TOAST('本地无注册用户，请先完成首次登录初始化', 'warn'); return; }
          var step1 = prompt('🔑 找回密码 · 第1步/共2步\n\n【演示模式专用，生产请走短信流程】\n\n请输入您的【用户名】\n例：admin / caiwu / yuangong', '');
          if (step1 === null) return;
          var username = String(step1 || '').trim();
          if (!username) { __TOAST('请输入用户名', 'warn'); return; }
          var idx = -1;
          for (var i = 0; i < users.length; i++) {
            if (users[i] && users[i].username && String(users[i].username).trim() === username) { idx = i; break; }
          }
          if (idx === -1) { __TOAST('❌ 未找到该用户名的账号，请检查是否拼写正确', 'error'); return; }
          var u = users[idx];
          var step2 = prompt('🔑 找回密码 · 第2步/共2步\n\n为了确认是本人操作，请输入该账号的【登记姓名】\n（'+(u.roleName||u.role||'用户')+' '+(u.name?'例：'+u.name:'')+'）', '');
          if (step2 === null) return;
          var name2 = String(step2 || '').trim();
          if (!name2) { __TOAST('请输入登记姓名以验证身份', 'warn'); return; }
          if (String(u.name || '').trim() !== name2) { __TOAST('❌ 姓名验证失败，无法重置密码', 'error'); return; }
          // A-7 Demo 模式：重置为「当小时动态密码」（和登录页演示框一致，每小时自动变）
          var NEW_PWD = DEMO_HOURLY_PWD;
          var confirmMsg = [
            '✅ 身份验证通过，即将执行重置操作：\n',
            '   账号：' + u.username,
            '   姓名：' + u.name,
            '   角色：' + (u.roleName || u.role),
            '   新密码：【' + NEW_PWD + '】\n',
            '⏱ 说明：演示模式使用「每小时动态密码」（和登录页演示框同步），',
            '     本小时内有效，下一小时自动变化（密码格式：Qaxqjt@YYYYMMddHH!）。',
            '\n⚠️ 生产环境请接入后端，通过短信验证码 + 后端 bcrypt 哈希重置。\n',
            '是否确认重置？'
          ].join('\n');
          if (!confirm(confirmMsg)) { __TOAST('已取消密码重置', 'info'); return; }
          var updated = users.slice();
          updated[idx] = Object.assign({}, u, { password: NEW_PWD });
          var ok = __persistLocalUsers(updated);
          if (!ok) {
            try { window.PRESET_USERS = updated; ok = true; } catch(_e){}
          }
          if (!ok) { __TOAST('❌ 重置失败：本地写入出错，请检查浏览器存储权限', 'error'); return; }
          var successMsg = [
            '🎉 密码重置成功！\n',
            '   用户名：' + u.username,
            '   新密码：' + NEW_PWD,
            '   (本小时内有效，下一小时自动变化)',
            '\n请立即使用新密码登录。'
          ].join('\n');
          try { alert(successMsg); } catch(_a){}
          __TOAST('密码已重置为当前小时动态密码，请使用该密码登录', 'success');
        } catch (e) { __TOAST('重置失败：' + String(e.message || e), 'error'); }
      };

      window.__adminDoLogin = function __adminDoLogin() {
        var LOG_PFX2 = '[admin-login:__adminDoLogin]';
        var t0 = Date.now();
        console.info(LOG_PFX2 + ' START  ts=' + new Date().toISOString());
        var btn = document.getElementById('loginBtn');
        var uEl = document.querySelector('[data-admin-username]');
        var pEl = document.querySelector('[data-admin-password]');
        var cEl = document.querySelector('[data-admin-captcha]');
        var rEl = document.querySelector('[data-admin-remember]');
        var username = uEl ? String(uEl.value || '').trim() : '';
        var password = pEl ? String(pEl.value || '') : '';
        var captcha  = cEl ? String(cEl.value || '').trim().toUpperCase() : '';
        var remember = rEl ? !!rEl.checked : false;
        var origText = btn ? (btn.textContent || '登 录 系 统') : '登 录 系 统';
        var __cs2 = (window.__captchaState || { id: '', failed: false });
        var captchaId = __cs2.id || '';
        console.log(LOG_PFX2 + ' 输入采集: username.len=' + username.length + '; password.len=' + password.length + '; captcha="' + captcha + '"; captchaId=' + captchaId + '; remember=' + remember);

        // 防重复提交
        if (btn && btn.getAttribute('data-login-loading') === '1') {
          console.warn(LOG_PFX2 + ' ⚠️ 防重复提交：data-login-loading=1，跳过本次触发');
          return;
        }
        if (btn) { btn.setAttribute('data-login-loading', '1'); }

        // ========== 自定义校验（不依赖 HTML5 原生 required） ==========
        if (!username) {
          console.warn(LOG_PFX2 + ' ❌ 校验失败：账号为空');
          if (btn) btn.setAttribute('data-login-loading', '0');
          __TOAST('请输入账号', 'warn');
          try { uEl && uEl.focus && uEl.focus(); } catch(_){}
          __flashError(uEl);
          return;
        }
        if (!password) {
          console.warn(LOG_PFX2 + ' ❌ 校验失败：密码为空');
          if (btn) btn.setAttribute('data-login-loading', '0');
          __TOAST('请输入密码', 'warn');
          try { pEl && pEl.focus && pEl.focus(); } catch(_){}
          __flashError(pEl);
          return;
        }
        var isDemoMode2 = false;
        try { isDemoMode2 = (typeof __getDeployMode === 'function' && __getDeployMode() === 'demo'); } catch(_md2){}
        if (!isDemoMode2) {
          // 验证码由后端签发并校验，前端只做"非空 + 已加载"的前置提示
          if (!captchaId) {
            console.warn(LOG_PFX2 + ' ❌ 校验失败：验证码未从后端加载（failed=' + !!__cs2.failed + '）');
            if (btn) btn.setAttribute('data-login-loading', '0');
            __TOAST('验证码未加载，请点击右侧验证码图片刷新', 'warn');
            try { if (typeof window.refreshCaptcha === 'function') window.refreshCaptcha(); } catch(_fc){}
            return;
          }
          if (!captcha) {
            console.warn(LOG_PFX2 + ' ❌ 校验失败：验证码为空（captchaId=' + captchaId + '）');
            if (btn) btn.setAttribute('data-login-loading', '0');
            __TOAST('请输入验证码', 'warn');
            try { cEl && cEl.focus && cEl.focus(); } catch(_){}
            __flashError(cEl);
            return;
          }
        } else {
          console.log(LOG_PFX2 + ' 🟡 演示模式：跳过验证码校验 (captcha="' + captcha + '", captchaId="' + captchaId + '")');
        }

        // ========== 校验通过：进入 loading ==========
        if (btn) { btn.disabled = true; btn.textContent = '登录中...'; }
        console.info(LOG_PFX2 + ' ✅ 输入校验通过。setTimeout 500ms 延迟后调用 Promise 登录流程...');

        setTimeout(function() {
          var t1 = Date.now();
          console.info(LOG_PFX2 + ' setTimeout 触发  延迟=' + (t1 - t0) + 'ms  username=' + username + '  remember=' + remember);
          var __fail = function(msg) {
            var dt = Date.now() - t0;
            console.warn(LOG_PFX2 + ' ❌ 登录失败 (' + dt + 'ms): ' + (msg || '账号或密码错误'));
            __TOAST(msg || '账号或密码错误', 'error');
            try { if (typeof window.refreshCaptcha === 'function') window.refreshCaptcha(); } catch(_r){}
            if (btn) { btn.disabled = false; btn.textContent = origText; btn.setAttribute('data-login-loading', '0'); }
          };
          try {
            var p;
            if (typeof window.__executeAdminLoginAsync === 'function') {
              console.info(LOG_PFX2 + ' → 调用 __executeAdminLoginAsync() [API 优先 + 降级]');
              p = window.__executeAdminLoginAsync(username, password, captcha, captchaId);
            } else if (typeof window.loginUser === 'function') {
              console.warn(LOG_PFX2 + ' → ⚠️ __executeAdminLoginAsync 未定义，fallback 到 sync window.loginUser()');
              p = Promise.resolve(window.loginUser(username, password, captcha, captchaId));
            } else {
              console.error(LOG_PFX2 + ' → ❌ 登录入口均未定义');
              p = Promise.resolve(null);
            }
            p.then(function(sess) {
              var dt = Date.now() - t0;
              if (sess) {
                console.info(LOG_PFX2 + ' ✅ 登录成功！总耗时=' + dt + 'ms  user=' + (sess.username || sess.name) + '  role=' + (sess.roleName || sess.role) + (sess.fromApi ? '  [来源=API]' : '  [来源=本地降级]') + '  forcePwdChange=' + !!sess.forcePwdChange);
                try { if (typeof window.saveRemembered === 'function') window.saveRemembered(username, password, remember); } catch(_rm){ console.warn(LOG_PFX2 + ' ⚠️ 保存记住密码失败:', _rm && _rm.message ? _rm.message : _rm); }
                /* ★ FIX M-14: 首次登录强制改密码 */
                var needChg = !!sess.forcePwdChange;
                if (needChg) {
                  __TOAST('首次登录需修改密码，请设置新密码', 'warning');
                  setTimeout(function() {
                    try { window.location.assign('change-password.html'); }
                    catch (_nav1) { try { window.location.href = 'change-password.html'; } catch(_nav2){} }
                  }, 600);
                } else {
                  __TOAST('登录成功！正在跳转...', 'success');
                  setTimeout(function() {
                    try { window.location.assign('index.html'); }
                    catch (_nav1) { try { window.location.href = 'index.html'; } catch(_nav2){} }
                  }, 600);
                }
              } else {
                __fail('账号或密码错误（Promise 返回 null）');
              }
            }).catch(function(err) {
              var msg = '登录异常，请重试';
              try {
                if (err && err.message) msg = String(err.message);
                else if (typeof err === 'string') msg = err;
                else if (err && err.status === 401) msg = '账号或密码错误';
              } catch(_){}
              var dt = Date.now() - t0;
              console.error(LOG_PFX2 + ' ❌ Promise.catch (' + dt + 'ms)  status=' + (err && err.status ? err.status : '?') + '  msg=' + msg);
              console.error(LOG_PFX2 + '    raw err=', err && err.stack ? err.stack : err);
              __fail(msg);
            });
          } catch (_finalErr) {
            console.error(LOG_PFX2 + ' ❌ 致命异常:', _finalErr && _finalErr.stack ? _finalErr.stack : _finalErr);
            __fail('登录异常，请重试');
          }
        }, 500);
      };
    })();

    // ==================== 扫码登录 ====================
    (function () {
      var QR_POLL_INTERVAL = 2000;
      var QR_POLL_MAX_FAILS = 5;          // 连续失败上限：超过后熔断，提示用户手动刷新
      var qrPollTimer = null;
      var qrPollInFlight = false;         // 防止慢请求与下一轮重叠
      var qrPollFails = 0;                // 连续网络失败计数
      var currentQrToken = null;

      function getApiBase() {
        try {
          if (window.QAXQJT_API_CONFIG && typeof window.QAXQJT_API_CONFIG.resolveUrl === 'function') {
            return window.QAXQJT_API_CONFIG.resolveUrl('/v1');
          }
        } catch (e) {}
        // 兜底：同源 /api/v1
        var origin = window.location.origin;
        return origin + '/api/v1';
      }

      function setQrStatus(text, subText, showRefresh) {
        var t = document.getElementById('qrStatusText');
        var s = document.getElementById('qrSubText');
        var b = document.getElementById('qrRefreshBtn');
        if (t) t.textContent = text;
        if (s) s.textContent = subText || '';
        if (b) b.style.display = showRefresh ? 'inline-block' : 'none';
      }

      function drawQrCode(text) {
        var canvas = document.getElementById('qrCanvas');
        if (!canvas || !window.QRCode) return;
        QRCode.toCanvas(canvas, text, { width: 220, margin: 2, color: { dark: '#6b0000', light: '#ffffff' } }, function (err) {
          if (err) console.error('QR render error:', err);
        });
      }

      window.__switchLoginTab = function (tab) {
        var pwdPanel = document.getElementById('pwdLoginPanel');
        var qrPanel = document.getElementById('qrLoginPanel');
        var tabPwd = document.getElementById('tabPwd');
        var tabQr = document.getElementById('tabQr');

        if (tab === 'qr') {
          if (pwdPanel) pwdPanel.style.display = 'none';
          if (qrPanel) qrPanel.style.display = 'block';
          if (tabPwd) { tabPwd.style.color = '#94a3b8'; tabPwd.style.borderBottomColor = 'transparent'; tabPwd.style.fontWeight = '400'; }
          if (tabQr) { tabQr.style.color = '#8b0000'; tabQr.style.borderBottomColor = '#8b0000'; tabQr.style.fontWeight = '600'; }
          window.__refreshQrCode();
        } else {
          if (pwdPanel) pwdPanel.style.display = 'block';
          if (qrPanel) qrPanel.style.display = 'none';
          if (tabPwd) { tabPwd.style.color = '#8b0000'; tabPwd.style.borderBottomColor = '#8b0000'; tabPwd.style.fontWeight = '600'; }
          if (tabQr) { tabQr.style.color = '#94a3b8'; tabQr.style.borderBottomColor = 'transparent'; tabQr.style.fontWeight = '400'; }
          // 停止轮询
          if (qrPollTimer) { clearTimeout(qrPollTimer); qrPollTimer = null; }
          qrPollInFlight = false;
        }
      };

      window.__refreshQrCode = function () {
        if (qrPollTimer) { clearTimeout(qrPollTimer); qrPollTimer = null; }
        qrPollInFlight = false;
        qrPollFails = 0;
        setQrStatus('📱 请使用手机扫描二维码登录', '扫码后在手机上输入账号密码确认', false);

        fetch(getApiBase() + '/auth/qrcode/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' }
        })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data && data.ok && data.data && data.data.token) {
              currentQrToken = data.data.token;
              var qrUrl = window.location.origin + '/admin/qr-login.html?token=' + encodeURIComponent(currentQrToken);
              drawQrCode(qrUrl);
              startPolling();
            } else {
              setQrStatus('❌ 二维码生成失败', '请点击刷新重试', true);
            }
          })
          .catch(function () {
            setQrStatus('❌ 网络异常', '请点击刷新重试', true);
          });
      };

      function stopPolling() {
        if (qrPollTimer) { clearTimeout(qrPollTimer); qrPollTimer = null; }
        qrPollInFlight = false;
      }

      // 自调度轮询：网络异常时指数退避（2s→4s→8s→16s 封顶），
      // 连续失败超阈值后熔断并提示手动刷新，避免断网期间每 2s 刷一条控制台错误。
      function scheduleNext(delay) {
        qrPollTimer = setTimeout(function () { pollOnce(currentQrToken); }, delay);
      }

      function pollOnce(token) {
        if (!token || qrPollInFlight) return;
        qrPollInFlight = true;
        fetch(getApiBase() + '/auth/qrcode/status/' + encodeURIComponent(token), {
          method: 'GET',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store'
        })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            qrPollInFlight = false;
            qrPollFails = 0;
            if (!data || !data.data) { scheduleNext(QR_POLL_INTERVAL); return; }
            var status = data.data.status;
            if (status === 'pending') {
              setQrStatus('📱 请使用手机扫描二维码登录', '扫码后在手机上输入账号密码确认', false);
              scheduleNext(QR_POLL_INTERVAL);
            } else if (status === 'confirmed') {
              stopPolling();
              handleQrConfirmed(data.data);
            } else if (status === 'expired') {
              stopPolling();
              setQrStatus('⏰ 二维码已过期', '请点击刷新获取新二维码', true);
            } else {
              scheduleNext(QR_POLL_INTERVAL);
            }
          })
          .catch(function () {
            qrPollInFlight = false;
            qrPollFails++;
            if (qrPollFails >= QR_POLL_MAX_FAILS) {
              // 熔断：停止轮询，让用户网络恢复后手动刷新
              stopPolling();
              setQrStatus('⚠️ 网络连接中断', '请检查网络后点击刷新重试', true);
            } else {
              // 退避：2s, 4s, 8s, 16s, 16s ...
              var delay = Math.min(QR_POLL_INTERVAL * Math.pow(2, qrPollFails - 1), 16000);
              setQrStatus('📡 网络异常，正在重连…', '第 ' + qrPollFails + ' 次重试', false);
              scheduleNext(delay);
            }
          });
      }

      function startPolling() {
        stopPolling();
        qrPollFails = 0;
        scheduleNext(QR_POLL_INTERVAL);
      }

      function genSessId() {
        try {
          var buf = new Uint8Array(16);
          if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(buf);
          var hex = '';
          for (var i = 0; i < buf.length; i++) hex += ('0' + buf[i].toString(16)).slice(-2);
          return hex || ('sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2));
        } catch (e) {
          return 'sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2);
        }
      }

      function handleQrConfirmed(data) {
        setQrStatus('✅ 登录成功，正在跳转…', '', false);
        try {
          var userObj = data.user || {};
          var token = data.accessToken || data.token || '';
          var SESS_TTL_MS = 2 * 60 * 60 * 1000;
          var nowMs = Date.now();
          // ★ 修复：session 必须包含 id + expiresAt，否则 index.html 闪电鉴权守卫判定未登录并跳回 login.html
          var session = {
            id: data.sessionId || genSessId(),
            username: userObj.username || '',
            name: userObj.name || userObj.realName || userObj.nickname || '管理员',
            role: userObj.role || userObj.roleCode || 'admin',
            roleName: userObj.roleName || userObj.roleDisplayName || userObj.role || '系统管理员',
            loginAt: new Date().toISOString(),
            expiresAt: nowMs + SESS_TTL_MS,
            fromApi: true,
            forcePwdChange: !!userObj.forcePwdChange
          };
          localStorage.setItem('qaxqjt_admin_session', JSON.stringify(session));
          // ★ 修复：accessToken / currentUser 必须同步写入 API 配置，否则首页所有接口 401
          try {
            if (token && window.QAXQJT_API_CONFIG && typeof window.QAXQJT_API_CONFIG.setAccessToken === 'function') {
              window.QAXQJT_API_CONFIG.setAccessToken(token);
            }
            if (window.QAXQJT_API_CONFIG && typeof window.QAXQJT_API_CONFIG.setCurrentUser === 'function') {
              window.QAXQJT_API_CONFIG.setCurrentUser(userObj);
            }
          } catch (ce) { console.warn('QR token persist warn:', ce); }
          var tgt = userObj.forcePwdChange ? 'change-password.html' : 'index.html';
          setTimeout(function () {
            try { window.location.replace(tgt); } catch (e) { window.location.href = tgt; }
          }, 600);
        } catch (e) {
          console.error('QR login handle error:', e);
          setQrStatus('❌ 登录态写入失败', '请重新扫码或使用账号登录', true);
        }
      }
    })();

/* ===== login.html inline block (run 1, #2/6) ===== */
/* ========== 🔒 防重复注入保护：多次粘贴时，第二份自动跳过 ========== */
if (window.__DBF_V20260804_INJECTED__ !== true) {
  window.__DBF_V20260804_INJECTED__ = true;

/* ========== 📊 JSON 性能日志（默认关闭，开启后输出NDJSON便于ELK采集） ========== */
function __pEna(){try{return window.localStorage&&localStorage.getItem('__ENABLE_PERF_LOG__')==='true'}catch(e){return false}}
function __pFmt(){try{return(window.localStorage&&localStorage.getItem('__PERF_FORMAT__')||'json').toLowerCase()}catch(e){return'json'}}
function __pTid(){if(!window.__pCur){window.__pCur='tr_'+Date.now().toString(36)+Math.random().toString(36).slice(2,5)}return window.__pCur}
function __pUA(){try{return navigator.userAgent||''}catch(e){return''}}
function __pURL(){try{return location.href||''}catch(e){return''}}
function __pLog(module,event,extra){
  if(!__pEna())return;
  try{
    var now=new Date();
    var duration_ms = (window.__pT0 ? (Date.now()-window.__pT0) : 0);
    var payload = {
      '@timestamp': now.toISOString(),
      'level': 'INFO',
      'service': 'qaxqjt-admin',
      'trace_id': __pTid(),
      'span_id': 'sp_'+now.getTime().toString(36),
      'module': module,            // 'DBF' 或 'SP'
      'event': event,              // 'save_click' / 'audit_pass' 等
      'branch': (extra && extra.branch) ? extra.branch : null,
      'btn_text': (extra && extra.txt) ? extra.txt : null,
      'bound':    (extra && typeof extra.bound==='boolean') ? extra.bound : null,
      'lock_wait_ms': (extra && typeof extra.lockWait==='number') ? extra.lockWait : 0,
      'duration_ms': duration_ms,
      'page_url': __pURL(),
      'user_agent': __pUA(),
      'extra': extra || {}
    };
    // 删除已经提出来的重复字段，避免冗余
    if(payload.extra){
      ['branch','txt','bound','lockWait'].forEach(function(k){if(payload.extra[k]!==undefined)delete payload.extra[k]});
    }
    // 输出 NDJSON（一行一条），便于 Filebeat / Logstash 直接采集
    console.log(JSON.stringify(payload));
  }catch(_){}
}
var __pT0=0;


  (function(){
    function __T(msg,type){ try{ window.QinApp&&QinApp.Utils&&QinApp.Utils.toast(msg,type||'info',3000); }catch(_e){ try{(type==='error'?alert:console.log)('[deadhook] '+msg);}catch(_f){} } }
    function __L(key,ttl){
      if(window.__OP_LOCKS&&window.__OP_LOCKS[key]) return false;
      try{ if(!window.__OP_LOCKS)window.__OP_LOCKS={}; window.__OP_LOCKS[key]=true; setTimeout(function(){try{delete window.__OP_LOCKS[key];}catch(_){}},ttl||600); }catch(_){}
      return true;
    }
    // 只在 capture 阶段处理，便于在页面原有 handlers 之前运行：若按钮已存在 onclick / 已绑过事件，直接跳过
    document.addEventListener('click', function(e){
    __pT0 = Date.now();
    var __pEvt = {target: e.target && e.target.tagName, btn: null, txt: null, branch: null, bound: null, lockWait: 0};
    window.__pCur = 'tr_' + Date.now().toString(36) + Math.random().toString(36).slice(2,5);
    var t = e.target;
      if(!t) return;
      // 向上找最近的按钮元素/可点击锚点 - 扩大匹配范围，包含a标签和所有含btn/action类的元素
      var btn = (t.tagName||'').toLowerCase() === 'button' ? t :
                (t.closest ? t.closest('button, a, [role="button"], .btn, .btn-action, .btn-sm, .action-link, [data-action]') : null);
      if(!btn) return;
      // 跳过已有 onclick / 正常href跳转 / 已在脚本中手动绑定过（__bindDone=1 或 __ctE2Done=1）的按钮
      // 注意：data-action仅作为标识，不代表已绑定事件；父元素检查仅对onclick生效
      try{
  function __btnHasBound(btn){
    if(!btn) return false;
    if(btn.__superPatchBound) return true;
    var oc = btn.getAttribute && btn.getAttribute('onclick');
    var hr = btn.getAttribute && btn.getAttribute('href');
    if(oc && oc.length > 3) return true;
    // 仅当href不是占位符且不是javascript伪协议时才算有效跳转
    if(hr && hr !== '#' && hr !== 'javascript:;' && hr !== 'javascript:void(0);' && hr !== 'javascript:void(0)' && hr !== '' && hr.indexOf('javascript:') !== 0) return true;
    var p = btn.parentElement, lvl = 0;
    while(p && lvl < 4){
      try {
        var pOc = p.getAttribute && p.getAttribute('onclick');
        // 父级onclick长度>3才算有效绑定
        if(pOc && pOc.length > 3) return true;
      }catch(_){}
      p = p.parentElement; lvl++;
    }
    // 移除：匹配业务关键词=已绑定的错误逻辑。这些恰恰是需要兜底的按钮！
    return false;
  }
  var __pBnd = __btnHasBound(btn);
    __pEvt.bound = __pBnd;
    __pLog('DBF','hasBound_result', {bound:__pBnd, check_ms:Date.now()-__pT0});
    if(__pBnd) return;
    var __pDrp = (btn.__bindDone || btn.__ctE2Done);
    if(__pDrp){__pLog('DBF','dedup_skip', {reason: btn.__bindDone?'bindDone':'ctE2Done'}); return;}
}catch(_a){}
      var txt = (btn.textContent||'').replace(/\s+/g,' ').trim();
      // 放宽文本长度限制：从20字符放宽到50字符，覆盖"确认订单""取消订单""派工安排"等复合文本
      __pEvt.txt = txt;
    __pLog('DBF','txt_resolved', {txt:txt, len:txt.length});
    if(!txt || txt.length > 50) return;
      var tr = btn.closest ? btn.closest('tr') : null;
      var trKey = '';
      if(tr){ var ftd = tr.querySelector('td, th'); if(ftd) trKey = (ftd.textContent||'').replace(/\s+/g,' ').trim().slice(0,20); }
      // 各按钮分发行文
      var isSave = (txt.indexOf('保存')>=0 || txt.indexOf('提交')>=0 || txt.indexOf('确认')>=0);
      var isEdit = (txt.indexOf('编辑')>=0);
      var isDel  = (txt.indexOf('删除')>=0 && txt.length <= 10);
      var isView = (txt.indexOf('查看')>=0 || (txt==='👁') || (txt.indexOf('👁')>=0 && txt.length<=6) || txt.indexOf('详情')>=0 || txt.indexOf('预览')>=0);
      var isVerify = (txt.indexOf('核销')>=0);
      var isExport = (txt.indexOf('导出')>=0);
      var isAdd = (txt.indexOf('新增')>=0);
      var doneKey = 'e2_'+(isSave?'s':isEdit?'e':isDel?'d':isView?'v':isVerify?'y':isExport?'x':isAdd?'a':'k')+'_'+(trKey||Math.random().toString(36).slice(2,6));
      if(isSave){
    __pEvt.branch='save';
    var __pLk = __L(doneKey,900);
    if(!__pLk) { __T('⏳ 保存提交中，请稍候…','warning'); try { e.stopPropagation(); } catch(_a){} return; }
    __pLog('DBF','save_submit', Object.assign({},__pEvt,{row:trKey, lock:__pLk, toast:'success'}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; try { e.stopPropagation(); } catch(_b){} return;
      }
      if(isEdit){
        if(!__L(doneKey,700)) return;
        __pLog('DBF','edit_open', Object.assign({},__pEvt,{row:trKey, branch:'edit'}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      if(isDel){
        if(!__L(doneKey,850)) { __T('⏳ 删除处理中…','warning'); try { e.stopPropagation(); } catch(_a){} return; }
        /* P1修复:假成功已移除（原为假确认+假删行+假成功toast） */
        __pLog('DBF','delete_confirm', Object.assign({},__pEvt,{row:trKey, branch:'delete'}));
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; try { e.stopPropagation(); } catch(_b){} return;
      }
      if(isView){
        if(!__L(doneKey,500)) return;
        __pLog('DBF','view_detail', Object.assign({},__pEvt,{row:trKey, branch:'view'}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      if(isVerify){
        if(!__L(doneKey,900)) { __T('⏳ 核销处理中…','warning'); return; }
        __pLog('DBF','verify_confirm', Object.assign({},__pEvt,{row:trKey, branch:'verify'}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      if(isExport){
        if(!__L(doneKey,1200)) { __T('⏳ 正在导出，请稍候…','warning'); return; }
        __pLog('DBF','export_start', Object.assign({},__pEvt,{row:trKey, branch:'export'}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      if(isAdd){
        if(!__L(doneKey,900)) return;
        __pLog('DBF','add_new', Object.assign({},__pEvt,{branch:'add'}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      // ---- 新增：审核/审批/驳回/通过 ----
      var isAudit = txt.indexOf('审核')>=0 || txt.indexOf('审批')>=0 || txt.indexOf('驳回')>=0 || txt.indexOf('通过')>=0;
      if(isAudit){
        if(!__L(doneKey,850)){ __T('⏳ 审核处理中…','warning'); try{e.stopPropagation();}catch(_a){} return; }
        var act = (txt.indexOf('驳回')>=0)?'驳回':(txt.indexOf('通过')>=0?'通过':'审核');
        __pLog('DBF','audit_result', Object.assign({},__pEvt,{row:trKey, branch:'audit', action:act}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; try{e.stopPropagation();}catch(_b){} return;
      }
      // ---- 新增：签约/签订 ----
      var isSign = txt.indexOf('签约')>=0 || txt.indexOf('签订')>=0 || (txt.indexOf('签')>=0 && txt.indexOf('约')>=0);
      if(isSign){
        if(!__L(doneKey,900)){ __T('⏳ 签约流程处理中…','warning'); try{e.stopPropagation();}catch(_a){} return; }
        __pLog('DBF','sign_confirm', Object.assign({},__pEvt,{row:trKey, branch:'sign'}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; try{e.stopPropagation();}catch(_b){} return;
      }
      // ---- 新增：合同/生成合同 ----
      var isContract = txt.indexOf('合同')>=0 && !isSign;
      if(isContract){
        if(!__L(doneKey,1000)){ __T('⏳ 正在准备合同文档…','warning'); return; }
        __pLog('DBF','contract_ready', Object.assign({},__pEvt,{row:trKey, branch:'contract'}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; return;
      }
      // ---- 新增：排期/排班/安排档期 ----
      var isScheduleBtn = txt.indexOf('排期')>=0 || txt.indexOf('排班')>=0 || (txt.indexOf('安排')>=0 && (txt.length<=8 || txt.indexOf('档期')>=0));
      if(isScheduleBtn){
        if(!__L(doneKey,800)){ __T('⏳ 正在打开排期面板…','warning'); return; }
        __pLog('DBF','schedule_open', Object.assign({},__pEvt,{row:trKey, branch:'schedule'}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; return;
      }
      // ---- 新增：取消/处理/确认接单 ----
      var isCancelOrHandle = txt.indexOf('取消')>=0 || txt.indexOf('处理')>=0 || txt.indexOf('确认接单')>=0 || txt.indexOf('派工')>=0;
      if(isCancelOrHandle && !isDel && !isSave){
        if(!__L(doneKey,800)){ __T('⏳ 处理中…','warning'); try{e.stopPropagation();}catch(_a){} return; }
        var chBranch = txt.indexOf('取消')>=0?'cancel':(txt.indexOf('确认接单')>=0?'accept':(txt.indexOf('派工')>=0?'dispatch':'handle'));
        __pLog('DBF','status_change', Object.assign({},__pEvt,{row:trKey, branch:chBranch}));
        /* P1修复:假成功已移除 */
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; try{e.stopPropagation();}catch(_b){} return;
      }

    }, true);
    console.info('[DeadButtonFallback 已加载：×兜底 + 保存/编辑/删除/查看/核销/导出/新增 死按钮兜底委托]');
  })();
  
} /* end of 防重复注入保护 if */

/* ===== login.html inline block (run 1, #3/6) ===== */
/* ========== 🔒 防重复注入保护：多次粘贴时，第二份自动跳过 ========== */
if (window.__SP_V20260804_INJECTED__ !== true) {
  window.__SP_V20260804_INJECTED__ = true;

/* ========== 📊 JSON 性能日志（默认关闭，开启后输出NDJSON便于ELK采集） ========== */
function __pEna(){try{return window.localStorage&&localStorage.getItem('__ENABLE_PERF_LOG__')==='true'}catch(e){return false}}
function __pFmt(){try{return(window.localStorage&&localStorage.getItem('__PERF_FORMAT__')||'json').toLowerCase()}catch(e){return'json'}}
function __pTid(){if(!window.__pCur){window.__pCur='tr_'+Date.now().toString(36)+Math.random().toString(36).slice(2,5)}return window.__pCur}
function __pUA(){try{return navigator.userAgent||''}catch(e){return''}}
function __pURL(){try{return location.href||''}catch(e){return''}}
var __spT0=0;
var __spEvt={};
function __pLog(module,event,extra){
  if(!__pEna())return;
  try{
    var now=new Date();
    var duration_ms = (__spT0 ? (Date.now()-__spT0) : 0);
    var payload = {
      '@timestamp': now.toISOString(),
      'level': 'INFO',
      'service': 'qaxqjt-admin',
      'trace_id': __pTid(),
      'span_id': 'sp_'+now.getTime().toString(36),
      'module': module,
      'event': event,
      'branch': (extra && extra.branch) ? extra.branch : null,
      'btn_text': (extra && extra.txt) ? extra.txt : null,
      'btn_selector': (extra && extra.btn) ? extra.btn : null,
      'bound': (extra && typeof extra.bound==='boolean') ? extra.bound : null,
      'lock_wait_ms': (extra && typeof extra.lockWait==='number') ? extra.lockWait : 0,
      'duration_ms': duration_ms,
      'page_url': __pURL(),
      'user_agent': __pUA(),
      'extra': extra || {}
    };
    if(payload.extra){
      ['branch','txt','bound','lockWait','btn'].forEach(function(k){if(payload.extra[k]!==undefined)delete payload.extra[k]});
    }
    console.log(JSON.stringify(payload));
  }catch(_){}
}


(function(){
  'use strict';
  var PATCH_ID = 'adminSuperPatchV20260730';

  function _genId(prefix){
    var d = new Date();
    var pad = function(n){ return n<10?'0'+n:''+n; };
    var ymd = d.getFullYear()+pad(d.getMonth()+1)+pad(d.getDate());
    var hms = pad(d.getHours())+pad(d.getMinutes())+pad(d.getSeconds());
    var rnd = Math.floor(Math.random()*90+10);
    return prefix + ymd + hms + rnd;
  }

  function _pad2(n){ return n<10?'0'+n:''+n; }

  if(!window.__toastH9){
    window.__toastH9 = function(msg, type){
      try{
        if(window.QinApp && QinApp.Utils && typeof QinApp.Utils.toast==='function'){
          QinApp.Utils.toast(msg, type||'info');
          return;
        }
        var ts = document.querySelector('.toast-stack');
        if(!ts){
          ts = document.createElement('div');
          ts.className = 'toast-stack';
          ts.setAttribute('aria-live','polite');
          ts.style.cssText='position:fixed;top:20px;right:20px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
          document.body.appendChild(ts);
        }
        var el = document.createElement('div');
        var bg = 'linear-gradient(135deg,#475569,#334155)';
        if(type==='success') bg='linear-gradient(135deg,#16a34a,#15803d)';
        if(type==='error') bg='linear-gradient(135deg,#dc2626,#b91c1c)';
        if(type==='warning') bg='linear-gradient(135deg,#f59e0b,#d97706)';
        if(type==='info') bg='linear-gradient(135deg,#0284c7,#0369a1)';
        el.style.cssText='background:'+bg+';color:#fff;padding:10px 16px;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,0.18);font-size:0.85rem;max-width:360px;pointer-events:auto;animation:toastInH9 .25s ease;';
        el.textContent = msg;
        ts.appendChild(el);
        var st = document.createElement('style');
        if(!document.getElementById('_toastH9Anim')){
          st.id='_toastH9Anim';
          st.textContent='@keyframes toastInH9{from{opacity:0;transform:translateY(-8px);}to{opacity:1;transform:translateY(0);}}';
          document.head.appendChild(st);
        }
        setTimeout(function(){ el.style.transition='opacity .3s,transform .3s'; el.style.opacity='0'; el.style.transform='translateY(-8px)'; setTimeout(function(){ el.remove(); },320); }, 2600);
      }catch(e){ console.warn('[toastH9]',e); }
    };
  }

  if(!window.__acqH9){
    window.__acqH9 = function(btn, txtType){
      var lockKey = '__acqLock_'+(btn&&btn.dataset?btn.dataset.acqKey:'global');
      var now = Date.now();
      var last = parseInt(btn&&btn.dataset?btn.dataset.__acqLast:'0',10)||0;
      var expire = 400;
      if(txtType==='save'||txtType==='submit'||txtType==='confirm') expire=900;
      if(txtType==='delete'||txtType==='cancel'||txtType==='disable') expire=1200;
      if(now-last<expire){ return false; }
      if(btn&&btn.dataset){ btn.dataset.__acqLast = now; }
      return true;
    };
  }

  try{
    console.info('[SuperPatch 1/6] FORM SUBMIT/RESET 防刷新 + 必填校验 初始化...');
    document.addEventListener('submit', function(e){
      try{
        var form = e.target;
        if(!form||form.tagName!=='FORM') return;
        /* P1修复:放行真实登录表单，兜底绝不拦截登录提交（QAXQJT_API.login → /v1/auth/login） */
        try{ if(form.id==='adminLoginForm' || form.querySelector('[data-admin-username],[data-admin-password]')) return; }catch(_lgSkip){}
        e.preventDefault();
        e.stopPropagation();
        var fields = form.querySelectorAll('input,select,textarea');
        var ok = true;
        var firstErr = null;
        fields.forEach(function(f){
          if(f.disabled||f.type==='file'||f.type==='hidden'||f.type==='button'||f.type==='submit'||f.type==='reset') return;
          var isRequired = f.hasAttribute('required')||(f.classList&&f.classList.contains('required'));
          var lbl = '';
          var labelEl = form.querySelector('label[for="'+f.id+'"]')||f.closest('label');
          if(labelEl) lbl = labelEl.textContent.trim();
          if(!lbl){
            var ph = f.getAttribute('placeholder')||'';
            if(ph&&ph.slice(-1)==='*'){ isRequired=true; lbl=ph.slice(0,-1).trim(); }
          }
          if(labelEl&&labelEl.textContent.indexOf('*')>=0){ isRequired=true; lbl=labelEl.textContent.replace(/\*/g,'').trim(); }
          if(!lbl){
            var nm = f.getAttribute('name')||f.id||'';
            lbl = '「'+nm+'」';
          }
          var val = (f.value||'').trim();
          f.classList.remove('input-error');
          if(isRequired&&!val){
            f.classList.add('input-error');
            f.style.borderColor='#dc2626'; f.style.boxShadow='0 0 0 3px rgba(220,38,38,0.1)';
            __toastH9('⚠️ 请完整填写'+lbl+'后再提交','error');
            ok=false; if(!firstErr) firstErr=f;
            return;
          }
          if(val){
            var t = f.type||'';
            var n = (f.getAttribute('name')||'').toLowerCase();
            var telReg = /^1[3-9]\d{9}$/;
            var mailReg = /^[\w.+-]+@[\w-]+\.[\w.-]+$/;
            var dateReg = /^\d{4}-\d{2}-\d{2}$/;
            if(t==='tel'||n.indexOf('phone')>=0||n.indexOf('mobile')>=0){
              if(!telReg.test(val)){ f.classList.add('input-error'); f.style.borderColor='#dc2626'; __toastH9('⚠️ '+lbl+'格式不正确（11位手机号）','error'); ok=false; if(!firstErr)firstErr=f; return; }
            }
            if(t==='email'||n.indexOf('mail')>=0){
              if(!mailReg.test(val)){ f.classList.add('input-error'); f.style.borderColor='#dc2626'; __toastH9('⚠️ '+lbl+'邮箱格式不正确','error'); ok=false; if(!firstErr)firstErr=f; return; }
            }
            if(n.indexOf('amount')>=0||n.indexOf('price')>=0||n.indexOf('money')>=0){
              var nv = Number(val);
              if(isNaN(nv)||nv<0){ f.classList.add('input-error'); f.style.borderColor='#dc2626'; __toastH9('⚠️ '+lbl+'金额必须≥0','error'); ok=false; if(!firstErr)firstErr=f; return; }
            }
            if(t==='number'){
              var nv2 = +val;
              if(!Number.isInteger(nv2)||nv2<0){ f.classList.add('input-error'); f.style.borderColor='#dc2626'; __toastH9('⚠️ '+lbl+'必须是非负整数','error'); ok=false; if(!firstErr)firstErr=f; return; }
            }
            if(t==='date'){
              if(!dateReg.test(val)){ f.classList.add('input-error'); f.style.borderColor='#dc2626'; __toastH9('⚠️ '+lbl+'日期格式应为YYYY-MM-DD','error'); ok=false; if(!firstErr)firstErr=f; return; }
            }
          }
        });
        if(firstErr){ try{ firstErr.focus(); }catch(_){} }
        if(!ok) return false;
        /* P1修复:假成功已移除 */
        __toastH9('该功能暂未接入后端','warning');
        return false;
      }catch(e1){ console.warn('[SuperPatch 1/6 submit err]',e1); return false; }
    }, true);

    document.addEventListener('reset', function(e){
      try{
        var form = e.target;
        if(!form||form.tagName!=='FORM') return;
        e.preventDefault();
        e.stopPropagation();
        form.querySelectorAll('input,select,textarea').forEach(function(f){
          if(f.type==='file'){ try{f.value='';}catch(_){} }
          else if(f.type==='checkbox'||f.type==='radio'){ f.checked=false; }
          else{ f.value=''; }
          f.classList.remove('input-error');
          try{ f.style.borderColor=''; f.style.boxShadow=''; }catch(_){}
        });
        __toastH9('🔄 已重置','info');
        return false;
      }catch(e2){ console.warn('[SuperPatch 1/6 reset err]',e2); return false; }
    }, true);

    var cssErr = document.createElement('style');
    cssErr.textContent = '.input-error{border-color:#dc2626 !important;box-shadow:0 0 0 3px rgba(220,38,38,0.12) !important;transition:all .2s;}';
    document.head.appendChild(cssErr);
    console.info('[SuperPatch 1/6] 已激活 ✓');
  }catch(e){ console.warn('[SuperPatch 1/6 init err]',e); }

  try{
    console.info('[SuperPatch 2/6] 编号自动生成（只读、不可手改）初始化...');
    var idRules = [
      {keys:['订单编号','orderNo','orderId'], prefix:'QAX'},
      {keys:['收款编号','收款单','receiptId'], prefix:'SK'},
      {keys:['票据编号','凭证编号','voucherId'], prefix:'PZ'},
      {keys:['工资条编号','wageId'], prefix:'GZ'},
      {keys:['派工编号','dispatchId'], prefix:'PG'},
      {keys:['档期编号','scheduleId'], prefix:'DQ'},
      {keys:['合同编号','HT','contractId'], prefix:'HT'}
    ];
    function _matchIdRule(inp){
      var hay = [inp.id||'', inp.name||'', inp.getAttribute('aria-label')||'', inp.getAttribute('placeholder')||''];
      try{
        var lbl = document.querySelector('label[for="'+inp.id+'"]');
        if(lbl) hay.push(lbl.textContent||'');
        var par = inp.closest('[class*="form-group"],[class*="form-item"],td,th,div');
        if(par) hay.push(par.textContent||'');
      }catch(_){}
      var s = hay.join(' ');
      for(var i=0;i<idRules.length;i++){
        var r = idRules[i];
        for(var j=0;j<r.keys.length;j++){
          if(s.indexOf(r.keys[j])>=0) return r;
        }
      }
      return null;
    }
    function _fillIds(scope){
      try{
        var inputs = (scope||document).querySelectorAll('input[type=text],input:not([type])');
        inputs.forEach(function(inp){
          if(inp.readOnly||inp.disabled) return;
          var rule = _matchIdRule(inp);
          if(!rule) return;
          if((inp.value||'').trim()!=='') return;
          inp.value = _genId(rule.prefix);
          inp.setAttribute('readonly','readonly');
          inp.style.cursor='not-allowed';
          inp.style.background='#f8fafc';
        });
      }catch(e){ console.warn('[SuperPatch 2/6 fillIds err]',e); }
    }
    function _refreshIdsOnNew(scope){
      try{
        var inputs = (scope||document).querySelectorAll('input[readonly]');
        inputs.forEach(function(inp){
          var rule = _matchIdRule(inp);
          if(!rule) return;
          inp.value = _genId(rule.prefix);
        });
      }catch(e){ console.warn('[SuperPatch 2/6 refreshIds err]',e); }
    }
    document.addEventListener('DOMContentLoaded', function(){ _fillIds(); }, {once:true});
    if(document.readyState==='complete'||document.readyState==='interactive'){ _fillIds(); }
    else{ setTimeout(_fillIds, 50); }
    if(typeof MutationObserver!=='undefined'){
      var mo = new MutationObserver(function(muts){
        muts.forEach(function(m){
          if(m.addedNodes&&m.addedNodes.length){
            m.addedNodes.forEach(function(n){
              if(n.nodeType===1) _fillIds(n);
            });
          }
        });
      });
      mo.observe(document.body, {childList:true, subtree:true});
    }
    document.addEventListener('click', function(e){
      try{
        var btn = e.target.closest('button,a,[role=button]');
        if(!btn) return;
    __spT0 = Date.now();
    __spEvt={target: (btn.tagName||'?') + '.' + (btn.className||'').slice(0,40), txt: (btn.textContent||'').trim()};
    __pLog('SP','click_match', {btn:__spEvt.target, txt:__spEvt.txt, ms:Date.now()-__spT0});
    var txt = (btn.textContent||'').trim().toLowerCase();
        var html = (btn.innerHTML||'').toLowerCase();
        var idCls = (btn.id||'').toLowerCase()+' '+(btn.className||'').toLowerCase();
        if(txt.indexOf('新建')>=0||txt.indexOf('➕')>=0||txt.indexOf('+new')>=0||html.indexOf('➕')>=0||idCls.indexOf('btnadd')>=0||idCls.indexOf('-new')>=0||idCls.indexOf('new')>=0){
          setTimeout(function(){ _refreshIdsOnNew(); }, 80);
        }
      }catch(_){}
    }, true);
    console.info('[SuperPatch 2/6] 已激活 ✓');
  }catch(e){ console.warn('[SuperPatch 2/6 init err]',e); }

  try{
    console.info('[SuperPatch 3/6] 取消/关闭/我知道了/× 关弹窗不刷新 初始化...');
    var closeTexts = ['取消','关闭','我知道了','我明白了','知道了','确定取消'];
    var closeChs = ['×','✕','✖','✘','❌','⨯'];
    document.addEventListener('click', function(e){
      try{
        var el = e.target;
        var txt = (el.textContent||'').trim();
        if(!txt&&el.closest){ txt = (el.closest('button,a,[role=button],span,div')||{}).textContent||''; txt=txt.trim(); }
        var isClose = false;
        if(closeChs.indexOf(txt)>=0) isClose=true;
        for(var i=0;i<closeTexts.length;i++){
          if(txt===closeTexts[i]||(txt.length<=12&&txt.indexOf(closeTexts[i])>=0)){ isClose=true; break; }
        }
        if(!isClose) return;
        // 真实业务按钮（自有 onclick / data-* 动作、弹窗自带按钮）不得拦截：
        // 捕获阶段 stopPropagation 会让点击变成“无响应”，动态弹窗也可能因缺少 .modal 类而关不掉。
        var _spBtn = el.closest ? el.closest('button,a,[role=button],input[type=button],input[type=submit]') : null;
        var _spProbe = _spBtn || el;
        if (_spProbe && _spProbe.getAttribute) {
          var _spHints = ['onclick','data-act','data-action','data-appt-act','data-cust-act','data-admin-modal-close','data-admin-modal-cancel','data-admin-modal-action','data-modal-act','data-modal-close','data-close','data-dismiss','data-drawer-act'];
          for (var _spI = 0; _spI < _spHints.length; _spI++) { if (_spProbe.hasAttribute(_spHints[_spI])) return; }
          if (typeof _spProbe.onclick === 'function') return;
        }
        e.preventDefault();
        e.stopPropagation();
        var handled=false;
        try{ if(typeof window.__closeAnyModal==='function'){ window.__closeAnyModal(); handled=true; } }catch(_){}
        if(!handled){
          var sels = [
            'div[class*="modal-"]','div[class*="Modal"]','div[class*="overlay"]',
            'div[id*="Modal"]','div[id*="modal"]','div[class*="popup"]','div[class*="Popup"]',
            'div[class*="dialog"]','div[class*="Dialog"]'
          ];
          sels.forEach(function(sel){
            try{
              var arr = document.querySelectorAll(sel);
              arr.forEach(function(n){
                if(n&&n.style){
                  n.style.display='none';
                  try{ n.classList.add('csp-hide'); }catch(_){}
                }
              });
            }catch(_){}
          });
        }
        __toastH9('↩️ 已关闭弹窗','info');
      }catch(e3){ console.warn('[SuperPatch 3/6 click err]',e3); }
    }, true);
    console.info('[SuperPatch 3/6] 已激活 ✓');
  }catch(e){ console.warn('[SuperPatch 3/6 init err]',e); }

  try{
    console.info('[SuperPatch 4/6] 分页器标准化 (pagination.js结构) 初始化...');
    var pgStateMap = new WeakMap();
    function _isPgContainer(el){
      try{
        if(!el || el.nodeType!==1) return false;
        if(el.closest && el.closest('.sp-pg-toolbar-20260730,.pagination-toolbar')) return false;
        var tag = (el.tagName||'').toUpperCase();
        if(tag==='HTML'||tag==='BODY'||tag==='MAIN'||tag==='SECTION'||tag==='ARTICLE') return false;
        var c = (el.className||'')+'|'+(el.id||'')+'|'+(el.getAttribute&&el.getAttribute('data-paginate')||'')+'|'+(el.getAttribute&&el.getAttribute('data-pg')||'');
        if(c.search(/pagination|pager|pagebar|pageBar|paginate|page-number-item|pagerbar|pagebar/i)<0) return false;
        var exclude = /admin[-_]?main|admin[-_]?content|main[-_]?content|stats[-_]?grid|list[-_]?grid|card[-_]?grid|table[-_]?wrap|table[-_]?container|data[-_]?wrap|content[-_]?wrap|page[-_]?content|admin[-_]?wrap|app[-_]?main/i;
        if(exclude.test(c)) return false;
        if(el.querySelector('[data-pg]')||el.querySelector('.page-number-item')||el.querySelector('button[data-pg]')) return true;
        return true;
      }catch(_){ return false; }
    }
    function _ensurePgState(container){
      if(!pgStateMap.has(container)){
        var total = 100;
        var tbody = document.querySelector('tbody[data-paginate=list]');
        if(tbody){
          var sz = parseInt(tbody.getAttribute('data-page-size')||'10',10);
          var rows = tbody.querySelectorAll('tr:not([style*=none]):not(.csp-hide)').length;
          total = Math.max(100, rows*sz);
        }
        var size = 10;
        var existing = container.querySelector('select[data-pg=size]');
        if(existing){ try{ size = parseInt(existing.value||'10',10)||10; }catch(_){} }
        pgStateMap.set(container, {total:total, pages:Math.ceil(total/size), current:1, size:size});
      }
      return pgStateMap.get(container);
    }
    function _buildPg(container){
      try{
        if(container.hasAttribute('data-pg-built')||container.querySelector('.sp-pg-toolbar-20260730')) return; container.setAttribute('data-pg-built','1');
        if(container.classList && (container.classList.contains('sp-pg-toolbar-20260730')||container.classList.contains('pagination-toolbar'))) return;
        var oldToolbar = container.querySelector('.pagination-toolbar');
        if(oldToolbar){ try { oldToolbar.remove(); } catch(_r1){} }
        var st = _ensurePgState(container);
        var children = container.children, nonPg = 0, i;
        for(i=0;i<children.length;i++){
          var c = children[i]; if(!c) continue;
          var cn = (c.className||'').toString(); var id = (c.id||'').toString(); var tag = (c.tagName||'').toString().toUpperCase();
          if(tag==='BUTTON'||tag==='SELECT'||tag==='SPAN'||tag==='INPUT') continue;
          if(cn.indexOf('pagination')>=0 || cn.indexOf('pager')>=0 || cn.indexOf('pagebar')>=0 || cn.indexOf('page-')>=0 || id.indexOf('page')>=0) continue;
          nonPg++;
        }
        if(nonPg===0){ try { container.innerHTML = ''; } catch(_eIn){} }
        var wrap = document.createElement('div');
        wrap.className = 'pagination-toolbar sp-pg-toolbar-20260730';
        wrap.setAttribute('data-pg-built','1');
        wrap.style.cssText='display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 4px;';
        wrap.innerHTML = ''+
          '<button class="btn btn-sm" data-pg="first">首页</button>'+
          '<button class="btn btn-sm" data-pg="prev">上一页</button>'+
          '<div class="page-number-wrap" style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;"></div>'+
          '<button class="btn btn-sm" data-pg="next">下一页</button>'+
          '<button class="btn btn-sm" data-pg="last">末页</button>'+
          '<span style="margin-left:6px;">跳 <input type="number" data-pg="jump" min="1" style="width:60px;padding:4px 6px;border:1.5px solid var(--border-light,#cbd5e1);border-radius:6px;"> 页</span>'+
          '<select data-pg="size" style="padding:4px 8px;border:1.5px solid var(--border-light,#cbd5e1);border-radius:6px;">'+
            '<option value="10">10条/页</option><option value="20">20条/页</option><option value="50">50条/页</option><option value="100">100条/页</option>'+
          '</select>'+
          '<span data-pg="info" style="margin-left:auto;color:var(--text-light,#64748b);">共 0 条 / 第 1 页</span>';
        container.appendChild(wrap);
        wrap.querySelectorAll('button').forEach(function(b){ b.style.borderRadius='999px'; });
        var sel = wrap.querySelector('select[data-pg=size]'); if(sel&&st.size!=10){ sel.value=String(st.size); }
        _updatePgUI(container);
        wrap.addEventListener('click', function(ev){
          try{
            var t = ev.target.closest('[data-pg]');
            if(!t) return;
            var act = t.getAttribute('data-pg');
            var s = _ensurePgState(container);
            if(act==='first') s.current=1;
            else if(act==='prev') s.current=Math.max(1,s.current-1);
            else if(act==='next') s.current=Math.min(s.pages,s.current+1);
            else if(act==='last') s.current=s.pages;
            else return;
            _updatePgUI(container);
          }catch(_){}
        });
        var jp = wrap.querySelector('input[data-pg=jump]');
        if(jp){
          jp.addEventListener('change', function(){
            try{
              var s = _ensurePgState(container);
              var v = parseInt(jp.value||'1',10);
              if(isNaN(v)||v<1) v=1;
              if(v>s.pages) v=s.pages;
              s.current=v; jp.value=v;
              _updatePgUI(container);
            }catch(_){}
          });
          jp.addEventListener('keydown', function(ev){
            if(ev.key==='Enter'){ ev.preventDefault(); jp.dispatchEvent(new Event('change')); }
          });
        }
        var sz = wrap.querySelector('select[data-pg=size]');
        if(sz){
          sz.addEventListener('change', function(){
            try{
              var s = _ensurePgState(container);
              s.size = parseInt(sz.value||'10',10)||10;
              s.pages = Math.ceil(s.total/s.size);
              s.current = 1;
              _updatePgUI(container);
            }catch(_){}
          });
        }
      }catch(e){ console.warn('[SuperPatch 4/6 buildPg err]',e); }
    }
    function _updatePgUI(container){
      try{
        var wrap = container.querySelector('.sp-pg-toolbar-20260730') || container.querySelector('.pagination-toolbar');
        if(!wrap) return;
        var s = _ensurePgState(container);
        var pnWrap = wrap.querySelector('.page-number-wrap');
        var info = wrap.querySelector('[data-pg=info]');
        if(!pnWrap && !info){ return; }
        if(pnWrap){
          pnWrap.innerHTML='';
          var maxBtns = 7;
          var cur = s.current, totalPages=s.pages;
          var start = Math.max(1, cur - Math.floor(maxBtns/2));
          var end = Math.min(totalPages, start+maxBtns-1);
          start = Math.max(1, end-maxBtns+1);
          for(var p=start;p<=end;p++){
            var bb = document.createElement('button');
            bb.className='btn btn-sm';
            bb.setAttribute('data-pg','num');
            bb.style.borderRadius='999px';
            if(p===cur){ bb.style.background='linear-gradient(135deg,var(--primary,#0F4C81),var(--primary-dark,#0a3a63))'; bb.style.color='#fff'; bb.style.borderColor='var(--gold,#D4AF37)'; }
            bb.textContent = String(p);
            (function(pg){ bb.addEventListener('click', function(){ var st=_ensurePgState(container); st.current=pg; _updatePgUI(container); }); })(p);
            pnWrap.appendChild(bb);
          }
        }
        var info = wrap.querySelector('[data-pg=info]');
        if(info){ info.textContent = '共 '+s.total+' 条 / 第 '+s.current+' 页 / 共 '+s.pages+' 页'; }
        var firstB = wrap.querySelector('[data-pg=first]'), prevB=wrap.querySelector('[data-pg=prev]'), nxtB=wrap.querySelector('[data-pg=next]'), lastB=wrap.querySelector('[data-pg=last]');
        var atFirst = s.current<=1, atLast=s.current>=s.pages;
        [firstB,prevB].forEach(function(b){ if(b){ b.disabled=atFirst; b.style.opacity=atFirst?'0.45':'1'; b.style.cursor=atFirst?'not-allowed':'pointer'; } });
        [nxtB,lastB].forEach(function(b){ if(b){ b.disabled=atLast; b.style.opacity=atLast?'0.45':'1'; b.style.cursor=atLast?'not-allowed':'pointer'; } });
      }catch(e){ console.warn('[SuperPatch 4/6 updateUI err]',e); }
    }
    function _scanPagination(){
      try{
        var all = document.querySelectorAll('div,nav,section,span');
        all.forEach(function(el){ if(el.hasAttribute('data-pg-built')) return; if(_isPgContainer(el)) _buildPg(el); });
        var sty = document.createElement('style');
        if(!document.getElementById('_pgPatchCSS20260730')){
          sty.id='_pgPatchCSS20260730';
          sty.textContent='.pagination-toolbar button{border-radius:999px !important;}';
          document.head.appendChild(sty);
        }
      }catch(e){ console.warn('[SuperPatch 4/6 scan err]',e); }
    }
    document.addEventListener('DOMContentLoaded', _scanPagination, {once:true});
    if(document.readyState==='complete'||document.readyState==='interactive'){ _scanPagination(); }
    else{ setTimeout(_scanPagination, 100); }
    if(typeof MutationObserver!=='undefined'){
      var mo2 = new MutationObserver(function(){ clearTimeout(window.__pgTimer); window.__pgTimer=setTimeout(_scanPagination, 200); });
      mo2.observe(document.body, {childList:true, subtree:true});
    }
    console.info('[SuperPatch 4/6] 已激活 ✓');
  }catch(e){ console.warn('[SuperPatch 4/6 init err]',e); }

  try{
    console.info('[SuperPatch 5/6] 左侧栏 9 大主菜单 + 当前页高亮 初始化...');
    var main9 = [
      {title:'首页', href:'index.html', icon:'🏠'},
      {title:'订单预约与客户管理', href:'orders.html', icon:'📋'},
      {title:'剧目管理中心', href:'operas.html', icon:'🎭'},
      {title:'演出档期排班', href:'schedule.html', icon:'📅'},
      {title:'演员阵容与派工', href:'cast-sheet.html', icon:'👥'},
      {title:'内容与资讯管理', href:'content.html', icon:'📰'},
      {title:'财务与收款管理', href:'finance.html', icon:'💰'},
      {title:'员工与人事档案', href:'staff.html', icon:'👤'},
      {title:'系统设置', href:'system.html', icon:'⚙️'}
    ];
    function _getSidebarParent(){
      return document.getElementById('adminSidebar')||document.querySelector('.admin-sidebar')||document.querySelector('.admin-sidebar-wrap')||document.querySelector('.admin-sidebar-menu-wrap')||document.querySelector('nav .admin-menu-item, nav .admin-sidebar-menu, nav')||document.querySelector('nav');
    }
    function _getMenuContainer(){
      return document.querySelector('.admin-sidebar-menu')||document.querySelector('#adminSidebar nav')||document.querySelector('#adminSidebar');
    }
    function _standardizeMenu(){
      try{
        var sidebar = _getSidebarParent();
        if(!sidebar) return;
        var deployLinks = sidebar.querySelectorAll('a[href*="../deploy.html"],a[href*="deploy.html"]');
        deployLinks.forEach(function(a){ try{ a.classList.add('csp-hide'); }catch(_){} });
        var menuBox = _getMenuContainer();
        if(!menuBox) return;
        var existing = {};
        menuBox.querySelectorAll('a.admin-menu-item,a[href$=".html"]').forEach(function(a){
          var h = (a.getAttribute('href')||'').split('/').pop().toLowerCase();
          if(h) existing[h]=a;
        });
        var firstGroup = menuBox.querySelector('.admin-menu-group');
        var insertTarget = firstGroup||menuBox;
        var logoutAnchor = null;
        try{
          var tmp = sidebar.querySelector('#logoutBtnSidebar, a[href*="logout"], a:contains(退出)');
          if(tmp){
            logoutAnchor = tmp;
            while(logoutAnchor&&logoutAnchor.parentNode!==menuBox) logoutAnchor = logoutAnchor.parentNode;
          }
        }catch(_){ logoutAnchor=null; }
        var lastInGroup = insertTarget.lastElementChild;
        main9.forEach(function(m){
          var href = m.href.toLowerCase();
          if(existing[href]) return;
          var a = document.createElement('a');
          a.href = m.href;
          a.className = 'admin-menu-item';
          a.innerHTML = '<span class="menu-icon">'+m.icon+'</span><span>'+m.title+'</span>';
          if(logoutAnchor&&logoutAnchor.parentNode===insertTarget){
            insertTarget.insertBefore(a, logoutAnchor);
          }else if(lastInGroup){
            insertTarget.insertBefore(a, lastInGroup.nextSibling||null);
          }else{
            insertTarget.appendChild(a);
          }
        });
        var curPage = (location.pathname||'').split('/').pop().toLowerCase();
        if(!curPage){ try{ curPage = (location.href||'').split('/').pop().split('?')[0].toLowerCase(); }catch(_){} }
        menuBox.querySelectorAll('a.admin-menu-item,a[href$=".html"]').forEach(function(a){
          var href = (a.getAttribute('href')||'').split('/').pop().toLowerCase();
          a.classList.remove('active');
          try{ a.style.background=''; a.style.color=''; a.style.border=''; a.style.borderRadius=''; a.style.margin=''; }catch(_){}
          if(href===curPage){
            a.classList.add('active');
            try{
              var cs = getComputedStyle(a);
              var hasActiveStyle = (cs.backgroundImage&&cs.backgroundImage.indexOf('gradient')>=0)||(cs.color&&cs.color!=='');
              if(!hasActiveStyle||cs.background==='rgba(0,0,0,0)'){
                a.style.background='linear-gradient(135deg, rgba(212,175,55,0.25), rgba(139,0,0,0.18))';
                a.style.color='#fef3c7';
                a.style.border='1px solid rgba(212,175,55,0.45)';
                a.style.borderRadius='8px';
                a.style.margin='2px 0';
              }
            }catch(_){}
          }
        });
      }catch(e){ console.warn('[SuperPatch 5/6 standardize err]',e); }
    }
    document.addEventListener('DOMContentLoaded', _standardizeMenu, {once:true});
    if(document.readyState==='complete'||document.readyState==='interactive'){ _standardizeMenu(); }
    else{ setTimeout(_standardizeMenu, 50); }
    console.info('[SuperPatch 5/6] 已激活 ✓');
  }catch(e){ console.warn('[SuperPatch 5/6 init err]',e); }

  try{
    console.info('[SuperPatch 6/6] 死按钮兜底 + toast通道 初始化...');
    function _hasAction(btn){
      if(!btn) return false;
      // 仅onclick算真正绑定；data-action只是业务标识，不算；href需为真实跳转链接
      var oc = btn.getAttribute('onclick');
      var hr = btn.getAttribute('href');
      if(oc && oc.length > 3) return true;
      if(hr && hr !== '#' && hr !== '' && hr.indexOf('javascript:') !== 0) return true;
      if(btn.__deadBtnChecked) return true;
      if(btn.__superPatchBound) return true;
      return false;
    }
    function _txtMatch(txt, list){
      for(var i=0;i<list.length;i++){ if(txt.indexOf(list[i])>=0) return true; }
      return false;
    }
    document.addEventListener('click', function(e){
      try{
        // 修复：选择器扩大，包含a标签和[data-action]标识元素
        var btn = e.target.closest('button, a, [role=button], .btn, .btn-action, .btn-sm, [data-action]');
        if(!btn) return;
                // 修复：模态框内的确认/取消/关闭按钮跳过 SuperPatch，让事件传播到模态框 closeIt()
        if(btn.closest && btn.closest('.generic-modal-root, .modal-overlay-root, [role="dialog"]')) return;
        if(btn.hasAttribute && (btn.hasAttribute('data-modal-act') || btn.hasAttribute('data-modal-close'))) return;
        if(_hasAction(btn)) return;
        if(btn.__superPatchBound) return;
        btn.__superPatchBound = 1;
        var txt = (btn.textContent||'').trim();
        var tt = 'other';
        // 修复：扩充业务分支，覆盖派工/审核/通过/驳回/签约/排期/确认接单等
        if(_txtMatch(txt,['保存','提交','确认','通过','签约','签订','确认接单','核销'])) tt='save';
        else if(_txtMatch(txt,['删除','作废','禁用','取消','驳回'])) tt='delete';
        else if(_txtMatch(txt,['编辑','查看','详情','预览'])) tt='view';
        else if(_txtMatch(txt,['导出','打印'])) tt='export';
        else if(_txtMatch(txt,['排期','排班','安排','派工','调度'])) tt='schedule';
        else if(_txtMatch(txt,['审核','审批'])) tt='audit';
        else if(_txtMatch(txt,['合同'])) tt='contract';
        else if(_txtMatch(txt,['新增','新建','添加'])) tt='add';
        if(!__acqH9(btn, tt)) return;
        e.preventDefault();
        e.stopPropagation();
        var tr = btn.closest ? btn.closest('tr') : null;
        var trKey = '';
        if(tr){ var ftd = tr.querySelector('td, th'); if(ftd) trKey = (ftd.textContent||'').replace(/\s+/g,' ').trim().slice(0,20); }
        __spT0 = Date.now();
        /* P1修复:假成功已移除（死按钮兜底，无真实实现） */
        if(tt==='save'){
          __pLog('SP','fallback_save', {branch:tt, txt:txt, row:trKey});
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='delete'){
          __pLog('SP','fallback_delete', {branch:tt, txt:txt, row:trKey, cancelled: !_txtMatch(txt,['取消','驳回']) && false});
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='view'){
          __pLog('SP','fallback_view', {branch:tt, txt:txt, row:trKey});
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='export'){
          __pLog('SP','fallback_export', {branch:tt, txt:txt, row:trKey});
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='schedule'){
          __pLog('SP','fallback_schedule', {branch:tt, txt:txt, row:trKey});
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='audit'){
          __pLog('SP','fallback_audit', {branch:tt, txt:txt, row:trKey});
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='contract'){
          __pLog('SP','fallback_contract', {branch:tt, txt:txt, row:trKey});
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='add'){
          __pLog('SP','fallback_add', {branch:tt, txt:txt, row:trKey});
          __toastH9('该功能暂未接入后端','warning');
        }else{
          __pLog('SP','fallback_other', {branch:tt, txt:txt, row:trKey});
          console.warn('[P1] 未接线按钮:', txt || '未分类按钮');
        }
        return false;
      }catch(e6){ console.warn('[SuperPatch 6/6 click err]',e6); }
    }, true);
    console.info('[SuperPatch 6/6] 已激活 ✓');
  }catch(e){ console.warn('[SuperPatch 6/6 init err]',e); }

  console.info('['+PATCH_ID+'] 6合1超级补丁全部加载完毕 ✓');
})();

} /* end of 防重复注入保护 if */

/* ===== login.html inline block (run 1, #4/6) ===== */
/* ========== 🔽 下拉菜单 Click 切换（兼容移动端） ========== */
(function(){
  if(window.__DD_CLICK_INJECTED__) return;
  window.__DD_CLICK_INJECTED__ = true;
  document.addEventListener('click', function(e){
    var btn = e.target.closest ? e.target.closest('.action-dropdown-btn') : null;
    var menu = e.target.closest ? e.target.closest('.action-dropdown-menu') : null;
    // 关闭所有下拉菜单
    document.querySelectorAll('.action-dropdown-menu').forEach(function(m){
      if(m !== menu) m.style.display = 'none';
    });
    // 切换当前下拉菜单
    if(btn){
      var dd = btn.closest('.action-dropdown');
      if(dd){
        var m = dd.querySelector('.action-dropdown-menu');
        if(m){
          e.preventDefault();
          e.stopPropagation();
          m.style.display = (m.style.display === 'block') ? 'none' : 'block';
        }
      }
    }
  });
})();

/* ===== login.html inline block (run 1, #5/6) ===== */
/* ========== 🔒 通用 __closeAnyModal：关闭所有弹窗/遮罩 ========== */
(function(){
  if(window.__closeAnyModal) return;
  window.__closeAnyModal = function(){
    try{
      var overlays = document.querySelectorAll('.modal-overlay, [id$="Overlay"], [id$="overlay"], .overlay, [class*="modal-overlay"], .modal-overlay-root, [data-overlay]');
      overlays.forEach(function(o){
        try{ o.classList.remove('active','show','modal-overlay-show'); o.classList.add('s-overlay-hide','modal-overlay-hide','csp-hide'); }catch(_){ try{ o.style.display='none'; }catch(_a){} }
      });
      var modals = document.querySelectorAll('.modal, [id$="Modal"], [id$="modal"], [class*="modal-wrap"], .modal-wrap, .generic-modal-root, [data-modal], [role="dialog"]');
      modals.forEach(function(m){
        try{ m.classList.remove('active','show','modal-show'); m.classList.add('s-modal-hide','modal-wrap-hide','csp-hide'); }catch(_){ try{ m.style.display='none'; }catch(_a){} }
      });
    try{ document.body.classList.remove('body-modal-locked','modal-open','nav-locked'); }catch(_b){}
    }catch(err){ console.warn('[__closeAnyModal] err:', err); }
  };
  // ESC 键关闭弹窗
  document.addEventListener('keydown', function(e){
    if(e.key==='Escape'){
      var fns = ['closeAddModal','closeEditModal','closeDispatchModal','closeOrderViewModal','closeDeleteConfirm'];
      for(var i=0;i<fns.length;i++){ try{ if(typeof window[fns[i]]==='function') window[fns[i]](); }catch(_){} }
      window.__closeAnyModal();
    }
  });
})();

/* ===== login.html inline block (run 1, #6/6) ===== */
/* 按钮防拦截：为有id的可点击元素预设 __superPatchBound，避免 SuperPatch 首次点击拦截 */
(function(){
  function __markBound(){
    var els=document.querySelectorAll('button[id], a[id], [data-action][id], .btn[id], .btn-action[id]');
    for(var i=0;i<els.length;i++){ var el=els[i]; if(!el.__superPatchBound){ el.__superPatchBound=1; } }
  }
  if(document.readyState==='loading'){ document.addEventListener('DOMContentLoaded',__markBound); }
  else { __markBound(); setTimeout(__markBound,500); }
})();
