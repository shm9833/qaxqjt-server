(function () {
  try {
    var s = localStorage.getItem('qaxqjt_admin_session');
    if (!s) { location.replace('login.html'); return; }
    var o = JSON.parse(s);
    if (!o || !o.expiresAt || Date.now() > o.expiresAt) {
      localStorage.removeItem('qaxqjt_admin_session');
      location.replace('login.html'); return;
    }
    var __blk = [];
    try { __blk = JSON.parse(localStorage.getItem('qaxqjt_admin_logout_blacklist') || '[]'); } catch (e) { }
    if (o.id && __blk.some(function (x) { return x && x.id === o.id; })) {
      localStorage.removeItem('qaxqjt_admin_session');
      location.replace('login.html'); return;
    }
  } catch (e) { location.replace('login.html'); }
})();
