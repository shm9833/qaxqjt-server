/* ==========================================================================
 * js/realtime.js —— 网页端 / 移动 H5 实时同步客户端
 * ----------------------------------------------------------------------------
 * 与小程序共用同一套契约：
 *   1. WebSocket：wss://api.qaxqjt.cn/ws（只推送域版本号）
 *   2. 兜底轮询：每 1000ms 请求 /v1/realtime/version，仅在版本前进时派发
 *   3. 派发自定义事件：
 *        window.dispatchEvent(new CustomEvent('qax:realtime', { detail: { domain, version } }))
 *        window.dispatchEvent(new CustomEvent('qax:realtime-status', { detail: { status } }))
 *   4. 页面只需监听事件并重新拉取对应数据，无需关心传输通道
 *
 * 接入：在页面底部引入 <script src="js/realtime.js" defer></script>
 * ========================================================================== */
(function (global) {
  'use strict';

  var DOMAINS = ['config', 'catalog', 'content', 'schedule', 'seat', 'ticket', 'booking'];
  var POLL_INTERVAL = 1000;
  var HEARTBEAT_INTERVAL = 25000;
  var MAX_BACKOFF = 30000;

  var CFG = global.QAXQJT_API_CONFIG || {};
  var versions = {};
  var status = 'closed';
  var started = false;
  var socket = null;
  var retries = 0;
  var pollTimer = null;
  var reconnectTimer = null;
  var heartbeatTimer = null;
  var polling = false;

  function log() {
    if (!global.console || !console.info) return;
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[realtime]');
    console.info.apply(console, args);
  }

  function apiBase() {
    if (typeof global.__QAXQJT_API_BASE__ === 'string' && global.__QAXQJT_API_BASE__) {
      return global.__QAXQJT_API_BASE__.replace(/\/+$/, '');
    }
    try {
      var saved = global.localStorage && global.localStorage.getItem('qaxqjt_api_base_url');
      if (saved) return String(saved).replace(/\/+$/, '');
    } catch (_) {}
    return (global.location && global.location.origin) || '';
  }

  function endpoint() {
    if (typeof CFG.resolveUrl === 'function') {
      try { return CFG.resolveUrl('/v1/realtime/version'); } catch (_) {}
    }
    return apiBase() + '/v1/realtime/version';
  }

  function wsUrl() {
    if (typeof global.__QAXQJT_WS_URL__ === 'string' && global.__QAXQJT_WS_URL__) {
      return global.__QAXQJT_WS_URL__;
    }
    var base = apiBase();
    if (/^https?:\/\//i.test(base)) {
      var bh = base.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0];
      // www 静态站不承载 WS，必须回到 API 域名，避免反复握手失败
      if (!/(^|\.)qaxqjt\.(cn|com)$/i.test(bh) && !/edgeone|pages/i.test(bh)) {
        return base.replace(/^http/i, 'ws').replace(/\/+$/, '') + '/ws';
      }
      return 'wss://api.qaxqjt.cn/ws';
    }
    var host = (global.location && global.location.hostname) || '';
    // 静态站（EdgeOne Pages）不承载 WS，统一回到 API 域名
    if (!host || host === 'localhost' || host === '127.0.0.1' || /edgeone|pages|qaxqjt\.(cn|com)$/i.test(host)) {
      return 'wss://api.qaxqjt.cn/ws';
    }
    return (global.location.protocol === 'https:' ? 'wss://' : 'ws://') + host + '/ws';
  }

  function emitStatus(next) {
    if (status === next) return;
    status = next;
    dispatch('qax:realtime-status', { status: next });
  }

  function dispatch(name, detail) {
    try {
      global.dispatchEvent(new global.CustomEvent(name, { detail: detail }));
    } catch (_) {}
  }

  function maxVersion() {
    var max = 0;
    DOMAINS.forEach(function (d) { if ((versions[d] || 0) > max) max = versions[d] || 0; });
    return max;
  }

  function applyVersions(next) {
    if (!next) return;
    DOMAINS.forEach(function (domain) {
      var value = Number(next[domain] || 0);
      if (!isFinite(value) || value <= (versions[domain] || 0)) return;
      versions[domain] = value;
      log('domain changed', domain, value);
      dispatch('qax:realtime', { domain: domain, version: value, ts: Date.now() });
    });
  }

  function clearTimers() {
    if (pollTimer) clearInterval(pollTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    pollTimer = reconnectTimer = heartbeatTimer = null;
  }

  function isHidden() {
    return typeof document !== 'undefined' && document.hidden === true;
  }

  function connect() {
    if (!started || socket || isHidden()) return;
    if (!global.WebSocket) {
      emitStatus('closed');
      return;
    }
    emitStatus('connecting');
    try {
      socket = new global.WebSocket(wsUrl());
    } catch (err) {
      log('connect failed', err);
      socket = null;
      emitStatus('closed');
      scheduleReconnect();
      return;
    }

    socket.onopen = function () {
      retries = 0;
      emitStatus('open');
      log('websocket open');
      try { socket.send(JSON.stringify({ type: 'sync' })); } catch (_) {}
      heartbeatTimer = setInterval(function () {
        try { socket && socket.send(JSON.stringify({ type: 'ping' })); } catch (_) {}
      }, HEARTBEAT_INTERVAL);
    };

    socket.onmessage = function (event) {
      var msg = null;
      try { msg = JSON.parse(event.data); } catch (_) { return; }
      if (!msg) return;
      if (msg.type === 'hello' || msg.type === 'sync') applyVersions(msg.domains);
      else if (msg.type === 'change') {
        var one = {};
        one[msg.domain] = msg.version;
        applyVersions(one);
      }
    };

    socket.onerror = function () { log('websocket error'); };

    socket.onclose = function () {
      log('websocket closed');
      socket = null;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = null;
      emitStatus('closed');
      scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    if (!started || isHidden()) return;
    var delay = Math.min(MAX_BACKOFF, 1000 * Math.pow(2, retries));
    retries += 1;
    reconnectTimer = setTimeout(connect, delay);
  }

  function pollOnce() {
    if (polling || !started || isHidden()) return;
    polling = true;
    var base = endpoint();
    var url = base + (base.indexOf('?') >= 0 ? '&' : '?') + 'since=' + maxVersion();
    fetch(url, { credentials: 'omit', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var data = j && j.data ? j.data : j;
        if (data && data.domains) applyVersions(data.domains);
      })
      .catch(function () { /* 网络异常静默，下一轮继续 */ })
      .then(function () { polling = false; });
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollOnce, POLL_INTERVAL);
    pollOnce();
  }

  function start() {
    if (started) return;
    started = true;
    connect();
    startPolling();
    log('started');
  }

  /** 前台恢复：started 已为 true 时也必须重启轮询并重连 */
  function resume() {
    started = true;
    connect();
    startPolling();
  }

  function stop() {
    started = false;
    clearTimers();
    if (socket) {
      try { socket.close(); } catch (_) {}
      socket = null;
    }
    emitStatus('closed');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      clearTimers();
      if (socket) { try { socket.close(); } catch (_) {} socket = null; }
      emitStatus('closed');
    } else {
      resume();
    }
  });

  global.QAXQJT_REALTIME = {
    start: start,
    stop: stop,
    getVersions: function () { return JSON.parse(JSON.stringify(versions)); },
    getStatus: function () { return status; }
  };
})(window);
