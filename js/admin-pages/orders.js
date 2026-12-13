/* orders.js — 从 admin/orders.html 抽取的内联脚本（第 4/4 段，保持原执行位置） */

/* ===== orders.html inline block (run 4, #1/8) ===== */
(function(){
    // 订单派工模块：行当口径（20261003 修订）6 大行 + 角子 + 后勤 + 武场/文场，与 cast-sheet / 花名册一致
    // 20260922 真实化：派工候选名单来自 /v1/performers（在册真实演职人员），不再内置假名
    var ORD_GROUPS = [
      { k:'sheng',    n:'生行（文须生·武须生·小生）', ppl:[] },
      { k:'chou',     n:'丑行（丑角）', ppl:[] },
      { k:'jing',     n:'净行（大花脸·二花脸）', ppl:[] },
      { k:'dan',      n:'旦行（正旦·小旦·彩旦·二架旦）', ppl:[] },
      { k:'erjia',    n:'二架（门官·家院）', ppl:[] },
      { k:'juezi',    n:'角子（龙套·校尉·刀斧手·丫鬟·彩女·长随官）', ppl:[] },
      { k:'wuchang',  n:'武场（司鼓·梆子·打击乐）', ppl:[] },
      { k:'wenchang', n:'文场（板胡·二胡·扬琴等）', ppl:[] },
      { k:'houqin',   n:'后勤（衣箱·帽箱·电工·前场·剧务·舞台保障）', ppl:[] }
    ];
    // 25 分类（23 角色 + 武场 + 文场），规则与 cast-sheet.html _bucketOf 完全一致
    var ORD_ROLE_RULES = [
      ['武场', /武场|司鼓|板鼓|梆子|大锣|小锣|马锣|铙|钹|镲|堂鼓|战鼓|木鱼|打击|鼓师|武二手|鼓/],
      ['文场', /文场|板胡|二胡|高胡|椰胡|扬琴|琵琶|三弦|古筝|竹笛|梅管|唢呐|海笛|笙|大提琴|贝司|提琴|电子琴|文二手|琴/],
      ['帽箱', /帽箱|盔箱|盔头|盔|戏帽|帽倌|王帽|纱帽|扎巾|额子|凤冠|驸马套/],
      ['衣箱', /衣箱|箱倌|行头|服装|跟包|化妆|大头|勾脸|脸谱|道具/],
      ['电工', /电工|灯光|音响|话筒|耳麦|麦|配电|设备/],
      ['剧务', /剧务|舞台监督|监督|催场|场记|字幕|装台|布景|拆台/],
      ['前场', /前场|前台|检票|引导|后勤/],
      ['大花脸', /大花脸|大净|铜锤|包公|包拯|徐延昭|尉迟恭/],
      ['二花脸', /二花脸|架子花|武花|副净|武净|花脸|净|张飞|李逵|曹操/],
      ['丑角', /丑/],
      ['武须生', /武须生|靠把|红生|武老生|武生|关羽|关公|赵匡胤/],
      ['文须生', /须生|老生|安工|衰派/],
      ['小生', /小生/],
      ['正旦', /正旦|青衣|老旦/],
      ['小旦', /小旦|花旦|闺门旦|武旦|刀马旦/],
      ['彩旦', /彩旦|丑婆|丑旦/],
      ['二架旦', /二架旦|二路旦|二架女/],
      ['门官', /门官|二架男/],
      ['家院', /家院|老管家|老仆/],
      ['校尉', /校尉/],
      ['刀斧手', /刀斧手|刽子手/],
      ['丫鬟', /丫鬟|丫环|使女/],
      ['彩女', /彩女|宫娥/],
      ['长随官', /长随官|长随/],
      ['龙套', /龙套|青袍|文堂|流行/]
    ];
    function _ordStdRole(role){
      var s = String(role||'');
      for (var i=0;i<ORD_ROLE_RULES.length;i++){ if (ORD_ROLE_RULES[i][1].test(s)) return ORD_ROLE_RULES[i][0]; }
      return '前场';
    }
    var ORD_GROUP_OF = {
      '文须生':'sheng', '武须生':'sheng', '小生':'sheng',
      '丑角':'chou',
      '大花脸':'jing', '二花脸':'jing',
      '正旦':'dan', '小旦':'dan', '彩旦':'dan', '二架旦':'dan',
      '门官':'erjia', '家院':'erjia',
      '龙套':'juezi', '校尉':'juezi', '刀斧手':'juezi', '丫鬟':'juezi', '彩女':'juezi', '长随官':'juezi',
      '帽箱':'houqin', '电工':'houqin', '前场':'houqin', '衣箱':'houqin', '剧务':'houqin',
      '武场':'wuchang', '文场':'wenchang'
    };
    function _ordBucket(role){
      return ORD_GROUP_OF[_ordStdRole(role)] || 'houqin';
    }
    var box = document.getElementById('dpCastBox');
    function _hx_ord(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
    function _renderDispatch(){
      if (!box) return;
      box.innerHTML = '';
      ORD_GROUPS.forEach(function(grp){
        var card = document.createElement('div');
        card.className = 'dispatch-group-card';
        var head = '<div class="dispatch-group-head">'
          + '<span class="dispatch-group-count">'+_hx_ord(grp.ppl.length)+'</span>'
          + '<strong class="dispatch-group-title">'+_hx_ord(grp.n)+'</strong>'
          + '<span class="dispatch-group-sub">可多选·每人备注</span>'
          + '</div>';
        var items = grp.ppl.map(function(p, idx){
          var sid = 'dp_'+grp.k+'_'+idx;
          var pName = String(p.name||'').replace(/（/g,'(').replace(/）/g,')');
          // 演员6行显示标准角色；武场/文场保留原始乐器工种
          var dispRole = (grp.k==='wuchang'||grp.k==='wenchang') ? (p.role||'') : (p.stdRole||p.role||'');
          var label = dispRole ? (_hx_ord(p.name)+'<small style="color:#94a3b8;margin-left:6px;">'+_hx_ord(dispRole)+'</small>') : _hx_ord(p.name);
          return '<div class="dispatch-item">'
            + '<input type="checkbox" class="dp-cb dispatch-cb" id="'+_hx_ord(sid)+'" name="dpCast['+_hx_ord(grp.k)+'][]" value="'+_hx_ord(pName)+'" data-dp-group="'+_hx_ord(grp.k)+'" data-cast-group="'+_hx_ord(grp.n)+'" data-cast-role="'+_hx_ord(dispRole)+'" data-dp-pid="'+_hx_ord(p.pid||'')+'">'
            + '<label for="'+_hx_ord(sid)+'" class="dispatch-label">'+label+'</label>'
            + '<input type="text" class="dispatch-note" placeholder="饰演/角色/备注（如：艾千/黄桂英/前场）" data-dp-note="'+_hx_ord(grp.k)+'|'+idx+'">'
            + '</div>';
        }).join('');
        if (!grp.ppl.length) items = '<div style="padding:8px 10px;color:#94a3b8;font-size:.85rem;">暂无该工种在册人员</div>';
        card.innerHTML = head + items;
        box.appendChild(card);
      });
      var allCb = document.querySelectorAll('#dpCastBox .dp-cb');
      // 常用上场班底 = 演员 6 大行（不含武场/文场）；以结构化 data-dp-group 为唯一判定来源
      var COMMON_GROUPS = ['sheng','chou','jing','dan','erjia','juezi'];
      function isCommonCb(cb){ return COMMON_GROUPS.indexOf(cb.getAttribute('data-dp-group')) >= 0; }
      function syncCommonBtn(){
        var btn = document.getElementById('dpSelCommon');
        if (!btn) return false;
        var cbs = Array.prototype.slice.call(document.querySelectorAll('#dpCastBox .dp-cb')).filter(isCommonCb);
        var allOn = cbs.length > 0 && cbs.every(function(cb){ return cb.checked; });
        // 文案禁用「取消/关闭/派工」等词：会被站内 SuperPatch3/死按钮兜底按关键词截停
        btn.textContent = allOn ? '↩️ 撤下常用班底' : '⚡ 一键派常用班底';
        return allOn;
      }
      window.__dpSyncCommonBtn = syncCommonBtn;
      function recount(){
        var n = document.querySelectorAll('#dpCastBox .dp-cb:checked').length;
        var el = document.getElementById('dpSelCount');
        if (el) { el.textContent = '已选 '+n+' 人'; }
        syncCommonBtn();
      }
      allCb.forEach(function(cb){ cb.addEventListener('change', recount); });
      if (!window.__dpCommonBound) {
        window.__dpCommonBound = 1;
        var btnCommon = document.getElementById('dpSelCommon');
        // 标记为「已真实绑定」，让站内死按钮兜底委托跳过，避免按文案关键词截停（20261002）
        if (btnCommon) {
          btnCommon.__bindDone = 1;
          btnCommon.addEventListener('click', function(){
            // 演员 6 组已全选→再次点击撤下常用班底；否则补齐 6 组（武场/文场保持手动勾选）
            var turnOff = syncCommonBtn();
            document.querySelectorAll('#dpCastBox .dp-cb').forEach(function(cb){
              if (isCommonCb(cb)) cb.checked = !turnOff;
            });
            recount();
          });
        }
        var btnClear = document.getElementById('dpClearAll');
        if (btnClear) {
          btnClear.__bindDone = 1;
          btnClear.addEventListener('click', function(){
          document.querySelectorAll('#dpCastBox .dp-cb').forEach(function(cb){ cb.checked = false; });
          document.querySelectorAll('#dpCastBox input[data-dp-note]').forEach(function(i){ i.value=''; });
          var rmk = document.getElementById('dpRemark'); if (rmk) rmk.value='';
          recount();
          });
        }
      }
    }
    _renderDispatch();
    if (window.QAXQJT_API) {
      QAXQJT_API.get((QAXQJT_PATHS.PERFORMERS || '/v1/performers'), { query:{ pageSize:500 } }).then(function(d){
        var items = Array.isArray(d) ? d : ((d && d.items) || []);
        var seen = {};
        items.forEach(function(p){
          var name = p.name || p.performerName || '';
          // 仅在岗人员可派工：停用/待审核/离职不进入候选（与花名册 isOn 同口径，20261002）
          if (!name || seen[name]) return;
          if (p.status && p.status !== 'active') return;
          seen[name] = 1;
          var role = p.primaryRole || p.roleCategory || p.role || '';
          var std = _ordStdRole(role);
          var k = ORD_GROUP_OF[std] || 'houqin';
          var g = ORD_GROUPS.filter(function(x){ return x.k===k; })[0];
          // v20261011 performerId 打通：候选携带演员档案 id，保存时随派工单提交，后端落库 CastSheetCrew.performerId
          if (g) g.ppl.push({ name:name, role:role, stdRole:std, pid:p.id || '' });
        });
        _renderDispatch();
      }).catch(function(){ /* 未登录时保持空态，不造假数据 */ });
    }
    // 打开派工弹窗（读取当行数据）
    function openDispatch(anchorEl){
      var tr = anchorEl; while(tr && tr.tagName!=='TR') tr = tr.parentNode;
      var tds = tr ? tr.querySelectorAll('td') : [];
      var no='—', cust='—', date='—';
      if (tds.length>=13) {
        no   = (tds[0].innerText||'').trim();
        cust = (tds[1].innerText||'').trim() + ' / ' + (tds[6].innerText||'').trim();
        date = (tds[5].innerText||'').trim() + ' · ' + (tds[4].innerText||'').trim();
      }
      document.getElementById('dpOrderNo').textContent = no;
      document.getElementById('dpCust').textContent    = cust;
      document.getElementById('dpDate').textContent    = date;
      document.getElementById('dispatchOrderBadge').textContent = '订单 '+no;
      var o=document.getElementById('dispatchOverlay'), m=document.getElementById('dispatchModal');
      o.classList.add('active'); o.classList.remove('csp-hide','modal-overlay-hide'); o.style.display='';
      m.classList.add('active'); m.classList.remove('csp-hide','modal-wrap-hide'); m.style.display='';
    }
    function closeDispatch(){
      var o=document.getElementById('dispatchOverlay'), m=document.getElementById('dispatchModal');
      try { o.classList.remove('active'); o.classList.add('csp-hide','modal-overlay-hide'); o.style.display='none'; } catch(_){}
      try { m.classList.remove('active'); m.classList.add('csp-hide','modal-wrap-hide'); m.style.display='none'; } catch(_){}
      /* ★ FIX: 派工单取消后添加 toast 反馈，解决"取消无显示"问题 */
      try { (window.QinApp&&QinApp.Utils?QinApp.Utils.toast:function(m){console.info(m);})('派工单已取消，未保存更改','info'); } catch(_){}
    }
    // ================= 派工单打印（独立模板，不整页打印） =================
    function _pdEscape(s){
      return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }
    function _pdParse(o){
      var people = [], remark = '';
      try {
        var raw = o && o.internalRemark;
        if (raw) {
          var j = JSON.parse(raw);
          if (j && j.type === 'dispatch') {
            people = Array.isArray(j.people) ? j.people : [];
            remark = j.remark || '';
          } else {
            remark = String(raw).slice(0, 500);
          }
        }
      } catch(_){}
      return { people: people, remark: remark };
    }
    function _pdBuildHtml(o){
      var d = _pdParse(o);
      var no = o.orderNo || o.id || '';
      var peopleRows = d.people.length
        ? d.people.map(function(p, i){
          return '<tr><td>' + (i + 1) + '</td><td>' + _pdEscape(p.name) + '</td><td>' + _pdEscape(p.groupName || p.group || '') +
            '</td><td>' + _pdEscape(p.role || '') + '</td><td>' + _pdEscape(p.note || '') + '</td></tr>';
        }).join('')
        : '<tr><td colspan="5" style="text-align:center;color:#94a3b8;">尚未派工</td></tr>';
      return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>派工单 ' + _pdEscape(no) + '</title>' +
        '<style>@page{size:A4;margin:14mm;}body{font-family:"SimSun","Microsoft YaHei",serif;color:#111;font-size:13px;}' +
        'h1{text-align:center;font-size:20px;letter-spacing:2px;margin:0 0 4px;}' +
        '.sub{text-align:center;font-size:12px;color:#555;margin-bottom:14px;}' +
        'table{width:100%;border-collapse:collapse;}td,th{border:1px solid #333;padding:6px 8px;font-size:12px;}' +
        'th{background:#f2f2f2;} .kv td{border:none;padding:4px 0;font-size:13px;} .kv td:nth-child(odd){width:90px;color:#555;}' +
        '.sign{display:flex;justify-content:space-between;margin-top:34px;font-size:13px;}' +
        '.foot{margin-top:10px;font-size:11px;color:#777;text-align:right;}</style></head><body>' +
        '<h1>演出派工单</h1><div class="sub">秦安县秦剧团文化演出有限公司</div>' +
        '<table class="kv"><tr><td>订单号</td><td>' + _pdEscape(no) + '</td><td>客户</td><td>' + _pdEscape(o.customerName || '—') + '</td></tr>' +
        '<tr><td>联系电话</td><td>' + _pdEscape(o.customerPhone || o.contactPhone || o.phone || '—') + '</td><td>演出日期</td><td>' +
        _pdEscape(o.performanceStartDate ? String(o.performanceStartDate).slice(0, 10) : '—') + '</td></tr>' +
        '<tr><td>演出地点</td><td>' + _pdEscape(o.venueFullAddress || o.venueName || '—') + '</td><td>场次</td><td>' +
        _pdEscape((o.performanceCount || 1) + ' 场') + '</td></tr>' +
        '<tr><td>演出剧目</td><td colspan="3">' + _pdEscape(o.operaName || o.playName || o.requirement || '—') + '</td></tr></table>' +
        '<p style="margin:14px 0 6px;font-weight:700;">演职人员（共 ' + d.people.length + ' 人）</p>' +
        '<table><thead><tr><th style="width:40px;">序号</th><th style="width:110px;">姓名</th><th style="width:150px;">行当/组别</th><th style="width:130px;">角色</th><th>备注</th></tr></thead><tbody>' +
        peopleRows + '</tbody></table>' +
        '<p style="margin:12px 0 0;">派工备注：' + _pdEscape(d.remark || '—') + '</p>' +
        '<div class="sign"><span>派工负责人签字：____________</span><span>演员代表签字：____________</span><span>日期：____年__月__日</span></div>' +
        '<div class="foot">打印时间：' + new Date().toLocaleString('zh-CN') + '</div></body></html>';
    }
    function _pdPrint(html){
      var frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
      document.body.appendChild(frame);
      var doc = frame.contentWindow.document;
      doc.open(); doc.write(html); doc.close();
      var fired = false;
      function firePrint(){
        if (fired) return;
        fired = true;
        try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch(_){}
        setTimeout(function(){ try { frame.remove(); } catch(_){} }, 1500);
      }
      frame.onload = firePrint;
      // 部分浏览器不触发 iframe.onload（document.write 后），兜底延时打印
      setTimeout(firePrint, 300);
    }
    async function printDispatchById(id){
      try {
        var o = await QAXQJT_API.get((QAXQJT_PATHS.ORDERS_BY_ID || function (i) { return '/v1/orders/' + i; })(encodeURIComponent(id)));
        if (!o) { (window.QinApp && QinApp.Utils ? QinApp.Utils.toast : alert)('未找到订单', 'error'); return; }
        _pdPrint(_pdBuildHtml(o));
      } catch(e) {
        (window.QinApp && QinApp.Utils ? QinApp.Utils.toast : alert)('加载订单失败：' + (e && e.message ? e.message : e), 'error');
      }
    }
    function openPrintPicker(){
      var trs = Array.prototype.slice.call(document.querySelectorAll('#ordersMainTbody tr[data-order-id]'));
      var list = trs.map(function(tr){
        var tds = tr.querySelectorAll('td');
        return {
          id: tr.getAttribute('data-order-id'),
          no: tds.length ? (tds[0].innerText || '').trim() : '',
          cust: tds.length > 1 ? (tds[1].innerText || '').trim() : '',
          date: tds.length > 5 ? (tds[5].innerText || '').trim() : ''
        };
      }).filter(function(x){ return x.id; });
      if (!list.length) {
        (window.QinApp && QinApp.Utils ? QinApp.Utils.toast : alert)('当前列表暂无可打印的订单', 'info');
        return;
      }
      var old = document.getElementById('pdPickOverlay');
      if (old) old.remove();
      var ov = document.createElement('div');
      ov.id = 'pdPickOverlay';
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px;';
      ov.innerHTML = '<div style="background:#fff;border-radius:14px;width:100%;max-width:560px;max-height:80vh;display:flex;flex-direction:column;overflow:hidden;">' +
        '<div style="padding:14px 18px;border-bottom:1px solid #e5e7eb;font-weight:700;">选择要打印的订单（派工单）</div>' +
        '<div style="padding:10px 16px;overflow:auto;flex:1;">' +
        list.map(function(x, i){
          return '<label style="display:flex;align-items:center;gap:10px;padding:9px 8px;border-bottom:1px dashed #eee;font-size:.86rem;cursor:pointer;">' +
            '<input type="radio" name="pdPick" value="' + _pdEscape(x.id) + '"' + (i === 0 ? ' checked' : '') + ' />' +
            '<span style="font-weight:600;min-width:130px;">' + _pdEscape(x.no) + '</span>' +
            '<span style="flex:1;">' + _pdEscape(x.cust) + '</span><span style="color:#94a3b8;">' + _pdEscape(x.date) + '</span></label>';
        }).join('') + '</div>' +
        '<div style="padding:12px 16px;border-top:1px solid #e5e7eb;display:flex;justify-content:flex-end;gap:10px;">' +
        '<button type="button" class="btn btn-secondary btn-sm" data-pd-cancel>取消</button>' +
        '<button type="button" class="btn btn-primary btn-sm" data-pd-confirm>🖨️ 打印</button></div></div>';
      document.body.appendChild(ov);
      function close(){ ov.remove(); }
      ov.addEventListener('click', function(e){ if (e.target === ov) close(); });
      ov.querySelector('[data-pd-cancel]').addEventListener('click', close);
      ov.querySelector('[data-pd-confirm]').addEventListener('click', function(){
        var picked = ov.querySelector('input[name="pdPick"]:checked');
        if (!picked) return;
        close();
        printDispatchById(picked.value);
      });
    }

    // 暴露给后段初始化块（_bootStrap 与本节可能处于不同闭包作用域）
    window.__qaxOpenPrintPicker = openPrintPicker;

    document.addEventListener('click', function(e){
      var t=e.target;
      while(t && t!==document){
        if (t.getAttribute && t.getAttribute('data-action')==='open-dispatch') { openDispatch(t); e.preventDefault(); return; }
        if (t.getAttribute && t.getAttribute('data-open-upload')) {
          var fid = t.getAttribute('data-open-upload');
          var up = document.querySelector('[data-upload-wrap="1"]');
          if (up) up.scrollIntoView({behavior:'smooth', block:'center'});
          if (window.QinApp && QinApp.Utils) QinApp.Utils.toast('已跳转到订单附件上传面板，请选择文件后提交','success');
          e.preventDefault(); return;
        }
        t = t.parentNode;
      }
    });
    document.getElementById('dispatchClose').addEventListener('click', closeDispatch);
    document.getElementById('dispatchCancel').addEventListener('click', closeDispatch);
    document.getElementById('dispatchOverlay').addEventListener('click', function(e){ if(e.target===this) closeDispatch(); });
    document.addEventListener('keydown', function(e){ if(e.key==='Escape') closeDispatch(); });
    document.getElementById('dispatchSave').addEventListener('click', function(){
      var n = document.querySelectorAll('#dpCastBox .dp-cb:checked').length;
      var no = (document.getElementById('dpOrderNo') || {}).textContent || '';
      try {
        var __QinApp = window.QinApp || (window.parent && window.parent.QinApp);
        var __T = (__QinApp && __QinApp.Utils && __QinApp.Utils.toast) ? function(msg,t,d){ try{__QinApp.Utils.toast(msg,t||'warning',d||3200);}catch(_t){} } : (typeof window.__toastM === 'function' ? window.__toastM : (typeof window.__T__sp === 'function' ? window.__T__sp : function(msg){ alert(msg); }));
      } catch(_uT){ var __T = function(m){ alert(m); }; }
      // 防抖：1500ms 内重复点保存忽略
      try { var __saveLock = 'dispatch_save_' + String(no).replace(/\W/g,'_'); if(!window.__acqH9){ if(!window.__OP_LOCKS) window.__OP_LOCKS = {}; if(window.__OP_LOCKS[__saveLock]){ __T('⏳ 派工保存中，请勿重复点击','warning',2400); return; } window.__OP_LOCKS[__saveLock] = Date.now(); setTimeout(function(){ try{ delete window.__OP_LOCKS[__saveLock]; }catch(_){} },1500); } else { if(!window.__acqH9(__saveLock, 1500)){ __T('⏳ 派工保存中，请勿重复点击','warning',2400); return; } } } catch(_lk){}
      if (n<4) { try{ __T('⚠️ 派工人数不足：当前 '+n+' 人，连台戏通常需 ≥4 人（主角+龙套+乐队+舞美），请补充勾选后保存','warning',4200); }catch(_a){ alert('⚠️ 派工人数不足（当前 '+n+' 人，通常至少需4人+龙套）'); } return; }
      // ==== 修复 B3 CRITICAL：orders 派工保存真写 Storage.update(ORDERS, orderId, {dispatchData:...})（之前只有 toast 占位，刷新就丢）
      try {
        var QinApp = window.QinApp || (window.parent && window.parent.QinApp);
        var Storage = (QinApp && QinApp.Storage) ? QinApp.Storage : null;
        var Utils = (QinApp && QinApp.Utils) ? QinApp.Utils : null;
        var Admin = (QinApp && QinApp.Admin) ? QinApp.Admin : null;
        var remarkEl = document.getElementById('dpRemark');
        var dateEl = document.getElementById('dpDate');
        var people = [];
        try {
          document.querySelectorAll('#dpCastBox .dp-cb:checked').forEach(function (cb) {
            var nm = (cb.getAttribute('data-cast-name') || cb.value || String(cb.getAttribute('aria-label') || '') || '').trim();
            var role = (cb.getAttribute('data-cast-role') || cb.getAttribute('data-role') || '').trim();
            var group = (cb.getAttribute('data-cast-group') || cb.getAttribute('data-group') || '').trim();
            if (nm) people.push({ name: nm, role: role, group: group });
          });
        } catch (_) { people = []; }
        var teamLeader = '';
        try {
          var tl = document.getElementById('dpTeamLeader') || document.querySelector('#dispatchModal input[name="dpTeamLeader"]') || document.querySelector('#dispatchModal input[data-dp-team-leader]');
          if (tl) teamLeader = (tl.value || '').trim();
        } catch (_) {}
        var savedAt = Date.now();
        var operator = (Admin && Admin.currentUser && (Admin.currentUser.name || Admin.currentUser.username)) ? (Admin.currentUser.name || Admin.currentUser.username) : '';
        var dispatchData = {
          orderNo: no,
          savedAt: savedAt,
          savedAtText: (function(){ try { var d = new Date(savedAt); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); } catch(e){ return ''; } })(),
          count: people.length,
          teamLeader: teamLeader,
          remark: remarkEl ? (remarkEl.value || '').trim() : '',
          date: dateEl ? dateEl.textContent : '',
          people: people,
          savedBy: operator,
          printed: false,
          synced: true
        };
        // 1. 优先写 orders 表：找到 orderNo == no 或 bookingId == no 的 order
        var orderUpdated = false;
        var updatedOrderId = null;
        if (Storage && Storage.KEYS && Storage.KEYS.ORDERS && typeof Storage.list === 'function' && typeof Storage.update === 'function') {
          try {
            var orderList = Storage.list(Storage.KEYS.ORDERS) || [];
            var foundOrder = null;
            for (var i = 0; i < orderList.length; i++) {
              var o = orderList[i] || {};
              if (String(o.orderNo || '') === String(no)) { foundOrder = o; break; }
              if (String(o.bookingId || '') === String(no)) { foundOrder = o; break; }
              if (String(o.appointmentNo || '') === String(no)) { foundOrder = o; break; }
            }
            if (foundOrder && foundOrder.id) {
              var patch = { dispatchData: dispatchData, updatedAt: savedAt, status: foundOrder.status || 'dispatched', statusText: foundOrder.statusText || '已派工' };
              var ok = Storage.update(Storage.KEYS.ORDERS, foundOrder.id, patch);
              if (ok) { orderUpdated = true; updatedOrderId = foundOrder.id; }
            }
          } catch (upErr) {
            console.warn('[orders.dispatchSave] Storage.update 失败，退回 dispatch_data_v1 单独存储：', upErr && upErr.message ? upErr.message : upErr);
          }
        }
        // 2. fallback：独立写 qaxqjt_dispatch_data_v1（未来 orders 渲染可从这里读回）
        var fallbackSaved = false;
        try {
          var DISPATCH_KEY = 'qaxqjt_dispatch_data_v1';
          var db = {};
          try { db = JSON.parse(localStorage.getItem(DISPATCH_KEY) || '{}'); if (!db || typeof db !== 'object') db = {}; } catch (_) { db = {}; }
          db[String(no)] = dispatchData;
          localStorage.setItem(DISPATCH_KEY, JSON.stringify(db));
          fallbackSaved = true;
        } catch (fsErr) { console.warn('[orders.dispatchSave] dispatch v1 单独存储失败：', fsErr); }
        var msg = '✅ 派工单已持久化保存：订单 ' + no + '，已派 ' + people.length + ' 人（含龙套+乐队+舞美）' +
                  (orderUpdated ? ' · 订单ID=' + updatedOrderId : '') +
                  (fallbackSaved ? ' · 本地双写备份就绪（刷新仍可读取派工名单）' : '') +
                  (teamLeader ? ' · 领队：' + teamLeader : '');
        if (Utils) {
          Utils.toast(msg, 'success', 5500);
        } else {
          alert(msg);
        }
      } catch (outer) {
        console.error('[dispatchSave] 致命异常：', outer);
        try { (window.QinApp && QinApp.Utils) ? QinApp.Utils.toast('❌ 派工保存异常：' + (outer && outer.message ? outer.message : outer), 'error') : alert('派工保存异常'); } catch(_) {}
        closeDispatch();
        return;
      }
      closeDispatch();
    });
    /* ---------- CRITICAL 修复：退出登录按钮（侧边栏） + 7 类 legacy key 彻底清理 ---------- */
    function __doOrdersLogout() {
      if (!window.confirm('确定要退出登录吗？')) return;
      var LK = 'qaxqjt_admin_session';
      var BLK = 'qaxqjt_logout_blacklist';
      var LS_KEYS = ['qaxqjt_admin_session','admin_session','qaxqjt_admin_sess_v2','admin_sess_v2','qaxqjt_admin_remember','qaxqjt_admin_token','qaxqjt_admin_info','qaxqjt_admin_permissions','qaxqjt_auth_permissions_v1'];
      try {
        var curSessId = null;
        try {
          var curRaw = localStorage.getItem(LK);
          if (curRaw) { var curSess = JSON.parse(curRaw); if (curSess && curSess.id) curSessId = curSess.id; }
        } catch (_eSess) {}
        if (curSessId) {
          var blackList = [];
          try {
            var rawBlk = localStorage.getItem(BLK);
            if (rawBlk) blackList = JSON.parse(rawBlk) || [];
          } catch (_eBlk) {}
          blackList.push({ id: curSessId, ts: Date.now() });
          if (blackList.length > 100) blackList = blackList.slice(-100);
          try { localStorage.setItem(BLK, JSON.stringify(blackList)); } catch (_eWrite) {}
        }
      } catch (_blkOuter) {}
      try { localStorage.removeItem(LK); } catch(_e1){}
      for (var _ii = 0; _ii < LS_KEYS.length; _ii++) {
        try { if (LS_KEYS[_ii] !== LK) localStorage.removeItem(LS_KEYS[_ii]); } catch(_e2){}
      }
      if (window.QinApp && window.QinApp.Admin && typeof window.QinApp.Admin.logout === 'function') {
        try { window.QinApp.Admin.logout(); } catch(_e3){}
      }
      try { window.location.replace('login.html'); } catch(_eLoc) { window.location.href = 'login.html'; }
    }
    function __bindOrdersLogoutBtn() {
      var sb = document.getElementById('logoutBtnSidebar');
      if (sb) sb.addEventListener('click', function(e){ e.preventDefault && e.preventDefault(); __doOrdersLogout(); }, true);
    }
    try {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', __bindOrdersLogoutBtn);
      } else {
        __bindOrdersLogoutBtn();
      }
    } catch(_bindErr){}

    // =============================================================================
    // 🔧 E2 FIX：订单预约管理 全按钮自动化事件绑定 + 去抖
    // =============================================================================

  })();

/* ===== orders.html inline block (run 4, #2/8) ===== */
(function __adminCommonPatchV20260730(){
    var __toastC = function(msg,type){
      try{ if(window.QinApp&&QinApp.Utils&&QinApp.Utils.toast){QinApp.Utils.toast(msg,type||'info',3000);return;} }catch(_e){}
      try{ (type==='error'?alert:console.log)('[adminCommon] '+msg); }catch(_f){}
    };
    // 1) 全局写操作防重入锁（与 schedule.html 同源：window.__OP_LOCKS）
    window.__acqCommon = function(key,ttl){
      if(window.__OP_LOCKS&&window.__OP_LOCKS[key]) return false;
      try{
        if(!window.__OP_LOCKS) window.__OP_LOCKS = {};
        window.__OP_LOCKS[key] = true;
        setTimeout(function(){try{delete window.__OP_LOCKS[key];}catch(_){}}, ttl||650);
      }catch(_lk){}
      return true;
    };
    // 2) 通用 __closeAnyModal：扫描所有 .modal/.overlay 并关闭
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
    // 3) ESC 键 → 关所有弹窗 + 触发页面级 closeAddModal/closeEditModal/closeDispatchModal 若存在
    try{
      document.addEventListener('keydown', function(e){
        if(e.key==='Escape'){
          var fns = ['closeAddModal','closeEditModal','closeDispatchModal','closeOrderViewModal','closeDeleteConfirm'];
          for(var i=0;i<fns.length;i++){ try{ if(typeof window[fns[i]]==='function') window[fns[i]](); }catch(_){} }
          window.__closeAnyModal();
        }
      }, true);
    }catch(_escErr){}
    // 4) 查询栏 ↻重置 按钮：真正把同级 select/input 清空回默认
    function __resetFilterBar(root){
      if(!root) root = document.querySelector('.admin-filter-bar, [class*="filter-bar"]');
      if(!root) return 0;
      var sels = root.querySelectorAll('select');
      var inputs = root.querySelectorAll('input[type=text],input:not([type]),input[type=search],input[type=date],input[type=number]');
      var n = 0;
      try{
        sels.forEach(function(s){ try{ s.selectedIndex = 0; }catch(_){} n++; });
        inputs.forEach(function(inp){ try{ inp.value=''; inp.checked=false; }catch(_){} n++; });
      }catch(_r){}
      return n;
    }
    // 5) 绑定「重置」按钮 + 空 a[href=#] 阻止跳转 + 侧边栏菜单 href=# 死链兜底
    function __bindButtonsOnce(){
      try{
        var rbtns = document.querySelectorAll('button, .btn, a.btn, a.action-link');
        rbtns.forEach(function(b){
          if(b.__sBound) return;
          var txt = (b.textContent||'').replace(/\s+/g,' ').trim();
          if(txt.indexOf('重置')>=0 && txt.indexOf('今日')<0 && txt.indexOf('密码')<0){
            b.addEventListener('click', function(){
              if(!window.__acqCommon('c_reset_'+Math.random().toString(36).slice(2,6),450)) return;
              var n = __resetFilterBar();
              __toastC('↺ 查询条件已重置（'+n+' 项恢复默认）','success');
            }, true);
            b.__sBound = 1;
          }
          if(txt.indexOf('取消')>=0 || txt.indexOf('关闭')>=0){
            b.addEventListener('click', function(ev){
              // 若按钮本身已有 onclick 事件（非 # href），交给原始 onclick；仅兜底关弹窗
              try{ if(ev && ev.stopPropagation) ev.stopPropagation(); }catch(_s){}
              setTimeout(function(){ window.__closeAnyModal(); }, 220);
            }, true);
          }
        });
        // 所有 a[href="#"] → preventDefault 避免跳到页面顶部
        var hs = document.querySelectorAll('a[href="#"]');
        hs.forEach(function(a){
          if(a.__sBound2) return;
          a.addEventListener('click', function(ev){
            var ex = (a.getAttribute('onclick')||'') + (a.getAttribute('data-toggle')||'');
            if(ex.length < 2 && !a.classList.contains('action-link')){
              // 没有 onclick 也非 action-link → 死链，提示并阻止跳
              if(ev && ev.preventDefault) ev.preventDefault();
              __toastC('⚠️ 该链接暂未绑定功能（href="#")','warning');
              return false;
            }
          }, true);
          a.__sBound2 = 1;
        });
        // 6) 侧边栏 admin-sidebar-menu 菜单项链接正确性兜底
        try{
          var menuMap = [
            {kw:'账号权限管理', target:'accounts.html'},
            {kw:'订单预约管理', target:'orders.html'},
            {kw:'官网内容管理', target:'content.html'},
            {kw:'系统日志备份', target:'system.html'},
            {kw:'数据大屏', target:'index.html'},
            {kw:'员工人事', target:'staff.html'},
            {kw:'演出剧目', target:'operas.html'},
            {kw:'演出排期', target:'schedule.html'},
            {kw:'阵容管理', target:'cast-sheet.html'},
            {kw:'道具库存', target:'inventory.html'},
            {kw:'薪酬财务', target:'finance.html'},
            {kw:'考勤报表', target:'reports.html'}
          ];
          var lis = document.querySelectorAll('.admin-sidebar-menu li, .sidebar-nav li, .menu-nav li, .sider-list li');
          lis.forEach(function(li){
            var t = (li.textContent||'').replace(/\s+/g,' ').trim();
            var a = li.querySelector('a');
            if(!a || !t) return;
            for(var j=0;j<menuMap.length;j++){
              if(t.indexOf(menuMap[j].kw)>=0 && a.getAttribute('href') !== menuMap[j].target){
                try{ a.setAttribute('href', menuMap[j].target); a.removeAttribute('onclick'); a.__sBound=1; }catch(_s){}
                break;
              }
            }
          });
        }catch(_mErr){}
      }catch(_bErr){ console.warn('[bindButtonsOnce err]:', _bErr); }
    }
    if(document.readyState==='complete' || document.readyState==='interactive'){ setTimeout(__bindButtonsOnce, 150); }
    else document.addEventListener('DOMContentLoaded', function(){ setTimeout(__bindButtonsOnce, 150); });
    console.info('[adminCommonPatchV20260730 已应用：去抖锁 + __closeAnyModal + 重置真重置 + ESC关弹窗 + 侧边栏死链修复 + 页码圆角CSS]');
  })();

/* ===== orders.html inline block (run 4, #3/8) ===== */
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
    if(!__pLk) { try { e.stopPropagation(); } catch(_a){} return; }
    __pLog('DBF','save_submit', Object.assign({},__pEvt,{row:trKey, lock:__pLk}));
        /* P1修复:假成功已移除 — 未接线保存按钮统一提示未接入，保留 preventDefault 防原生提交 */
        try { e.preventDefault(); } catch(_pa){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; try { e.stopPropagation(); } catch(_b){} return;
      }
      if(isEdit){
        if(!__L(doneKey,700)) return;
        __pLog('DBF','edit_open', Object.assign({},__pEvt,{row:trKey, branch:'edit'}));
        /* P1修复:假成功已移除 */
        try { e.preventDefault(); } catch(_pe){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      if(isDel){
        if(!__L(doneKey,850)) { try { e.stopPropagation(); } catch(_a){} return; }
        __pLog('DBF','delete_confirm', Object.assign({},__pEvt,{row:trKey, branch:'delete'}));
        /* P1修复:假成功已移除 — 不再伪造 confirm+移除DOM行，仅提示未接入 */
        try { e.preventDefault(); } catch(_pd){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; try { e.stopPropagation(); } catch(_b){} return;
      }
      if(isView){
        if(!__L(doneKey,500)) return;
        __pLog('DBF','view_detail', Object.assign({},__pEvt,{row:trKey, branch:'view'}));
        /* P1修复:假成功已移除 */
        try { e.preventDefault(); } catch(_pv){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      if(isVerify){
        if(!__L(doneKey,900)) return;
        __pLog('DBF','verify_confirm', Object.assign({},__pEvt,{row:trKey, branch:'verify'}));
        /* P1修复:假成功已移除 */
        try { e.preventDefault(); } catch(_py){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      if(isExport){
        if(!__L(doneKey,1200)) return;
        __pLog('DBF','export_start', Object.assign({},__pEvt,{row:trKey, branch:'export'}));
        /* P1修复:假成功已移除 */
        try { e.preventDefault(); } catch(_px){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      if(isAdd){
        if(!__L(doneKey,900)) return;
        __pLog('DBF','add_new', Object.assign({},__pEvt,{branch:'add'}));
        /* P1修复:假成功已移除 */
        try { e.preventDefault(); } catch(_pn){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done = 1; return;
      }
      // ---- 新增：审核/审批/驳回/通过 ----
      var isAudit = txt.indexOf('审核')>=0 || txt.indexOf('审批')>=0 || txt.indexOf('驳回')>=0 || txt.indexOf('通过')>=0;
      if(isAudit){
        if(!__L(doneKey,850)){ try{e.stopPropagation();}catch(_a){} return; }
        __pLog('DBF','audit_result', Object.assign({},__pEvt,{row:trKey, branch:'audit'}));
        /* P1修复:假成功已移除 — 不再伪造审核结果 */
        try { e.preventDefault(); } catch(_au){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; try{e.stopPropagation();}catch(_b){} return;
      }
      // ---- 新增：签约/签订 ----
      var isSign = txt.indexOf('签约')>=0 || txt.indexOf('签订')>=0 || (txt.indexOf('签')>=0 && txt.indexOf('约')>=0);
      if(isSign){
        if(!__L(doneKey,900)){ try{e.stopPropagation();}catch(_a){} return; }
        __pLog('DBF','sign_confirm', Object.assign({},__pEvt,{row:trKey, branch:'sign'}));
        /* P1修复:假成功已移除 — 不再伪造签约结果 */
        try { e.preventDefault(); } catch(_sg){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; try{e.stopPropagation();}catch(_b){} return;
      }
      // ---- 新增：合同/生成合同 ----
      var isContract = txt.indexOf('合同')>=0 && !isSign;
      if(isContract){
        if(!__L(doneKey,1000)) return;
        __pLog('DBF','contract_ready', Object.assign({},__pEvt,{row:trKey, branch:'contract'}));
        /* P1修复:假成功已移除 */
        try { e.preventDefault(); } catch(_ct){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; return;
      }
      // ---- 新增：排期/排班/安排档期 ----
      var isScheduleBtn = txt.indexOf('排期')>=0 || txt.indexOf('排班')>=0 || (txt.indexOf('安排')>=0 && (txt.length<=8 || txt.indexOf('档期')>=0));
      if(isScheduleBtn){
        if(!__L(doneKey,800)) return;
        __pLog('DBF','schedule_open', Object.assign({},__pEvt,{row:trKey, branch:'schedule'}));
        /* P1修复:假成功已移除 */
        try { e.preventDefault(); } catch(_sc){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; return;
      }
      // ---- 新增：取消/处理/确认接单 ----
      var isCancelOrHandle = txt.indexOf('取消')>=0 || txt.indexOf('处理')>=0 || txt.indexOf('确认接单')>=0 || txt.indexOf('派工')>=0;
      if(isCancelOrHandle && !isDel && !isSave){
        /* P1修复:假成功已移除 — 「取消」交由 SuperPatch3 真实关弹窗通道处理，其余提示未接入 */
        if(txt.indexOf('取消')>=0) return;
        if(!__L(doneKey,800)){ try{e.stopPropagation();}catch(_a){} return; }
        try { e.preventDefault(); } catch(_cc){}
        __T('该功能暂未接入后端','warning');
        btn.__ctE2Done=1; try{e.stopPropagation();}catch(_b){} return;
      }

    }, true);
    console.info('[DeadButtonFallback 已加载：×兜底 + 保存/编辑/删除/查看/核销/导出/新增 死按钮兜底委托]');
    try{ window.__T = __T; window.__L = __L; }catch(_){}
  })();
  
} /* end of 防重复注入保护 if */

/* ===== orders.html inline block (run 4, #4/8) ===== */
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
        /* P1修复:已绑定真实提交处理的表单放行（如订单附件上传表单），不拦截 */
        if(form.__realSubmitBound) return;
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
        /* P1修复:假成功已移除 — 必填校验通过但表单未接入真实提交，仅提示未接入，不再伪造「提交成功」/自动关弹窗 */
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

  
  // 功能按钮绑定（上传/新建/导出）
  try{
    function __bindBtn(id, fn){
      var el=document.getElementById(id);
      if(el&&!el.__ub){
        el.__ub=1;
        // 加标记防止 DBF/SuperPatch 在 document capture 阶段拦截（DBF _hasAction 检查 __superPatchBound/__deadBtnChecked）
        el.__superPatchBound = 1;
        el.__deadBtnChecked = 1;
        el.__ts3Done = 1;
        el.__bindDone = 1;
        el.__ctE2Done = 1;
        try { el.setAttribute('data-real-bound','1'); } catch(_){}
        el.addEventListener("click", function(e){
          try { e.stopImmediatePropagation(); e.stopPropagation(); } catch(_){}
          fn.call(this, e);
        }, true);
      }
    }
    /* P1修复:假上传已接通 — 头部「选择附件」按钮直接打开下方附件表单的真实文件选择框（不再伪造已选择提示） */
    __bindBtn('openOrdersUploadBtn', function(){
      var inp = document.getElementById('ordersAttachFiles');
      if (inp) { inp.click(); } else { __T('未找到附件上传控件','error'); }
    });
    __bindBtn('spNewOrderBtn', function(){ try { window.__ordersApi && window.__ordersApi.openCreateModal && window.__ordersApi.openCreateModal(); } catch(e){ __T('⚠️ 新增订单失败：'+(e&&e.message?e.message:e),'error'); } });
    __bindBtn('spExportOrdersBtn', function(){ try { window.__ordersApi && window.__ordersApi.exportCsv && window.__ordersApi.exportCsv(); } catch(e){ __T('⚠️ 导出失败：'+(e&&e.message?e.message:e),'error'); } });
  }catch(_e){ console.warn("[upload-bind err]",_e); }

  /* P1修复:假成功已移除 — 订单附件上传接通真实接口：POST /v1/upload(/multi) → PATCH /v1/orders/:id { contractUrl }
     字段对齐：server/src/controllers/orders.js create(L447)/update 允许列表(L528) 均为 contractUrl */
  try{
    var __attachForm = document.getElementById('ordersAttachForm');
    var __attachFile = document.getElementById('ordersAttachFiles');
    var __attachOrderSel = __attachForm ? __attachForm.querySelector('select[name="attachOrderId"]') : null;
    if (__attachForm && !__attachForm.__attachWired) {
      __attachForm.__attachWired = 1;
      __attachForm.__realSubmitBound = 1; /* 让 SuperPatch 1/6 submit 拦截放行 */
      var _esc = function(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); };
      // 用真实订单填充「关联订单编号」下拉（替换静态演示项）
      (function __fillAttachOrders(){
        var rows = (window.__ordersApi && window.__ordersApi.state && window.__ordersApi.state.loaded && Array.isArray(window.__ordersApi.state.list)) ? window.__ordersApi.state.list : null;
        var build = function(list){
          if (!__attachOrderSel || !list || !list.length) return;
          var keep = __attachOrderSel.value;
          var html = '<option value="">请选择要补充附件的订单</option>';
          for (var i=0;i<list.length;i++){
            var o = list[i];
            if (!o || o.status === 'deleted') continue;
            html += '<option value="'+_esc(o.id||'')+'">'+_esc((o.orderNo||o.id||'')+' · '+(o.customerName||''))+'</option>';
          }
          __attachOrderSel.innerHTML = html;
          if (keep) { try { __attachOrderSel.value = keep; } catch(_k){} }
        };
        if (rows) { build(rows); return; }
        if (window.QAXQJT_API) {
          QAXQJT_API.get((QAXQJT_PATHS.ORDERS || '/v1/orders'), { query:{ page:1, pageSize:200 }, showErrorToast:false })
            .then(function(resp){
              var list = [];
              if (Array.isArray(resp)) list = resp;
              else if (resp && Array.isArray(resp.data)) list = resp.data;
              else if (resp && Array.isArray(resp.items)) list = resp.items;
              else if (resp && resp.data && Array.isArray(resp.data.items)) list = resp.data.items;
              build(list);
            })
            .catch(function(e){ console.warn('[P1] 附件订单下拉填充失败:', e); });
        }
      })();
      var __attachSubmitting = false;
      var __ordersAttachSubmit = async function(){
        if (__attachSubmitting) return;
        var files = __attachFile && __attachFile.files ? __attachFile.files : [];
        var orderId = __attachOrderSel ? (__attachOrderSel.value||'').trim() : '';
        if (!orderId) { __toastH9('请先选择要补充附件的订单','warning'); return; }
        if (!files.length) { __toastH9('请先选择要上传的附件文件','warning'); return; }
        __attachSubmitting = true;
        try {
          var urls = [];
          if (files.length === 1) {
            var fd = new FormData(); fd.append('file', files[0]);
            var one = await QAXQJT_API.post((QAXQJT_PATHS.UPLOAD || '/v1/upload'), fd);
            urls.push(one && one.url);
          } else {
            var fdm = new FormData();
            for (var fi=0; fi<files.length; fi++) fdm.append('files', files[fi]);
            var multi = await QAXQJT_API.post((QAXQJT_PATHS.UPLOAD_MULTI || '/v1/upload/multi'), fdm);
            var mfiles = (multi && multi.files) || [];
            for (var mi=0; mi<mfiles.length; mi++) urls.push(mfiles[mi] && mfiles[mi].url);
            if (multi && multi.failed && multi.failed.length) {
              __toastH9('有 '+multi.failed.length+' 个文件上传失败：'+(multi.failed[0] && multi.failed[0].name || ''), 'warning');
            }
          }
          urls = urls.filter(function(u){ return !!u; });
          if (!urls.length) throw new Error('上传失败：未获得文件地址');
          await QAXQJT_API.patch((QAXQJT_PATHS.ORDERS_BY_ID || function (i) { return '/v1/orders/' + i; })(encodeURIComponent(orderId)), { contractUrl: urls.join(',') });
          __toastH9('✅ 已上传 '+urls.length+' 个附件并写入订单（contractUrl）', 'success');
          try { __attachFile.value = ''; } catch(_cv){}
        } catch (err) {
          console.warn('[P1] 附件上传失败:', err);
          __toastH9('附件上传失败：' + (err && err.message ? err.message : err), 'error');
        } finally {
          __attachSubmitting = false;
        }
      };
      // 提交按钮：fixRefreshBug 会把 type=submit 改为 type=button，故直接绑 capture click（双保险再绑 form submit）
      var __attachBtn = __attachForm.querySelector('button[type="submit"]') || __attachForm.querySelector('button.btn-primary');
      if (__attachBtn && !__attachBtn.__attachWired) {
        __attachBtn.__attachWired = 1;
        try { __attachBtn.setAttribute('data-real-bound','1'); } catch(_ab){}
        __attachBtn.__superPatchBound = 1; __attachBtn.__ts3Done = 1; __attachBtn.__bindDone = 1; __attachBtn.__ctE2Done = 1; __attachBtn.__deadBtnChecked = 1;
        __attachBtn.addEventListener('click', function(ev){
          ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation();
          __ordersAttachSubmit();
        }, true);
      }
      __attachForm.addEventListener('submit', function(ev){
        ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation();
        __ordersAttachSubmit();
      }, true);
    }
  }catch(_aw){ console.warn('[attach-wire err]',_aw); }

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
        /* P1修复:DBF 兜底已处理过（__ctE2Done）的按钮跳过，避免重复弹提示 */
        if(btn.__ctE2Done) return;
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
        if(tt==='save'){
          __pLog('SP','fallback_save', {branch:tt, txt:txt, row:trKey});
          /* P1修复:假成功已移除 — 不再伪造「操作成功」/自动关弹窗 */
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='delete'){
          __pLog('SP','fallback_delete', {branch:tt, txt:txt, row:trKey});
          /* P1修复:假成功已移除 — 不再伪造删除/取消结果 */
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='view'){
          __pLog('SP','fallback_view', {branch:tt, txt:txt, row:trKey});
          /* P1修复:假成功已移除 */
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='export'){
          __pLog('SP','fallback_export', {branch:tt, txt:txt, row:trKey});
          /* P1修复:假成功已移除 */
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='schedule'){
          __pLog('SP','fallback_schedule', {branch:tt, txt:txt, row:trKey});
          /* P1修复:假成功已移除 */
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='audit'){
          __pLog('SP','fallback_audit', {branch:tt, txt:txt, row:trKey});
          /* P1修复:假成功已移除 */
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='contract'){
          __pLog('SP','fallback_contract', {branch:tt, txt:txt, row:trKey});
          /* P1修复:假成功已移除 */
          __toastH9('该功能暂未接入后端','warning');
        }else if(tt==='add'){
          __pLog('SP','fallback_add', {branch:tt, txt:txt, row:trKey});
          /* P1修复:假成功已移除 */
          __toastH9('该功能暂未接入后端','warning');
        }else{
          __pLog('SP','fallback_other', {branch:tt, txt:txt, row:trKey});
          /* P1修复:假成功已移除 */
          __toastH9('该功能暂未接入后端','warning');
        }
        return false;
      }catch(e6){ console.warn('[SuperPatch 6/6 click err]',e6); }
    }, true);
    console.info('[SuperPatch 6/6] 已激活 ✓');
  }catch(e){ console.warn('[SuperPatch 6/6 init err]',e); }

  console.info('['+PATCH_ID+'] 6合1超级补丁全部加载完毕 ✓');
})();

} /* end of 防重复注入保护 if */

/* ===== orders.html inline block (run 4, #5/8) ===== */
(function(){
  if (window.__refreshBugFix20260825) return;
  window.__refreshBugFix20260825 = true;

  // 注入CSS：确保 csp-hide 能隐藏弹窗（覆盖 .modal.active 的高优先级）
  var style = document.createElement('style');
  style.textContent = '.modal.csp-hide,.modal-overlay.csp-hide,.modal.active.csp-hide{display:none!important}';
  document.head.appendChild(style);

  function fixRefreshBug(){
    // 1. 阻止所有 form 的默认提交行为
    var forms = document.querySelectorAll('form');
    for (var i=0;i<forms.length;i++){
      var f = forms[i];
      if (f.getAttribute('data-refresh-fixed')) continue;
      f.setAttribute('data-refresh-fixed','1');
      f.setAttribute('action','javascript:void(0)');
      f.addEventListener('submit', function(e){ e.preventDefault(); e.stopPropagation(); return false; }, true);
    }
    // 2. 将所有 type=submit 的按钮改为 type=button，防止触发表单提交
    var btns = document.querySelectorAll('button[type="submit"], button:not([type])');
    for (var j=0;j<btns.length;j++){
      var b = btns[j];
      if (b.getAttribute('data-type-fixed')) continue;
      b.setAttribute('data-type-fixed','1');
      b.setAttribute('type','button');
    }
    // 3. 绑定弹窗关闭按钮（×/关闭/取消）—— CSP patch 清除了内联 onclick
    var closeBtns = document.querySelectorAll('button');
    for (var k=0;k<closeBtns.length;k++){
      var btn = closeBtns[k];
      if (btn.getAttribute('data-close-fixed')) continue;
      var txt = (btn.textContent||'').trim();
      if (txt==='×' || txt==='✕' || txt==='关闭' || txt==='取消' || txt==='Close' || txt==='×') {
        btn.setAttribute('data-close-fixed','1');
        btn.addEventListener('click', function(e){
          e.preventDefault();
          e.stopPropagation();
          // 向上查找最近的 modal 和 overlay，添加 csp-hide 类
          var target = e.currentTarget;
          var node = target;
          for (var n=0;n<8;n++){
            if (!node) break;
            if (node.classList && (node.classList.contains('modal') || node.classList.contains('modal-overlay'))){
              node.classList.add('csp-hide');
              node.classList.remove('active');
              node.style.display = 'none';
            }
            // 同时隐藏关联的 overlay（通过 id 匹配）
            if (node.id) {
              var overlayId = node.id.replace('Modal','Overlay').replace('Modal','Overlay');
              var overlay = document.getElementById(overlayId);
              if (overlay){ overlay.classList.add('csp-hide'); overlay.classList.remove('active'); overlay.style.display='none'; }
              var modalId = node.id.replace('Overlay','Modal');
              var modal = document.getElementById(modalId);
              if (modal){ modal.classList.add('csp-hide'); modal.classList.remove('active'); modal.style.display='none'; }
            }
            node = node.parentElement;
          }
          console.log('[弹窗关闭修复] 已关闭弹窗');
        }, true);
      }
    }
    // 4. 点击 overlay 背景关闭弹窗
    var overlays = document.querySelectorAll('.modal-overlay');
    for (var m=0;m<overlays.length;m++){
      var ov = overlays[m];
      if (ov.getAttribute('data-overlay-fixed')) continue;
      ov.setAttribute('data-overlay-fixed','1');
      ov.addEventListener('click', function(e){
        if (e.target !== e.currentTarget) return; // 只点击背景时关闭
        e.currentTarget.classList.add('csp-hide');
        e.currentTarget.style.display = 'none';
        var modalId = e.currentTarget.id.replace('Overlay','Modal');
        var modal = document.getElementById(modalId);
        if (modal){ modal.classList.add('csp-hide'); modal.style.display='none'; }
      }, true);
    }
    console.log('[刷新bug+弹窗修复20260825] forms='+forms.length+' buttons='+btns.length);
  }
  if (document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', fixRefreshBug);
  } else {
    fixRefreshBug();
  }
  setTimeout(fixRefreshBug, 1000);
  setTimeout(fixRefreshBug, 3000);
})();

/* ===== orders.html inline block (run 4, #6/8) ===== */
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

/* ===== orders.html inline block (run 4, #7/8) ===== */
/* 按钮防拦截：为有id的可点击元素预设 __superPatchBound，避免 SuperPatch 首次点击拦截 */
(function(){
  function __markBound(){
    var els=document.querySelectorAll('button[id], a[id], [data-action][id], .btn[id], .btn-action[id]');
    for(var i=0;i<els.length;i++){ var el=els[i]; if(!el.__superPatchBound){ el.__superPatchBound=1; } }
  }
  if(document.readyState==='loading'){ document.addEventListener('DOMContentLoaded',__markBound); }
  else { __markBound(); setTimeout(__markBound,500); }
})();

/* ===== orders.html inline block (run 4, #8/8) ===== */
/* ========== 📋 订单管理：真实 API 接线（v20260921a）==========
 * 替换 demo 模式：load() 渲染订单 tbody，exportCsv() 拉取全量下载，
 * openCreateModal() 用 prompt 收集字段调 POST /v1/orders，
 * 行级事件委托处理详情/编辑/确认/转演出/取消/删除。
 * API：QAXQJT_API（js/api-request.js 已加载）
 * 端点：/v1/orders + /v1/orders/:id/transition + /v1/orders/:id (DELETE)
 * 备份：orders.html.bak-ordersfix-20260921
 * ======================================================== */
(function(){
  'use strict';
  if (window.__ordersApi) return;
  window.__ordersApi = {
    // v20261004 P2-4：page/pageSize/total 由服务端 meta 驱动（列表页服务端分页）
    state: { list: [], filter: { keyword: '', status: '', fromDate: '', toDate: '', includeArchived: false }, loaded: false, page: 1, pageSize: 10, total: 0, custPage: 1, custPageSize: 10, custTotal: 0, apptPage: 1, apptPageSize: 10, apptTotal: 0, apptFilter: { keyword: '', status: 'pending', packageType: '', includeArchived: false } },

    _toast: function(msg, type){ try { if (typeof __T === 'function') return __T(msg, type||'info'); } catch(_){} try { console.log('[ordersApi]', type, msg); } catch(_){} },
    _escape: function(s){ if (s === null || s === undefined) return ''; return String(s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); },

    // 20261214fix：订单类型枚举 → 中文（后端默认存 performance/extra 等，此前列表直接显示英文）
    _orderTypeText: function(t){
      var s = String(t == null ? '' : t).trim();
      if (!s) return '—';
      var map = {
        performance: '演出', extra: '加场', booking: '预约类', appointment: '预约类',
        temple_fair: '庙会演出', commercial: '企业商演', public_welfare: '惠民演出',
        festival: '节庆专场', tour: '巡演', other: '其他'
      };
      return map[s] || map[s.toLowerCase()] || s;
    },

    // 20261214fix：状态兜底（历史脏数据存在 pending 等非法状态，此前直接显示英文且无操作按钮）
    _normalizeStatus: function(st){
      var s = String(st == null ? '' : st).trim();
      if (s === 'pending') return 'draft';   // 旧数据「待确认」并入草稿
      if (s === 'processing') return 'performance';
      return s || 'draft';
    },

    // v20261004 P2-4：query 对象 → querystring（与 api-request._qs 同规则）
    _qs: function(obj){
      if (!obj) return '';
      var parts = [];
      Object.keys(obj).forEach(function(k){
        var v = obj[k];
        if (v === undefined || v === null || v === '') return;
        parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
      });
      return parts.length ? '?' + parts.join('&') : '';
    },
    // v20261004 P2-4：信封级 GET（QAXQJT_API.get 只回 data 会丢 meta，分页需要 total，改走原始 fetch；
    // 实现与 admin/accounts.html __auditFetchEnvelope 同款）
    _envFetch: async function(path){
      var CFG = window.QAXQJT_API_CONFIG || {};
      var url = (CFG.resolveUrl ? CFG.resolveUrl(path) : path);
      var headers = { 'Accept': 'application/json' };
      var t = CFG.getAccessToken && CFG.getAccessToken();
      if (t) headers['Authorization'] = 'Bearer ' + t;
      var res = await fetch(url, { headers: headers, credentials: (CFG.BASE ? 'include' : 'same-origin') });
      var j = null;
      try { j = await res.json(); } catch(_pj){ j = null; }
      if (!res.ok || (j && j.ok === false)) throw new Error((j && j.error && j.error.message) || ('HTTP ' + res.status));
      return j || {};
    },
    _fmtMoney: function(n){ try { return Number(n||0).toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 }); } catch(_) { return String(n||0); } },
    _fmtDateTime: function(d){
      if (!d) return '—';
      try {
        var dt = new Date(d); if (isNaN(dt.getTime())) return String(d).slice(0,16).replace('T',' ');
        var p = function(x){ return x < 10 ? '0'+x : ''+x; };
        return dt.getFullYear()+'-'+p(dt.getMonth()+1)+'-'+p(dt.getDate())+' '+p(dt.getHours())+':'+p(dt.getMinutes());
      } catch(_) { return '—'; }
    },

    // v20261004 P2-4：通用 meta 分页条（prev/页码/next/信息/每页条数），容器 id + 翻页回调
    _renderPager: function(boxId, page, pageSize, total, cbs){
      var box = document.getElementById(boxId);
      if (!box) return;
      box.innerHTML = '';
      var pageCount = Math.max(1, Math.ceil((Number(total)||0) / (pageSize||10)));
      function mkBtn(label, attrs, dis){
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'page-btn'; b.innerHTML = label;
        for (var k in attrs) b.setAttribute(k, attrs[k]);
        if (dis) b.disabled = true;
        b.__superPatchBound = 1; b.__deadBtnChecked = 1;
        box.appendChild(b);
        return b;
      }
      mkBtn('« 上一页', { 'data-pg': String(Math.max(1, page-1)) }, page <= 1);
      var nums = [];
      if (pageCount <= 7) { for (var i=1; i<=pageCount; i++) nums.push(i); }
      else {
        nums.push(1);
        var s = Math.max(2, page-2), e = Math.min(pageCount-1, page+2);
        if (s > 2) nums.push('...');
        for (var jj=s; jj<=e; jj++) nums.push(jj);
        if (e < pageCount-1) nums.push('...');
        nums.push(pageCount);
      }
      nums.forEach(function(p){
        if (p === '...') {
          var sp = document.createElement('span');
          sp.className = 'page-btn'; sp.style.border = 'none'; sp.style.background = 'transparent'; sp.style.cursor = 'default';
          sp.textContent = '…'; sp.__superPatchBound = 1; sp.__deadBtnChecked = 1;
          box.appendChild(sp);
        } else {
          var b = mkBtn(String(p), { 'data-pg': String(p) }, false);
          if (p === page) b.classList.add('active');
        }
      });
      mkBtn('下一页 »', { 'data-pg': String(Math.min(pageCount, page+1)) }, page >= pageCount);
      var info = document.createElement('span');
      info.className = 'page-info';
      info.textContent = total > 0 ? ('共 ' + total + ' 条 · 第 ' + page + '/' + pageCount + ' 页') : '暂无数据';
      box.appendChild(info);
      var sel = document.createElement('select');
      sel.className = 'page-btn'; sel.setAttribute('data-ps', '1');
      sel.style.padding = '4px 8px'; sel.style.marginLeft = '8px';
      [10, 20, 50].forEach(function(n){
        var o = document.createElement('option');
        o.value = String(n); o.textContent = n + ' 条/页';
        if (n === pageSize) o.selected = true;
        sel.appendChild(o);
      });
      sel.__superPatchBound = 1; sel.__deadBtnChecked = 1;
      box.appendChild(sel);
      sel.addEventListener('change', function(){
        if (cbs && typeof cbs.onSize === 'function') cbs.onSize(parseInt(sel.value, 10) || 10);
      });
      if (!box.__pgDelegBound) {
        box.__pgDelegBound = 1;
        box.addEventListener('click', function(ev){
          var b = ev.target.closest ? ev.target.closest('button[data-pg]') : null;
          if (!b || b.disabled) return;
          ev.preventDefault(); ev.stopPropagation();
          var cbsNow = box.__pgCbs || cbs;
          if (cbsNow && typeof cbsNow.onPage === 'function') cbsNow.onPage(parseInt(b.getAttribute('data-pg'), 10) || 1);
        });
      }
      box.__pgCbs = cbs;
    },

    _findTbody: function(){
      // 优先固定 id（HeightGuard 会在 t=0 剥离 data-paginate 属性，不能依赖它定位）
      var byId = document.getElementById('ordersMainTbody');
      if (byId) return byId;
      // 回退：订单表是含 13 列表头的第一个 .table-wrapper tbody（客户表只有 10 列）
      var cands = document.querySelectorAll('.table-wrapper table tbody');
      for (var i = 0; i < cands.length; i++) {
        var tbl = cands[i].closest('table');
        var ths = tbl ? tbl.querySelectorAll('thead th') : [];
        if (ths.length >= 13) return cands[i];
      }
      var allTbody = document.querySelectorAll('.table-wrapper tbody[data-paginate="list"]');
      return allTbody[0] || null;
    },

    _bindFilterBar: function(){
      var self = this;
      var el = function(id){ return document.getElementById(id); };
      // v20261128i：HTML 被浏览器缓存成旧版时，按标准列表重建订单状态下拉（真实状态，不含聚合项）
      (function ensureStatusOptions(){
        var sel = el('ordFilterStatus');
        if (!sel) return;
        var want = [['', '全部状态'], ['draft', '待确认'], ['confirmed', '已确认'], ['performance', '演出中'], ['completed', '已完成'], ['cancelled', '已取消']];
        var same = want.length === sel.options.length && want.every(function(p, i){ return sel.options[i].value === p[0] && sel.options[i].textContent.trim() === p[1]; });
        if (same) return;
        var cur = self.state.filter.status || '';
        sel.innerHTML = '';
        want.forEach(function(p){
          var o = document.createElement('option');
          o.value = p[0];
          o.textContent = p[1];
          sel.appendChild(o);
        });
        var valid = want.some(function(p){ return p[0] === cur; });
        sel.value = valid ? cur : '';
        self.state.filter.status = sel.value;
      })();
      var apply = function(){
        self.state.filter.keyword = (el('ordFilterKeyword') ? el('ordFilterKeyword').value : '').trim();
        self.state.filter.status = el('ordFilterStatus') ? el('ordFilterStatus').value : '';
        self.state.filter.orderType = el('ordFilterType') ? el('ordFilterType').value : '';
        self.state.filter.fromDate = el('ordFilterFrom') ? el('ordFilterFrom').value : '';
        self.state.filter.toDate = el('ordFilterTo') ? el('ordFilterTo').value : '';
        self.state.filter.includeArchived = !!(el('ordFilterIncludeArchived') && el('ordFilterIncludeArchived').checked);
        self.state.page = 1; // v20261004 P2-4：新筛选回到第 1 页
        self.load();
      };
      var b = el('ordFilterApplyBtn');
      if (b) { b.setAttribute('data-real-bound','1'); b.__superPatchBound = 1; b.__ts3Done = 1; b.addEventListener('click', apply); }
      var arch = el('ordFilterIncludeArchived');
      if (arch) arch.addEventListener('change', function(){
        self.state.filter.includeArchived = !!arch.checked;
        self.state.page = 1;
        self.load();
      });
      var r = el('ordFilterResetBtn');
      if (r) {
        r.setAttribute('data-real-bound','1'); r.__superPatchBound = 1; r.__ts3Done = 1;
        r.addEventListener('click', function(){
          if (el('ordFilterKeyword')) el('ordFilterKeyword').value = '';
          if (el('ordFilterStatus')) el('ordFilterStatus').value = '';
          if (el('ordFilterType')) el('ordFilterType').value = '';
          if (el('ordFilterFrom')) el('ordFilterFrom').value = '';
          if (el('ordFilterTo')) el('ordFilterTo').value = '';
          if (el('ordFilterIncludeArchived')) el('ordFilterIncludeArchived').checked = false;
          self.state.filter = { keyword: '', status: '', orderType: '', fromDate: '', toDate: '', includeArchived: false };
          self.load();
        });
      }
      var k = el('ordFilterKeyword');
      if (k) k.addEventListener('keydown', function(e){ if (e.key === 'Enter') apply(); });
    },

    // ====== 客户档案（tab-customers）真实数据加载 ======
    _custTypeText: function(t){ return t === 'organization' ? '单位/组织' : (t === 'personal' ? '个人' : (t || '个人')); },
    _custLevelBadge: function(l){
      if (!l) return '<span class="badge" style="background:#94a3b8;color:#fff;">未评级</span>';
      var m = { 'VIP':'#dc2626', 'A':'#2563eb', 'B':'#059669', 'C':'#6b7280' };
      var c = m[l] || '#6b7280';
      return '<span class="badge" style="background:'+c+';color:#fff;">'+this._escape(l)+'</span>';
    },

    _bindCustomerFilterBar: function(){
      var self = this;
      var el = function(id){ return document.getElementById(id); };
      var apply = function(){
        self.state.custFilter = {
          keyword: (el('custFilterKeyword') ? el('custFilterKeyword').value : '').trim(),
          customerType: el('custFilterType') ? el('custFilterType').value : '',
          level: el('custFilterLevel') ? el('custFilterLevel').value : ''
        };
        self.state.custPage = 1; // v20261004 P2-4：新筛选回到第 1 页
        self.loadCustomers();
      };
      var b = el('custFilterApplyBtn');
      if (b) { b.setAttribute('data-real-bound','1'); b.__superPatchBound = 1; b.__ts3Done = 1; b.addEventListener('click', apply); }
      var r = el('custFilterResetBtn');
      if (r) {
        r.setAttribute('data-real-bound','1'); r.__superPatchBound = 1; r.__ts3Done = 1;
        r.addEventListener('click', function(){
          if (el('custFilterKeyword')) el('custFilterKeyword').value = '';
          if (el('custFilterType')) el('custFilterType').value = '';
          if (el('custFilterLevel')) el('custFilterLevel').value = '';
          self.state.custFilter = { keyword: '', customerType: '', level: '' };
          self.loadCustomers();
        });
      }
      var k = el('custFilterKeyword');
      if (k) k.addEventListener('keydown', function(e){ if (e.key === 'Enter') apply(); });
    },

    loadCustomers: async function(){
      var cardsTbody = document.getElementById('customersCardsTbody');
      var tableTbody = document.getElementById('customersMainTbody');
      if (!cardsTbody && !tableTbody) return;
      var loadingHtml = '<div style="grid-column:1/-1;text-align:center;padding:40px;color:#94a3b8;">正在加载真实客户数据…</div>';
      var loadingTr = '<tr><td colspan="10" style="text-align:center;padding:30px;color:#94a3b8;">正在加载真实客户数据…</td></tr>';
      if (cardsTbody) cardsTbody.innerHTML = loadingHtml;
      if (tableTbody) tableTbody.innerHTML = loadingTr;
      try {
        // v20261004 P2-3/4：服务端分页 + 搜索（keyword/customerType/level 直传 /v1/customers，meta 驱动翻页）
        var st = this.state;
        var q = { page: st.custPage || 1, pageSize: st.custPageSize || 10, status: 'active' };
        if (st.custFilter) {
          if (st.custFilter.keyword) q.keyword = st.custFilter.keyword;
          if (st.custFilter.customerType) q.customerType = st.custFilter.customerType;
          if (st.custFilter.level) q.level = st.custFilter.level;
        }
        var self = this;
        var env = await this._envFetch((QAXQJT_PATHS.CUSTOMERS || '/v1/customers') + this._qs(q));
        var rows = Array.isArray(env.data) ? env.data : [];
        var meta = env.meta || {};
        st.custPage = meta.page || q.page;
        st.custPageSize = meta.pageSize || q.pageSize;
        st.custTotal = meta.total != null ? meta.total : rows.length;
        // 双保险：仍过滤软删（正常情况下 status=active 已由服务端过滤）
        rows = rows.filter(function(c){ return c && c.status !== 'deleted'; });
        this.state.custList = rows;
        this._renderCustomerCards(rows, cardsTbody);
        this._renderCustomerTable(rows, tableTbody);
        this._renderPager('customersPager', st.custPage, st.custPageSize, st.custTotal, {
          onPage: function(p){ st.custPage = p; self.loadCustomers(); },
          onSize: function(n){ st.custPageSize = n; st.custPage = 1; self.loadCustomers(); }
        });
      } catch(e) {
        console.warn('[__ordersApi.loadCustomers] 失败', e);
        var errHtml = '<div style="grid-column:1/-1;text-align:center;padding:40px;color:#dc2626;">⚠️ 加载客户失败：' + (e && e.message ? e.message : e) + '</div>';
        var errTr = '<tr><td colspan="10" style="text-align:center;padding:30px;color:#dc2626;">⚠️ 加载客户失败：' + (e && e.message ? e.message : e) + '</td></tr>';
        if (cardsTbody) cardsTbody.innerHTML = errHtml;
        if (tableTbody) tableTbody.innerHTML = errTr;
      }
    },

    // ====== v20261004 P2-3：客户 CRUD（对齐后端 customers.js：POST/PATCH/DELETE /v1/customers/:id）======
    _role: function(){ try { return (JSON.parse(localStorage.getItem('qaxqjt_admin_session')) || {}).role || ''; } catch(_) { return ''; } },
    _showModal: function(mId, oId){
      var m = document.getElementById(mId), o = document.getElementById(oId);
      if (!m || !o) return;
      o.classList.remove('csp-hide','modal-overlay-hide','s-overlay-hide'); o.style.display = '';
      m.classList.remove('csp-hide','modal-wrap-hide','s-modal-hide'); m.style.display = '';
      try { document.body.classList.add('body-modal-locked'); } catch(_){}
    },
    _hideModal: function(mId, oId){
      var m = document.getElementById(mId), o = document.getElementById(oId);
      try { if (m) m.classList.add('csp-hide'); } catch(_){}
      try { if (o) o.classList.add('csp-hide'); } catch(_){}
      try { document.body.classList.remove('body-modal-locked'); } catch(_){}
    },
    openCustomerModal: function(id){
      var self = this;
      var isEdit = !!id;
      var src = null;
      if (isEdit) {
        var list = this.state.custList || [];
        for (var i=0; i<list.length; i++) { if (String(list[i].id) === String(id)) { src = list[i]; break; } }
        if (!src) { this._toast('⚠️ 未找到该客户，请刷新列表', 'warning'); return; }
      }
      try {
        document.getElementById('custEditId').value = isEdit ? (src.id || '') : '';
        document.getElementById('custEditName').value = isEdit ? (src.customerName || '') : '';
        document.getElementById('custEditPhone').value = isEdit ? (src.phone || '') : '';
        document.getElementById('custEditType').value = isEdit ? (src.customerType || 'personal') : 'personal';
        document.getElementById('custEditLevel').value = isEdit ? (src.level || '') : '';
        document.getElementById('custEditOrganization').value = isEdit ? (src.organization || '') : '';
        document.getElementById('custEditRemark').value = isEdit ? (src.remark || '') : '';
        document.getElementById('custEditTitle').textContent = isEdit ? '✏️ 编辑客户' : '➕ 新增客户';
      } catch(_){}
      this._showModal('custEditModal', 'custEditOverlay');
    },
    saveCustomer: async function(){
      var id = '';
      try { id = document.getElementById('custEditId').value; } catch(_){}
      var body = {
        customerName: (document.getElementById('custEditName').value || '').trim(),
        phone: (document.getElementById('custEditPhone').value || '').trim(),
        customerType: document.getElementById('custEditType').value || 'personal',
        level: document.getElementById('custEditLevel').value || '',
        organization: (document.getElementById('custEditOrganization').value || '').trim(),
        remark: (document.getElementById('custEditRemark').value || '').trim()
      };
      /* v20261026fix：Joi 校验不允许 null（level/organization/remark 仅 allow('')），空值发 ''/省略，修复客户编辑/新增 400 */
      if (!body.level) delete body.level;
      if (!body.customerName || body.customerName.length < 2) { this._toast('⚠️ 请输入客户名称（≥2 字）', 'warning'); return; }
      if (!body.phone || body.phone.length < 7) { this._toast('⚠️ 请输入有效联系电话（≥7 位）', 'warning'); return; }
      try {
        if (id) {
          await QAXQJT_API.patch((QAXQJT_PATHS.CUSTOMERS_BY_ID || function (i) { return '/v1/customers/' + i; })(encodeURIComponent(id)), body);
          this._toast('✅ 客户已更新', 'success');
        } else {
          await QAXQJT_API.post((QAXQJT_PATHS.CUSTOMERS || '/v1/customers'), body);
          this._toast('✅ 客户已创建', 'success');
        }
        this._hideModal('custEditModal', 'custEditOverlay');
        await this.loadCustomers();
      } catch(e) {
        this._toast('⚠️ 保存客户失败：' + (e && e.message ? e.message : e), 'error');
      }
    },
    deleteCustomer: async function(id){
      if (!id) return;
      var c = null, list = this.state.custList || [];
      for (var i=0; i<list.length; i++) { if (String(list[i].id) === String(id)) { c = list[i]; break; } }
      var name = c ? (c.customerName || c.organization || id) : id;
      if (!confirm('确认删除客户「' + name + '」？\n（有订单/预约记录时后端将做软删除）')) return;
      try {
        await QAXQJT_API.del((QAXQJT_PATHS.CUSTOMERS_BY_ID || function (i) { return '/v1/customers/' + i; })(encodeURIComponent(id)));
        this._toast('✅ 客户已删除', 'success');
        await this.loadCustomers();
      } catch(e) {
        // super_admin 以外角色后端 403：提示前往账号权限
        this._toast('⚠️ 删除失败：' + (e && e.message ? e.message : e) + '（仅超级管理员可删除客户）', 'error');
      }
    },
    viewCustomer: async function(id){
      if (!id) return;
      var self = this;
      this._showModal('custDetailModal', 'custDetailOverlay');
      try {
        var c = await QAXQJT_API.get((QAXQJT_PATHS.CUSTOMERS_BY_ID || function (i) { return '/v1/customers/' + i; })(encodeURIComponent(id)));
        if (!c) throw new Error('客户不存在');
        var body = document.getElementById('custDetailBody');
        // 20261214fix：优先用后端真实订单聚合 _orderStats（存量字段 totalOrdersCount/totalOrdersAmount 长期未回写）
        var os1 = c._orderStats || null;
        var ordersCount = os1 ? os1.count : ((c._count && c._count.orders) || c.totalOrdersCount || (Array.isArray(c.orders) ? c.orders.length : 0));
        var totalAmount = os1 ? os1.amount : (c.totalOrdersAmount || 0);
        var apptsCount = (c._count && c._count.appointments) || (Array.isArray(c.appointments) ? c.appointments.length : 0);
        var fmt = this._fmtMoney, esc = this._escape;
        var recentRows = function(arr, isOrder){
          if (!Array.isArray(arr) || !arr.length) return '<tr><td colspan="4" style="text-align:center;padding:14px;color:#94a3b8;">暂无记录</td></tr>';
          return arr.map(function(r){
            if (isOrder) {
              return '<tr>' +
                '<td>' + esc(r.orderNo || r.id || '') + '</td>' +
                '<td>¥' + fmt(r.totalAmount || 0) + '</td>' +
                '<td>' + esc(self._orderStatusText(r.status)) + '</td>' +
                '<td>' + (r.createdAt ? self._fmtDateTime(r.createdAt) : '—') + '</td>' +
              '</tr>';
            }
            return '<tr>' +
              '<td>' + esc(r.appointmentNo || r.id || '') + '</td>' +
              '<td>' + esc(self._apptTypeText(r.packageType)) + '</td>' +
              '<td>' + esc(self._apptStatusText(r.status)) + '</td>' +
              '<td>' + (r.createdAt ? self._fmtDateTime(r.createdAt) : '—') + '</td>' +
            '</tr>';
          }).join('');
        };
        var sec = function(title, inner){
          return '<div style="margin-top:18px;"><h4 style="margin:0 0 8px 0;color:var(--primary-dark);font-size:.95rem;">' + title + '</h4>' +
            '<div class="table-wrapper"><table style="width:100%;font-size:.85rem;"><tbody>' + inner + '</tbody></table></div></div>';
        };
        body.innerHTML =
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 24px;font-size:.9rem;">' +
            '<div><strong>名称：</strong>' + esc(c.customerName || c.organization || '—') + '</div>' +
            '<div><strong>电话：</strong>' + esc(c.phone || '—') + '</div>' +
            '<div><strong>类型：</strong>' + this._custTypeText(c.customerType) + '</div>' +
            '<div><strong>等级：</strong>' + this._custLevelBadge(c.level) + '</div>' +
            '<div><strong>合作次数：</strong>' + ordersCount + '</div>' +
            '<div><strong>累计消费：</strong>¥' + fmt(totalAmount) + '</div>' +
            '<div><strong>首次合作：</strong>' + (c.firstContactDate ? this._fmtDateTime(c.firstContactDate) : '—') + '</div>' +
            '<div><strong>备注：</strong>' + esc(c.remark || '—') + '</div>' +
          '</div>' +
          sec('🧾 近期订单（最新 10 条）', recentRows(c.orders, true)) +
          sec('🗓️ 近期预约（最新 10 条）', recentRows(c.appointments, false));
        document.getElementById('custDetailTitle').textContent = '👤 客户详情：' + (c.customerName || c.organization || id);
      } catch(e) {
        var bd = document.getElementById('custDetailBody');
        if (bd) bd.innerHTML = '<div style="text-align:center;padding:30px;color:#dc2626;">⚠️ 加载客户详情失败：' + (e && e.message ? e.message : e) + '</div>';
      }
    },
    _orderStatusText: function(s){
      s = this._normalizeStatus(s);
      var m = { draft:'草稿/待确认', confirmed:'已确认', partial_paid:'部分付款', paid:'已付款', performance:'演出中', completed:'已完成', cancelled:'已取消', refunded:'已退款' };
      return m[s] || (s || '—');
    },

    _renderCustomerCards: function(rows, tbody){
      if (!tbody) return;
      var self = this;
      if (!rows.length) {
        tbody.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:40px;color:#94a3b8;">📭 暂无客户数据（产生订单/预约后将自动建档）</div>';
        return;
      }
      tbody.innerHTML = '';
      rows.forEach(function(c){
        var card = document.createElement('div');
        card.className = 'customer-card';
        card.style.cssText = 'background:var(--bg-card);border:1px solid var(--border-light);border-radius:10px;padding:18px;display:flex;flex-direction:column;gap:8px;';
        // 20261214fix：优先用后端真实订单聚合 _orderStats（存量字段长期未回写，曾导致有订单客户显示 ¥0）
        var os2 = c._orderStats || null;
        var ordersCount = os2 ? os2.count : ((c._count && c._count.orders) || c.totalOrdersCount || 0);
        var totalAmount = os2 ? os2.amount : (c.totalOrdersAmount || 0);
        var fmt = function(n){ try { return Number(n||0).toLocaleString('zh-CN'); } catch(_) { return '0'; } };
        var fmtDate = function(d){ if (!d) return '—'; try { return new Date(d).toLocaleDateString('zh-CN'); } catch(_) { return '—'; } };
        card.innerHTML =
          '<div style="display:flex;justify-content:space-between;align-items:center;">' +
            '<strong style="font-size:1.05rem;color:var(--text-primary);">' + self._escape(c.customerName || c.organization || '—') + '</strong>' +
            self._custLevelBadge(c.level) +
          '</div>' +
          '<div style="font-size:0.85rem;color:var(--text-light);">ID: ' + self._escape(c.id || '') + '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;font-size:0.9rem;color:var(--text-secondary);">' +
            '<span>📞 ' + self._escape(c.phone || '—') + '</span>' +
            '<span>🏷️ ' + self._custTypeText(c.customerType) + '</span>' +
          '</div>' +
          (c.organization ? '<div style="font-size:0.9rem;color:var(--text-secondary);">🏢 ' + self._escape(c.organization) + '</div>' : '') +
          '<div style="display:flex;justify-content:space-between;border-top:1px dashed var(--border-light);padding-top:8px;font-size:0.85rem;color:var(--text-light);">' +
            '<span>合作 ' + fmt(ordersCount) + ' 次</span>' +
            '<span>累计 ¥' + fmt(totalAmount) + '</span>' +
          '</div>' +
          '<div style="font-size:0.8rem;color:var(--text-light);">首次合作：' + fmtDate(c.firstContactDate || c.createdAt) + '</div>' +
          '<div style="display:flex;gap:8px;border-top:1px dashed var(--border-light);padding-top:8px;">' + self._custActionBtns(c) + '</div>';
        tbody.appendChild(card);
      });
    },

    // v20261004 P2-3：客户行操作按钮（删除仅 super_admin，对齐后端 requireRole('super_admin')）
    _custActionBtns: function(c){
      var id = String(c.id || '');
      var btns =
        '<button class="btn btn-sm btn-default" data-real-bound="1" data-cust-act="view" data-cust-id="' + this._escape(id) + '">查看</button>' +
        '<button class="btn btn-sm btn-primary" data-real-bound="1" data-cust-act="edit" data-cust-id="' + this._escape(id) + '">编辑</button>';
      if (this._role() === 'super_admin') {
        btns += '<button class="btn btn-sm" data-real-bound="1" style="background:rgba(220,53,69,0.1);color:#dc3545;" data-cust-act="del" data-cust-id="' + this._escape(id) + '">删除</button>';
      }
      return btns;
    },

    _renderCustomerTable: function(rows, tbody){
      if (!tbody) return;
      var self = this;
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:30px;color:#94a3b8;">📭 暂无客户数据（产生订单/预约后将自动建档）</td></tr>';
        return;
      }
      tbody.innerHTML = '';
      var fmt = function(n){ try { return Number(n||0).toLocaleString('zh-CN'); } catch(_) { return '0'; } };
      var fmtDate = function(d){ if (!d) return '—'; try { return new Date(d).toLocaleDateString('zh-CN'); } catch(_) { return '—'; } };
      rows.forEach(function(c){
        var tr = document.createElement('tr');
        // 20261214fix：优先用后端真实订单聚合 _orderStats（存量字段长期未回写，曾导致有订单客户显示 ¥0）
        var os2 = c._orderStats || null;
        var ordersCount = os2 ? os2.count : ((c._count && c._count.orders) || c.totalOrdersCount || 0);
        var totalAmount = os2 ? os2.amount : (c.totalOrdersAmount || 0);
        tr.innerHTML =
          '<td><strong>' + self._escape(c.id || '') + '</strong></td>' +
          '<td>' + self._escape(c.customerName || c.organization || '—') + '</td>' +
          '<td>' + self._custTypeText(c.customerType) + '</td>' +
          '<td>' + self._escape(c.phone || '—') + '</td>' +
          '<td>' + fmt(ordersCount) + '</td>' +
          '<td>¥' + fmt(totalAmount) + '</td>' +
          '<td>' + fmtDate(c.firstContactDate) + '</td>' +
          '<td>' + fmtDate(c.updatedAt || c.createdAt) + '</td>' +
          '<td>' + self._custLevelBadge(c.level) + '</td>' +
          '<td><div style="display:flex;gap:6px;flex-wrap:wrap;">' + self._custActionBtns(c) + '</div></td>';
        tbody.appendChild(tr);
      });
    },

    // v20261129b：统计卡跟随当前筛选条件，与列表口径保持一致
    _loadStats: async function(q){
      q = q || {};
      var el = function(id){ return document.getElementById(id); };
      var fmt = function(n){ return Number(n||0).toLocaleString('zh-CN'); };
      try {
        var s = await QAXQJT_API.get((QAXQJT_PATHS.ORDERS_STATS || '/v1/orders/stats'), { query: q });
        if (!s) return;
        var total = s.total || 0;
        var bySt = s.byStatus || {};
        var pending = (bySt.draft||0) + (bySt.pending||0) + (bySt.confirmed||0);
        var done = bySt.completed || 0;
        var cancelled = bySt.cancelled || 0;
        var totalAmt = Number(s.totalAmount||0);
        var paidAmt = Number(s.paidAmount||0);
        if (el('statTotalOrders')) el('statTotalOrders').innerHTML = fmt(total) + '<span style="font-size:1rem;color:var(--text-light);margin-left:4px;">单</span>';
        if (el('statTotalAmount')) el('statTotalAmount').textContent = '总额 ¥' + fmt(totalAmt);
        if (el('statPaidAmount')) el('statPaidAmount').textContent = '已付 ¥' + fmt(paidAmt);
        if (el('statPendingOrders')) el('statPendingOrders').innerHTML = fmt(pending) + '<span style="font-size:1rem;color:var(--text-light);margin-left:4px;">单</span>';
        if (el('statPendingSub')) el('statPendingSub').textContent = pending > 0 ? '草稿/待确认/已确认' : '暂无待处理';
        if (el('statDoneOrders')) el('statDoneOrders').innerHTML = fmt(done) + '<span style="font-size:1rem;color:var(--text-light);margin-left:4px;">单</span>';
        if (el('statDoneRate')) el('statDoneRate').textContent = '完成率 ' + (total > 0 ? Math.round(done/total*100) + '%' : '—');
        if (el('statPaidRate')) el('statPaidRate').textContent = '已收款 ' + (totalAmt > 0 ? Math.round(paidAmt/totalAmt*100) + '%' : '—');
        if (el('statCancelOrders')) el('statCancelOrders').innerHTML = fmt(cancelled) + '<span style="font-size:1rem;color:var(--text-light);margin-left:4px;">单</span>';
        if (el('statCancelRate')) el('statCancelRate').textContent = '取消率 ' + (total > 0 ? (cancelled/total*100).toFixed(1) + '%' : '—');
        if (el('statRefundAmount')) el('statRefundAmount').textContent = '退款 ¥' + fmt(Number(s.refundedAmount||0));
      } catch(e) { console.warn('[orders stats] load failed:', e.message); }
    },

    load: async function(){
      var tbody = this._findTbody();
      if (!tbody) { console.warn('[ordersApi] tbody not found'); return; }
      try {
        // v20261004 P2-4：服务端分页（page/pageSize 直传 /v1/orders，翻页用 meta.total 驱动）
        var st = this.state;
        var q = { page: st.page || 1, pageSize: st.pageSize || 10 };
        if (st.filter.keyword) q.keyword = st.filter.keyword;
        if (st.filter.status) q.status = st.filter.status;
        if (st.filter.orderType) q.orderType = st.filter.orderType;
        if (st.filter.fromDate) q.fromDate = st.filter.fromDate;
        if (st.filter.toDate) q.toDate = st.filter.toDate;
        if (st.filter.includeArchived) q.includeArchived = 1;
        var self = this;
        var env = await this._envFetch((QAXQJT_PATHS.ORDERS || '/v1/orders') + this._qs(q));
        var rows = Array.isArray(env.data) ? env.data : [];
        var meta = env.meta || {};
        st.page = meta.page || q.page;
        st.pageSize = meta.pageSize || q.pageSize;
        st.total = meta.total != null ? meta.total : rows.length;
        this.state.list = rows;
        this._renderTbody(rows, tbody);
        this.state.loaded = true;
        this._renderPager('ordersPager', st.page, st.pageSize, st.total, {
          onPage: function(p){ st.page = p; self.load(); },
          onSize: function(n){ st.pageSize = n; st.page = 1; self.load(); }
        });
        try { self._loadStats(q); } catch(_){}
      } catch(e) {
        console.warn('[__ordersApi.load] 失败', e);
        this._toast('⚠️ 加载订单列表失败：' + (e && e.message ? e.message : e), 'error');
      }
    },

    _renderTbody: function(rows, tbody){
      tbody.innerHTML = '';
      var self = this;
      var idx = 0;
      rows.forEach(function(o){
        if (o.status === 'deleted' || o.status === 'refunded' && o.deletedAt) return;
        idx++;
        var oid = String(o.orderNo || o.id || '');
        var iid = String(o.id || oid);
        var status = self._normalizeStatus(o.status || 'draft');
        var statusBadge = self._statusBadge(status);
        var tr = document.createElement('tr');
        tr.setAttribute('data-order-id', iid);
        tr.setAttribute('data-status', status);
        var totalAmount = (o.totalAmount || 0).toLocaleString('zh-CN');
        var finalAmount = (o.finalAmount || o.totalAmount || 0).toLocaleString('zh-CN');
        var orderDate = o.orderDate ? String(o.orderDate).slice(0,10) : (o.createdAt ? String(o.createdAt).slice(0,10) : '—');
        var performanceStart = o.performanceStartDate ? String(o.performanceStartDate).slice(0,10) : '—';
        // 演出日期倒计时提醒（提前10天）
        // 20261214fix：改为按「本地日期」相减，避免时区把当天演出算成 1 天
        var countdownHtml = '';
        if (o.performanceStartDate) {
          var perfDate = new Date(o.performanceStartDate);
          var pd = isNaN(perfDate.getTime()) ? null
            : new Date(perfDate.getFullYear(), perfDate.getMonth(), perfDate.getDate());
          var today = new Date(); today.setHours(0,0,0,0);
          var diffDays = pd ? Math.round((pd - today) / (1000*60*60*24)) : NaN;
          if (isNaN(diffDays)) {
            countdownHtml = '';
          } else if (diffDays < 0) {
            countdownHtml = '<span style="color:#94a3b8;font-size:.78rem;">已过期</span>';
          } else if (diffDays === 0) {
            countdownHtml = '<span style="color:#dc2626;font-weight:700;font-size:.78rem;">⏰ 今天演出</span>';
          } else if (diffDays <= 3) {
            countdownHtml = '<span style="color:#dc2626;font-weight:700;font-size:.78rem;">⏰ ' + diffDays + '天</span>';
          } else if (diffDays <= 10) {
            countdownHtml = '<span style="color:#ea580c;font-weight:600;font-size:.78rem;">⏰ ' + diffDays + '天</span>';
          }
        }
        tr.innerHTML =
          '<td><strong style="color:var(--primary);">' + self._escape(oid) + '</strong></td>' +
          '<td>' + self._escape(o.customerName || o.organization || '—') + '</td>' +
          '<td>' + self._escape(o.phone || '—') + '</td>' +
          '<td>' + self._escape(self._orderTypeText(o.orderType)) + '</td>' +
          '<td>' + (o.performanceCount || 1) + ' 场</td>' +
          '<td>' + self._escape(performanceStart) + (countdownHtml ? '<br>' + countdownHtml : '') + '</td>' +
          '<td>' + self._escape(o.venueFullAddress || '—') + '</td>' +
          '<td>—</td>' +
          '<td>¥' + self._escape(totalAmount) + '</td>' +
          '<td><strong style="color:var(--primary-dark);">¥' + self._escape(finalAmount) + '</strong></td>' +
          '<td><span class="badge ' + statusBadge.cls + '">' + self._escape(statusBadge.text) + '</span></td>' +
          '<td>' + (o.createdAt ? String(o.createdAt).slice(0,16).replace('T',' ') : '—') + '</td>' +
          '<td><div class="admin-table-actions" data-order-row="' + iid + '">' + self._rowActionBtns(o) + '</div></td>';
        tbody.appendChild(tr);
      });
      try {
        var obtns = tbody.querySelectorAll('button[data-act]');
        for (var ob = 0; ob < obtns.length; ob++) { var ob1 = obtns[ob]; if(!ob1.__superPatchBound)ob1.__superPatchBound=1; if(!ob1.__ts3Done)ob1.__ts3Done=1; if(!ob1.__bindDone)ob1.__bindDone=1; if(!ob1.__ctE2Done)ob1.__ctE2Done=1; if(!ob1.__deadBtnChecked)ob1.__deadBtnChecked=1; }
      } catch(_){}
      if (window.__guardRealActions) { try { window.__guardRealActions(tbody); } catch(_){} }
      if (!idx) {
        tbody.innerHTML = '<tr><td colspan="13" style="text-align:center;padding:30px;color:#999;">暂无订单数据（可在「新增订单」中创建第一条）</td></tr>';
      }
    },

    // v20261003 P3-6：操作按钮严格按订单状态（对齐后端 STATUS_FLOW）+ 角色生成，杜绝死入口/必失败操作
    _rowActionBtns: function(o){
      var role = '';
      try { role = (JSON.parse(localStorage.getItem('qaxqjt_admin_session')) || {}).role || ''; } catch(_){}
      // 20261214fix：历史 pending 等非法状态先归一再生成操作按钮，避免「只有详情」的死行
      var st = this._normalizeStatus(o.status), btns = [];
      function add(act, label, style, title){ btns.push('<button class="' + style + '" data-act="' + act + '" title="' + (title||label) + '">' + label + '</button>'); }
      add('view', '👁 详情', 'btn btn-secondary btn-sm');
      if (st === 'draft' || st === 'confirmed' || st === 'partial_paid') {
        add('edit', '✏️ 编辑', 'btn btn-primary btn-sm');
      }
      // v20261027c：演出中/已完成可补收尾款（后端 registerPayment 仅拒 cancelled/refunded；补登记只写流水不改状态）
      if (st === 'draft' || st === 'confirmed' || st === 'partial_paid' || st === 'performance' || st === 'completed') {
        add('pay', '💰 收款', 'btn btn-sm', '登记收款（流水+台账）');
      }
      if (st === 'paid' || st === 'confirmed' || st === 'partial_paid' || st === 'performance') {
        add('dispatch', '📋 派工', 'btn btn-gold btn-sm');
      }
      if (st === 'draft') add('confirm', '✅ 确认', 'btn btn-success btn-sm');
      if (st === 'confirmed' || st === 'partial_paid' || st === 'paid') add('to-show', '🎬 转演出', 'btn btn-info btn-sm');
      if (st === 'draft' || st === 'confirmed' || st === 'partial_paid' || st === 'performance') add('cancel', '❌ 取消', 'btn btn-danger btn-sm');
      // 删除仅 super_admin（后端 DELETE 仅 super_admin）；仅 draft/cancelled 状态
      if (role === 'super_admin' && (st === 'draft' || st === 'cancelled')) {
        btns.push('<button class="btn btn-sm" style="background:rgba(220,53,69,0.1);color:#dc3545;padding:6px 10px;" data-act="del" title="删除">🗑️</button>');
      }
      // 收款按钮橙色样式（最后统一替换 class，避免 btn-warning 不存在）
      return btns.join('').split('class="btn btn-sm" data-act="pay"').join('class="btn btn-sm" style="background:#f59e0b;color:#fff;border:none;padding:6px 10px;" data-act="pay"');
    },

    _statusBadge: function(status){
      var map = {
        'draft':        { cls: 'badge badge-secondary', text: '草稿' },
        'pending':      { cls: 'badge badge-secondary', text: '待确认' },
        'confirmed':    { cls: 'badge badge-info', text: '已确认' },
        'partial_paid': { cls: 'badge badge-warning', text: '部分付款' },
        'paid':         { cls: 'badge badge-success', text: '已付款' },
        'performance':  { cls: 'badge badge-warning', text: '演出中' },
        'completed':    { cls: 'badge badge-success', text: '已完成' },
        'cancelled':    { cls: 'badge badge-danger', text: '已取消' },
        'refunded':     { cls: 'badge badge-danger', text: '已退款' }
      };
      return map[status] || { cls: 'badge badge-secondary', text: status };
    },

    exportCsv: async function(){
      try {
        this._toast('📊 正在拉取订单列表…', 'info');
        var resp = await QAXQJT_API.get((QAXQJT_PATHS.ORDERS || '/v1/orders'), { query: { page: 1, pageSize: 500 } });
        var rows = Array.isArray(resp) ? resp : (resp && (resp.items || resp.list || resp.rows)) || [];
        if (!rows.length) { this._toast('⚠️ 没有可导出的订单', 'warning'); return; }
        var csv = ['订单号,客户名称,联系电话,演出类型,场次,演出开始,演出地点,订单金额,实付金额,状态,下单时间'];
        var self = this;
        rows.forEach(function(o){
          var cells = [
            String(o.orderNo || o.id || ''),
            String(o.customerName || o.organization || ''),
            String(o.phone || ''),
            String(o.orderType || ''),
            String(o.performanceCount || 1),
            o.performanceStartDate ? String(o.performanceStartDate).slice(0,10) : '',
            String(o.venueFullAddress || ''),
            String(o.totalAmount || 0),
            String(o.finalAmount || o.totalAmount || 0),
            String(o.status || 'draft'),
            o.createdAt ? String(o.createdAt).slice(0,19) : ''
          ];
          csv.push(cells.map(function(c){ c = String(c).replace(/"/g, '""'); return /[",\n]/.test(c) ? '"' + c + '"' : c; }).join(','));
        });
        var blob = new Blob(['\ufeff' + csv.join('\n')], { type: 'text/csv;charset=utf-8;' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        var today = new Date().toISOString().slice(0,10);
        a.download = 'qaxqjt-orders-' + today + '.csv';
        document.body.appendChild(a);
        a.click();
        setTimeout(function(){ try { URL.revokeObjectURL(url); a.remove(); } catch(_){} }, 100);
        this._toast('✅ 已导出 ' + rows.length + ' 条订单', 'success');
      } catch(e) {
        console.warn('[__ordersApi.exportCsv] 失败', e);
        this._toast('⚠️ 导出失败：' + (e && e.message ? e.message : e), 'error');
      }
    },

    // ====== 新建订单：复用 orderEditModal 弹窗（清空字段 + POST 新建） ======
    openCreateModal: async function(){
      var modal = document.getElementById('orderEditModal');
      var overlay = document.getElementById('orderEditOverlay');
      if (!modal || !overlay) {
        this._toast('⚠️ 新建订单弹窗未找到', 'warning');
        return;
      }
      // 清空所有字段（editOrderId 留空表示新建）
      try {
        document.getElementById('editOrderId').value = '';
        document.getElementById('editCustomerName').value = '';
        document.getElementById('editPhone').value = '';
        document.getElementById('editOrganization').value = '';
        document.getElementById('editOrderType').value = 'performance';
        document.getElementById('editPerformanceCount').value = 1;
        document.getElementById('editTotalAmount').value = '';
        document.getElementById('editDiscountAmount').value = 0;
        document.getElementById('editPaidAmount').value = 0;
        document.getElementById('editPerformanceStartDate').value = '';
        document.getElementById('editPerformanceEndDate').value = '';
        document.getElementById('editVenueFullAddress').value = '';
        document.getElementById('editSpecialRequirements').value = '';
        document.getElementById('editInternalRemark').value = '';
        // v20261003 P2-2：新建模式清空派工 JSON 暂存与提示
        try { document.getElementById('orderEditForm').dataset.dispatchJson = ''; var __h0 = document.getElementById('editRemarkHint'); if (__h0) { __h0.style.display = 'none'; __h0.textContent = ''; } } catch(_){}
      } catch(_){}
      // 切换标题为"新建订单"
      try {
        var titleEl = modal.querySelector('h3');
        if (titleEl) titleEl.textContent = '➕ 新建订单';
        var submitBtn = modal.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.innerHTML = '➕ 创建订单';
      } catch(_){}
      overlay.classList.remove('csp-hide','modal-overlay-hide','s-overlay-hide'); overlay.style.display='';
      modal.classList.remove('csp-hide','modal-wrap-hide','s-modal-hide'); modal.style.display='';
      try { document.body.classList.add('body-modal-locked'); } catch(_){}
      try { document.getElementById('editCustomerName').focus(); } catch(_){}
    },

    // ====== v20261004 P2-2：订单详情重写 —— GET /v1/orders/:id 全量真实渲染 ======
    // （后端 detail include：items/payments/refunds/schedules/customer/appointment；含 contractUrl）
    viewDetail: async function(id){
      if (!id) return;
      var modal = document.getElementById('orderDetailModal');
      var overlay = document.getElementById('orderDetailOverlay');
      if (!modal || !overlay) { this._toast('⚠️ 订单详情弹窗未找到', 'warning'); return; }
      var body = document.getElementById('orderDetailBody');
      if (body) body.innerHTML = '<div style="text-align:center;padding:30px;color:#94a3b8;">正在加载订单详情…</div>';
      var title = document.getElementById('orderDetailTitle');
      if (title) title.textContent = '📋 订单详情';
      this._showModal('orderDetailModal', 'orderDetailOverlay');
      try {
        var o = await QAXQJT_API.get((QAXQJT_PATHS.ORDERS_BY_ID || function (i) { return '/v1/orders/' + i; })(encodeURIComponent(id)));
        if (!o) { if (body) body.innerHTML = '<div style="text-align:center;padding:30px;color:#dc2626;">⚠️ 未找到该订单</div>'; return; }
        var esc = this._escape, fmt = this._fmtMoney, fdt = this._fmtDateTime;
        var self = this;
        var paid = Number(o.paidAmount || 0), finalV = Number(o.finalAmount || o.totalAmount || 0);
        var remain = Math.round((finalV - paid) * 100) / 100;
        var kv = function(k, v, style){
          return '<div><div style="font-size:0.78rem;color:var(--text-light);margin-bottom:2px;">' + k + '</div>' +
            '<div style="font-size:0.92rem;' + (style || '') + '">' + v + '</div></div>';
        };
        // —— 基本信息区 ——
        var html =
          '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px 20px;">' +
            kv('订单编号', '<b style="color:var(--primary-dark);">' + esc(o.orderNo || o.id || id) + '</b>') +
            kv('订单状态', '<span class="badge ' + this._statusBadge(o.status || 'draft').cls + '">' + esc(this._statusBadge(o.status || 'draft').text) + '</span>') +
            kv('客户名称', esc(o.customerName || '—')) +
            kv('联系电话', esc(o.phone || '—')) +
            kv('甲方单位', esc(o.organization || '—')) +
            kv('演出类型', esc(o.orderType || '—')) +
            kv('场次', (o.performanceCount || 1) + ' 场') +
            kv('演出日期', esc(o.performanceStartDate ? String(o.performanceStartDate).slice(0,10) : '—') + (o.performanceEndDate ? ' ~ ' + esc(String(o.performanceEndDate).slice(0,10)) : '')) +
            kv('订单金额', '¥' + fmt(o.totalAmount || 0)) +
            kv('折扣优惠', '¥' + fmt(o.discountAmount || 0)) +
            kv('应付金额', '<b>¥' + fmt(finalV) + '</b>') +
            kv('已收金额', '<b style="color:#059669;">¥' + fmt(paid) + '</b>' + (remain > 0 ? ' <span style="color:#b45309;">（尾款 ¥' + fmt(remain) + '）</span>' : '')) +
            kv('下单时间', fdt(o.orderDate || o.createdAt)) +
            kv('业务员', esc(o.salesmanName || '—')) +
          '</div>';
        if (o.venueFullAddress) {
          html += '<div style="margin-top:10px;font-size:0.9rem;"><strong>演出地点：</strong>' + esc(o.venueFullAddress) + '</div>';
        }
        if (o.specialRequirements) {
          html += '<div style="margin-top:6px;font-size:0.9rem;"><strong>特殊要求：</strong>' + esc(o.specialRequirements) + '</div>';
        }
        // —— 剧目明细 items ——
        var items = Array.isArray(o.items) ? o.items : [];
        html += '<div style="margin-top:18px;"><h4 style="margin:0 0 8px 0;color:var(--primary-dark);font-size:.95rem;">🎭 剧目/服务明细（' + items.length + ' 项）</h4>';
        if (!items.length) {
          html += '<div style="padding:12px;color:#94a3b8;font-size:.85rem;background:#f8fafc;border-radius:8px;">暂无明细项</div>';
        } else {
          html += '<div class="table-wrapper"><table style="width:100%;font-size:.85rem;"><thead><tr><th>项目</th><th>数量</th><th>单价</th><th>小计</th><th>演出日期</th><th>备注</th></tr></thead><tbody>' +
            items.map(function(it){
              return '<tr>' +
                '<td>' + esc(it.itemName || '—') + '</td>' +
                '<td>' + (it.quantity || 1) + '</td>' +
                '<td>¥' + fmt(it.unitPrice || 0) + '</td>' +
                '<td>¥' + fmt(it.subtotal || 0) + '</td>' +
                '<td>' + (it.performanceDate ? esc(String(it.performanceDate).slice(0,10)) : '—') + '</td>' +
                '<td>' + esc(it.remark || '—') + '</td>' +
              '</tr>';
            }).join('') + '</tbody></table></div>';
        }
        html += '</div>';
        // —— 收款流水 payments ——
        var pays = Array.isArray(o.payments) ? o.payments : [];
        html += '<div style="margin-top:18px;"><h4 style="margin:0 0 8px 0;color:var(--primary-dark);font-size:.95rem;">💰 收款流水（' + pays.length + ' 笔）</h4>';
        if (!pays.length) {
          html += '<div style="padding:12px;color:#94a3b8;font-size:.85rem;background:#f8fafc;border-radius:8px;">暂无收款记录（可在列表「💰 收款」中登记）</div>';
        } else {
          var chMap = { cash:'现金', transfer:'银行转账', wechat:'微信', alipay:'支付宝', cheque:'支票' };
          html += '<div class="table-wrapper"><table style="width:100%;font-size:.85rem;"><thead><tr><th>流水号</th><th>金额</th><th>渠道</th><th>日期</th><th>备注</th></tr></thead><tbody>' +
            pays.map(function(p){
              return '<tr>' +
                '<td>' + esc(p.payNo || p.id || '—') + '</td>' +
                '<td>¥' + fmt(p.amount || 0) + '</td>' +
                '<td>' + esc(chMap[p.payChannel] || p.payChannel || '—') + '</td>' +
                '<td>' + (p.payDate ? esc(String(p.payDate).slice(0,10)) : '—') + '</td>' +
                '<td>' + esc(p.remark || '—') + '</td>' +
              '</tr>';
            }).join('') + '</tbody></table></div>';
        }
        html += '</div>';
        // —— 演出排期 schedules ——
        var scheds = Array.isArray(o.schedules) ? o.schedules : [];
        html += '<div style="margin-top:18px;"><h4 style="margin:0 0 8px 0;color:var(--primary-dark);font-size:.95rem;">📅 演出排期（' + scheds.length + ' 场）</h4>';
        if (!scheds.length) {
          html += '<div style="padding:12px;color:#94a3b8;font-size:.85rem;background:#f8fafc;border-radius:8px;">暂无排期记录</div>';
        } else {
          var schMap = { scheduled:'已排期', confirmed:'已确认', completed:'已完成', cancelled:'已取消' };
          html += '<div class="table-wrapper"><table style="width:100%;font-size:.85rem;"><thead><tr><th>排期号</th><th>剧目</th><th>日期</th><th>时段</th><th>地点</th><th>状态</th></tr></thead><tbody>' +
            scheds.map(function(s){
              return '<tr>' +
                '<td>' + esc(s.scheduleNo || s.id || '—') + '</td>' +
                '<td>' + esc(s.playTitle || '—') + '</td>' +
                '<td>' + (s.scheduleDateStart ? esc(String(s.scheduleDateStart).slice(0,10)) : '—') + '</td>' +
                '<td>' + esc(s.performanceTime || '—') + '</td>' +
                '<td>' + esc([s.venueDistrict, s.venueAddress].filter(Boolean).join('') || s.venueCity || '—') + '</td>' +
                '<td>' + esc(schMap[s.status] || s.status || '—') + '</td>' +
              '</tr>';
            }).join('') + '</tbody></table></div>';
        }
        html += '</div>';
        // —— 附件 contractUrl（P1 修复上传链路的落点字段）——
        var urls = [];
        if (o.contractUrl) {
          String(o.contractUrl).split(',').forEach(function(u){ u = String(u||'').trim(); if (u) urls.push(u); });
        }
        html += '<div style="margin-top:18px;"><h4 style="margin:0 0 8px 0;color:var(--primary-dark);font-size:.95rem;">📎 附件 / 合同扫描件（' + urls.length + ' 个）</h4>';
        if (!urls.length) {
          html += '<div style="padding:12px;color:#94a3b8;font-size:.85rem;background:#f8fafc;border-radius:8px;">暂无附件（可在列表页附件上传面板为该订单补充合同/现场照/发票）</div>';
        } else {
          html += '<div style="display:flex;gap:10px;flex-wrap:wrap;">';
          urls.forEach(function(u, i){
            var isImg = /\.(png|jpe?g|gif|webp|bmp)(\?|$)/i.test(u);
            if (isImg) {
              html += '<a href="' + esc(u) + '" target="_blank" rel="noopener" style="display:block;border:1px solid var(--border-light);border-radius:8px;overflow:hidden;">' +
                '<img src="' + esc(u) + '" alt="附件' + (i+1) + '" style="max-width:180px;max-height:120px;display:block;">' +
                '<div style="font-size:.72rem;color:var(--text-light);padding:4px 8px;">附件' + (i+1) + '（点击放大）</div></a>';
            } else {
              html += '<a class="btn btn-sm btn-secondary" href="' + esc(u) + '" target="_blank" rel="noopener">📄 附件' + (i+1) + '（' + esc(u.split('/').pop().split('?')[0].slice(0, 24) || '文件') + '）</a>';
            }
          });
          html += '</div>';
        }
        html += '</div>';
        if (body) body.innerHTML = html;
        if (title) title.textContent = '📋 订单详情：' + (o.orderNo || o.id || id);
      } catch(e) {
        console.warn('[viewDetail] id=' + id, e);
        if (body) body.innerHTML = '<div style="text-align:center;padding:30px;color:#dc2626;">⚠️ 加载详情失败：' + esc(e && e.message ? e.message : e) + '</div>';
        this._toast('⚠️ 加载详情失败：' + (e && e.message ? e.message : e), 'error');
      }
    },

    editOrder: async function(id){
      if (!id) return;
      var modal = document.getElementById('orderEditModal');
      var overlay = document.getElementById('orderEditOverlay');
      if (!modal || !overlay) { this._toast('⚠️ 编辑弹窗未找到', 'warning'); return; }
      try {
        var o = await QAXQJT_API.get((QAXQJT_PATHS.ORDERS_BY_ID || function (i) { return '/v1/orders/' + i; })(encodeURIComponent(id)));
        if (!o) { this._toast('⚠️ 未找到订单', 'warning'); return; }
        document.getElementById('editOrderId').value = o.id || id;
        document.getElementById('editCustomerName').value = o.customerName || '';
        document.getElementById('editPhone').value = o.phone || '';
        document.getElementById('editOrganization').value = o.organization || '';
        // 20261214fix：演出类型改为枚举下拉；历史中文/未知值动态补一个选项，保证回写不丢数据
        (function(){
          var sel = document.getElementById('editOrderType');
          if (!sel) return;
          var v = String(o.orderType || 'performance').trim();
          var exists = false;
          for (var i = 0; i < sel.options.length; i++) { if (sel.options[i].value === v) { exists = true; break; } }
          if (!exists) {
            var opt = document.createElement('option');
            opt.value = v; opt.textContent = v + '（历史值）';
            sel.appendChild(opt);
          }
          sel.value = v;
        })();
        document.getElementById('editPerformanceCount').value = o.performanceCount || 1;
        document.getElementById('editTotalAmount').value = o.totalAmount || 0;
        document.getElementById('editDiscountAmount').value = o.discountAmount || 0;
        document.getElementById('editPaidAmount').value = o.paidAmount || 0;
        if (o.performanceStartDate) document.getElementById('editPerformanceStartDate').value = String(o.performanceStartDate).slice(0,10);
        if (o.performanceEndDate) document.getElementById('editPerformanceEndDate').value = String(o.performanceEndDate).slice(0,10);
        document.getElementById('editVenueFullAddress').value = o.venueFullAddress || '';
        document.getElementById('editSpecialRequirements').value = o.specialRequirements || '';
        // v20261003 P2-2：派工 JSON 与普通备注分离——已派工订单仅回填派工备注，原始 JSON 暂存 form.dataset，保存时合并回写，防止互相覆盖
        var __dispObj = null, __dispRaw = '';
        try { var __tmp = JSON.parse(o.internalRemark || ''); if (__tmp && __tmp.type === 'dispatch') { __dispObj = __tmp; __dispRaw = o.internalRemark; } } catch(_){}
        try { document.getElementById('orderEditForm').dataset.dispatchJson = __dispRaw; } catch(_){}
        document.getElementById('editInternalRemark').value = __dispObj ? (__dispObj.remark || '') : (o.internalRemark || '');
        try {
          var __hint = document.getElementById('editRemarkHint');
          if (__hint) {
            if (__dispObj) {
              __hint.style.display = '';
              __hint.textContent = '🎬 该订单已派工（' + (__dispObj.count || (__dispObj.people || []).length) + ' 人），此处编辑派工备注' + (__dispObj.prevRemark ? '；派工前备注：' + __dispObj.prevRemark : '');
            } else { __hint.style.display = 'none'; __hint.textContent = ''; }
          }
        } catch(_){}
        // 切换标题为"编辑订单"
        try {
          var titleEl = modal.querySelector('h3');
          if (titleEl) titleEl.textContent = '✏️ 编辑订单';
          var submitBtn = modal.querySelector('button[type="submit"]');
          if (submitBtn) submitBtn.innerHTML = '💾 保存修改';
        } catch(_){}
        overlay.classList.remove('csp-hide','modal-overlay-hide','s-overlay-hide'); overlay.style.display='';
        modal.classList.remove('csp-hide','modal-wrap-hide','s-modal-hide'); modal.style.display='';
        try { document.body.classList.add('body-modal-locked'); } catch(_){}
      } catch(e) {
        this._toast('⚠️ 加载订单失败：' + (e && e.message ? e.message : e), 'error');
      }
    },

    saveOrderEdit: async function(){
      var id = document.getElementById('editOrderId').value;
      var body = {
        customerName: document.getElementById('editCustomerName').value.trim(),
        phone: document.getElementById('editPhone').value.trim(),
        organization: document.getElementById('editOrganization').value.trim(),
        orderType: document.getElementById('editOrderType').value.trim(),
        performanceCount: parseInt(document.getElementById('editPerformanceCount').value) || 1,
        totalAmount: parseFloat(document.getElementById('editTotalAmount').value) || 0,
        discountAmount: parseFloat(document.getElementById('editDiscountAmount').value) || 0,
        paidAmount: parseFloat(document.getElementById('editPaidAmount').value) || 0,
        venueFullAddress: document.getElementById('editVenueFullAddress').value.trim(),
        specialRequirements: document.getElementById('editSpecialRequirements').value.trim(),
        internalRemark: document.getElementById('editInternalRemark').value.trim()
      };
      var sd = document.getElementById('editPerformanceStartDate').value;
      var ed = document.getElementById('editPerformanceEndDate').value;
      if (sd) body.performanceStartDate = sd;
      if (ed) body.performanceEndDate = ed;
      body.finalAmount = body.totalAmount - body.discountAmount;
      // 演出类型后端必填：前端先拦截并定位到字段，避免只提示「参数校验失败」
      if (!body.orderType) {
        this._toast('⚠️ 请选择「演出类型」（必填）', 'warning');
        try { document.getElementById('editOrderType').focus(); } catch(_){}
        return;
      }
      // 联系电话格式预校验（与 #editPhone 的 pattern 保持一致，确保保存链路也拦截非法手机号）
      if (!/^1[3-9]\d{9}$/.test(body.phone)) {
        this._toast('⚠️ 联系电话格式不正确（应为 11 位手机号）', 'warning');
        try { document.getElementById('editPhone').focus(); } catch (_) {}
        return;
      }
      // v20261003 P3-9：金额勾稽前端预校验，给出即时可读提示（后端仍有最终校验）
      if (!(body.totalAmount >= 0)) { this._toast('⚠️ 订单金额无效，请输入 ≥0 的数字', 'warning'); return; }
      if (body.discountAmount > body.totalAmount) { this._toast('⚠️ 折扣金额 ¥' + body.discountAmount + ' 不能大于订单总额 ¥' + body.totalAmount, 'warning'); return; }
      if (body.finalAmount < 0) { this._toast('⚠️ 应付金额不能为负数（总额-折扣）', 'warning'); return; }
      if (body.paidAmount < 0) { this._toast('⚠️ 已付金额不能为负数', 'warning'); return; }
      if (body.paidAmount - body.finalAmount > 0.001) { this._toast('⚠️ 已付金额 ¥' + body.paidAmount + ' 不能大于应付金额 ¥' + body.finalAmount, 'warning'); return; }
      // v20261003 P2-2：已派工订单——文本框内容合并回派工 JSON 的 remark 字段，不覆盖派工名单
      try {
        var __dj = (document.getElementById('orderEditForm').dataset || {}).dispatchJson || '';
        if (__dj) {
          var __dd = JSON.parse(__dj);
          if (__dd && __dd.type === 'dispatch') {
            __dd.remark = document.getElementById('editInternalRemark').value.trim();
            body.internalRemark = JSON.stringify(__dd);
          }
        }
      } catch(_){}
      try {
        if (id) {
          // 编辑模式
          await QAXQJT_API.patch((QAXQJT_PATHS.ORDERS_BY_ID || function (i) { return '/v1/orders/' + i; })(encodeURIComponent(id)), body);
          this._toast('✅ 订单已更新', 'success');
        } else {
          // 新建模式
          // v20261003 P3-10：不再传 UTC 日期串（东八区凌晨会差一天），orderDate 由后端按服务器当前时刻默认
          var resp = await QAXQJT_API.post((QAXQJT_PATHS.ORDERS || '/v1/orders'), body);
          this._toast('✅ 订单已创建' + (resp && resp.id ? '（ID: ' + resp.id + '）' : ''), 'success');
        }
        document.getElementById('orderEditOverlay').classList.add('csp-hide');
        document.getElementById('orderEditModal').classList.add('csp-hide');
        try { document.body.classList.remove('body-modal-locked'); } catch(_){}
        await this.load();
      } catch(e) {
        // 后端校验失败时把 error.detail（字段级信息）转成中文可读提示
        var __msg = (e && e.message) ? e.message : String(e);
        var __lbl = { customerName: '客户名称', phone: '联系电话', orderType: '演出类型', performanceCount: '场次', totalAmount: '订单金额', discountAmount: '折扣金额', paidAmount: '已付金额', finalAmount: '应付金额', venueFullAddress: '演出地点', organization: '甲方单位', internalRemark: '内部备注', performanceStartDate: '演出开始日期', performanceEndDate: '演出结束日期' };
        if (e && Array.isArray(e.detail) && e.detail.length) {
          __msg += '（' + e.detail.map(function(d){
            var f = d && d.field ? String(d.field).split('.').pop() : '';
            return (__lbl[f] || f || '') + (d && d.message ? '：' + d.message : '');
          }).join('；') + '）';
        }
        this._toast('⚠️ 保存失败：' + __msg, 'error');
      }
    },

    // ====== 派工：打开 dispatchModal（真实 API 加载订单详情） ======
    openDispatch: async function(id){
      if (!id) return;
      var modal = document.getElementById('dispatchModal');
      var overlay = document.getElementById('dispatchOverlay');
      if (!modal || !overlay) { this._toast('⚠️ 派工弹窗未找到', 'warning'); return; }
      // 保存订单 ID 供 saveDispatch 使用
      try { modal.dataset.orderId = id; } catch(_){}
      try {
        var o = await QAXQJT_API.get((QAXQJT_PATHS.ORDERS_BY_ID || function (i) { return '/v1/orders/' + i; })(encodeURIComponent(id)));
        if (!o) { this._toast('⚠️ 未找到订单', 'warning'); return; }
        var no = o.orderNo || o.id || id;
        var cust = (o.customerName || '—') + ' / ' + (o.venueFullAddress || '—');
        var dateStr = (o.performanceStartDate ? String(o.performanceStartDate).slice(0,10) : '—') + ' · ' + (o.performanceCount || 1) + ' 场';
        try {
          document.getElementById('dpOrderNo').textContent = no;
          document.getElementById('dpCust').textContent = cust;
          document.getElementById('dpDate').textContent = dateStr;
          document.getElementById('dispatchOrderBadge').textContent = '订单 ' + no;
          // 加载已保存的派工备注（internalRemark 中存储的 JSON）
          var rmk = document.getElementById('dpRemark');
          if (rmk) {
            rmk.value = '';
            if (o.internalRemark) {
              try {
                var parsed = JSON.parse(o.internalRemark);
                if (parsed && parsed.remark) rmk.value = parsed.remark;
              } catch(_) { rmk.value = String(o.internalRemark).slice(0, 500); }
            }
          }
          // v20261003 P2-2：暂存派工前的普通备注，saveDispatch 时收进派工 JSON，防止被覆盖丢失
          try {
            var __rawRmk = String(o.internalRemark || '').trim();
            var __prev = '';
            if (__rawRmk) {
              try {
                var __ej = JSON.parse(__rawRmk);
                __prev = (__ej && __ej.type === 'dispatch') ? (__ej.prevRemark || '') : __rawRmk;
              } catch(_) { __prev = __rawRmk; }
            }
            modal.dataset.prevRemark = __prev;
          } catch(_){}
          // 重置勾选与每人备注
          document.querySelectorAll('#dpCastBox .dp-cb').forEach(function(cb){ cb.checked = false; });
          document.querySelectorAll('#dpCastBox input[data-dp-note]').forEach(function(i){ i.value = ''; });
          var sc = document.getElementById('dpSelCount'); if (sc) sc.textContent = '已选 0 人';
          // 回显上次已保存的派工名单（internalRemark JSON；兼容旧版 localStorage 双写 qaxqjt_dispatch_data_v1）
          var savedPeople = [];
          if (o.internalRemark) {
            try {
              var parsed = JSON.parse(o.internalRemark);
              if (parsed && Array.isArray(parsed.people)) savedPeople = parsed.people;
            } catch(_) {}
          }
          if (!savedPeople.length) {
            try {
              var legacyDb = JSON.parse(localStorage.getItem('qaxqjt_dispatch_data_v1') || '{}');
              var lv = legacyDb[no] || legacyDb[String(o.id || id)];
              if (lv && Array.isArray(lv.people)) savedPeople = lv.people;
            } catch(_) {}
          }
          if (savedPeople.length) {
            // 候选名单异步加载，必要时等其渲染（最多 5 秒）
            for (var w = 0; w < 25 && !document.querySelector('#dpCastBox .dp-cb'); w++) {
              await new Promise(function(res){ setTimeout(res, 200); });
            }
            var missing = [];
            savedPeople.forEach(function(sp){
              var nm = String(sp.name || '').trim();
              if (!nm) return;
              var matched = null;
              document.querySelectorAll('#dpCastBox .dp-cb').forEach(function(cb){
                if (matched) return;
                if (String(cb.value || '').trim() !== nm) return;
                // 保存了组键时按组精确匹配，避免同名串组
                if (sp.group && cb.getAttribute('data-dp-group') !== sp.group) return;
                matched = cb;
              });
              if (!matched) { missing.push(nm); return; }
              matched.checked = true;
              var wrap = matched.closest ? matched.closest('.dispatch-item') : null;
              var noteInp = wrap ? wrap.querySelector('input[data-dp-note]') : null;
              if (noteInp && sp.note) noteInp.value = sp.note;
            });
            var pickedN = document.querySelectorAll('#dpCastBox .dp-cb:checked').length;
            if (sc) sc.textContent = '已选 ' + pickedN + ' 人';
            if (typeof window.__dpSyncCommonBtn === 'function') window.__dpSyncCommonBtn();
            if (missing.length) this._toast('⚠️ 已保存名单中 '+missing.length+' 人因停用/调离/删除未在候选：' + missing.join('、'), 'warning', 4200);
          }
        } catch(_){}
      } catch(e) {
        this._toast('⚠️ 加载订单失败：' + (e && e.message ? e.message : e), 'error');
      }
      overlay.classList.add('active'); overlay.classList.remove('csp-hide','modal-overlay-hide','s-overlay-hide'); overlay.style.display='';
      modal.classList.add('active'); modal.classList.remove('csp-hide','modal-wrap-hide','s-modal-hide'); modal.style.display='';
      try { document.body.classList.add('body-modal-locked'); } catch(_){}
    },

    // ====== 派工：保存到后端 PATCH /v1/orders/:id { internalRemark: JSON } ======
    saveDispatch: async function(){
      var modal = document.getElementById('dispatchModal');
      if (!modal) return;
      var id = modal.dataset.orderId || '';
      if (!id) { this._toast('⚠️ 未绑定订单', 'warning'); return; }
      var no = '';
      try { no = (document.getElementById('dpOrderNo') || {}).textContent || ''; } catch(_){}
      // 防抖：避免重复点击
      if (this._dpSaveLock) { this._toast('⏳ 派工保存中，请勿重复点击', 'warning'); return; }
      // 收集勾选人员
      var people = [];
      try {
        var nodes = document.querySelectorAll('#dpCastBox .dp-cb:checked');
        for (var i = 0; i < nodes.length; i++) {
          var cb = nodes[i];
          var nm = (cb.value || '').trim();
          var grp = cb.getAttribute('data-dp-group') || '';
          // 备注框与复选框同处一个 .dispatch-item，直接按行定位，避免全局选中序号与组内序号错位
          var itemWrap = cb.closest ? cb.closest('.dispatch-item') : null;
          var noteInput = itemWrap ? itemWrap.querySelector('input[data-dp-note]') : null;
          var note = noteInput ? (noteInput.value || '').trim() : '';
          var stdRoleName = cb.getAttribute('data-cast-role') || '';
          var groupName = cb.getAttribute('data-cast-group') || '';
          // v20261011 performerId 打通：携带 checkbox 上的演员档案 id，随派工 JSON 提交，后端落库 CastSheetCrew.performerId
          if (nm) people.push({ name: nm, performerId: cb.getAttribute('data-dp-pid') || '', group: grp, groupName: groupName, role: stdRoleName, note: note });
        }
      } catch(_) {}
      if (people.length < 4) {
        this._toast('⚠️ 派工人数不足：当前 '+people.length+' 人，连台戏通常需 ≥4 人（主角+龙套+乐队+舞美）', 'warning', 4200);
        return;
      }
      var rmk = '';
      try { rmk = (document.getElementById('dpRemark').value || '').trim(); } catch(_){}
      var dispatchData = {
        type: 'dispatch',
        orderNo: no,
        savedAt: Date.now(),
        count: people.length,
        remark: rmk,
        people: people,
        savedBy: 'admin'
      };
      // v20261003 P2-2：保留派工前的普通备注，避免被派工 JSON 覆盖丢失
      try { var __pr = (modal.dataset && modal.dataset.prevRemark) || ''; if (__pr) dispatchData.prevRemark = __pr; } catch(_){}
      this._dpSaveLock = true;
      try {
        await QAXQJT_API.patch((QAXQJT_PATHS.ORDERS_BY_ID || function (i) { return '/v1/orders/' + i; })(encodeURIComponent(id)), {
          internalRemark: JSON.stringify(dispatchData)
        });
        this._toast('✅ 派工单已保存（'+people.length+' 人）', 'success');
        // 关闭弹窗
        try {
          var overlay = document.getElementById('dispatchOverlay');
          overlay.classList.remove('active'); overlay.classList.add('csp-hide','modal-overlay-hide'); overlay.style.display='none';
          modal.classList.remove('active'); modal.classList.add('csp-hide','modal-wrap-hide'); modal.style.display='none';
          document.body.classList.remove('body-modal-locked');
        } catch(_){}
        await this.load();
      } catch(e) {
        this._toast('⚠️ 派工保存失败：' + (e && e.message ? e.message : e), 'error');
      } finally {
        this._dpSaveLock = false;
      }
    },

    transition: async function(id, to, reasonHint){
      if (!id || !to) return;
      var reason = '';
      if (to === 'cancelled' || to === 'refunded') {
        reason = prompt(reasonHint || '请输入取消原因：', '') || '';
      }
      try {
        await QAXQJT_API.post((QAXQJT_PATHS.ORDERS_TRANSITION || function (i) { return '/v1/orders/' + i + '/transition'; })(encodeURIComponent(id)), { to: to, reason: reason });
        this._toast('✅ 订单状态已更新为：' + to, 'success');
        await this.load();
      } catch(e) {
        console.warn('[transition] id=' + id + ' to=' + to, e);
        this._toast('⚠️ 状态更新失败：' + (e && e.message ? e.message : e), 'error');
      }
    },

    deleteOrder: async function(id){
      if (!id) return;
      var no = id;
      try {
        var rows = (this.state && this.state.list) || [];
        for (var i = 0; i < rows.length; i++) {
          if (String((rows[i] || {}).id || '') === String(id)) { no = rows[i].orderNo || id; break; }
        }
      } catch(_) {}
      if (!confirm('确认删除订单 ' + no + '？\n此操作不可撤销（仅删除订单，不删除支付流水）。')) return;
      try {
        await QAXQJT_API.del((QAXQJT_PATHS.ORDERS_BY_ID || function (i) { return '/v1/orders/' + i; })(encodeURIComponent(id)));
        this._toast('✅ 订单已删除', 'success');
        await this.load();
      } catch(e) {
        console.warn('[deleteOrder] id=' + id, e);
        this._toast('⚠️ 删除失败：' + (e && e.message ? e.message : e), 'error');
      }
    },

    // ====== v20261003 P3-8：收款登记弹窗（替代只能改 paidAmount 的粗糙方式） ======
    openPayment: async function(id){
      if (!id) return;
      var modal = document.getElementById('paymentModal');
      var overlay = document.getElementById('paymentOverlay');
      if (!modal || !overlay) { this._toast('⚠️ 收款弹窗未找到', 'warning'); return; }
      try {
        var o = await QAXQJT_API.get((QAXQJT_PATHS.ORDERS_BY_ID || function (i) { return '/v1/orders/' + i; })(encodeURIComponent(id)));
        if (!o) { this._toast('⚠️ 未找到订单', 'warning'); return; }
        modal.dataset.orderId = o.id || id;
        var paid = Number(o.paidAmount || 0), finalV = Number(o.finalAmount || 0);
        var remain = Math.round((finalV - paid) * 100) / 100;
        document.getElementById('payInfo').innerHTML =
          '订单 <b>' + this._escape(o.orderNo || id) + '</b>｜客户：' + this._escape(o.customerName || '')
          + '<br>应付 <b>¥' + finalV.toFixed(2) + '</b> 已收 ¥' + paid.toFixed(2) + ' 尾款 <b style="color:#b45309;">¥' + remain.toFixed(2) + '</b>';
        var amt = document.getElementById('payAmount');
        amt.value = remain > 0 ? remain : '';
        document.getElementById('payChannel').value = 'transfer';
        document.getElementById('payDate').value = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
        document.getElementById('payRemark').value = '';
        overlay.classList.remove('csp-hide', 'modal-overlay-hide', 's-overlay-hide'); overlay.style.display = '';
        modal.classList.remove('csp-hide', 'modal-wrap-hide', 's-modal-hide'); modal.style.display = '';
        document.body.classList.add('body-modal-locked');
        setTimeout(function(){ try { amt.focus(); } catch(_){} }, 200);
      } catch(e) {
        this._toast('⚠️ 加载订单失败：' + (e && e.message ? e.message : e), 'error');
      }
    },

    closePayment: function(){
      try {
        document.getElementById('paymentOverlay').classList.add('csp-hide');
        document.getElementById('paymentModal').classList.add('csp-hide');
        document.body.classList.remove('body-modal-locked');
      } catch(_){}
    },

    savePayment: async function(){
      var modal = document.getElementById('paymentModal');
      var id = modal.dataset.orderId || '';
      if (!id) { this._toast('⚠️ 未绑定订单', 'warning'); return; }
      var amount = parseFloat(document.getElementById('payAmount').value);
      if (!(amount > 0)) { this._toast('⚠️ 请输入大于 0 的收款金额', 'warning'); return; }
      if (this._payLock) { this._toast('⏳ 收款提交中，请勿重复点击', 'warning'); return; }
      var body = {
        amount: Math.round(amount * 100) / 100,
        payChannel: document.getElementById('payChannel').value,
        payDate: document.getElementById('payDate').value,
        remark: document.getElementById('payRemark').value.trim()
      };
      if (!body.payDate) delete body.payDate;
      this._payLock = true;
      try {
        await QAXQJT_API.post((QAXQJT_PATHS.ORDERS_PAYMENTS || function (i) { return '/v1/orders/' + i + '/payments'; })(encodeURIComponent(id)), body);
        this._toast('✅ 收款 ¥' + amount.toFixed(2) + ' 已登记（流水+台账凭证已生成）', 'success');
        this.closePayment();
        await this.load();
      } catch(e) {
        this._toast('⚠️ 收款失败：' + (e && e.message ? e.message : e), 'error');
      } finally { this._payLock = false; }
    },

    // ====== v20261004 P2-1：预约管理（tab-appointments）======
    // 列表：GET /v1/appointments（page/pageSize/keyword/status/packageType，meta 分页）
    // 流转：POST /v1/appointments/:id/transition { to, reason }（后端 STATUS_FLOW：pending→confirmed/rejected/cancelled/converted；confirmed→converted/cancelled/pending；rejected/cancelled→pending）
    _apptStatusText: function(s){
      var m = { pending:'待确认', confirmed:'已确认', rejected:'已驳回', cancelled:'已取消', converted:'已转订单' };
      return m[s] || (s || '—');
    },
    _apptStatusBadge: function(s){
      var m = { pending:'badge badge-warning', confirmed:'badge badge-info', rejected:'badge badge-danger', cancelled:'badge badge-secondary', converted:'badge badge-success' };
      return m[s] || 'badge badge-secondary';
    },
    _apptTypeText: function(t){
      var m = { temple_fair:'庙会包场', cultural_tourism:'文旅演出', campus_tour:'校园巡演', custom:'定制场次' };
      return m[t] || (t || '—');
    },
    _apptCanTransition: function(){ return ['super_admin','ops','director'].indexOf(this._role()) >= 0; },
    _apptCallbackText: function(s){ return ({ pending:'待回访', overdue:'已超时', done:'已回访' })[s] || ''; },
    _apptCallbackBadge: function(a){
      var s = a && a.callbackStatus;
      if (!s || !a.callbackDueAt) return '';
      var cls = s === 'done' ? 'badge-success' : (s === 'overdue' ? 'badge-danger' : 'badge-warning');
      return '<span class="badge ' + cls + '" style="font-size:.7rem;">回访·' + this._apptCallbackText(s) + '</span>';
    },
    _apptActionBtns: function(a){
      var id = String(a.id || '');
      var st = a.status;
      var btns = '';
      if (!this._apptCanTransition()) return '<span style="color:#94a3b8;font-size:.8rem;">—</span>';
      // 回访登记：待回访/超时高亮，已回访可查看补录
      if (['pending', 'confirmed'].indexOf(st) >= 0 && a.callbackStatus && a.callbackDueAt) {
        var cbLabel = a.callbackStatus === 'done' ? '📋 回访记录' : '📞 回访';
        btns += '<button class="btn btn-info btn-sm" data-appt-callback="1" data-appt-id="' + id + '" title="登记/查看回访">' + cbLabel + '</button>';
      }
      function add(to, label, style, hint){ btns += '<button class="' + style + '" data-appt-act="tr" data-appt-to="' + to + '" data-appt-id="' + id + '" title="' + (hint||label) + '">' + label + '</button>'; }
      if (st === 'pending') {
        add('confirmed', '✅ 确认', 'btn btn-success btn-sm');
        add('rejected', '🚫 驳回', 'btn btn-sm', '驳回预约');
        add('cancelled', '❌ 取消', 'btn btn-danger btn-sm');
      } else if (st === 'confirmed') {
        add('converted', '📄 转订单', 'btn btn-gold btn-sm', '标记已转订单');
        add('cancelled', '❌ 取消', 'btn btn-danger btn-sm');
      } else if (st === 'rejected' || st === 'cancelled') {
        add('pending', '↺ 重新待审', 'btn btn-info btn-sm');
      }
      return btns;
    },
    loadAppointments: async function(){
      var tbody = document.getElementById('apptsMainTbody');
      if (!tbody) return;
      var st = this.state;
      // 序号守卫：深链与快速切换筛选会并发多次请求，只渲染最后一次，避免旧响应覆盖新结果
      var seq = (st.apptSeq || 0) + 1;
      st.apptSeq = seq;
      try {
        var q = { page: st.apptPage || 1, pageSize: st.apptPageSize || 10 };
        if (st.apptFilter) {
          if (st.apptFilter.keyword) q.keyword = st.apptFilter.keyword;
          if (st.apptFilter.status) q.status = st.apptFilter.status;
          if (st.apptFilter.packageType) q.packageType = st.apptFilter.packageType;
          if (st.apptFilter.callbackStatus) q.callbackStatus = st.apptFilter.callbackStatus;
          if (st.apptFilter.includeArchived) q.includeArchived = 1;
        }
        var self = this;
        var env = await this._envFetch((QAXQJT_PATHS.APPOINTMENTS || '/v1/appointments') + this._qs(q));
        if (seq !== st.apptSeq) return;
        var rows = Array.isArray(env.data) ? env.data : [];
        var meta = env.meta || {};
        st.apptPage = meta.page || q.page;
        st.apptPageSize = meta.pageSize || q.pageSize;
        st.apptTotal = meta.total != null ? meta.total : rows.length;
        st.apptList = rows;
        this._renderApptsTbody(rows, tbody);
        this._renderPager('apptsPager', st.apptPage, st.apptPageSize, st.apptTotal, {
          onPage: function(p){ st.apptPage = p; self.loadAppointments(); },
          onSize: function(n){ st.apptPageSize = n; st.apptPage = 1; self.loadAppointments(); }
        });
      } catch(e) {
        if (seq !== st.apptSeq) return;
        console.warn('[__ordersApi.loadAppointments] 失败', e);
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:30px;color:#dc2626;">⚠️ 加载预约失败：' + this._escape(e && e.message ? e.message : e) + '</td></tr>';
      }
    },
    // 消息直达：按预约 id / 预约号定位行并高亮（配合 orders.html?tab=appointments&id=..&keyword=..）
    _focusAppointment: function(id, keyword){
      if (!document.getElementById('apptFocusStyle')) {
        var st = document.createElement('style');
        st.id = 'apptFocusStyle';
        st.textContent = '.appt-row-focus{outline:2px solid #d4af37;outline-offset:2px;background:#fff8e1 !important;transition:background .2s;}';
        document.head.appendChild(st);
      }
      var tries = 0;
      function scan(){
        tries += 1;
        var tbody = document.getElementById('apptsMainTbody');
        var row = null;
        if (tbody && id) {
          row = tbody.querySelector('tr[data-appt-row="' + String(id).replace(/"/g, '') + '"]');
        }
        if (!row && tbody && keyword) {
          var trs = tbody.querySelectorAll('tr[data-appt-row]');
          for (var i = 0; i < trs.length; i += 1) {
            if ((trs[i].textContent || '').indexOf(keyword) >= 0) { row = trs[i]; break; }
          }
        }
        if (row) {
          row.classList.add('appt-row-focus');
          try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) { try { row.scrollIntoView(); } catch (__) {} }
          setTimeout(function(){ row.classList.remove('appt-row-focus'); }, 6000);
          return;
        }
        if (tries < 20) setTimeout(scan, 400);
      }
      scan();
    },
    _renderApptsTbody: function(rows, tbody){
      tbody.innerHTML = '';
      var self = this;
      var esc = function(s){ return self._escape(s); };
      rows.forEach(function(a){
        var budget = a.totalPerformanceFee != null ? Number(a.totalPerformanceFee) : (a.estimatedBudget != null ? Number(a.estimatedBudget) : null);
        var tr = document.createElement('tr');
        tr.setAttribute('data-appt-row', String(a.id || ''));
        tr.innerHTML =
          '<td><strong style="color:var(--primary);">' + esc(a.appointmentNo || a.id || '—') + '</strong></td>' +
          '<td>' + esc(a.customerName || '—') + '</td>' +
          '<td>' + esc(a.phone || '—') + '</td>' +
          '<td>' + esc(self._apptTypeText(a.packageType)) + '</td>' +
          '<td>' + (a.preferredStartDate ? esc(String(a.preferredStartDate).slice(0,10)) : '—') + '</td>' +
          '<td>' + (a.performanceCount || 1) + ' 场</td>' +
          '<td>' + (budget != null ? '¥' + self._fmtMoney(budget) : '—') + '</td>' +
          '<td><span class="badge ' + self._apptStatusBadge(a.status) + '">' + esc(self._apptStatusText(a.status)) + '</span>' + (a.status === 'pending' ? '<span class="badge badge-success" style="font-size:.7rem;margin-left:4px;" title="提交即受理，等待人工确认">已受理</span>' : '') + (self._apptCallbackBadge(a) ? '<br>' + self._apptCallbackBadge(a) : '') + (a.rejectReason ? '<br><span style="color:#dc2626;font-size:.75rem;">' + esc(a.rejectReason) + '</span>' : '') + '</td>' +
          '<td>' + self._fmtDateTime(a.createdAt) + '</td>' +
          '<td><div class="admin-table-actions" style="display:flex;gap:6px;flex-wrap:wrap;">' + self._apptActionBtns(a) + '</div></td>';
        tbody.appendChild(tr);
      });
      try {
        var abtns = tbody.querySelectorAll('button[data-appt-act]');
        for (var i=0; i<abtns.length; i++) { abtns[i].__superPatchBound = 1; abtns[i].__ts3Done = 1; abtns[i].__bindDone = 1; abtns[i].__ctE2Done = 1; abtns[i].__deadBtnChecked = 1; }
      } catch(_){}
      if (window.__guardRealActions) { try { window.__guardRealActions(tbody); } catch(_){} }
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:30px;color:#999;">📭 暂无预约数据（客户从公开预约页提交后将显示在这里）</td></tr>';
      }
    },
    // 驳回弹窗：类别下拉 + 补充说明，保证驳回原因可归类（用于影子对比原因分布）
    _rejectModal: function(){
      return new Promise(function(resolve){
        var old = document.getElementById('apptRejectModal');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        var mask = document.createElement('div');
        mask.id = 'apptRejectModal';
        mask.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(0,0,0,.45);z-index:4000;display:flex;align-items:center;justify-content:center;padding:16px;';
        mask.innerHTML =
          '<div style="background:#fff;border-radius:12px;width:440px;max-width:100%;padding:20px 22px;box-shadow:0 18px 50px rgba(0,0,0,.25);">' +
            '<div style="font-size:1rem;font-weight:700;color:#0f4c81;margin-bottom:14px;">驳回预约</div>' +
            '<label style="display:block;font-size:.8rem;color:#666;margin-bottom:6px;">驳回类别</label>' +
            '<select id="apptRejectCat" style="width:100%;padding:9px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:.88rem;margin-bottom:12px;background:#fff;">' +
              '<option value="档期冲突">档期冲突</option>' +
              '<option value="人数超限">人数超限</option>' +
              '<option value="预算不符">预算不符</option>' +
              '<option value="资质缺失">资质缺失</option>' +
              '<option value="重复提交">重复提交</option>' +
              '<option value="支付异常">支付异常</option>' +
              '<option value="其他">其他</option>' +
            '</select>' +
            '<label style="display:block;font-size:.8rem;color:#666;margin-bottom:6px;">补充说明（选填）</label>' +
            '<textarea id="apptRejectNote" rows="3" placeholder="可补充具体情况，便于后续统计" style="width:100%;padding:9px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:.88rem;resize:vertical;box-sizing:border-box;"></textarea>' +
            '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">' +
              '<button type="button" id="apptRejectCancel" style="padding:8px 16px;border:1px solid #e2e8f0;background:#fff;border-radius:8px;cursor:pointer;font-size:.86rem;">取消</button>' +
              '<button type="button" id="apptRejectOk" style="padding:8px 16px;border:none;background:#b33a3a;color:#fff;border-radius:8px;cursor:pointer;font-size:.86rem;">确认驳回</button>' +
            '</div>' +
          '</div>';
        document.body.appendChild(mask);
        var done = function(v){ if (mask.parentNode) mask.parentNode.removeChild(mask); resolve(v); };
        mask.querySelector('#apptRejectCancel').onclick = function(){ done(null); };
        mask.querySelector('#apptRejectOk').onclick = function(){
          var cat = mask.querySelector('#apptRejectCat').value || '其他';
          var note = (mask.querySelector('#apptRejectNote').value || '').trim();
          done({ category: cat, note: note });
        };
        mask.addEventListener('click', function(e){ if (e.target === mask) done(null); });
        try { mask.querySelector('#apptRejectCat').focus(); } catch(_){}
      });
    },
    apptTransition: async function(id, to){
      if (!id || !to) return;
      var reason = '';
      var category = '';
      if (to === 'rejected') {
        var picked = await this._rejectModal();
        if (!picked) return;
        category = picked.category;
        reason = picked.note;
      } else if (to === 'cancelled') {
        reason = prompt('请输入取消原因：', '') || '';
      }
      try {
        await QAXQJT_API.post((QAXQJT_PATHS.APPOINTMENTS_TRANSITION || function (i) { return '/v1/appointments/' + i + '/transition'; })(encodeURIComponent(id)), { to: to, reason: reason, rejectCategory: category });
        this._toast('✅ 预约状态已更新为：' + this._apptStatusText(to), 'success');
        await this.loadAppointments();
      } catch(e) {
        console.warn('[apptTransition] id=' + id + ' to=' + to, e);
        this._toast('⚠️ 状态更新失败：' + (e && e.message ? e.message : e), 'error');
      }
    },
    // P0-2：回访登记弹窗（30 分钟时限 / 四项细节确认 / 回访记录）
    openCallbackModal: async function(id){
      var self = this;
      var detail = null;
      try {
        detail = await QAXQJT_API.get((QAXQJT_PATHS.APPOINTMENTS_BY_ID || function (i) { return '/v1/appointments/' + i; })(encodeURIComponent(id)));
      } catch (e) {
        this._toast('⚠️ 加载预约详情失败：' + (e && e.message ? e.message : e), 'error');
        return;
      }
      if (!detail) return;
      var esc = function(s){ return self._escape(s); };
      var due = detail.callbackDueAt ? new Date(detail.callbackDueAt) : null;
      var delta = due ? (due.getTime() - Date.now()) : null;
      var cdText = '—';
      if (detail.callbackStatus === 'done') cdText = '已回访（' + (detail.callbackResult || '') + '）';
      else if (delta != null) cdText = delta > 0 ? ('剩余 ' + Math.ceil(delta / 60000) + ' 分钟') : ('已超时 ' + Math.ceil(-delta / 60000) + ' 分钟');
      var cdColor = detail.callbackStatus === 'overdue' || (delta != null && delta <= 0) ? '#dc2626' : (detail.callbackStatus === 'done' ? '#059669' : '#b45309');
      var venue = [detail.venueProvince, detail.venueCity, detail.venueDistrict, detail.venueAddress].filter(Boolean).join('');
      var dateVal = detail.preferredStartDate ? String(detail.preferredStartDate).slice(0, 10) : '';
      var history = Array.isArray(detail.callbacks) ? detail.callbacks : [];
      var historyHtml = history.length
        ? '<div style="margin-top:12px;border-top:1px dashed #e2e8f0;padding-top:10px;"><div style="font-size:.8rem;color:#666;margin-bottom:6px;">历史回访记录</div>' +
          history.map(function(c){
            return '<div style="font-size:.8rem;color:#475569;line-height:1.7;">· ' + esc(self._fmtDateTime(c.calledAt)) + '　' + esc(c.result || '') + '　' + esc(c.operatorName || '') +
              (c.confirmedPlay ? '　剧目：' + esc(c.confirmedPlay) : '') + (c.confirmedSession ? '　场次：' + esc(c.confirmedSession) : '') + '</div>';
          }).join('') + '</div>'
        : '';

      var old = document.getElementById('apptCallbackModal');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var mask = document.createElement('div');
      mask.id = 'apptCallbackModal';
      mask.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(0,0,0,.45);z-index:4000;display:flex;align-items:center;justify-content:center;padding:16px;';
      mask.innerHTML =
        '<div style="background:#fff;border-radius:12px;width:520px;max-width:100%;max-height:88vh;overflow:auto;padding:20px 22px;box-shadow:0 18px 50px rgba(0,0,0,.25);">' +
          '<div style="font-size:1rem;font-weight:700;color:#0f4c81;margin-bottom:4px;">预约回访 · ' + esc(detail.appointmentNo || detail.id) + '</div>' +
          '<div style="font-size:.82rem;color:#475569;margin-bottom:10px;">' + esc(detail.customerName || '') + '　' + esc(detail.phone || '') + '　期望 ' + esc(dateVal || '—') + ' · ' + (detail.performanceCount || 1) + ' 场</div>' +
          '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 12px;font-size:.84rem;margin-bottom:12px;">回访时限：<strong style="color:' + cdColor + ';">' + esc(cdText) + '</strong>　' +
            (due ? '<span style="color:#94a3b8;">截止 ' + esc(self._fmtDateTime(due)) + '</span>' : '') + '</div>' +
          (detail.callbackStatus === 'done' ? '' :
            '<label style="display:block;font-size:.8rem;color:#666;margin-bottom:4px;">回访结果 *</label>' +
            '<select id="apptCbResult" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:.88rem;margin-bottom:10px;background:#fff;">' +
              '<option value="已确认">已确认</option><option value="改期">改期</option><option value="取消">取消</option><option value="无法联系">无法联系</option>' +
            '</select>' +
            '<div style="display:flex;gap:10px;">' +
              '<div style="flex:1;"><label style="display:block;font-size:.8rem;color:#666;margin-bottom:4px;">确认剧目</label><input id="apptCbPlay" placeholder="如：铡美案" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:.88rem;box-sizing:border-box;"></div>' +
              '<div style="flex:1;"><label style="display:block;font-size:.8rem;color:#666;margin-bottom:4px;">确认日期</label><input id="apptCbDate" type="date" value="' + esc(dateVal) + '" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:.88rem;box-sizing:border-box;"></div>' +
            '</div>' +
            '<div style="display:flex;gap:10px;margin-top:10px;">' +
              '<div style="flex:1;"><label style="display:block;font-size:.8rem;color:#666;margin-bottom:4px;">确认场次</label><input id="apptCbSession" placeholder="如：下午场 2 场" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:.88rem;box-sizing:border-box;"></div>' +
              '<div style="flex:1;"><label style="display:block;font-size:.8rem;color:#666;margin-bottom:4px;">确认地点</label><input id="apptCbVenue" value="' + esc(venue) + '" placeholder="演出地点" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:.88rem;box-sizing:border-box;"></div>' +
            '</div>' +
            '<label style="display:block;font-size:.8rem;color:#666;margin:10px 0 4px;">回访备注</label>' +
            '<textarea id="apptCbRemark" rows="2" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:.88rem;resize:vertical;box-sizing:border-box;"></textarea>') +
          historyHtml +
          '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">' +
            '<button type="button" id="apptCbRemind" style="padding:8px 14px;border:1px solid #e2e8f0;background:#fff;border-radius:8px;cursor:pointer;font-size:.86rem;color:#b45309;">🔔 催办</button>' +
            '<button type="button" id="apptCbCancel" style="padding:8px 16px;border:1px solid #e2e8f0;background:#fff;border-radius:8px;cursor:pointer;font-size:.86rem;">关闭</button>' +
            (detail.callbackStatus === 'done' ? '' : '<button type="button" id="apptCbOk" style="padding:8px 16px;border:none;background:#0f4c81;color:#fff;border-radius:8px;cursor:pointer;font-size:.86rem;">提交回访</button>') +
          '</div>' +
        '</div>';
      document.body.appendChild(mask);
      var close = function(){ if (mask.parentNode) mask.parentNode.removeChild(mask); };
      mask.querySelector('#apptCbCancel').onclick = close;
      mask.addEventListener('click', function(e){ if (e.target === mask) close(); });
      mask.querySelector('#apptCbRemind').onclick = async function(){
        try {
          await QAXQJT_API.post((QAXQJT_PATHS.APPOINTMENT_CALLBACK_REMIND || function (i) { return '/v1/appointments/' + i + '/callback/remind'; })(encodeURIComponent(id)), {});
          self._toast('✅ 已发送催办提醒', 'success');
        } catch (e) { self._toast('⚠️ 催办失败：' + (e && e.message ? e.message : e), 'error'); }
      };
      var okBtn = mask.querySelector('#apptCbOk');
      if (okBtn) okBtn.onclick = async function(){
        var body = {
          result: mask.querySelector('#apptCbResult').value,
          confirmedPlay: (mask.querySelector('#apptCbPlay').value || '').trim(),
          confirmedDate: mask.querySelector('#apptCbDate').value || '',
          confirmedSession: (mask.querySelector('#apptCbSession').value || '').trim(),
          confirmedVenue: (mask.querySelector('#apptCbVenue').value || '').trim(),
          remark: (mask.querySelector('#apptCbRemark').value || '').trim()
        };
        okBtn.disabled = true;
        try {
          await QAXQJT_API.post((QAXQJT_PATHS.APPOINTMENT_CALLBACK || function (i) { return '/v1/appointments/' + i + '/callback'; })(encodeURIComponent(id)), body);
          self._toast('✅ 回访记录已保存（' + body.result + '）', 'success');
          close();
          await self.loadAppointments();
        } catch (e) {
          okBtn.disabled = false;
          self._toast('⚠️ 回访保存失败：' + (e && e.message ? e.message : e), 'error');
        }
      };
    },
    _bindApptDelegation: function(){
      var self = this;
      if (this._apptDelegBound) return;
      this._apptDelegBound = true;
      var tbody = document.getElementById('apptsMainTbody');
      if (!tbody) return;
      tbody.addEventListener('click', function(e){
        var cbBtn = e.target.closest ? e.target.closest('button[data-appt-callback]') : null;
        if (cbBtn) {
          var cbId = cbBtn.getAttribute('data-appt-id') || '';
          try { e.stopImmediatePropagation(); e.stopPropagation(); } catch(_){}
          if (cbId) self.openCallbackModal(cbId);
          return;
        }
        var btn = e.target.closest ? e.target.closest('button[data-appt-act]') : null;
        if (!btn) return;
        var id = btn.getAttribute('data-appt-id') || '';
        var to = btn.getAttribute('data-appt-to') || '';
        try { e.stopImmediatePropagation(); e.stopPropagation(); } catch(_){}
        if (id && to) self.apptTransition(id, to);
      }, true);
    },
    _bindApptFilterBar: function(){
      var self = this;
      var el = function(id){ return document.getElementById(id); };
      var apply = function(){
        self.state.apptFilter = {
          keyword: (el('apptFilterKeyword') ? el('apptFilterKeyword').value : '').trim(),
          status: el('apptFilterStatus') ? el('apptFilterStatus').value : '',
          packageType: el('apptFilterType') ? el('apptFilterType').value : '',
          callbackStatus: el('apptFilterCallback') ? el('apptFilterCallback').value : '',
          includeArchived: !!(el('apptFilterIncludeArchived') && el('apptFilterIncludeArchived').checked)
        };
        self.state.apptPage = 1;
        self.loadAppointments();
      };
      var b = el('apptFilterApplyBtn');
      if (b) { b.setAttribute('data-real-bound','1'); b.__superPatchBound = 1; b.__ts3Done = 1; b.addEventListener('click', apply); }
      var r = el('apptFilterResetBtn');
      if (r) {
        r.setAttribute('data-real-bound','1'); r.__superPatchBound = 1; r.__ts3Done = 1;
        r.addEventListener('click', function(){
          if (el('apptFilterKeyword')) el('apptFilterKeyword').value = '';
          if (el('apptFilterStatus')) el('apptFilterStatus').value = 'pending';
          if (el('apptFilterType')) el('apptFilterType').value = '';
          if (el('apptFilterCallback')) el('apptFilterCallback').value = '';
          if (el('apptFilterIncludeArchived')) el('apptFilterIncludeArchived').checked = false;
          self.state.apptFilter = { keyword: '', status: 'pending', packageType: '', callbackStatus: '', includeArchived: false };
          self.state.apptPage = 1;
          self.loadAppointments();
        });
      }
      var k = el('apptFilterKeyword');
      if (k) k.addEventListener('keydown', function(e){ if (e.key === 'Enter') apply(); });
      var arch = el('apptFilterIncludeArchived');
      if (arch) arch.addEventListener('change', function(){
        self.state.apptFilter.includeArchived = !!arch.checked;
        self.state.apptPage = 1;
        self.loadAppointments();
      });
    },
    // v20261004 P2-3：客户行操作委托（查看/编辑/删除，卡片视图与表格视图共用）
    _bindCustomerDeleg: function(){
      var self = this;
      if (this._custDelegBound) return;
      this._custDelegBound = true;
      var handler = function(e){
        var btn = e.target.closest ? e.target.closest('button[data-cust-act]') : null;
        if (!btn) return;
        var id = btn.getAttribute('data-cust-id') || '';
        var act = btn.getAttribute('data-cust-act') || '';
        try { e.stopImmediatePropagation(); e.stopPropagation(); } catch(_){}
        if (!id) return;
        if (act === 'view') self.viewCustomer(id);
        else if (act === 'edit') self.openCustomerModal(id);
        else if (act === 'del') self.deleteCustomer(id);
      };
      var tbody = document.getElementById('customersMainTbody');
      if (tbody) tbody.addEventListener('click', handler, true);
      var cards = document.getElementById('customersCardsTbody');
      if (cards) cards.addEventListener('click', handler, true);
    },

    _bindRowDelegation: function(){
      var self = this;
      if (this._rowDelegBound) return;
      this._rowDelegBound = true;
      var tbody = this._findTbody();
      if (tbody) {
        tbody.addEventListener('click', function(e){
          var btn = e.target.closest('button[data-act], a[data-act]');
          if (!btn) return;
          var tr = btn.closest('tr');
          var id = tr ? tr.getAttribute('data-order-id') : '';
          if (!id) return;
          var act = btn.getAttribute('data-act');
          try { e.stopImmediatePropagation(); e.stopPropagation(); } catch(_){}
          if (act === 'view') { self.viewDetail(id); }
          else if (act === 'edit') { self.editOrder(id); }
          else if (act === 'pay') { self.openPayment(id); }
          else if (act === 'dispatch') { self.openDispatch(id); }
          else if (act === 'confirm') { self.transition(id, 'confirmed', ''); }
          else if (act === 'to-show') { self.transition(id, 'performance', ''); }
          else if (act === 'cancel') { self.transition(id, 'cancelled', '请输入取消原因：'); }
          else if (act === 'del') { self.deleteOrder(id); }
        }, true);
      }
    }
  };

  function _bootStrap(){
    var api = window.__ordersApi;
    if (!api) return;
    api._bindRowDelegation();
    api._bindFilterBar();
    api._bindCustomerFilterBar();
    // v20261004 P2-1/P2-3：预约模块 + 客户行操作接线
    api._bindApptDelegation();
    api._bindApptFilterBar();
    api._bindCustomerDeleg();
    // 消息直达：orders.html?tab=appointments&id=<预约ID>&keyword=<预约号>&highlight=1
    // 先落过滤条件再统一首次加载，避免「默认条件请求」与「关键字请求」并发乱序覆盖
    var _kw = '', _focusId = '';
    try {
      var _qs = new URLSearchParams(window.location.search || '');
      if (_qs.get('tab') === 'appointments') {
        var _apptBtn = document.querySelector('.tab-item[data-tab="appointments"]');
        if (_apptBtn) _apptBtn.click();
        _kw = _qs.get('keyword') || '';
        _focusId = _qs.get('id') || '';
        if (_kw) {
          var _input = document.getElementById('apptFilterKeyword');
          if (_input) _input.value = _kw;
        }
        if (_kw || _focusId) {
          api.state.apptFilter = api.state.apptFilter || {};
          api.state.apptFilter.keyword = _kw;
          // 深链定位按「全部状态」查：目标记录不因默认 pending 过滤而查不到
          api.state.apptFilter.status = '';
          var _statusSel = document.getElementById('apptFilterStatus');
          if (_statusSel) _statusSel.value = '';
          api.state.apptPage = 1;
        }
      }
    } catch (_) {}
    api.load();
    api.loadCustomers();
    api.loadAppointments().then(function () {
      if (_kw || _focusId) api._focusAppointment(_focusId, _kw);
    }).catch(function () {});
    // 三端同步保障：切回「预约管理」tab 立即刷新；停留期间每 30s 定时校验一次，
    // 与小程序 booking 实时推送、前台网页提交形成「推送 + 定时校验」双保险。
    try {
      var apptTabBtn = document.querySelector('.tab-item[data-tab="appointments"]');
      if (apptTabBtn && !apptTabBtn.__apptRefreshBound) {
        apptTabBtn.__apptRefreshBound = 1;
        apptTabBtn.addEventListener('click', function(){ setTimeout(function(){ api.loadAppointments(); }, 0); });
      }
      if (!window.__apptsPollTimer) {
        window.__apptsPollTimer = setInterval(function(){
          try {
            if (document.hidden) return;
            var pane = document.getElementById('tab-appointments');
            if (!pane || !pane.classList.contains('active')) return;
            api.loadAppointments();
          } catch (_) {}
        }, 30000);
      }
    } catch (_) {}
    // v20261004 P2-3：客户新增/编辑弹窗按钮
    try {
      var custAdd = document.getElementById('custAddBtn');
      if (custAdd && !custAdd.__custBound) {
        custAdd.__custBound = 1;
        custAdd.setAttribute('data-real-bound','1'); custAdd.__superPatchBound = 1; custAdd.__ts3Done = 1;
        custAdd.addEventListener('click', function(e){ e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); api.openCustomerModal(''); }, true);
      }
      var custForm = document.getElementById('custEditForm');
      if (custForm && !custForm.__custBound) {
        custForm.__custBound = 1; custForm.__superPatchBound = 1; custForm.__ts3Done = 1;
        custForm.addEventListener('submit', function(e){ e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); api.saveCustomer(); }, true);
        var cSaveBtn = custForm.querySelector('button[type="submit"]') || custForm.querySelector('button.btn-primary');
        if (cSaveBtn && !cSaveBtn.__custBound) {
          cSaveBtn.__custBound = 1; cSaveBtn.__superPatchBound = 1; cSaveBtn.__ts3Done = 1;
          cSaveBtn.addEventListener('click', function(ev){ ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation(); api.saveCustomer(); }, true);
        }
      }
      ['custEditClose','custEditCancel'].forEach(function(bid){
        var b = document.getElementById(bid);
        if (b && !b.__custBound) {
          b.__custBound = 1; b.__superPatchBound = 1; b.__ts3Done = 1;
          b.addEventListener('click', function(e){ e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); api._hideModal('custEditModal','custEditOverlay'); }, true);
        }
      });
      var custOv = document.getElementById('custEditOverlay');
      if (custOv && !custOv.__custBound) {
        custOv.__custBound = 1;
        custOv.addEventListener('click', function(e){ if (e.target === custOv) api._hideModal('custEditModal','custEditOverlay'); });
      }
      ['custDetailClose','custDetailCancel'].forEach(function(bid){
        var b = document.getElementById(bid);
        if (b && !b.__custBound) {
          b.__custBound = 1; b.__superPatchBound = 1; b.__ts3Done = 1;
          b.addEventListener('click', function(e){ e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); api._hideModal('custDetailModal','custDetailOverlay'); }, true);
        }
      });
      var cdOv = document.getElementById('custDetailOverlay');
      if (cdOv && !cdOv.__custBound) {
        cdOv.__custBound = 1;
        cdOv.addEventListener('click', function(e){ if (e.target === cdOv) api._hideModal('custDetailModal','custDetailOverlay'); });
      }
    } catch(_){}
    // 派工弹窗保存按钮：用 capture 阶段拦截，改走真实 API（覆盖原 demo Storage 逻辑）
    try {
      var dpSave = document.getElementById('dispatchSave');
      if (dpSave && !dpSave.__ordersApiBound) {
        dpSave.__ordersApiBound = 1;
        dpSave.setAttribute('data-real-bound','1'); dpSave.__superPatchBound = 1; dpSave.__ts3Done = 1;
        dpSave.addEventListener('click', function(e){
          e.preventDefault();
          e.stopImmediatePropagation();
          e.stopPropagation();
          api.saveDispatch();
        }, true);
      }
    } catch(_){}
    // v20261003 P3-8：收款弹窗按钮绑定（保存走真实接口；关闭/取消收弹窗）
    try {
      var paySaveBtn = document.getElementById('paymentSave');
      if (paySaveBtn && !paySaveBtn.__ordersApiBound) {
        paySaveBtn.__ordersApiBound = 1;
        paySaveBtn.__superPatchBound = 1; paySaveBtn.__ts3Done = 1;
        paySaveBtn.addEventListener('click', function(e){
          e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation();
          api.savePayment();
        }, true);
      }
      ['paymentClose', 'paymentCancel'].forEach(function(bid){
        var b = document.getElementById(bid);
        if (b && !b.__ordersApiBound) {
          b.__ordersApiBound = 1;
          b.__superPatchBound = 1; b.__ts3Done = 1;
          b.addEventListener('click', function(e){
            e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation();
            api.closePayment();
          }, true);
        }
      });
    } catch(_){}
    // 预约日历视图（按日/周）
    function _calEsc(s) {
      return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    var apptCal = { mode: 'week', cursor: new Date() };
    function _calDayKey(v) {
      if (!v) return '';
      var d = new Date(v);
      if (isNaN(d.getTime())) return String(v).slice(0, 10);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function _calWeekStart(d) {
      var x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      var off = (x.getDay() + 6) % 7;
      x.setDate(x.getDate() - off);
      return x;
    }
    async function renderApptCalendar() {
      var grid = document.getElementById('apptCalendarGrid');
      var rangeEl = document.getElementById('apptCalRange');
      if (!grid) return;
      grid.style.gridTemplateColumns = apptCal.mode === 'day' ? '1fr' : 'repeat(7,minmax(0,1fr))';
      grid.innerHTML = '<div style="grid-column:1/-1;padding:20px;text-align:center;color:#94a3b8;">加载预约日程…</div>';
      var st = (window.__ordersApi && window.__ordersApi.state) || {};
      var f = st.apptFilter || {};
      var qs = ['page=1', 'pageSize=200'];
      if (f.keyword) qs.push('keyword=' + encodeURIComponent(f.keyword));
      if (f.status) qs.push('status=' + encodeURIComponent(f.status));
      if (f.packageType) qs.push('packageType=' + encodeURIComponent(f.packageType));
      if (f.callbackStatus) qs.push('callbackStatus=' + encodeURIComponent(f.callbackStatus));
      if (f.includeArchived) qs.push('includeArchived=1');
      var res;
      try {
        res = await QAXQJT_API.get('/v1/appointments?' + qs.join('&'));
      } catch (e) {
        grid.innerHTML = '<div style="grid-column:1/-1;padding:20px;text-align:center;color:#dc2626;">日历加载失败：' + _calEsc(e.message) + '</div>';
        return;
      }
      var rows = Array.isArray(res) ? res : ((res && (res.data || res.items)) || []);
      var start = apptCal.mode === 'day' ? new Date(apptCal.cursor.getFullYear(), apptCal.cursor.getMonth(), apptCal.cursor.getDate()) : _calWeekStart(apptCal.cursor);
      var days = apptCal.mode === 'day' ? 1 : 7;
      var byDay = {};
      rows.forEach(function(a){
        var key = _calDayKey(a.preferredStartDate || a.preferred_start_date);
        if (!key) return;
        (byDay[key] = byDay[key] || []).push(a);
      });
      var TYPE = { temple_fair: '庙会包场', cultural_tourism: '文旅演出', campus_tour: '校园巡演', custom: '定制场次' };
      var STATUS = { pending: '待确认', confirmed: '已确认', rejected: '已驳回', cancelled: '已取消', converted: '已转订单' };
      var html = '';
      for (var i = 0; i < days; i += 1) {
        var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        var key = _calDayKey(d);
        var list = byDay[key] || [];
        var today = _calDayKey(new Date()) === key;
        html += '<div class="appt-cal-day' + (today ? ' is-today' : '') + '">' +
          '<div class="appt-cal-day-head"><span>' + (d.getMonth() + 1) + '月' + d.getDate() + '日</span>' +
          '<span style="color:#94a3b8;">周' + '日一二三四五六'.charAt(d.getDay()) + '</span></div>' +
          (list.length ? list.map(function(a){
            return '<div class="appt-cal-item" data-cal-appt="' + _calEsc(a.id || '') + '">' +
              '<b>' + _calEsc(a.customerName || '—') + '</b><br>' +
              '<span>' + _calEsc(TYPE[a.packageType] || a.packageType || '') + ' · ' + (a.performanceCount || 1) + ' 场</span><br>' +
              '<span>' + _calEsc(STATUS[a.status] || a.status || '') + '</span></div>';
          }).join('') : '<div class="appt-cal-empty">无预约</div>') + '</div>';
      }
      grid.innerHTML = html;
      var end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + days - 1);
      if (rangeEl) rangeEl.textContent = _calDayKey(start) + ' 至 ' + _calDayKey(end) + ' · 共 ' + rows.length + ' 条';
      grid.querySelectorAll('[data-cal-appt]').forEach(function(card){
        card.addEventListener('click', function(){
          var row = rows.filter(function(a){ return String(a.id) === card.getAttribute('data-cal-appt'); })[0];
          if (!row) return;
          setApptView('list');
          var kw = document.getElementById('apptFilterKeyword');
          if (kw && row.appointmentNo) kw.value = row.appointmentNo;
          var apply = document.getElementById('apptFilterApplyBtn');
          if (apply) apply.click();
        });
      });
    }
    function setApptView(view) {
      var cal = view === 'calendar';
      var calView = document.getElementById('apptCalendarView');
      var tableWrap = document.getElementById('apptTableWrap');
      var pager = document.getElementById('apptsPager');
      var toolbar = document.getElementById('apptCalToolbar');
      if (calView) calView.style.display = cal ? '' : 'none';
      if (tableWrap) tableWrap.style.display = cal ? 'none' : '';
      if (pager) pager.style.display = cal ? 'none' : '';
      if (toolbar) toolbar.style.display = cal ? 'flex' : 'none';
      if (cal) renderApptCalendar();
    }
    try {
      var btnCal = document.getElementById('apptViewCalendar');
      var btnList = document.getElementById('apptViewList');
      if (btnCal && !btnCal.__calBound) {
        btnCal.__calBound = 1;
        btnCal.addEventListener('click', function(){ setApptView('calendar'); });
      }
      if (btnList && !btnList.__calBound) {
        btnList.__calBound = 1;
        btnList.addEventListener('click', function(){ setApptView('list'); });
      }
      var calMode = document.getElementById('apptCalMode');
      if (calMode && !calMode.__calBound) {
        calMode.__calBound = 1;
        calMode.addEventListener('change', function(){ apptCal.mode = this.value; apptCal.cursor = new Date(); renderApptCalendar(); });
      }
      var calPrev = document.getElementById('apptCalPrev');
      var calNext = document.getElementById('apptCalNext');
      var calToday = document.getElementById('apptCalToday');
      if (calPrev && !calPrev.__calBound) {
        calPrev.__calBound = 1;
        calPrev.addEventListener('click', function(){ apptCal.cursor.setDate(apptCal.cursor.getDate() - (apptCal.mode === 'day' ? 1 : 7)); renderApptCalendar(); });
      }
      if (calNext && !calNext.__calBound) {
        calNext.__calBound = 1;
        calNext.addEventListener('click', function(){ apptCal.cursor.setDate(apptCal.cursor.getDate() + (apptCal.mode === 'day' ? 1 : 7)); renderApptCalendar(); });
      }
      if (calToday && !calToday.__calBound) {
        calToday.__calBound = 1;
        calToday.addEventListener('click', function(){ apptCal.cursor = new Date(); renderApptCalendar(); });
      }
    } catch(_){}

    // 打印派工单：选择指定订单 → 独立模板打印（不再整页 window.print）
    try {
      var pdBtn = document.getElementById('spPrintDispatchBtn');
      if (pdBtn && !pdBtn.__pdBound) {
        pdBtn.__pdBound = 1;
        pdBtn.__superPatchBound = 1;
        pdBtn.__ts3Done = 1;
        pdBtn.setAttribute('data-real-bound', '1');
        pdBtn.addEventListener('click', function(e){
          e.preventDefault();
          e.stopImmediatePropagation();
          e.stopPropagation();
          if (typeof window.__qaxOpenPrintPicker === 'function') {
            window.__qaxOpenPrintPicker();
          }
        }, true);
      }
    } catch(_){}
    /* 真实统计卡片：GET /v1/orders/stats（v20261129b 统一走 _loadStats，跟随筛选） */
    try { window.__ordersApi._loadStats({}); } catch(_){}
    // 绑定 detail modal close 按钮
    try {
      var closeBtn = document.getElementById('orderDetailClose');
      var cancelBtn = document.getElementById('orderDetailCancel');
      var modal = document.getElementById('orderDetailModal');
      var overlay = document.getElementById('orderDetailOverlay');
      function _closeDetail(){
        try { modal && modal.classList.add('csp-hide'); } catch(_){}
        try { overlay && overlay.classList.add('csp-hide'); } catch(_){}
        try { document.body.classList.remove('body-modal-locked'); } catch(_){}
      }
      if (closeBtn && !closeBtn.__odcBound) { closeBtn.__odcBound = 1; closeBtn.addEventListener('click', _closeDetail); }
      if (cancelBtn && !cancelBtn.__odcBound) { cancelBtn.__odcBound = 1; cancelBtn.addEventListener('click', _closeDetail); }
      if (overlay && !overlay.__odcBound) { overlay.__odcBound = 1; overlay.addEventListener('click', function(e){ if (e.target === overlay) _closeDetail(); }); }
    } catch(_){}
    // 绑定 edit modal
    try {
      var eClose = document.getElementById('orderEditClose');
      var eCancel = document.getElementById('orderEditCancel');
      var eModal = document.getElementById('orderEditModal');
      var eOverlay = document.getElementById('orderEditOverlay');
      var eForm = document.getElementById('orderEditForm');
      function _closeEdit(){
        try { eModal && eModal.classList.add('csp-hide'); } catch(_){}
        try { eOverlay && eOverlay.classList.add('csp-hide'); } catch(_){}
        try { document.body.classList.remove('body-modal-locked'); } catch(_){}
      }
      if (eClose && !eClose.__oecBound) { eClose.__oecBound = 1; eClose.addEventListener('click', _closeEdit); }
      if (eCancel && !eCancel.__oecBound) { eCancel.__oecBound = 1; eCancel.addEventListener('click', _closeEdit); }
      if (eOverlay && !eOverlay.__oecBound) { eOverlay.__oecBound = 1; eOverlay.addEventListener('click', function(e){ if (e.target === eOverlay) _closeEdit(); }); }
      if (eForm && !eForm.__oefBound) { eForm.__oefBound = 1; eForm.__superPatchBound = 1; eForm.__ts3Done = 1;
        // 用 capture 阶段 + stopImmediatePropagation 阻止 SuperPatch 1/6 的 document capture submit 拦截
        eForm.addEventListener('submit', function(e){
          e.preventDefault();
          e.stopImmediatePropagation();
          e.stopPropagation();
          api.saveOrderEdit();
        }, true);
      }
      // 保存按钮：fixRefreshBug 会把 type=submit 改成 type=button，form submit 不触发；
      // 直接给按钮绑 capture click + stopImmediatePropagation，作为双保险触发 saveOrderEdit
      try {
        var eSaveBtn = eForm ? eForm.querySelector('button.btn-primary') : null;
        if (eSaveBtn && !eSaveBtn.__oesBound) {
          eSaveBtn.__oesBound = 1;
          eSaveBtn.setAttribute('data-refresh-fixed','1');
          eSaveBtn.setAttribute('data-type-fixed','1');
          eSaveBtn.setAttribute('data-real-bound','1');
          eSaveBtn.__superPatchBound = 1; eSaveBtn.__ts3Done = 1; eSaveBtn.__bindDone = 1; eSaveBtn.__ctE2Done = 1; eSaveBtn.__deadBtnChecked = 1;
          eSaveBtn.addEventListener('click', function(ev){
            ev.preventDefault();
            ev.stopImmediatePropagation();
            ev.stopPropagation();
            api.saveOrderEdit();
          }, true);
        }
      } catch(_){}
    } catch(_){}
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bootStrap);
  } else {
    setTimeout(_bootStrap, 200);
  }
})();
