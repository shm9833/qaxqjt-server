/* inventory.js — 从 admin/inventory.html 抽取的内联脚本（第 3/3 段，保持原执行位置） */

/* ===== inventory.html inline block (run 3, #1/7) ===== */
(function() {
      'use strict';
      var ADMIN_STORAGE_KEY = 'qaxqjt_admin_session';
      var LOGOUT_BLACKLIST_KEY = 'qaxqjt_logout_blacklist';
      // BLOCKER B8 FIX：退出登录时，一并清理历史遗留/辅助登录态 keys（v2/token/remember/permissions/info 等），防残留鉴权绕过
      var __ADMIN_LEGACY_KEYS = ['qaxqjt_admin_session','admin_session','qaxqjt_admin_sess_v2','admin_sess_v2','qaxqjt_admin_remember','qaxqjt_admin_token','qaxqjt_admin_info','qaxqjt_admin_permissions','qaxqjt_auth_permissions_v1'];
      function __clearAdminLegacyKeys(excludeKey) { for (var __k=0; __k<__ADMIN_LEGACY_KEYS.length; __k++) { var __kk=__ADMIN_LEGACY_KEYS[__k]; if (excludeKey && __kk===excludeKey) continue; try { localStorage.removeItem(__kk); } catch(_){} } }

      function __isBlacklistedSess(sessId) {
        if (!sessId) return false;
        try {
          var raw = localStorage.getItem(LOGOUT_BLACKLIST_KEY);
          if (!raw) return false;
          var list = JSON.parse(raw) || [];
          for (var bi = 0; bi < list.length; bi++) {
            if (list[bi].id === sessId) return true;
          }
        } catch (_) {}
        return false;
      }

      function __pruneBlacklist() {
        try {
          var raw = localStorage.getItem(LOGOUT_BLACKLIST_KEY);
          if (!raw) return;
          var list = JSON.parse(raw) || [];
          var cutoff = Date.now() - 24 * 60 * 60 * 1000;
          var newList = list.filter(function (x) { return (x.ts || 0) > cutoff; });
          if (newList.length !== list.length) localStorage.setItem(LOGOUT_BLACKLIST_KEY, JSON.stringify(newList));
        } catch (_) {}
      }

      function checkAuth() {
        var session = null;
        try {
          var raw = localStorage.getItem(ADMIN_STORAGE_KEY);
          if (raw) session = JSON.parse(raw);
        } catch (e) { session = null; }
        if (!session) {
          try { localStorage.removeItem(ADMIN_STORAGE_KEY); } catch (_) {}
          window.location.replace('login.html');
          return null;
        }
        if (session.expiresAt && Date.now() > parseInt(session.expiresAt, 10)) {
          try { localStorage.removeItem(ADMIN_STORAGE_KEY); } catch (_) {}
          __pruneBlacklist();
          window.location.replace('login.html');
          return null;
        }
        if (__isBlacklistedSess(session.id)) {
          try { localStorage.removeItem(ADMIN_STORAGE_KEY); } catch (_) {}
          window.location.replace('login.html');
          return null;
        }
        return session;
      }

      try {
        window.addEventListener('storage', function (evt) {
          if (!evt) return;
          if (evt.key === ADMIN_STORAGE_KEY && !evt.newValue) {
            try { window.location.replace('login.html'); } catch (_) {}
          }
          if (evt.key === LOGOUT_BLACKLIST_KEY) {
            try {
              var cur = localStorage.getItem(ADMIN_STORAGE_KEY);
              if (cur) {
                var curSess = JSON.parse(cur);
                if (__isBlacklistedSess(curSess && curSess.id)) window.location.replace('login.html');
              }
            } catch (_) {}
          }
        }, false);
      } catch (_evt) {}

      // —— 角色级别映射（与后端 ROLE_LEVEL 对齐，前端 admin→super_admin, finance→finance_admin）——
      var __ROLE_LEVEL = { super_admin:999, admin:999, ops:800, director:700, finance_checker:600, finance_cashier:520, finance_maker:550, finance_view:510, finance_admin:500, finance:500, staff:100 };
      function __getRoleLevel(role) {
        if (!role) return 0;
        return __ROLE_LEVEL[role] || 0;
      }
      // —— 基于角色过滤侧边栏菜单（隐藏无权限菜单项）——
      function __applyRoleMenuFilter(session) {
        if (!session) return;
        var userLevel = __getRoleLevel(session.role);
        var items = document.querySelectorAll('.admin-sidebar-menu .admin-menu-item[data-role-level]');
        items.forEach(function(item) {
          var need = parseInt(item.getAttribute('data-role-level'), 10) || 0;
          if (userLevel < need) {
            item.style.display = 'none';
          }
        });
      }

      var currentSession = checkAuth();
      __applyRoleMenuFilter(currentSession);
      // —— 页面级权限拦截：直接访问 URL 时检查角色，不足则跳首页 ——
      (function() {
        if (!currentSession) return;
        var userLvl = __getRoleLevel(currentSession.role);
        if (userLvl < 800) {
          location.replace('index.html');
        }
      })();
      function initUserInfo() {
        if (!currentSession) return;
        var name = currentSession.name || '管理员';
        var role = currentSession.roleName || '管理员';
        var username = currentSession.username || 'a';
        var initial = name.charAt(0) || username.charAt(0).toUpperCase();
        var avatar = document.getElementById('userAvatar');
        if (avatar) avatar.textContent = initial;
        var nameEl = document.getElementById('userName'); if (nameEl) nameEl.textContent = name;
        var roleEl = document.getElementById('userRole'); if (roleEl) roleEl.textContent = role;
        var dhName = document.getElementById('dhName'); if (dhName) dhName.textContent = name;
      }
      initUserInfo();
      var userDropdown = document.getElementById('userDropdown');
      var userToggle = document.getElementById('userToggle');
      function closeUserDropdown() { if (userDropdown) userDropdown.classList.remove('open'); }
      if (userToggle) {
        userToggle.addEventListener('click', function(e) { e.stopPropagation(); userDropdown.classList.toggle('open'); });
      }
      document.addEventListener('click', function(e) {
        if (userDropdown && !userDropdown.contains(e.target)) closeUserDropdown();
      });
      function logout() {
        if (window.confirm('确定要退出登录吗？')) {
          try {
            var curSessId = (currentSession && currentSession.id) ? currentSession.id : null;
            if (curSessId) {
              var blackList = [];
              try {
                var raw = localStorage.getItem(LOGOUT_BLACKLIST_KEY);
                if (raw) blackList = JSON.parse(raw) || [];
              } catch (_) {}
              blackList.push({ id: curSessId, ts: Date.now() });
              if (blackList.length > 100) blackList = blackList.slice(-100);
              try { localStorage.setItem(LOGOUT_BLACKLIST_KEY, JSON.stringify(blackList)); } catch (_) {}
            }
          } catch (_blk) {}
          localStorage.removeItem(ADMIN_STORAGE_KEY);
          __clearAdminLegacyKeys(ADMIN_STORAGE_KEY);
          if (window.QinApp && window.QinApp.Admin) {
            try { window.QinApp.Admin.logout(); } catch (_a) {}
          }
          try { window.location.replace('login.html'); } catch (_loc) { window.location.href = 'login.html'; }
        }
      }
      var l1 = document.getElementById('logoutBtnSidebar');
      var l2 = document.getElementById('logoutBtnDropdown');
      if (l1) l1.addEventListener('click', logout);
      if (l2) l2.addEventListener('click', logout);
      var sidebar = document.getElementById('adminSidebar');
      var overlay = document.getElementById('sidebarOverlay');
      var toggle = document.getElementById('sidebarToggle');
      function openSidebar() { sidebar.classList.add('mobile-open'); overlay.classList.add('active'); }
      function closeSidebar() { sidebar.classList.remove('mobile-open'); overlay.classList.remove('active'); }
      if (toggle) {
        toggle.addEventListener('click', function() {
          if (sidebar.classList.contains('mobile-open')) closeSidebar(); else openSidebar();
        });
      }
      if (overlay) overlay.addEventListener('click', closeSidebar);
      window.toggleFullscreen = function() {
        if (!document.fullscreenElement) { document.documentElement.requestFullscreen && document.documentElement.requestFullscreen(); }
        else { document.exitFullscreen && document.exitFullscreen(); }
      };

      var invTabs = document.querySelectorAll('#invTabs .inv-tab');
      invTabs.forEach(function(tab) {
        tab.addEventListener('click', function() {
          invTabs.forEach(function(t) { t.classList.remove('active'); });
          tab.classList.add('active');
        });
      });

      var fsBtns = document.querySelectorAll('.flow-status-filter .fs-btn');
      fsBtns.forEach(function(btn) {
        // v20261007b: 补 SuperPatch 豁免标记（契约同 __bindBtn），否则 document 捕获层吞杀点击并误弹「暂未接入后端」
        btn.__ub = 1; btn.__superPatchBound = 1; btn.__deadBtnChecked = 1;
        btn.addEventListener('click', function() {
          fsBtns.forEach(function(b) { b.classList.remove('active'); });
          btn.classList.add('active');
        });
      });

      // =============================================================================
      // 🔧 D3 FIX：库存台账全按钮自动化事件绑定 + 去抖（入库/出库/盘点/报废/行级操作）
      // =============================================================================

    })();

  // =============================================================================
  // 🔧 E3 FIX：道具库存 全按钮自动化事件绑定 + 去抖锁
  // =============================================================================

/* ===== inventory.html inline block (run 3, #2/7) ===== */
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
      /* P1修复:假成功已移除 —— DBF 死按钮兜底不再伪造「保存成功/已删除/已核销/导出完成/签约成功/派工成功」
         等提示，也不再模拟删行/弹确认框。能走到这里的均为未接线死按钮（真实按钮已被上方
         __btnHasBound/__bindDone 检查放行），统一弹 warning「该功能暂未接入后端」并 preventDefault
         防原生提交刷新，同时 console.warn 记录接线缺口。 */
      var isSave = (txt.indexOf('保存')>=0 || txt.indexOf('提交')>=0 || txt.indexOf('确认')>=0);
      var isEdit = (txt.indexOf('编辑')>=0);
      var isDel  = (txt.indexOf('删除')>=0 && txt.length <= 10);
      var isView = (txt.indexOf('查看')>=0 || (txt==='👁') || (txt.indexOf('👁')>=0 && txt.length<=6) || txt.indexOf('详情')>=0 || txt.indexOf('预览')>=0);
      var isVerify = (txt.indexOf('核销')>=0);
      var isExport = (txt.indexOf('导出')>=0);
      var isAdd = (txt.indexOf('新增')>=0);
      var doneKey = 'e2_'+(isSave?'s':isEdit?'e':isDel?'d':isView?'v':isVerify?'y':isExport?'x':isAdd?'a':'k')+'_'+(trKey||Math.random().toString(36).slice(2,6));
      function __pDeadTip(branch){
        __pLog('DBF', branch+'_unwired', Object.assign({},__pEvt,{row:trKey, branch:branch}));
        try { e.preventDefault(); } catch(_p1){}
        console.warn('[P1] 未接线按钮:', txt||branch, trKey?('（行：'+trKey+'）'):'');
        __T('⚠️ 该功能暂未接入后端','warning');
        btn.__ctE2Done = 1;
      }
      if(isSave){
    __pEvt.branch='save';
    var __pLk = __L(doneKey,900);
    if(!__pLk) { try { e.stopPropagation(); } catch(_a){} return; }
        __pDeadTip('save'); try { e.stopPropagation(); } catch(_b){} return;
      }
      if(isEdit){
        if(!__L(doneKey,700)) return;
        __pDeadTip('edit'); return;
      }
      if(isDel){
        if(!__L(doneKey,850)) { try { e.stopPropagation(); } catch(_a){} return; }
        __pDeadTip('delete'); try { e.stopPropagation(); } catch(_b){} return;
      }
      if(isView){
        if(!__L(doneKey,500)) return;
        __pDeadTip('view'); return;
      }
      if(isVerify){
        if(!__L(doneKey,900)) return;
        __pDeadTip('verify'); return;
      }
      if(isExport){
        if(!__L(doneKey,1200)) return;
        __pDeadTip('export'); return;
      }
      if(isAdd){
        if(!__L(doneKey,900)) return;
        __pDeadTip('add'); return;
      }
      // ---- 新增：审核/审批/驳回/通过 ----
      var isAudit = txt.indexOf('审核')>=0 || txt.indexOf('审批')>=0 || txt.indexOf('驳回')>=0 || txt.indexOf('通过')>=0;
      if(isAudit){
        if(!__L(doneKey,850)){ try{e.stopPropagation();}catch(_a){} return; }
        __pDeadTip('audit'); try{e.stopPropagation();}catch(_b){} return;
      }
      // ---- 新增：签约/签订 ----
      var isSign = txt.indexOf('签约')>=0 || txt.indexOf('签订')>=0 || (txt.indexOf('签')>=0 && txt.indexOf('约')>=0);
      if(isSign){
        if(!__L(doneKey,900)){ try{e.stopPropagation();}catch(_a){} return; }
        __pDeadTip('sign'); try{e.stopPropagation();}catch(_b){} return;
      }
      // ---- 新增：合同/生成合同 ----
      var isContract = txt.indexOf('合同')>=0 && !isSign;
      if(isContract){
        if(!__L(doneKey,1000)) return;
        __pDeadTip('contract'); return;
      }
      // ---- 新增：排期/排班/安排档期 ----
      var isScheduleBtn = txt.indexOf('排期')>=0 || txt.indexOf('排班')>=0 || (txt.indexOf('安排')>=0 && (txt.length<=8 || txt.indexOf('档期')>=0));
      if(isScheduleBtn){
        if(!__L(doneKey,800)) return;
        __pDeadTip('schedule'); return;
      }
      // ---- 新增：取消/处理/确认接单 ----
      var isCancelOrHandle = txt.indexOf('取消')>=0 || txt.indexOf('处理')>=0 || txt.indexOf('确认接单')>=0 || txt.indexOf('派工')>=0;
      if(isCancelOrHandle && !isDel && !isSave){
        if(!__L(doneKey,800)){ try{e.stopPropagation();}catch(_a){} return; }
        __pDeadTip('status'); try{e.stopPropagation();}catch(_b){} return;
      }

    }, true);
    console.info('[DeadButtonFallback 已加载：×兜底 + 保存/编辑/删除/查看/核销/导出/新增 死按钮兜底委托]');
    try{ window.__T = __T; window.__L = __L; }catch(_){}
  })();
  
} /* end of 防重复注入保护 if */

/* ===== inventory.html inline block (run 3, #3/7) ===== */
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
        /* P1修复:假成功已移除 —— 必填/格式校验为真实助手（保留），但校验通过后原「✅ 提交成功」
           为假提交分支：该表单无真实提交实现时不再伪造成功、不再自动关弹窗，
           保留 preventDefault（上方已执行，防原生提交刷新），改为 warning 提示未接入。 */
        console.warn('[P1] 未接线表单:', form.id||form.name||'(anonymous)');
        __toastH9('⚠️ 该功能暂未接入后端','warning');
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
    /* v20260926 停用：原 SuperPatch 4/6 伪造分页栏（条数写死 100、翻页不切数据，
       且 MutationObserver 会把分页栏无限自嵌套）。真实分页统一由 /js/pagination.js 的 QinPagination 渲染 */
    (function(){
      try{
        document.querySelectorAll('.sp-pg-toolbar-20260730').forEach(function(b){ try{ b.remove(); }catch(_){} });
        document.querySelectorAll('div.pagination').forEach(function(d){
          if(!d.querySelector('.pagination-bar')){ try{ d.remove(); }catch(_){} }
        });
        if(window.QinPagination && QinPagination.refresh){ setTimeout(function(){ try{ QinPagination.refresh(); }catch(_){} }, 60); }
      }catch(_){}
    })();
    throw new Error('SP4/6 disabled v20260926: real pagination via QinPagination');
    // eslint-disable-next-line no-unreachable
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

  
  // 功能按钮绑定（上传/新建/导出）
  try{
    function __bindBtn(id, fn){ var el=document.getElementById(id); if(el&&!el.__ub){ el.__ub=1; el.__superPatchBound=1; el.__deadBtnChecked=1; el.addEventListener("click", fn, true); } }
    /* P1修复:假成功已移除 —— 头部「选择图片」原为一次性临时 input（选择结果无处落地），
       改为打开表单内真实文件选择器 #invAttachFiles，让选择结果进入下方真实上传流程 */
    __bindBtn('openInvUploadBtn', function(){ var inp=document.getElementById("invAttachFiles"); if(inp&&typeof inp.click==="function"){ inp.click(); } else { __T("⚠️ 未找到图片选择控件","error"); } });

    /* P1修复:假成功已移除 —— 资产图片上传接通真实接口（原表单提交落入 SuperPatch 1/6 假提交分支，弹「✅ 提交成功」）：
       POST /v1/upload（单文件，multipart 字段 file）/ POST /v1/upload/multi（多文件，字段 file+files），
       返回 data:{url,...}；成功后 URL 写入物品表单「图片URL」字段（__inv_imageUrl），
       物品保存时随 body.imageUrl 提交（对照 server/src/controllers/inventory.js createItem 的 b.imageUrl）。 */
    (function(){
      var form = document.getElementById('invAttachForm');
      var fileInput = document.getElementById('invAttachFiles');
      if(!form || form.__realUploadWired) return;
      form.__realUploadWired = 1;
      function T(m,t){ try{ window.__T(m,t); }catch(_){ try{ window.QinApp&&QinApp.Utils&&QinApp.Utils.toast(m,t||'info',3000); }catch(_2){} } }
      var __uploading = false;
      function doUpload(){
        if(__uploading) return;
        try{
          var files = fileInput && fileInput.files ? fileInput.files : null;
          if(!files || !files.length){ T('⚠️ 请先选择要上传的图片','error'); return; }
          var okFiles = [];
          for(var i=0;i<files.length;i++){
            var f = files[i];
            if(!/^image\/(jpeg|png|webp)$/i.test(f.type||'')){ T('⚠️ 仅支持 JPG/PNG/WebP：'+f.name,'error'); return; }
            if(f.size > 10*1024*1024){ T('⚠️ 文件超过10MB：'+f.name,'error'); return; }
            okFiles.push(f);
          }
          __uploading = true;
          var fd = new FormData();
          okFiles.forEach(function(f){ fd.append('file', f); });
          if(okFiles.length > 1){ okFiles.forEach(function(f){ fd.append('files', f); }); }
          var path = okFiles.length > 1 ? (QAXQJT_PATHS.UPLOAD_MULTI || '/v1/upload/multi') : (QAXQJT_PATHS.UPLOAD || '/v1/upload');
          T('📤 正在上传 '+okFiles.length+' 张图片…','info');
          window.QAXQJT_API.post(path, fd).then(function(data){
            var urls = [];
            if(data && Array.isArray(data.files)){ data.files.forEach(function(d){ if(d&&d.url) urls.push(d.url); }); }
            else if(Array.isArray(data)){ data.forEach(function(d){ if(d&&d.url) urls.push(d.url); }); }
            else if(data && data.url){ urls.push(data.url); }
            if(!urls.length){ T('❌ 上传响应未返回 url','error'); return; }
            window.__invLastImageUrl = urls[0];
            var urlInput = document.getElementById('__inv_imageUrl');
            if(urlInput) urlInput.value = urls[0];
            T('✅ 已上传 '+urls.length+' 张图片，URL 已填入物品表单「图片URL」','success');
          }).catch(function(err){
            console.warn('[P1 upload] 失败', err);
            T('❌ 上传失败：'+((err&&err.message)||err),'error');
          }).finally(function(){ __uploading = false; });
        }catch(_e){ __uploading = false; console.warn('[P1 upload err]', _e); T('❌ 上传失败：'+((_e&&_e.message)||_e),'error'); }
      }
      // window 捕获阶段先于 SuperPatch 1/6 的 document 捕获 submit 拦截，抢先把本表单导向真实上传
      window.addEventListener('submit', function(ev){
        if(ev.target !== form) return;
        try{ ev.preventDefault(); ev.stopPropagation(); try{ ev.stopImmediatePropagation(); }catch(_si){} }catch(_){}
        doUpload();
      }, true);
      // 兼容「刷新bug修复」脚本把 submit 按钮改为 type=button 的场景：在 window 捕获阶段接按钮点击
      window.addEventListener('click', function(ev){
        var b = ev.target && ev.target.closest ? ev.target.closest('button') : null;
        if(!b || !form.contains(b)) return;
        if((b.getAttribute('type')||'').toLowerCase() === 'reset') return;
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){}
        doUpload();
      }, true);
    })();
  }catch(_e){ console.warn("[upload-bind err]",_e); }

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
        /* P1修复:假成功已移除 —— SuperPatch 6/6 死按钮兜底不再伪造「操作成功/已执行/已触发导出/
           审核处理完成」等提示，也不再弹 confirm 假确认。能走到这里的均为未接线死按钮
           （真实按钮已被 _hasAction/__superPatchBound 检查放行），统一弹 warning
           「该功能暂未接入后端」并 console.warn 记录接线缺口。preventDefault/stopPropagation 保留。 */
        __pLog('SP','fallback_unwired', {branch:tt, txt:txt, row:trKey});
        console.warn('[P1] 未接线按钮:', txt||tt, trKey?('（行：'+trKey+'）'):'');
        __toastH9('⚠️ 该功能暂未接入后端','warning');
        return false;
      }catch(e6){ console.warn('[SuperPatch 6/6 click err]',e6); }
    }, true);
    console.info('[SuperPatch 6/6] 已激活 ✓');
  }catch(e){ console.warn('[SuperPatch 6/6 init err]',e); }

  console.info('['+PATCH_ID+'] 6合1超级补丁全部加载完毕 ✓');
})();

} /* end of 防重复注入保护 if */

/* ===== inventory.html inline block (run 3, #4/7) ===== */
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

/* ===== inventory.html inline block (run 3, #5/7) ===== */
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

/* ===== inventory.html inline block (run 3, #6/7) ===== */
/* 按钮防拦截：为有id的可点击元素预设 __superPatchBound，避免 SuperPatch 首次点击拦截 */
(function(){
  function __markBound(){
    var els=document.querySelectorAll('button[id], a[id], [data-action][id], .btn[id], .btn-action[id]');
    for(var i=0;i<els.length;i++){ var el=els[i]; if(!el.__superPatchBound){ el.__superPatchBound=1; } }
  }
  if(document.readyState==='loading'){ document.addEventListener('DOMContentLoaded',__markBound); }
  else { __markBound(); setTimeout(__markBound,500); }
})();

/* ===== inventory.html inline block (run 3, #7/7) ===== */
/* ===== __invApi: 库存物品真实 CRUD + 借用归还 ===== */
window.__invApi = (function(){
  var API = window.QAXQJT_API;
  var T = function(m,t){ try{ window.QinApp&&QinApp.Utils&&QinApp.Utils.toast(m,t||'info',3000); }catch(_){} };

  function _tbody(){ return document.querySelector('.table-wrapper tbody'); }
  // 弹窗按钮接线：window 捕获阶段早于页面 SuperPatch 3/6（其在 document 捕获拦截含“取消”文本的点击，
  // 仅加隐藏类、不移除节点），在此抢先处理，确保取消真实移除节点、保存真实提交，避免重复弹窗 id 冲突。
  function _wireModal(m, cancelSel, saveSel, onSave){
    function handler(ev){
      if(!m.isConnected){ window.removeEventListener('click', handler, true); return; }
      var t = ev.target;
      var node = (t && t.closest) ? t.closest(cancelSel+','+saveSel) : null;
      if(!node || !m.contains(node)) return;
      ev.preventDefault(); ev.stopPropagation();
      try{ ev.stopImmediatePropagation(); }catch(_){}
      if(node.matches(saveSel)){ onSave(); }
      else { m.remove(); window.removeEventListener('click', handler, true); }
    }
    window.addEventListener('click', handler, true);
    /* v20260929fix：点击遮罩空白处关闭弹窗（target 为根遮罩本身，不影响内容区点击），与全站弹窗交互一致 */
    m.addEventListener('click', function(ev){ if(ev.target === m){ m.remove(); try{ window.removeEventListener(handler, true); }catch(_){} } });
  }
  function _esc(s){ return (s==null?'':String(s)).replace(/[<>&"]/g,function(c){return{'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c];});}
  function _statusBadge(s){
    var map = { in_stock:'stock', borrowed:'borrowed', repair:'repair', scrapped:'scrapped', out_of_stock:'out' };
    var txt = { in_stock:'在库', borrowed:'借出', repair:'维修中', scrapped:'报废', out_of_stock:'缺货' };
    var cls = map[s]||'stock'; var label = txt[s]||s;
    return '<span class="status-badge '+cls+'">● '+_esc(label)+'</span>';
  }
  function _fmtDate(d){ if(!d) return '—'; try{ return new Date(d).toISOString().slice(0,10); }catch(_){ return '—'; } }

  // ====== v20260926 修复：全量缓存 + 本地筛选/tab/徽标 ======
  // 旧实现用 document.querySelector('select') 取分类，误中顶部「资产补图」表单的 select(name=invCategory, 默认 clothes)，
  // 导致每次请求都带 category=clothes，后端无匹配 → 列表永远“暂无库存数据”。
  var __ALL_ITEMS = [];
  var __ACTIVE_TAB = 'all';
  // 后端 category 为自由文本（如“道具”），按关键词归入 4 个业务大类
  function _tabOf(it){
    var c = String(it.category||'');
    if(/服|蟒|帔|靠|褶|衣|袍|裙/.test(c)) return 'costume';
    if(/音|响|灯|光|设备|话筒|音箱|喇叭|功放|麦克/.test(c)) return 'audio';
    if(/景|舞台|布景|幕布|大幕/.test(c)) return 'stage';
    if(/道具|盔|髯|把|帽|马鞭|刀|枪|剑|兵器/.test(c)) return 'helmet';
    return 'other';
  }
  function _filterBar(){ return document.getElementById('invListFilterBar'); }

  async function load(){
    var tb = _tbody();
    if(!tb){ return; }
    try{
      var rows = await API.get((QAXQJT_PATHS.INVENTORY_ITEMS || '/v1/inventory/items'), { query:{ page:1, pageSize:500 } });
      rows = Array.isArray(rows) ? rows : (rows && (rows.items||rows.list)) || [];
      __ALL_ITEMS = rows;
      _refreshCategoryOptions();
      _updateTabBadges();
      _updateStats(rows);
      renderFiltered();
    }catch(e){ console.warn('[__invApi.load]',e); T('❌ 加载失败：'+(e.message||e),'error'); }
  }

  function _refreshCategoryOptions(){
    var bar = _filterBar(); var sel = bar && bar.querySelector('#invFilterCategory');
    if(!sel) return;
    var keep = sel.value;
    var cats = {};
    __ALL_ITEMS.forEach(function(it){ var c = (it.category||'').trim(); if(c) cats[c]=1; });
    var names = Object.keys(cats).sort();
    sel.innerHTML = '<option value="">全部分类</option>' + names.map(function(c){ return '<option value="'+_esc(c)+'">'+_esc(c)+'</option>'; }).join('');
    sel.value = names.indexOf(keep)>=0 ? keep : '';
  }

  function _updateTabBadges(){
    var cnt = { all:__ALL_ITEMS.length, costume:0, helmet:0, audio:0, stage:0, other:0 };
    __ALL_ITEMS.forEach(function(it){ cnt[_tabOf(it)]++; });
    var map = { all:'invTabCntAll', costume:'invTabCntCostume', helmet:'invTabCntHelmet', audio:'invTabCntAudio', stage:'invTabCntStage' };
    Object.keys(map).forEach(function(k){ var el = document.getElementById(map[k]); if(el) el.textContent = String(cnt[k]); });
  }

  function _filteredRows(){
    var bar = _filterBar();
    var cat = bar && bar.querySelector('#invFilterCategory');
    var stat = bar && bar.querySelector('#invFilterStatus');
    var kwEl = bar && bar.querySelector('.search-box input');
    var catV = cat ? cat.value : '';
    var statV = stat ? stat.value : '';
    var kw = kwEl ? kwEl.value.trim().toLowerCase() : '';
    return __ALL_ITEMS.filter(function(it){
      if(__ACTIVE_TAB!=='all' && _tabOf(it)!==__ACTIVE_TAB) return false;
      if(catV && String(it.category||'')!==catV) return false;
      if(statV && String(it.status||'in_stock')!==statV) return false;
      if(kw){
        var hay = [it.name,it.sku,it.specModel,it.category,it.unit,it.location,it.borrower].join(' ').toLowerCase();
        if(hay.indexOf(kw)<0) return false;
      }
      return true;
    });
  }

  function renderFiltered(){
    var tb = _tbody(); if(!tb) return;
    var rows = _filteredRows();
    tb.innerHTML = '';
    if(!rows.length){
      tb.innerHTML = '<tr><td colspan="14" style="text-align:center;padding:24px;color:var(--text-light);">暂无库存数据，点击「新购入库」添加</td></tr>';
    }else{
      tb.innerHTML = rows.map(function(it){
        return '<tr data-id="'+_esc(it.id)+'">'
          + '<td style="text-align:center;"><input type="checkbox" class="batch-row-check" style="width:17px;height:17px;cursor:pointer;accent-color:var(--primary,#0F4C81);" /></td>'
          + '<td><strong style="color:var(--primary);">'+_esc(it.sku||'—')+'</strong></td>'
          + '<td><strong>'+_esc(it.name)+'</strong></td>'
          + '<td><span class="cat-badge">'+_esc(it.category||'—')+'</span></td>'
          + '<td>'+_esc(it.specModel||'—')+'</td>'
          + '<td><span class="'+(it.quantity<=it.safetyStock?'qty-low':'')+'">'+(it.quantity||0)+'</span></td>'
          + '<td>'+(it.safetyStock!=null?it.safetyStock+' '+(it.unit||''):'—')+'</td>'
          + '<td>'+_esc(it.unit||'—')+'</td>'
          + '<td>'+_fmtDate(it.createdAt)+'</td>'
          + '<td>'+_statusBadge(it.status)+'</td>'
          + '<td>'+_esc(it.borrower||'—')+'</td>'
          + '<td>'+_fmtDate(it.expectedReturnDate)+'</td>'
          + '<td>'+_fmtDate(it.lastCheckDate)+'</td>'
          + '<td><div class="admin-table-actions">'
          + '<button class="btn btn-secondary btn-sm __inv-view" title="查看">👁</button>'
          + '<button class="btn btn-primary btn-sm __inv-edit" title="编辑">✏️</button>'
          + '<button class="btn btn-sm __inv-borrow" style="color:#17a2b8;border-color:#17a2b8;padding:6px 10px;" title="借用">📤</button>'
          + '<button class="btn btn-sm __inv-return" style="color:#28a745;border-color:#28a745;padding:6px 10px;" title="归还">✅</button>'
          + '<button class="btn btn-sm __inv-repair" style="background:rgba(255,152,0,0.1);color:#ff9800;padding:6px 10px;" title="报修">🔧</button>'
          + '<button class="btn btn-sm __inv-scrap" style="background:rgba(220,53,69,0.1);color:#dc3545;padding:6px 10px;" title="报废">♻️</button>'
          + '<button class="btn btn-sm __inv-del" style="background:rgba(220,53,69,0.1);color:#dc3545;padding:6px 10px;" title="删除">🗑</button>'
          + '</div></td></tr>';
      }).join('');
    }
    _bindRowActions();
    try{ if(window.QinPagination && QinPagination.refresh) QinPagination.refresh(); }catch(_){}
  }

  function _exportCsv(){
    var rows = _filteredRows();
    if(!rows.length){ T('⚠️ 当前没有可导出的库存数据','error'); return; }
    var head = ['物品编号','物品名称','分类','规格型号','数量','安全库存','单位','入库日期','当前状态','借用人','预计归还','上次盘点','存放位置','备注'];
    var lines = rows.map(function(it){
      return [it.sku,it.name,it.category,it.specModel,it.quantity||0,it.safetyStock==null?'':it.safetyStock,it.unit,_fmtDate(it.createdAt),it.status||'in_stock',it.borrower,it.expectedReturnDate?_fmtDate(it.expectedReturnDate):'',it.lastCheckDate?_fmtDate(it.lastCheckDate):'',it.location,it.remark]
        .map(function(v){ v = String(v==null?'':v); return /[",\n]/.test(v) ? '"'+v.replace(/"/g,'""')+'"' : v; }).join(',');
    });
    var csv = '﻿' + head.join(',') + '\n' + lines.join('\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8;' }));
    a.download = '库存清单_'+new Date().toISOString().slice(0,10)+'.csv';
    document.body.appendChild(a); a.click(); a.remove();
    T('✅ 已导出 '+rows.length+' 条库存记录','success');
  }

  function _bindListControls(){
    var bar = _filterBar();
    if(bar && !bar.__invFilterBound){
      bar.__invFilterBound = 1;
      bar.querySelector('#invFilterCategory').addEventListener('change', renderFiltered);
      bar.querySelector('#invFilterStatus').addEventListener('change', renderFiltered);
      var kw = bar.querySelector('.search-box input');
      var t = null;
      kw.addEventListener('input', function(){ clearTimeout(t); t = setTimeout(renderFiltered, 250); });
      bar.querySelectorAll('button').forEach(function(b){
        b.__superPatchBound=1; b.__ts3Done=1;
        if((b.textContent||'').indexOf('刷新')>=0) b.addEventListener('click', function(){ load(); }, true);
        if((b.textContent||'').indexOf('导出')>=0) b.addEventListener('click', function(){ _exportCsv(); }, true);
      });
    }
    var tabs = document.getElementById('invTabs');
    if(tabs && !tabs.__invTabsBound){
      tabs.__invTabsBound = 1;
      tabs.querySelectorAll('.inv-tab').forEach(function(tab){
        tab.addEventListener('click', function(){
          tabs.querySelectorAll('.inv-tab').forEach(function(x){ x.classList.toggle('active', x===tab); });
          __ACTIVE_TAB = tab.getAttribute('data-tab') || 'all';
          renderFiltered();
        }, true);
      });
    }
  }

  function _updateStats(rows){
    rows = rows || __ALL_ITEMS;
    var total = rows.reduce(function(s,r){ return s+(Number(r.quantity)||0); },0);
    var kinds = rows.length;
    var v = document.querySelector('.stat-card--primary .stat-card-value'); if(v) v.innerHTML = total+'<span style="font-size:0.95rem;margin-left:4px;color:var(--text-light);">件</span>';
    // 趋势位改为"共 X 种"，消除 HTML 写死的"↑2"误导
    var trend = document.querySelector('.stat-card--primary .stat-card-trend');
    if(trend){ trend.className = 'stat-card-trend'; trend.style.background = 'rgba(15,76,129,0.08)'; trend.style.color = 'var(--primary,#0F4C81)'; trend.innerHTML = '<span>共</span><span>'+kinds+' 种</span>'; }
    var warn = rows.filter(function(r){ return r.safetyStock!=null && r.quantity<=r.safetyStock; }).length;
    var v2 = document.querySelector('.stat-card--danger .stat-card-value'); if(v2) v2.innerHTML = warn+'<span style="font-size:0.95rem;margin-left:4px;color:var(--text-light);">项</span>';
    // 大类真实件数（取全量缓存，不受当前筛选影响）
    var cg = { costume:0, helmet:0, audio:0, stage:0, other:0 };
    __ALL_ITEMS.forEach(function(it){ cg[_tabOf(it)] += Number(it.quantity)||0; });
    var sub = document.querySelector('.stat-card--primary .stat-card-sub');
    if(sub) sub.innerHTML = '<span>服装'+cg.costume+'</span><span class="divider"></span><span>道具'+(cg.helmet+cg.other)+'</span><span class="divider"></span><span>设备'+(cg.audio+cg.stage)+'</span>';
  }

  function _bindRowActions(){
    var tb = _tbody(); if(!tb) return;
    tb.querySelectorAll('tr').forEach(function(tr){
      var id = tr.getAttribute('data-id'); if(!id) return;
      tr.querySelectorAll('button').forEach(function(b){ b.__superPatchBound=1; b.__ts3Done=1; });
      var edit = tr.querySelector('.admin-table-actions .__inv-edit'); if(edit){ edit.onclick = function(){ openEdit(id); }; }
      var del = tr.querySelector('.admin-table-actions .__inv-del'); if(del){ del.onclick = function(){ remove(id); }; }
      var borrow = tr.querySelector('.admin-table-actions .__inv-borrow'); if(borrow){ borrow.onclick = function(){ openBorrow(id); }; }
      var ret = tr.querySelector('.admin-table-actions .__inv-return'); if(ret){ ret.onclick = function(){ doReturn(id); }; }
      var view = tr.querySelector('.admin-table-actions .__inv-view'); if(view){ view.onclick = function(){ openView(id); }; }
      var repair = tr.querySelector('.admin-table-actions .__inv-repair'); if(repair){ repair.onclick = function(){ doRepair(id); }; }
      var scrap = tr.querySelector('.admin-table-actions .__inv-scrap'); if(scrap){ scrap.onclick = function(){ doScrap(id); }; }
      /* v20261104: onclick 属性赋值兜底机制不可见，显式打标避免 详情/编辑/删除 首击被误吞 */
      tr.querySelectorAll('.admin-table-actions button, .admin-table-actions .btn').forEach(function(b){ b.__bindDone = 1; b.__superPatchBound = 1; });
    });
  }

  function openAdd(){ _openForm(null); }
  function openEdit(id){ API.get((QAXQJT_PATHS.INVENTORY_ITEMS_BY_ID || function (i) { return '/v1/inventory/items/' + i; })(id)).then(function(d){ _openForm(d); }).catch(function(e){ T('❌ 加载详情失败','error'); }); }
  function openView(id){ API.get((QAXQJT_PATHS.INVENTORY_ITEMS_BY_ID || function (i) { return '/v1/inventory/items/' + i; })(id)).then(function(d){ alert('物品：'+d.name+'\n编号：'+(d.sku||'—')+'\n分类：'+(d.category||'—')+'\n数量：'+(d.quantity||0)+' '+(d.unit||'')+'\n状态：'+(d.status||'—')); }).catch(function(){ T('❌ 加载失败','error'); }); }

  function _openForm(d){
    d = d||{};
    var __oldMods = document.querySelectorAll('#__invModal');
    for(var __oi=0;__oi<__oldMods.length;__oi++){ __oldMods[__oi].remove(); }
    var html = '<div id="__invModal" data-orig-qty="'+(d.quantity||0)+'" role="dialog" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;">'
      + '<div style="background:#fff;border-radius:12px;padding:24px;width:520px;max-width:92vw;max-height:88vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.3);">'
      + '<h3 style="margin:0 0 16px;color:var(--primary,#0F4C81);">'+(d.id?'编辑物品':'新购入库')+'</h3>'
      + '<div style="display:grid;gap:12px;">'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">物品编号 (SKU)</label><input id="__inv_sku" class="form-control" value="'+_esc(d.sku||'')+'"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">物品名称 *</label><input id="__inv_name" class="form-control" value="'+_esc(d.name||'')+'"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">分类</label><input id="__inv_cat" class="form-control" placeholder="如：戏曲服装·蟒袍" value="'+_esc(d.category||'')+'"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">规格型号</label><input id="__inv_spec" class="form-control" value="'+_esc(d.specModel||'')+'"></div>'
      + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">数量</label><input id="__inv_qty" type="number" class="form-control" value="'+(d.quantity||0)+'"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">单位</label><input id="__inv_unit" class="form-control" value="'+_esc(d.unit||'件')+'"></div>'
      + '</div>'
      + (d.id ? '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">📝 库存调整原因<span style="color:#dc3545;">（修改数量时必填，系统自动登记台账）</span></label><input id="__inv_reason" class="form-control" placeholder="如：盘点盘盈、领用出库、新购补登"></div>' : '')
      + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">安全库存</label><input id="__inv_safe" type="number" class="form-control" value="'+(d.safetyStock!=null?d.safetyStock:'')+'"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">单价(元)</label><input id="__inv_price" type="number" step="0.01" class="form-control" value="'+(d.unitPrice!=null?d.unitPrice:'')+'"></div>'
      + '</div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">存放位置</label><input id="__inv_loc" class="form-control" value="'+_esc(d.location||'')+'"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">图片URL（可经上方「资产图片上传」自动填充）</label><input id="__inv_imageUrl" class="form-control" value="'+_esc(d.imageUrl||window.__invLastImageUrl||'')+'"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">备注</label><textarea id="__inv_remark" class="form-control" rows="2">'+_esc(d.remark||'')+'</textarea></div>'
      + '</div>'
      + '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:20px;">'
      + '<button id="__inv_cancel" data-modal-close="1" class="btn btn-secondary" style="padding:8px 20px;">取消</button>'
      + '<button id="__inv_save" data-modal-act="save" class="btn btn-primary" style="padding:8px 20px;background:var(--primary,#0F4C81);color:#fff;border:none;">保存</button>'
      + '</div></div></div>';
    var div = document.createElement('div'); div.innerHTML = html; document.body.appendChild(div.firstChild);
    var m = document.getElementById('__invModal');
    var cBtn=m.querySelector('#__inv_cancel'); var sBtn=m.querySelector('#__inv_save');
    cBtn.__superPatchBound=1; cBtn.__ts3Done=1;
    sBtn.__superPatchBound=1; sBtn.__ts3Done=1;
    _wireModal(m, '#__inv_cancel', '#__inv_save', function(){ submit(d.id); });
  }

  async function submit(id){
    var name = document.getElementById('__inv_name').value.trim();
    if(!name){ T('⚠️ 物品名称必填','error'); return; }
    var qtyVal = Number(document.getElementById('__inv_qty').value)||0;
    var body = { name: name };
    // 新建直接带数量；编辑时仅当数量发生变化才提交 quantity，且必须带调整原因（后端自动登记台账）
    if(!id){ body.quantity = qtyVal; }
    else {
      var modalEl = document.getElementById('__invModal');
      var origQty = Number(modalEl && modalEl.getAttribute('data-orig-qty'))||0;
      if(qtyVal !== origQty){
        var reasonEl = document.getElementById('__inv_reason');
        var reason = reasonEl ? reasonEl.value.trim() : '';
        if(!reason){ T('⚠️ 修改库存数量必须填写「库存调整原因」，系统将自动登记出入库台账','error',5000); return; }
        body.quantity = qtyVal;
        body.adjustReason = reason;
      }
    }
    var v;
    v = document.getElementById('__inv_sku').value.trim(); if(v) body.sku = v;
    v = document.getElementById('__inv_cat').value.trim(); if(v) body.category = v;
    v = document.getElementById('__inv_spec').value.trim(); if(v) body.specModel = v;
    v = document.getElementById('__inv_unit').value.trim(); if(v) body.unit = v;
    v = document.getElementById('__inv_safe').value; if(v!=='') body.safetyStock = Number(v);
    v = document.getElementById('__inv_price').value; if(v!=='') body.unitPrice = Number(v);
    v = document.getElementById('__inv_loc').value.trim(); if(v) body.location = v;
    /* P1修复:上传URL随物品提交（对照 server/src/controllers/inventory.js createItem/updateItem 的 b.imageUrl） */
    v = document.getElementById('__inv_imageUrl').value.trim(); if(v) body.imageUrl = v;
    v = document.getElementById('__inv_remark').value.trim(); if(v) body.remark = v;
    try{
      if(id){ await API.patch((QAXQJT_PATHS.INVENTORY_ITEMS_BY_ID || function (i) { return '/v1/inventory/items/' + i; })(id), body); T('✅ 物品已更新','success'); }
      else { await API.post((QAXQJT_PATHS.INVENTORY_ITEMS || '/v1/inventory/items'), body); T('✅ 物品已入库','success'); }
      document.getElementById('__invModal').remove();
      await load();
    }catch(e){ T('❌ 保存失败：'+(e.message||e),'error'); }
  }

  async function remove(id){
    if(!confirm('确认删除该物品？此操作不可撤销！')) return;
    try{ await API.del((QAXQJT_PATHS.INVENTORY_ITEMS_BY_ID || function (i) { return '/v1/inventory/items/' + i; })(id)); T('🗑 已删除','success'); await load(); }
    catch(e){ T('❌ 删除失败：'+(e.message||e),'error'); }
  }

  function openBorrow(id){
    var html = '<div id="__invBorrowModal" role="dialog" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;">'
      + '<div style="background:#fff;border-radius:12px;padding:24px;width:400px;max-width:92vw;">'
      + '<h3 style="margin:0 0 16px;">借用登记</h3>'
      + '<div style="display:grid;gap:12px;">'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">借用人 *</label><input id="__br_borrower" class="form-control"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">借用数量</label><input id="__br_qty" type="number" class="form-control" value="1"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">预计归还日期</label><input id="__br_return" type="date" class="form-control"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">用途</label><input id="__br_purpose" class="form-control"></div>'
      + '</div>'
      + '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:20px;">'
      + '<button id="__br_cancel" data-modal-close="1" class="btn btn-secondary">取消</button>'
      + '<button id="__br_save" data-modal-act="save" class="btn btn-primary" style="background:var(--primary,#0F4C81);color:#fff;border:none;">确认借用</button>'
      + '</div></div></div>';
    var __oldBorrow = document.querySelectorAll('#__invBorrowModal');
    for(var __bi=0;__bi<__oldBorrow.length;__bi++){ __oldBorrow[__bi].remove(); }
    var div=document.createElement('div'); div.innerHTML=html; document.body.appendChild(div.firstChild);
    var m=document.getElementById('__invBorrowModal');
    var cBtn=m.querySelector('#__br_cancel'); var sBtn=m.querySelector('#__br_save');
    cBtn.__superPatchBound=1; cBtn.__ts3Done=1;
    sBtn.__superPatchBound=1; sBtn.__ts3Done=1;
    _wireModal(m, '#__br_cancel', '#__br_save', function(){ doBorrow(id); });
  }

  async function doBorrow(id){
    var borrower = document.getElementById('__br_borrower').value.trim();
    if(!borrower){ T('⚠️ 借用人必填','error'); return; }
    try{
      await API.post((QAXQJT_PATHS.INVENTORY_RECORDS || '/v1/inventory/records'), { itemId:id, opType:'borrow', quantity:Number(document.getElementById('__br_qty').value)||1, borrower:borrower, expectedReturnDate:document.getElementById('__br_return').value||'', usage:document.getElementById('__br_purpose').value.trim()||'' });
      T('✅ 借用登记成功','success'); document.getElementById('__invBorrowModal').remove(); await load();
    }catch(e){ T('❌ 借用失败：'+(e.message||e),'error'); }
  }

  async function doReturn(id){
    if(!confirm('确认归还该物品？')) return;
    try{ await API.post((QAXQJT_PATHS.INVENTORY_RECORDS || '/v1/inventory/records'), { itemId:id, opType:'return', quantity:1 }); T('✅ 归还成功','success'); await load(); }
    catch(e){ T('❌ 归还失败：'+(e.message||e),'error'); }
  }

  async function doRepair(id){
    try{ await API.patch((QAXQJT_PATHS.INVENTORY_ITEMS_BY_ID || function (i) { return '/v1/inventory/items/' + i; })(id), { status:'repair' }); T('🔧 已标记维修中','success'); await load(); }
    catch(e){ T('❌ 操作失败：'+(e.message||e),'error'); }
  }

  async function doScrap(id){
    if(!confirm('确认报废该物品？')) return;
    try{ await API.patch((QAXQJT_PATHS.INVENTORY_ITEMS_BY_ID || function (i) { return '/v1/inventory/items/' + i; })(id), { status:'scrapped' }); T('♻️ 已报废','success'); await load(); }
    catch(e){ T('❌ 操作失败：'+(e.message||e),'error'); }
  }

  function bind(){
    var btns = document.querySelectorAll('.admin-page-actions .btn');
    if(btns[0]){ btns[0].__superPatchBound=1; btns[0].onclick=function(){ openAdd(); }; }
    if(btns[1]){ btns[1].__superPatchBound=1; btns[1].onclick=function(){ openBorrowPicker(); }; }
    if(btns[2]){ btns[2].__superPatchBound=1; btns[2].onclick=function(){ openReturnPicker(); }; }
    if(btns[3]){ btns[3].__superPatchBound=1; btns[3].onclick=function(){ batchSetStatus('in_stock','启用'); }; }
    if(btns[4]){ btns[4].__superPatchBound=1; btns[4].onclick=function(){ batchSetStatus('out_of_stock','禁用/下架'); }; }
    if(btns[5]){ btns[5].__superPatchBound=1; btns[5].onclick=function(){ batchSetStatus('scrapped','报废'); }; }
    if(btns[6]){ btns[6].__superPatchBound=1; btns[6].onclick=function(){ openStocktake(); }; }
    var refresh = document.querySelector('.btn-secondary.btn-sm');
    if(refresh && refresh.textContent.indexOf('刷新')>=0){ refresh.__superPatchBound=1; refresh.onclick=function(){ load(); }; }
  }

  /* ========= 批量操作 + 盘点 + 借用/归还选择器 + 补货 ========= */
  function _selectedIds(){
    var ids = [];
    document.querySelectorAll('.batch-row-check:checked').forEach(function(cb){
      var tr = cb.closest('tr'); if(tr){ var id = tr.getAttribute('data-id'); if(id) ids.push(id); }
    });
    return ids;
  }

  async function batchSetStatus(status, label){
    var ids = _selectedIds();
    if(!ids.length){ T('⚠️ 请先勾选要'+label+'的物品（表格最左侧复选框）','error',4000); return; }
    if(!confirm('确认将选中的 '+ids.length+' 件物品批量「'+label+'」？')) return;
    var ok = 0, fail = 0;
    for(var i=0;i<ids.length;i++){
      try{ await API.patch((QAXQJT_PATHS.INVENTORY_ITEMS_BY_ID || function (i) { return '/v1/inventory/items/' + i; })(ids[i]), { status: status }); ok++; }
      catch(e){ fail++; console.warn('[inv.batch] '+ids[i], e); }
    }
    T('✅ 批量'+label+'完成：成功 '+ok+' 件'+(fail?'/失败 '+fail+' 件':''), fail?'error':'success', 4000);
    await load();
  }

  function openBorrowPicker(){
    var available = __ALL_ITEMS.filter(function(it){ return String(it.status||'in_stock')==='in_stock' && (Number(it.quantity)||0)>0; });
    if(!available.length){ T('⚠️ 暂无库存充足的物品可借用','error'); return; }
    var html = '<div id="__invPickBorrow" role="dialog" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;">'
      + '<div style="background:#fff;border-radius:12px;padding:24px;width:520px;max-width:92vw;max-height:80vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.3);">'
      + '<h3 style="margin:0 0 16px;color:var(--primary,#0F4C81);">📤 借用登记 — 选择物品</h3>'
      + '<p style="margin:0 0 12px;font-size:0.85rem;color:var(--text-light,#666);">点击下方物品进行借用登记，仅显示库存充足且在库的物品。</p>'
      + '<div style="display:grid;gap:8px;">'
      + available.map(function(it){
          return '<div data-pick="'+_esc(it.id)+'" style="padding:10px 14px;border:1px solid #e5e7eb;border-radius:8px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;transition:all .15s;" onmouseover="this.style.borderColor=\'var(--primary,#0F4C81)\';this.style.background=\'#f0f7ff\'" onmouseout="this.style.borderColor=\'#e5e7eb\';this.style.background=\'#fff\'">'
            + '<div><strong>'+_esc(it.name)+'</strong><div style="font-size:0.78rem;color:var(--text-light,#999);">'+_esc(it.sku||'—')+' · '+_esc(it.category||'—')+'</div></div>'
            + '<div style="text-align:right;"><strong style="color:var(--primary);">'+(it.quantity||0)+' '+(it.unit||'件')+'</strong><div style="font-size:0.75rem;color:#28a745;">点击借用 →</div></div>'
            + '</div>';
        }).join('')
      + '</div>'
      + '<div style="display:flex;justify-content:flex-end;margin-top:16px;"><button id="__pb_cancel" data-modal-close="1" class="btn btn-secondary">取消</button></div>'
      + '</div></div>';
    var __old = document.querySelectorAll('#__invPickBorrow');
    for(var i=0;i<__old.length;i++){ __old[i].remove(); }
    var div = document.createElement('div'); div.innerHTML = html; document.body.appendChild(div.firstChild);
    var m = document.getElementById('__invPickBorrow');
    m.querySelectorAll('[data-pick]').forEach(function(row){
      row.__superPatchBound=1; row.__ts3Done=1;
      row.onclick = function(){ var id = row.getAttribute('data-pick'); m.remove(); openBorrow(id); };
    });
    var cBtn = m.querySelector('#__pb_cancel');
    cBtn.__superPatchBound=1; cBtn.__ts3Done=1;
    cBtn.onclick = function(){ m.remove(); };
  }

  function openReturnPicker(){
    var borrowed = __ALL_ITEMS.filter(function(it){ return String(it.status||'')==='borrowed' || it.borrower; });
    if(!borrowed.length){ T('⚠️ 当前没有借用中的物品','error'); return; }
    var html = '<div id="__invPickReturn" role="dialog" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;">'
      + '<div style="background:#fff;border-radius:12px;padding:24px;width:520px;max-width:92vw;max-height:80vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.3);">'
      + '<h3 style="margin:0 0 16px;color:var(--primary,#0F4C81);">✅ 归还登记 — 选择物品</h3>'
      + '<p style="margin:0 0 12px;font-size:0.85rem;color:var(--text-light,#666);">点击下方物品确认归还。</p>'
      + '<div style="display:grid;gap:8px;">'
      + borrowed.map(function(it){
          return '<div data-ret="'+_esc(it.id)+'" style="padding:10px 14px;border:1px solid #e5e7eb;border-radius:8px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;transition:all .15s;" onmouseover="this.style.borderColor=\'#28a745\';this.style.background=\'#f0fff4\'" onmouseout="this.style.borderColor=\'#e5e7eb\';this.style.background=\'#fff\'">'
            + '<div><strong>'+_esc(it.name)+'</strong><div style="font-size:0.78rem;color:var(--text-light,#999);">借用人：'+_esc(it.borrower||'—')+'</div></div>'
            + '<div style="text-align:right;"><div style="font-size:0.75rem;color:#28a745;">点击归还 →</div></div>'
            + '</div>';
        }).join('')
      + '</div>'
      + '<div style="display:flex;justify-content:flex-end;margin-top:16px;"><button id="__pr_cancel" data-modal-close="1" class="btn btn-secondary">取消</button></div>'
      + '</div></div>';
    var __old = document.querySelectorAll('#__invPickReturn');
    for(var i=0;i<__old.length;i++){ __old[i].remove(); }
    var div = document.createElement('div'); div.innerHTML = html; document.body.appendChild(div.firstChild);
    var m = document.getElementById('__invPickReturn');
    m.querySelectorAll('[data-ret]').forEach(function(row){
      row.__superPatchBound=1; row.__ts3Done=1;
      row.onclick = function(){ var id = row.getAttribute('data-ret'); m.remove(); doReturn(id); };
    });
    var cBtn = m.querySelector('#__pr_cancel');
    cBtn.__superPatchBound=1; cBtn.__ts3Done=1;
    cBtn.onclick = function(){ m.remove(); };
  }

  function openStocktake(){
    var rows = __ALL_ITEMS.slice();
    if(!rows.length){ T('⚠️ 暂无库存物品可盘点','error'); return; }
    var html = '<div id="__invStocktake" role="dialog" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;">'
      + '<div style="background:#fff;border-radius:12px;padding:24px;width:680px;max-width:94vw;max-height:85vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.3);">'
      + '<h3 style="margin:0 0 8px;color:var(--primary,#0F4C81);">📋 库存盘点</h3>'
      + '<p style="margin:0 0 16px;font-size:0.85rem;color:var(--text-light,#666);">核对实际数量，系统将自动登记盘点差异台账。日期默认今天。</p>'
      + '<div style="margin-bottom:12px;display:flex;gap:10px;align-items:center;"><label style="font-size:0.85rem;">盘点日期</label><input id="__st_date" type="date" class="form-control" style="width:160px;" value="'+new Date().toISOString().slice(0,10)+'"></div>'
      + '<div style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">'
      + '<table style="width:100%;border-collapse:collapse;font-size:0.88rem;"><thead><tr style="background:#f9fafb;">'
      + '<th style="padding:8px;text-align:left;">物品</th><th style="padding:8px;">系统数量</th><th style="padding:8px;">实际数量</th><th style="padding:8px;">差异</th>'
      + '</tr></thead><tbody>'
      + rows.map(function(it){
          return '<tr data-id="'+_esc(it.id)+'" style="border-top:1px solid #f3f4f6;">'
            + '<td style="padding:8px;"><strong>'+_esc(it.name)+'</strong><div style="font-size:0.75rem;color:var(--text-light,#999);">'+_esc(it.sku||'—')+'</div></td>'
            + '<td style="padding:8px;text-align:center;">'+(it.quantity||0)+' '+(it.unit||'')+'</td>'
            + '<td style="padding:8px;text-align:center;"><input type="number" class="__st_qty" data-orig="'+(it.quantity||0)+'" value="'+(it.quantity||0)+'" min="0" style="width:70px;padding:4px 6px;border:1px solid #d1d5db;border-radius:4px;text-align:center;"></td>'
            + '<td class="__st_diff" style="padding:8px;text-align:center;color:#999;">0</td>'
            + '</tr>';
        }).join('')
      + '</tbody></table></div>'
      + '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:18px;">'
      + '<button id="__st_cancel" data-modal-close="1" class="btn btn-secondary">取消</button>'
      + '<button id="__st_save" data-modal-act="save" class="btn btn-primary" style="background:var(--primary,#0F4C81);color:#fff;border:none;">确认盘点</button>'
      + '</div></div></div>';
    var __old = document.querySelectorAll('#__invStocktake');
    for(var i=0;i<__old.length;i++){ __old[i].remove(); }
    var div = document.createElement('div'); div.innerHTML = html; document.body.appendChild(div.firstChild);
    var m = document.getElementById('__invStocktake');
    m.querySelectorAll('.__st_qty').forEach(function(inp){
      inp.addEventListener('input', function(){
        var orig = Number(inp.getAttribute('data-orig'))||0;
        var cur = Number(inp.value); if(isNaN(cur)) cur = orig;
        var diff = cur - orig;
        var td = inp.closest('tr').querySelector('.__st_diff');
        td.textContent = diff===0 ? '0' : (diff>0 ? '+'+diff : String(diff));
        td.style.color = diff>0 ? '#28a745' : (diff<0 ? '#dc3545' : '#999');
      });
    });
    var cBtn = m.querySelector('#__st_cancel'), sBtn = m.querySelector('#__st_save');
    cBtn.__superPatchBound=1; cBtn.__ts3Done=1;
    sBtn.__superPatchBound=1; sBtn.__ts3Done=1;
    cBtn.onclick = function(){ m.remove(); };
    sBtn.onclick = function(){ submitStocktake(m); };
  }

  async function submitStocktake(m){
    var date = document.getElementById('__st_date').value || new Date().toISOString().slice(0,10);
    var rows = m.querySelectorAll('tbody tr');
    var changed = [], unchanged = 0;
    rows.forEach(function(tr){
      var id = tr.getAttribute('data-id');
      var inp = tr.querySelector('.__st_qty');
      var orig = Number(inp.getAttribute('data-orig'))||0;
      var cur = Number(inp.value); if(isNaN(cur) || cur<0) cur = orig;
      if(cur !== orig){ changed.push({ id:id, qty:cur, name:tr.querySelector('strong').textContent }); }
      else unchanged++;
    });
    if(!changed.length){ T('ℹ️ 盘点完成：'+unchanged+' 件物品数量无差异','info'); m.remove(); return; }
    if(!confirm('共 '+changed.length+' 件物品数量有差异，将自动登记出入库台账。确认提交？')) return;
    var ok = 0, fail = 0;
    for(var i=0;i<changed.length;i++){
      try{
        await API.patch((QAXQJT_PATHS.INVENTORY_ITEMS_BY_ID || function (i) { return '/v1/inventory/items/' + i; })(changed[i].id), {
          quantity: changed[i].qty,
          adjustReason: '库存盘点调整（'+date+'）：'+(changed[i].qty>0?'盘盈':'盘亏'),
          lastCheckDate: date
        });
        ok++;
      }catch(e){ fail++; console.warn('[inv.stocktake] '+changed[i].id, e); }
    }
    T('✅ 盘点完成：'+ok+' 件已调整'+(unchanged?(' / '+unchanged+' 件无差异'):'')+(fail?('/ 失败 '+fail):''), fail?'error':'success', 5000);
    m.remove();
    await load();
  }

  function openRestock(id){
    var it = __ALL_ITEMS.filter(function(x){ return x.id===id; })[0];
    if(!it){ T('⚠️ 物品不存在','error'); return; }
    var safe = Number(it.safetyStock)||0;
    var cur = Number(it.quantity)||0;
    var suggest = safe > cur ? (safe - cur) : 1;
    var html = '<div id="__invRestock" role="dialog" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;">'
      + '<div style="background:#fff;border-radius:12px;padding:24px;width:420px;max-width:92vw;box-shadow:0 20px 60px rgba(0,0,0,0.3);">'
      + '<h3 style="margin:0 0 16px;color:var(--primary,#0F4C81);">📦 立即补货</h3>'
      + '<div style="background:#f9fafb;border-radius:8px;padding:12px;margin-bottom:14px;">'
      + '<div><strong>'+_esc(it.name)+'</strong> <span style="color:var(--text-light,#999);font-size:0.85rem;">'+_esc(it.sku||'—')+'</span></div>'
      + '<div style="font-size:0.85rem;margin-top:4px;">当前库存：<strong style="color:#dc3545;">'+cur+' '+(it.unit||'件')+'</strong>'
      + (safe? ' · 安全库存：'+safe+' '+(it.unit||'件')+' · 缺额：'+(safe-cur):'') + '</div>'
      + '</div>'
      + '<div style="display:grid;gap:12px;">'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">补货数量 *</label><input id="__rs_qty" type="number" class="form-control" value="'+suggest+'" min="1"></div>'
      + '<div><label style="display:block;margin-bottom:4px;font-size:0.85rem;">补货原因</label><input id="__rs_reason" class="form-control" value="库存低于安全阈值，紧急补货"></div>'
      + '</div>'
      + '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:18px;">'
      + '<button id="__rs_cancel" data-modal-close="1" class="btn btn-secondary">取消</button>'
      + '<button id="__rs_save" data-modal-act="save" class="btn btn-primary" style="background:var(--primary,#0F4C81);color:#fff;border:none;">确认补货</button>'
      + '</div></div></div>';
    var __old = document.querySelectorAll('#__invRestock');
    for(var i=0;i<__old.length;i++){ __old[i].remove(); }
    var div = document.createElement('div'); div.innerHTML = html; document.body.appendChild(div.firstChild);
    var m = document.getElementById('__invRestock');
    var cBtn = m.querySelector('#__rs_cancel'), sBtn = m.querySelector('#__rs_save');
    cBtn.__superPatchBound=1; cBtn.__ts3Done=1;
    sBtn.__superPatchBound=1; sBtn.__ts3Done=1;
    cBtn.onclick = function(){ m.remove(); };
    sBtn.onclick = async function(){
      var qty = Number(document.getElementById('__rs_qty').value)||0;
      if(!(qty>0)){ T('⚠️ 补货数量必须大于 0','error'); return; }
      var reason = document.getElementById('__rs_reason').value.trim() || '库存补货';
      try{
        await API.patch((QAXQJT_PATHS.INVENTORY_ITEMS_BY_ID || function (i) { return '/v1/inventory/items/' + i; })(id), {
          quantity: cur + qty,
          adjustReason: reason
        });
        T('✅ 补货成功：+'+qty+' '+(it.unit||'件'), 'success');
        m.remove();
        await load();
      }catch(e){ T('❌ 补货失败：'+(e.message||e),'error'); }
    };
  }

  if(document.readyState==='loading'){ document.addEventListener('DOMContentLoaded',function(){ bind(); _bindListControls(); load(); }); }
  else { bind(); _bindListControls(); load(); }

  return { load:load, openAdd:openAdd, openEdit:openEdit, submit:submit, remove:remove, openRestock:openRestock, openBorrow:openBorrow, doReturn:doReturn, openStocktake:openStocktake, batchSetStatus:batchSetStatus };
})();
