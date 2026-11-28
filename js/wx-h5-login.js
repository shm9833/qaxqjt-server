/*!
 * 秦安县秦剧团 H5 微信登录桥（客户态 JWT）
 *
 * 【当前状态：自动登录已停用，页面请勿再引入本脚本】
 * 当前公众号为个人主体订阅号，无法微信认证，不具备「网页授权获取用户基本信息」权限
 * （该权限仅对认证服务号开放），因此 /v1/ticket/public/wx-oauth/url 会稳定返回 503
 * WX_MP_NOT_CONFIGURED。微信身份统一改走小程序登录（WXPAY_APPID/WXPAY_APP_SECRET 的
 * code2Session 链路）；booking.html / self-order.html 继续使用手机号查单与下单，不依赖本脚本。
 *
 * 接口与代码保留，供未来主体升级为“企业认证服务号”后启用；届时还需在公众号后台配置
 * “网页授权域名”，并在系统设置填入 WX_MP_APPID / WX_MP_APP_SECRET，再恢复下方的 boot() 调用。
 * 在此之前不要恢复自动调用，避免微信内每次进页都打一次必然失败的 oauth 请求。
 *
 * 页面可主动调用 window.WxH5Login.login() / me() / logout() / user()（手动触发时才请求）。
 */
(function (global) {
  'use strict';

  // 同源 /api（nginx 反代后端 3001），避免跨域被浏览器拦截
  var API = '/api';
  var TK = 'ticket_token';
  var UK = 'ticket_wx_user';
  var GK = 'wx_oauth_guard';

  function store(k, v) {
    try { localStorage.setItem(k, v); } catch (e) {}
  }
  function read(k) {
    try { return localStorage.getItem(k) || ''; } catch (e) { return ''; }
  }
  function drop(k) {
    try { localStorage.removeItem(k); } catch (e) {}
  }
  function ss(k, v) {
    try {
      if (v === undefined) return sessionStorage.getItem(k) || '';
      sessionStorage.setItem(k, v);
    } catch (e) {}
    return '';
  }

  function isWechat() {
    return /MicroMessenger/i.test(navigator.userAgent || '');
  }

  function token() {
    return read(TK);
  }

  function user() {
    try { return JSON.parse(read(UK) || 'null'); } catch (e) { return null; }
  }

  function cleanHash() {
    try {
      var u = location.pathname + location.search;
      history.replaceState(null, '', u);
    } catch (e) {}
  }

  /* 读取回调 hash：成功落 token；失败记录错误，避免死循环 */
  function consumeHash() {
    var h = String(location.hash || '').replace(/^#/, '');
    if (!h) return null;
    var q = {};
    h.split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) q[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1));
    });
    if (q.wx_token) {
      store(TK, q.wx_token);
      if (q.wx_openid) store('ticket_openid', q.wx_openid);
      ss(GK, '');
      cleanHash();
      return { ok: true };
    }
    if (q.wx_error) {
      drop(TK);
      ss(GK, String(Date.now()));
      cleanHash();
      return { ok: false, error: q.wx_error };
    }
    return null;
  }

  function request(path, opt) {
    opt = opt || {};
    var headers = opt.headers || {};
    var t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(API + path, {
      method: opt.method || 'GET',
      headers: headers,
      body: opt.body
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (j) {
        if (!r.ok) {
          var err = new Error((j && j.error && j.error.message) || ('HTTP ' + r.status));
          err.code = (j && j.error && j.error.code) || 'HTTP_' + r.status;
          err.status = r.status;
          throw err;
        }
        return j;
      });
    });
  }

  /* 会话校验：成功刷新本地用户缓存，401 清除 token */
  function me() {
    if (!token()) return Promise.reject(new Error('NO_SESSION'));
    return request('/v1/ticket/public/wx-me').then(function (res) {
      var u = (res && res.data && res.data.user) || null;
      if (u) store(UK, JSON.stringify(u));
      return u;
    }).catch(function (err) {
      if (err && err.status === 401) {
        drop(TK);
        drop(UK);
      }
      throw err;
    });
  }

  /* 发起授权：base 静默、userinfo 弹授权页可拿昵称头像 */
  function login(scope) {
    var redirect = location.href.split('#')[0];
    return request(
      '/v1/ticket/public/wx-oauth/url?scope=' + encodeURIComponent(scope || 'snsapi_userinfo') +
        '&redirect=' + encodeURIComponent(redirect)
    ).then(function (res) {
      var url = res && res.data && res.data.url;
      if (!url) throw new Error('NO_AUTHORIZE_URL');
      location.replace(url);
    });
  }

  function logout() {
    drop(TK);
    drop(UK);
    drop('ticket_openid');
    return Promise.resolve();
  }

  /* 自动流程：回调落 token → 校验会话；微信内无会话 → 静默授权 */
  function auto() {
    var hit = consumeHash();
    var guard = ss(GK);
    if (guard) {
      // 1 分钟内授权失败过，本轮不再自动跳转，避免回环
      if (Date.now() - Number(guard) < 60000) return Promise.resolve(null);
      ss(GK, '');
    }
    if (token()) {
      return me().catch(function () { return null; });
    }
    if (!isWechat()) return Promise.resolve(null);
    ss(GK, String(Date.now()));
    return login('snsapi_base').catch(function () {
      // 保留 guard：60s 内同标签页后续页面不再重复发起，避免每次加载都失败
      return null;
    });
  }

  global.WxH5Login = {
    isWechat: isWechat,
    token: token,
    user: user,
    me: me,
    login: login,
    logout: logout,
    auto: auto,
    ready: null
  };

  function boot() {
    global.WxH5Login.ready = auto();
  }

  /*
   * 自动登录入口已按“放弃公众号网页授权”决策停用：
   * 个人主体订阅号无网页授权权限，boot() 会在微信内每次进页触发一次必然 503 的
   * /v1/ticket/public/wx-oauth/url 请求。仅保留手动 login() 能力，不再自动执行。
   * 未来升级为企业认证服务号并完成配置后，再恢复以下调用。
   */
  // if (document.readyState === 'loading') {
  //   document.addEventListener('DOMContentLoaded', boot);
  // } else {
  //   boot();
  // }
})(window);
