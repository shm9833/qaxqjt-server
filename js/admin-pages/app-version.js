/* app-version.js v20261130a — 版本发布配置 + 后台升级提醒 + 备份回滚
 * 对接：GET /v1/app/version?platform=admin（公开）
 *       GET/PUT /v1/admin/app-versions（仅超级管理员）
 *       GET /v1/admin/app-versions/backups · POST /v1/admin/app-versions/rollback（备份/回滚，仅超级管理员）
 * 作用：
 *   1. admin/system-config.html：按平台维护 latestVersion / minVersion / force / important / changelog
 *   2. admin/system.html：展示当前版本与服务器最新版本，并主动提示刷新
 *   3. 其他后台页面：由 js/app.js 自动加载本脚本，检测到新版本时顶部横幅提醒
 *   4. 强制升级（force）显示不可关闭的遮罩弹窗；重要更新（important）忽略「稍后提醒」记录
 */
(function () {
  'use strict';
  if (window.__QAXQJT_APP_VERSION_LOADED__) return;
  window.__QAXQJT_APP_VERSION_LOADED__ = true;

  var ACK_KEY = 'qaxqjt_admin_acked_version';
  var SKIP_KEY = 'qaxqjt_admin_skip_version';
  var BANNER_ID = 'qaxqjtVersionBanner';
  var MODAL_ID = 'qaxqjtVersionModal';

  function $(id) { return document.getElementById(id); }
  function api() { return window.QAXQJT_API; }
  function dataOf(r) { return (r && r.data) || r || {}; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function toast(msg, type) {
    try {
      if (typeof window.showToast === 'function') { window.showToast(msg, type || 'info'); return; }
    } catch (_) {}
    // 兜底用轻量提示，避免 alert 打断
    var tip = document.createElement('div');
    tip.textContent = String(msg);
    tip.style.cssText = 'position:fixed;left:50%;top:24px;transform:translateX(-50%);z-index:2147483000;' +
      'background:rgba(15,23,42,.92);color:#fff;padding:10px 18px;border-radius:8px;font-size:13px;';
    document.body.appendChild(tip);
    setTimeout(function () { tip.remove(); }, 2600);
  }
  function fmt(v) {
    if (!v) return '—';
    var d = new Date(v);
    return isNaN(d.getTime()) ? String(v) : d.toLocaleString('zh-CN', { hour12: false });
  }
  function compareVersion(a, b) {
    var left = String(a || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/i);
    var right = String(b || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/i);
    if (!left || !right) return 0;
    for (var i = 1; i <= 3; i += 1) {
      var l = Number(left[i]);
      var r = Number(right[i]);
      if (l > r) return 1;
      if (l < r) return -1;
    }
    return 0;
  }
  function isAdminPage() {
    return /\/admin\//i.test(window.location.pathname || '');
  }

  /* ---------------- 升级提醒 ---------------- */

  function removeNode(id) {
    var node = $(id);
    if (node) node.remove();
  }

  function refreshPage(version) {
    try {
      if (version) localStorage.setItem(ACK_KEY, version);
      localStorage.removeItem(SKIP_KEY);
    } catch (_) {}
    window.location.reload();
  }

  function later(version) {
    try { localStorage.setItem(SKIP_KEY, version); } catch (_) {}
    removeNode(BANNER_ID);
  }

  function showBanner(info) {
    removeNode(BANNER_ID);
    var important = info.important === true;
    var box = document.createElement('div');
    box.id = BANNER_ID;
    box.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147482000;' +
      'background:' + (important ? '#7c2d12' : '#0f4c81') + ';color:#fff;padding:10px 18px;' +
      'font-size:13px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;box-shadow:0 4px 14px rgba(0,0,0,.18);';
    box.innerHTML =
      '<span style="font-weight:700;">' + (important ? '重要功能更新' : '系统已发布新版本') + ' v' + esc(info.latestVersion) + '</span>' +
      '<span style="opacity:.85;flex:1;min-width:220px;">' +
        esc((info.changelog && info.changelog[0]) || '后台资源已更新，刷新页面即可使用最新功能。') +
      '</span>' +
      '<button type="button" data-ver-action="refresh" style="border:none;border-radius:6px;padding:6px 14px;cursor:pointer;background:#fff;color:#0f172a;font-weight:600;">立即刷新</button>' +
      '<button type="button" data-ver-action="later" style="border:1px solid rgba(255,255,255,.6);border-radius:6px;padding:6px 14px;cursor:pointer;background:transparent;color:#fff;">稍后提醒</button>';
    box.addEventListener('click', function (event) {
      var btn = event.target && event.target.getAttribute('data-ver-action');
      if (btn === 'refresh') refreshPage(info.latestVersion);
      if (btn === 'later') later(info.latestVersion);
    });
    document.body.appendChild(box);
  }

  function showForceModal(info) {
    removeNode(MODAL_ID);
    var mask = document.createElement('div');
    mask.id = MODAL_ID;
    mask.style.cssText = 'position:fixed;inset:0;z-index:2147482600;background:rgba(15,23,42,.62);' +
      'display:flex;align-items:center;justify-content:center;padding:20px;';
    mask.innerHTML =
      '<div style="width:min(460px,100%);background:#fff;border-radius:14px;padding:24px;box-shadow:0 24px 60px rgba(0,0,0,.28);">' +
        '<div style="font-size:18px;font-weight:700;color:#0f172a;margin-bottom:10px;">必须升级后才能继续使用</div>' +
        '<div style="font-size:14px;color:#475569;line-height:1.7;margin-bottom:16px;">' +
          '后台已发布 v' + esc(info.latestVersion) + '，当前页面资源过旧，可能存在功能或数据口径差异。请刷新页面加载最新版本。' +
        '</div>' +
        '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;font-size:13px;color:#334155;margin-bottom:16px;">' +
          esc((info.changelog && info.changelog[0]) || '升级后即可继续操作。') +
        '</div>' +
        '<button type="button" data-ver-action="refresh" style="width:100%;border:none;border-radius:8px;padding:11px;cursor:pointer;background:#0f4c81;color:#fff;font-size:15px;font-weight:600;">立即刷新并继续</button>' +
      '</div>';
    mask.addEventListener('click', function (event) {
      if (event.target && event.target.getAttribute('data-ver-action') === 'refresh') {
        refreshPage(info.latestVersion);
      }
    });
    document.body.appendChild(mask);
  }

  function renderStatusCard(info) {
    var ids = {
      latest: 'verLatestVal', min: 'verMinVal', newest: 'verNewestVal',
      flag: 'verFlagVal', log: 'verLogBox', meta: 'verMeta'
    };
    if ($(ids.latest)) $(ids.latest).textContent = 'v' + info.latestVersion;
    if ($(ids.min)) $(ids.min).textContent = 'v' + info.minVersion;
    if ($(ids.newest)) {
      var acked = '';
      try { acked = localStorage.getItem(ACK_KEY) || ''; } catch (_) {}
      $(ids.newest).textContent = acked ? 'v' + acked : '首次检测';
    }
    if ($(ids.flag)) {
      var tag = info.force ? '强制升级' : info.important ? '重要更新' : '普通更新';
      $(ids.flag).textContent = tag;
      $(ids.flag).style.color = info.force ? '#b91c1c' : info.important ? '#b45309' : '#0f766e';
    }
    if ($(ids.log)) {
      var lines = Array.isArray(info.changelog) ? info.changelog : [];
      $(ids.log).innerHTML = lines.length
        ? lines.map(function (line) { return '<div style="padding:2px 0;">· ' + esc(line) + '</div>'; }).join('')
        : '<span style="color:#94a3b8;">本次未填写更新说明</span>';
    }
    if ($(ids.meta)) {
      $(ids.meta).textContent = '检测时间 ' + new Date().toLocaleString('zh-CN', { hour12: false }) +
        ' · 发布时间 ' + fmt(info.releasedAt) + ' · 平台 admin';
    }
  }

  /**
   * @param {boolean} renderCard 是否同步渲染 system.html 的状态卡片
   */
  async function checkVersion(renderCard) {
    if (!api() || typeof api().get !== 'function') return null;
    try {
      var r = await api().get('/v1/app/version', {
        query: { platform: 'admin' },
        skipAuth: true,
        showErrorToast: false
      });
      var info = dataOf(r);
      if (!info || !info.latestVersion) return null;
      if (renderCard) renderStatusCard(info);

      var acked = '';
      try { acked = localStorage.getItem(ACK_KEY) || ''; } catch (_) {}
      if (!acked) {
        // 首次使用只记录基线，不打扰
        try { localStorage.setItem(ACK_KEY, info.latestVersion); } catch (_) {}
        return info;
      }
      if (compareVersion(acked, info.latestVersion) >= 0) return info;

      // 低于最低可用版本时同样强制升级（与小程序 needUpdate 口径一致，即使未勾选强制开关）
      var belowMin = !!info.minVersion && compareVersion(acked, info.minVersion) < 0;
      if (info.force || belowMin) {
        showForceModal(info);
        return info;
      }
      var skipped = '';
      try { skipped = localStorage.getItem(SKIP_KEY) || ''; } catch (_) {}
      if (info.important || skipped !== info.latestVersion) showBanner(info);
      return info;
    } catch (err) {
      // 版本检测失败不阻塞后台业务
      var meta = $('verMeta');
      if (meta) meta.textContent = '检测失败：' + ((err && err.message) || '网络异常');
      return null;
    }
  }

  /* ---------------- 版本发布配置 ---------------- */

  var cfgState = { platforms: [], labels: {}, active: '', saving: false, dirty: false };

  function activePlatform() {
    return cfgState.platforms.find(function (p) { return p.platform === cfgState.active; }) || null;
  }

  function renderCfgTabs() {
    var tabs = $('verCfgTabs');
    if (!tabs) return;
    tabs.innerHTML = cfgState.platforms.map(function (p) {
      var on = p.platform === cfgState.active ? ' active' : '';
      return '<button type="button" class="cfg-tab' + on + '" data-platform="' + esc(p.platform) + '">' +
        esc(p.label || p.platform) +
        '<span class="cfg-tab-cnt">v' + esc(p.latestVersion) + '</span></button>';
    }).join('');
    tabs.querySelectorAll('[data-platform]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (cfgState.dirty && !window.confirm('当前平台有未保存的修改，确定切换吗？')) return;
        cfgState.active = btn.getAttribute('data-platform');
        cfgState.dirty = false;
        renderCfgTabs();
        renderCfgForm();
      });
    });
  }

  function renderCfgForm() {
    var box = $('verCfgBox');
    var item = activePlatform();
    if (!box || !item) return;
    box.innerHTML =
      '<div class="cfg-field"><div class="cfg-field-head"><span class="cfg-field-label">最新版本号</span></div>' +
        '<div class="cfg-field-ctrl"><input class="cfg-input" id="verLatest" value="' + esc(item.latestVersion) + '" placeholder="1.0.0"></div>' +
        '<div class="cfg-field-desc">必须为 x.y.z；高于客户端当前版本时触发更新提示</div></div>' +
      '<div class="cfg-field"><div class="cfg-field-head"><span class="cfg-field-label">最低可升级版本</span></div>' +
        '<div class="cfg-field-ctrl"><input class="cfg-input" id="verMin" value="' + esc(item.minVersion) + '" placeholder="1.0.0"></div>' +
        '<div class="cfg-field-desc">客户端低于该版本时自动视为强制升级（即使未开启强制开关）</div></div>' +
      '<div class="cfg-field"><div class="cfg-field-head"><span class="cfg-field-label">强制升级</span></div>' +
        '<div class="cfg-field-ctrl"><label class="toggle-switch"><input type="checkbox" id="verForce"' + (item.force ? ' checked' : '') + '><span class="toggle-slider"></span></label></div>' +
        '<div class="cfg-field-desc">开启后小程序升级弹窗不可取消；后台显示不可关闭的刷新遮罩</div></div>' +
      '<div class="cfg-field"><div class="cfg-field-head"><span class="cfg-field-label">重要功能更新</span></div>' +
        '<div class="cfg-field-ctrl"><label class="toggle-switch"><input type="checkbox" id="verImportant"' + (item.important ? ' checked' : '') + '><span class="toggle-slider"></span></label></div>' +
        '<div class="cfg-field-desc">开启后即使用户关闭自动检测或点过「稍后提醒」，仍会主动提示一次</div></div>' +
      '<div class="cfg-field"><div class="cfg-field-head"><span class="cfg-field-label">更新说明</span></div>' +
        '<div class="cfg-field-ctrl"><textarea class="cfg-input cfg-textarea" id="verChangelog" rows="4" placeholder="每行一条，最多 20 条">' +
          esc((item.changelog || []).join('\n')) + '</textarea></div>' +
        '<div class="cfg-field-desc">展示在小程序升级弹窗与后台提醒横幅中，建议写明用户可感知的变化</div></div>' +
      '<div class="cfg-field"><div class="cfg-field-head"><span class="cfg-field-label">下载地址（可选）</span></div>' +
        '<div class="cfg-field-ctrl"><input class="cfg-input" id="verDownloadUrl" value="' + esc(item.downloadUrl || '') + '" placeholder="https://..."></div></div>' +
      '<div class="cfg-field"><div class="cfg-field-head"><span class="cfg-field-label">SHA-256（可选）</span></div>' +
        '<div class="cfg-field-ctrl"><input class="cfg-input" id="verSha256" value="' + esc(item.sha256 || '') + '" placeholder="64 位十六进制"></div></div>' +
      '<div class="cfg-field"><div class="cfg-field-head"><span class="cfg-field-label">安装包大小（字节，可选）</span></div>' +
        '<div class="cfg-field-ctrl"><input type="number" min="0" class="cfg-input cfg-input-num" id="verSize" value="' + esc(item.size || 0) + '"></div></div>' +
      '<div class="cfg-field"><div class="cfg-field-head"><span class="cfg-field-label">发布时间</span></div>' +
        '<div class="cfg-field-ctrl" style="font-size:.86rem;color:#475569;padding:8px 0;">' + esc(fmt(item.releasedAt)) + '</div>' +
        '<div class="cfg-field-desc">保存时若版本号发生变化，后端会自动刷新为当前时间</div></div>';
    box.querySelectorAll('input,textarea').forEach(function (el) {
      el.addEventListener('input', function () {
        cfgState.dirty = true;
        var dirty = $('verCfgDirty');
        if (dirty) { dirty.textContent = '有未保存的修改'; dirty.style.color = '#b45309'; }
      });
      el.addEventListener('change', function () {
        cfgState.dirty = true;
        var dirty = $('verCfgDirty');
        if (dirty) { dirty.textContent = '有未保存的修改'; dirty.style.color = '#b45309'; }
      });
    });
    var dirty = $('verCfgDirty');
    if (dirty) { dirty.textContent = ''; }
    var meta = $('verCfgMeta');
    if (meta) meta.textContent = '平台 ' + (item.label || item.platform) + ' · 发布后小程序/后台下次检测即生效';
  }

  async function loadCfg() {
    var box = $('verCfgBox');
    if (box) box.innerHTML = '<div class="cfg-empty">正在加载版本配置…</div>';
    try {
      var r = await api().get('/v1/admin/app-versions', { showErrorToast: false });
      var data = dataOf(r);
      cfgState.platforms = Array.isArray(data.platforms) ? data.platforms : [];
      cfgState.labels = data.labels || {};
      if (!cfgState.platforms.length) throw new Error('未返回平台配置');
      if (!cfgState.active || !cfgState.platforms.some(function (p) { return p.platform === cfgState.active; })) {
        cfgState.active = (cfgState.platforms.find(function (p) { return p.platform === 'weapp'; }) || cfgState.platforms[0]).platform;
      }
      cfgState.dirty = false;
      renderCfgTabs();
      renderCfgForm();
    } catch (err) {
      if (box) box.innerHTML = '<div class="cfg-empty">⚠️ ' + esc((err && err.message) || '加载失败') + '</div>';
    }
  }

  function collectCfg() {
    var latest = ($('verLatest') || {}).value || '';
    var min = ($('verMin') || {}).value || '';
    var changelog = (($('verChangelog') || {}).value || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    return {
      latestVersion: String(latest).trim(),
      minVersion: String(min).trim(),
      force: !!($('verForce') && $('verForce').checked),
      important: !!($('verImportant') && $('verImportant').checked),
      changelog: changelog,
      downloadUrl: String((($('verDownloadUrl') || {}).value) || '').trim(),
      sha256: String((($('verSha256') || {}).value) || '').trim(),
      size: Number((($('verSize') || {}).value) || 0)
    };
  }

  async function saveCfg() {
    if (cfgState.saving) return;
    var item = activePlatform();
    if (!item) return;
    var payload = collectCfg();
    if (!/^\d+\.\d+\.\d+$/.test(payload.latestVersion) || !/^\d+\.\d+\.\d+$/.test(payload.minVersion)) {
      toast('版本号必须为 x.y.z 格式', 'error');
      return;
    }
    if (compareVersion(payload.minVersion, payload.latestVersion) > 0) {
      toast('最低可升级版本不能高于最新版本号', 'error');
      return;
    }
    cfgState.saving = true;
    var btn = $('verCfgSaveBtn');
    if (btn) btn.disabled = true;
    try {
      var versions = {};
      versions[item.platform] = payload;
      var r = await api().put('/v1/admin/app-versions', { versions: versions }, { showErrorToast: false });
      var data = dataOf(r);
      var changed = (data.changed || []).indexOf(item.platform) >= 0;
      cfgState.dirty = false;
      // 发布者本人记录为已确认，避免保存后自己再被提醒一次
      try { localStorage.setItem(ACK_KEY, payload.latestVersion); localStorage.removeItem(SKIP_KEY); } catch (_) {}
      toast(changed ? '✅ 已发布 ' + item.platform + ' v' + payload.latestVersion + '，下次检测即生效' : '配置未变化，无需保存', 'success');
      await loadCfg();
      await loadBackups();
    } catch (err) {
      toast('❌ 保存失败：' + ((err && err.message) || '未知错误'), 'error');
    } finally {
      cfgState.saving = false;
      if (btn) btn.disabled = false;
    }
  }

  /* ---------------- 备份与回滚 ---------------- */

  var BACKUP_BOX_ID = 'verBackupBox';

  function ensureBackupPanel() {
    var cfg = $('verCfgBox');
    if (!cfg || !cfg.parentNode || $(BACKUP_BOX_ID)) return;
    var box = document.createElement('div');
    box.id = BACKUP_BOX_ID;
    box.style.cssText = 'margin-top:18px;border-top:1px dashed #e2e8f0;padding-top:16px;';
    cfg.parentNode.insertBefore(box, cfg.nextSibling);
  }

  function backupSummary(versions) {
    if (!versions || typeof versions !== 'object') return '';
    return Object.keys(versions).map(function (k) {
      return esc(k) + ' v' + esc(versions[k] || '—');
    }).join(' · ');
  }

  function renderBackupList(backups) {
    var box = $(BACKUP_BOX_ID);
    if (!box) return;
    var head =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;">' +
        '<div style="font-size:14px;font-weight:700;color:#0f172a;">备份与回滚 ' +
          '<span style="font-weight:400;color:#94a3b8;font-size:12px;">最近保存前的配置快照</span></div>' +
        '<button type="button" id="verBackupReload" style="border:1px solid #cbd5e1;border-radius:6px;padding:5px 12px;cursor:pointer;background:#fff;color:#334155;font-size:12px;">刷新</button>' +
      '</div>';
    var list;
    if (!Array.isArray(backups) || !backups.length) {
      list = '<div class="cfg-empty" style="padding:10px;">暂无备份（保存或回滚时会自动生成）</div>';
    } else {
      list = '<div style="display:flex;flex-direction:column;gap:8px;">' + backups.map(function (b) {
        var name = b.name || '';
        return '<div style="display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;font-size:12px;">' +
          '<div style="flex:1;min-width:0;">' +
            '<div style="color:#0f172a;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(b.tag || name) + '</div>' +
            '<div style="color:#64748b;margin-top:2px;">' + esc(fmt(b.mtime)) + (b.versions ? ' · ' + backupSummary(b.versions) : '') + '</div>' +
          '</div>' +
          '<button type="button" data-backup="' + esc(name) + '" style="border:1px solid #b91c1c;border-radius:6px;padding:5px 12px;cursor:pointer;background:#fff;color:#b91c1c;font-weight:600;white-space:nowrap;">恢复</button>' +
        '</div>';
      }).join('') + '</div>';
    }
    box.innerHTML = head + list;
    var reload = $('verBackupReload');
    if (reload) reload.addEventListener('click', loadBackups);
    box.querySelectorAll('[data-backup]').forEach(function (btn) {
      btn.addEventListener('click', function () { rollbackTo(btn.getAttribute('data-backup')); });
    });
  }

  async function loadBackups() {
    var box = $(BACKUP_BOX_ID);
    if (!box) return;
    try {
      var r = await api().get('/v1/admin/app-versions/backups', { showErrorToast: false });
      var data = dataOf(r);
      renderBackupList(Array.isArray(data.backups) ? data.backups : []);
    } catch (_) {
      renderBackupList([]);
    }
  }

  async function rollbackTo(name) {
    if (!name) return;
    if (!window.confirm('确定恢复到备份「' + name + '」？\n当前配置会先自动备份，恢复后小程序/后台下次检测即生效。')) return;
    try {
      var r = await api().post('/v1/admin/app-versions/rollback', { backup: name }, { showErrorToast: false });
      var data = dataOf(r);
      toast('✅ 已恢复至 ' + (data.restored || name), 'success');
      await loadCfg();
      await loadBackups();
    } catch (err) {
      toast('❌ 恢复失败：' + ((err && err.message) || '未知错误'), 'error');
    }
  }

  /* ---------------- 初始化 ---------------- */

  function init() {
    var hasCfg = !!$('verCfgBox');
    var hasCard = !!$('verCheckCard');
    if (hasCfg) {
      ensureBackupPanel();
      loadCfg();
      loadBackups();
      var saveBtn = $('verCfgSaveBtn');
      if (saveBtn) saveBtn.addEventListener('click', saveCfg);
      var reloadBtn = $('verCfgReloadBtn');
      if (reloadBtn) reloadBtn.addEventListener('click', function () {
        cfgState.dirty = false;
        loadCfg();
      });
    }
    if (hasCard) {
      var checkBtn = $('verCheckBtn');
      if (checkBtn) checkBtn.addEventListener('click', function () { checkVersion(true); });
      var refreshBtn = $('verReloadBtn');
      if (refreshBtn) refreshBtn.addEventListener('click', function () { window.location.reload(); });
      checkVersion(true);
    } else if (!hasCfg && isAdminPage()) {
      // 其他后台页面：只做轻提醒，不渲染状态卡片
      checkVersion(false);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
