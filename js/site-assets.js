/* ==========================================================================
 * js/site-assets.js —— 站点图片位投放层（v20261126a）
 * 数据来源：GET /v1/site-assets/public（无鉴权，返回 {map:{key:url}}）
 * 用法：元素上加 data-asset-key="site.xxx"（<img>）或 data-asset-key-bg="site.xxx"（背景图容器）
 * 原则：无投放值或接口失败时保留页面默认图；favicon 用 key=site.global.favicon。
 * 缓存：不做本地缓存，每次带时间戳拉取，确保后台修改文案/图片后立即生效。
 * ========================================================================== */
(function (global) {
  'use strict';

  function apiBase() {
    if (global.__QAXQJT_API_BASE__ && typeof global.__QAXQJT_API_BASE__ === 'string') {
      return global.__QAXQJT_API_BASE__.replace(/\/+$/, '');
    }
    try {
      var s = global.localStorage && global.localStorage.getItem('qaxqjt_api_base_url');
      if (s) return String(s).replace(/\/+$/, '');
    } catch (_) {}
    // 未配置显式 API 域名时返回空串，由 fetchMap 统一补 /api 同源反代前缀
    return '';
  }

  var MAP_VERSION = 0;
  function versionUrl(u, ver) {
    if (!u || !ver || /^data:/i.test(u)) return u;
    return u + (u.indexOf('?') >= 0 ? '&' : '?') + 'v=' + encodeURIComponent(ver);
  }

  function fetchMap() {
    // EdgeOne 静态站只反代 /api，直接拼 /v1 会 404；统一交给 API 解析器处理
    var cfg = global.QAXQJT_API_CONFIG;
    var base = (cfg && typeof cfg.resolveUrl === 'function')
      ? cfg.resolveUrl('/v1/site-assets/public')
      : (apiBase() ? apiBase() + '/v1/site-assets/public' : '/api/v1/site-assets/public');
    var url = base + '?t=' + Date.now();
    return fetch(url, { credentials: 'omit', cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('http-' + r.status);
      return r.json();
    }).then(function (j) {
      MAP_VERSION = Number((j && j.data && j.data.updatedAt) || (j && j.updatedAt) || 0) || 0;
      return (j && j.data && j.data.map) || (j && j.map) || {};
    }).catch(function () { return {}; });
  }

  function quoteUrl(u) { return "'" + String(u).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"; }

  function applyMap(map) {
    if (!map) return;
    // 1) <img data-asset-key>
    var imgs = document.querySelectorAll('img[data-asset-key]');
    for (var i = 0; i < imgs.length; i++) {
      var u = map[imgs[i].getAttribute('data-asset-key')];
      if (u) imgs[i].src = versionUrl(u, MAP_VERSION);
    }
    // 2) [data-asset-key-bg] 背景图（保留原有渐变层，仅替换 url(...) 部分）
    var bgs = document.querySelectorAll('[data-asset-key-bg]');
    for (var j = 0; j < bgs.length; j++) {
      var el = bgs[j];
      var u2 = map[el.getAttribute('data-asset-key-bg')];
      if (!u2) continue;
      var cur = (el.style && el.style.backgroundImage) || '';
      var nu = 'url(' + quoteUrl(versionUrl(u2, MAP_VERSION)) + ')';
      if (/url\((['"]?)[\s\S]*?\1\)/.test(cur)) {
        el.style.backgroundImage = cur.replace(/url\((['"]?)[\s\S]*?\1\)/, nu);
      } else {
        el.style.backgroundImage = (cur ? cur + ', ' : '') + nu;
      }
    }
    // 3) favicon
    var fv = map['site.global.favicon'];
    if (fv) {
      var link = document.querySelector('link[rel="icon"]');
      if (link) link.href = versionUrl(fv, MAP_VERSION);
    }
    // 4) [data-asset-text] 纯文本位（如客服微信号/公众号名，site.text.*）
    var txts = document.querySelectorAll('[data-asset-text]');
    for (var k = 0; k < txts.length; k++) {
      var tv = map[txts[k].getAttribute('data-asset-text')];
      if (tv) txts[k].textContent = tv;
    }
    // 5) [data-asset-html] 富文本位（后台官网内容-页面文案编辑的 HTML 块，如 site.text.home_advantages）
    //    仅非空投放值生效；空值/无值保留页面默认标记
    var htm = document.querySelectorAll('[data-asset-html]');
    for (var h = 0; h < htm.length; h++) {
      var hv = map[htm[h].getAttribute('data-asset-html')];
      if (hv) {
        htm[h].innerHTML = hv;
        // 剥除后台模板自带的分页标记属性（仅管理端语义，避免前台组件误消费）
        var pg = htm[h].querySelectorAll('[data-paginate],[data-page-size]');
        for (var p = 0; p < pg.length; p++) {
          try { pg[p].removeAttribute('data-paginate'); pg[p].removeAttribute('data-page-size'); } catch (_pe) {}
        }
      }
    }
  }

  function boot() { fetchMap().then(applyMap); }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  global.QAXSiteAssets = {
    refresh: function () { return fetchMap().then(applyMap); },
    getMap: fetchMap
  };

  // 后台发布站点素材/文案后，实时事件驱动重新拉取，1 秒内完成替换
  global.addEventListener('qax:realtime', function (e) {
    var d = e && e.detail;
    if (!d) return;
    if (d.domain !== 'content' && d.domain !== 'config') return;
    fetchMap().then(applyMap);
  });
})(window);
