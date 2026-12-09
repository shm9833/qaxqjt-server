/*!
 * js/admin-pages/setup-guide.js
 * 上线自助配置向导（4 步）：业务域名 / 版本审核 / 排期 playId / 飞书通知
 *
 * 设计要点：
 *   - 全部配置读写走真实 API（API.get/post/put），不造假数据
 *   - 勾选进度存 localStorage（仅本机），配置状态从服务器实时读取
 *   - 每步完成状态：勾选清单全部完成 + 关键校验项满足（如审核单号、Webhook 保存成功）
 *   - 飞书 Webhook 为 secret 项：回传脱敏值不修改，明文只写不读
 */
(function () {
  'use strict';
  if (window.__setupGuideLoaded) return;
  window.__setupGuideLoaded = true;

  // api-request.js 暴露的全局对象是 window.QAXQJT_API（并不存在 window.API 别名）。
  // 旧代码写 var API = window.API 会在加载瞬间定格为 undefined，导致点按钮报
  // "can't access property post, API is undefined"。改为用时解析真实对象的代理，
  // 不再依赖脚本加载顺序。
  function _api() { return window.QAXQJT_API || window.API; }
  var API = {
    request: function () { var a = _api(); return a && a.request.apply(a, arguments); },
    get: function () { var a = _api(); return a && a.get.apply(a, arguments); },
    post: function () { var a = _api(); return a && a.post.apply(a, arguments); },
    put: function () { var a = _api(); return a && a.put.apply(a, arguments); },
    patch: function () { var a = _api(); return a && a.patch.apply(a, arguments); },
    del: function () { var a = _api(); return a && a.del.apply(a, arguments); }
  };
  var LS_KEY = 'qaxqjt_setup_guide_v1';
  var FEISHU_KEYS = ['FINANCE_ALERT_FEISHU_WEBHOOK', 'FINANCE_FEISHU_WEBHOOK'];
  var FEISHU_SECRET_KEYS = ['FINANCE_ALERT_FEISHU_SECRET', 'FINANCE_FEISHU_SECRET'];
  var FEISHU_RE = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/.+/i;

  function $(s) { return document.querySelector(s); }
  function $$(s) { return Array.prototype.slice.call(document.querySelectorAll(s)); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- toast ----------
  function toast(msg, type) {
    var box = $('#sgToast');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'sg-toast' + (type ? ' ' + type : '');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(function () {
      el.style.transition = 'opacity .3s'; el.style.opacity = '0';
      setTimeout(function () { try { box.removeChild(el); } catch (_) {} }, 320);
    }, 3600);
  }

  // ---------- 进度持久化 ----------
  function loadState() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (_) { return {}; }
  }
  function saveState(st) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (_) {}
  }
  var state = loadState();
  state.checks = state.checks || {};
  state.fields = state.fields || {};
  state.flags = state.flags || {};

  // ---------- 步骤切换 ----------
  function goto(step) {
    $$('.sg-panel').forEach(function (p) { p.classList.toggle('active', p.getAttribute('data-panel') === String(step)); });
    $$('#sgStepNav button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-step') === String(step)); });
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- 勾选清单 ----------
  function bindChecklists() {
    $$('.sg-checklist').forEach(function (ul) {
      var step = ul.getAttribute('data-checklist');
      $$('input[type=checkbox]', ul).forEach(function (cb) {
        var id = cb.id;
        cb.checked = !!state.checks[id];
        cb.addEventListener('change', function () {
          state.checks[id] = cb.checked;
          saveState(state);
          syncCheckItem(cb);
          render();
        });
        syncCheckItem(cb);
      });
    });
  }
  function syncCheckItem(cb) {
    var li = cb.closest('li');
    if (li) li.classList.toggle('checked', cb.checked);
  }

  // 每一步的"关键校验项"——除勾选外还需满足的硬条件
  function stepGate(step) {
    if (step === 2) {
      var no = ($('#s2AuditNo') && $('#s2AuditNo').value || '').trim();
      // 审核单号至少 4 位且不含空白——避免随手敲一个字符就被标记"完成"
      return no.length >= 4 && !/\s/.test(no);
    }
    if (step === 3) {
      // 步骤 3 可真实校验：必须点过"刷新排期数据"并成功加载过数据
      return !!state.flags.schedLoaded;
    }
    if (step === 4) {
      return !!state.flags.feishuTested;
    }
    return true;
  }
  function stepChecksDone(step) {
    var ul = $('.sg-checklist[data-checklist="' + step + '"]');
    if (!ul) return false;
    var boxes = $$('input[type=checkbox]', ul);
    return boxes.length > 0 && boxes.every(function (c) { return c.checked; });
  }
  function stepDone(step) {
    return stepChecksDone(step) && stepGate(step);
  }

  // ---------- 渲染完成状态 ----------
  function render() {
    var doneCount = 0;
    var navLabels = {
      1: ['待配置', '进行中', '已完成'],
      2: ['待提交', '待校验', '已完成'],
      3: ['待核对', '待校验', '已完成'],
      4: ['待对接', '待校验', '已完成']
    };
    function phase(done, checked) {
      return done ? 2 : (checked ? 1 : 0);
    }
    for (var s = 1; s <= 4; s++) {
      var done = stepDone(s);
      if (done) doneCount++;
      var checked = stepChecksDone(s);
      var badge = $('#sgBadge' + s);
      if (badge) {
        badge.textContent = done ? '已完成' : (checked ? '待校验' : '进行中');
        badge.className = 'badge ' + (done ? 'ok' : (checked ? 'warn' : 'todo'));
      }
      var navBtn = $('#sgStepNav button[data-step="' + s + '"]');
      if (navBtn) {
        navBtn.classList.toggle('done', done);
        var st = $('#sgNavSt' + s);
        if (st) {
          var ph = phase(done, checked);
          st.textContent = ph === 2 ? '✓ 已完成' : navLabels[s][ph];
        }
      }
    }
    var pgNum = $('#sgProgNum'), pgBar = $('#sgProgBar'), pgHint = $('#sgProgHint');
    if (pgNum) pgNum.textContent = doneCount + ' / 4';
    if (pgBar) pgBar.style.width = (doneCount / 4 * 100) + '%';
    if (pgHint) pgHint.textContent = doneCount === 4
      ? '🎉 全部步骤已完成，系统可以正式上线了！'
      : '已完成 ' + doneCount + ' 步，还剩 ' + (4 - doneCount) + ' 步。带「校验」标签的项目必须满足条件才算完成。';
    var dn = $('#sgDoneNote');
    if (dn) {
      if (doneCount === 4) {
        dn.textContent = '🎉 全部完成，可正式上线';
        dn.style.color = 'var(--sg-ok)';
        dn.style.fontWeight = '700';
      } else {
        dn.textContent = '全部完成后即可正式上线';
        dn.style.color = '';
        dn.style.fontWeight = '';
      }
    }
  }

  // ---------- 字段绑定 ----------
  function bindFields() {
    var auditNo = $('#s2AuditNo');
    if (auditNo) {
      auditNo.value = state.fields.auditNo || '';
      auditNo.addEventListener('input', function () {
        state.fields.auditNo = auditNo.value; saveState(state);
        syncAuditState();
        render();
      });
      syncAuditState();
    }
    var domain = $('#s1Domain');
    if (domain) {
      domain.value = state.fields.domain || 'www.qaxqjt.cn';
      domain.addEventListener('input', function () {
        state.fields.domain = domain.value; saveState(state);
        var d = domain.value || 'www.qaxqjt.cn';
        // 同步页面全部域名展示位：前置条件说明、状态卡、校验 URL
        ['#sgDomainText', '#sgDomainShow'].forEach(function (sel) {
          var el = $(sel); if (el) el.textContent = d;
        });
        var v = $('#sgVerifyUrl');
        if (v) v.textContent = 'https://' + d + '/MP_verify_xxxx.txt';
      });
    }
  }
  function syncAuditState() {
    var el = $('#sgAuditState');
    if (!el) return;
    var no = state.fields.auditNo || '';
    el.textContent = no ? '已填单号' : '待提交';
    var dot = el.parentNode && el.parentNode.querySelector('.dot');
    if (dot) { dot.classList.remove('warn', 'todo'); dot.classList.add(no ? 'ok' : 'warn'); }
  }

  // ---------- 复制 / 外链 ----------
  function bindCopy() {
    $$('[data-copy]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var txt = $('#' + btn.getAttribute('data-copy'));
        if (!txt) return;
        copyText(txt.textContent, function (ok) { toast(ok ? '已复制' : '复制失败，请手动选择', ok ? 'ok' : 'err'); });
      });
    });
    var openMp = $('#sgOpenMp');
    if (openMp) openMp.addEventListener('click', function () {
      window.open('https://mp.weixin.qq.com/', '_blank', 'noopener');
    });
  }
  function copyText(text, cb) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { cb(true); }, function () { cb(fallbackCopy(text)); });
    } else cb(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea'); ta.value = text;
      ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta);
      ta.select(); var ok = document.execCommand('copy'); document.body.removeChild(ta); return ok;
    } catch (_) { return false; }
  }

  // ---------- 步骤导航事件 ----------
  function bindNav() {
    $$('#sgStepNav button').forEach(function (b) {
      b.addEventListener('click', function () { goto(b.getAttribute('data-step')); });
    });
    $$('[data-goto]').forEach(function (b) {
      b.addEventListener('click', function () { goto(b.getAttribute('data-goto')); });
    });
  }

  // ---------- 步骤 3：刷新排期数据（真实 API） ----------
  function bindSchedules() {
    var btn = $('#sgRefreshSched');
    if (!btn) return;
    btn.addEventListener('click', async function () {
      btn.classList.add('loading'); btn.disabled = true;
      try {
        var r = await API.get('/v1/schedules?page=1&pageSize=100');
        var rows = normalizeRows(r);
        renderSchedules(rows);
        state.flags.schedLoaded = rows.length > 0; saveState(state);
        var cb = $('#s3c1');
        if (cb && rows.length > 0 && !cb.checked) { cb.checked = true; state.checks[cb.id] = true; saveState(state); syncCheckItem(cb); }
        render();
        toast('已加载 ' + rows.length + ' 条排期', 'ok');
      } catch (e) {
        toast('加载排期失败：' + (e && e.message ? e.message : '未知错误'), 'err');
      } finally {
        btn.classList.remove('loading'); btn.disabled = false;
      }
    });
  }
  function normalizeRows(r) {
    if (Array.isArray(r)) return r;
    if (r && Array.isArray(r.items)) return r.items;
    if (r && r.data && Array.isArray(r.data.items)) return r.data.items;
    if (r && r.data && Array.isArray(r.data)) return r.data;
    return [];
  }
  function renderSchedules(rows) {
    var tb = $('#sgSchedBody');
    if (!tb) return;
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--sg-sub)">暂无排期数据</td></tr>';
      return;
    }
    var html = '';
    rows.forEach(function (row) {
      var title = row.playTitle || row.title || row.plays || '（无标题）';
      var pid = row.playId;
      var isBatch = /庙会|多场|联演|汇演/.test(String(title)) || (row.remark && /场\)/.test(String(row.remark)));
      var statusOk = !!pid;
      var advice, dotCls, statusTxt;
      if (statusOk) {
        advice = '<span style="color:var(--sg-ok)">正常</span>';
        dotCls = 'ok'; statusTxt = '已关联';
      } else if (isBatch) {
        advice = '<span style="color:var(--sg-warn)">批量演出无需单剧目，可忽略</span>';
        dotCls = 'warn'; statusTxt = '空（批量）';
      } else {
        advice = '<span style="color:var(--sg-err)">需在排期管理页补选剧目</span>';
        dotCls = 'err'; statusTxt = '缺失';
      }
      html += '<tr>' +
        '<td>' + esc(row.scheduleNo || row.id || '-') + '</td>' +
        '<td>' + esc(title) + (row.remark ? '<div class="mini">' + esc(String(row.remark).slice(0, 30)) + '</div>' : '') + '</td>' +
        '<td>' + esc(pid || '—') + '</td>' +
        '<td><span class="dot ' + dotCls + '"></span> ' + statusTxt + '</td>' +
        '<td>' + advice + '</td>' +
        '</tr>';
    });
    tb.innerHTML = html;
  }

  // ---------- 步骤 4：飞书配置读写（真实 API） ----------
  async function loadFeishuStatus() {
    try {
      var r = await API.get('/v1/fin/config');
      var items = (r && r.items) || (r && r.data && r.data.items) || {};
      var channels = (r && r.channels) || (r && r.data && r.data.channels) || [];
      var configured = FEISHU_KEYS.some(function (k) { return items[k] && items[k].configured; });
      var stateEl = $('#sgFeishuState');
      if (stateEl) stateEl.innerHTML = '<span class="dot ' + (configured ? 'ok' : 'todo') + '"></span>' + (configured ? '已配置' : '未配置');
      var chEl = $('#sgChannels');
      if (chEl) {
        var list = Array.isArray(channels) ? channels : [];
        chEl.innerHTML = '<span class="dot ' + (list.length ? 'ok' : 'todo') + '"></span>' + (list.length ? list.join('、') : '未启用');
      }
      // 脱敏值回填（仅提示，不作为输入值，避免误提交）
      var masked = '';
      for (var i = 0; i < FEISHU_KEYS.length; i++) {
        var it = items[FEISHU_KEYS[i]];
        if (it && it.configured && it.value) { masked = it.value; break; }
      }
      var tip = $('#s4WebhookTip');
      if (tip && masked) tip.textContent = '当前已配置：' + masked + '（留空表示不修改；输入新地址将覆盖）';
      // 签名密钥脱敏回显（仅提示，不作为输入值）
      var maskedSecret = '';
      for (var si = 0; si < FEISHU_SECRET_KEYS.length; si++) {
        var sit = items[FEISHU_SECRET_KEYS[si]];
        if (sit && sit.configured && sit.value) { maskedSecret = sit.value; break; }
      }
      var secretTip = $('#s4SecretTip');
      if (secretTip && maskedSecret) secretTip.textContent = '当前已配置：' + maskedSecret + '（留空表示不修改；输入新密钥将覆盖）';
      // 月报时刻
      var h = items.FINANCE_REPORT_PUSH_HOUR && items.FINANCE_REPORT_PUSH_HOUR.value;
      var m = items.FINANCE_REPORT_PUSH_MINUTE && items.FINANCE_REPORT_PUSH_MINUTE.value;
      var pt = $('#sgPushTime');
      if (pt && h != null && m != null) {
        pt.textContent = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
      }
      return configured;
    } catch (e) {
      var se = $('#sgFeishuState');
      if (se) se.innerHTML = '<span class="dot warn"></span>读取失败';
      return false;
    }
  }
  function bindFeishu() {
    var save = $('#sgSaveFeishu');
    if (save) save.addEventListener('click', async function () {
      var inp = $('#s4Webhook');
      var v = (inp.value || '').trim();
      var sInp = $('#s4Secret');
      var sv = (sInp ? sInp.value : '').trim();
      if (!v && !sv) { toast('请填写 Webhook 地址或签名密钥（留空不修改）', 'err'); return; }
      var payload = {};
      if (v) {
        if (!FEISHU_RE.test(v)) { toast('地址格式不正确，应形如 open.feishu.cn/open-apis/bot/v2/hook/…', 'err'); inp.classList.add('bad'); return; }
        payload.FINANCE_ALERT_FEISHU_WEBHOOK = v;
        inp.classList.remove('bad');
      }
      if (sv) payload.FINANCE_ALERT_FEISHU_SECRET = sv;
      save.classList.add('loading'); save.disabled = true;
      try {
        await API.put('/v1/fin/config', { items: payload });
        toast('飞书配置已保存', 'ok');
        state.flags.feishuSaved = true; saveState(state);
        var cb = $('#s4c2');
        if (cb && !cb.checked) { cb.checked = true; state.checks[cb.id] = true; saveState(state); syncCheckItem(cb); }
        inp.value = '';
        if (sInp) sInp.value = '';
        await loadFeishuStatus();
        render();
      } catch (e) {
        toast('保存失败：' + (e && e.message ? e.message : '未知错误'), 'err');
      } finally {
        save.classList.remove('loading'); save.disabled = false;
      }
    });

    var test = $('#sgTestFeishu');
    if (test) test.addEventListener('click', async function () {
      test.classList.add('loading'); test.disabled = true;
      try {
        // API.post 返回的是解包后的 data = { channel, ok, error }（见 api-request.request 第 101 行）
        // 以接口业务码 ok 判定，勿只看 HTTP 200
        var r = await API.post('/v1/fin/config/test-push', { channel: 'feishu' });
        var d = r || {};
        var ok = d.ok === true;
        if (ok) {
          toast('测试推送已发送，请到飞书群确认收到', 'ok');
          state.flags.feishuTested = true; saveState(state);
          var cb = $('#s4c3');
          if (cb && !cb.checked) { cb.checked = true; state.checks[cb.id] = true; saveState(state); syncCheckItem(cb); }
        } else {
          toast('测试失败：' + (d.error || '未知错误'), 'err');
        }
        render();
      } catch (e) {
        toast('测试失败：' + (e && e.message ? e.message : '未知错误'), 'err');
      } finally {
        test.classList.remove('loading'); test.disabled = false;
      }
    });
  }

  // ---------- init ----------
  function init() {
    if (!_api()) { toast('API 未加载，请刷新页面重试', 'err'); }
    bindChecklists();
    bindFields();
    bindCopy();
    bindNav();
    bindSchedules();
    bindFeishu();
    render();
    // 异步读取飞书状态
    if (_api()) loadFeishuStatus();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
