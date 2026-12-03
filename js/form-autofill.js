/**
 * 表单自动填写引擎（POC）
 * - 仅填充，不提交（autoSubmit 默认 false，需显式配置才可能触发）
 * - 配置来源：JSON 映射模板（字段选择器 → 值/规则）
 * - 开关：URL 带 ?autofill=1，或 localStorage.qaxqjt_autofill='1'
 * - 通过原生 setter + input/change 事件写入，兼容受控组件；不触发 blur/submit，避免提前触发校验
 */
(function (global) {
  'use strict';

  var DEFAULTS = {
    enabled: true,
    autoSubmit: false,
    // 空值保护：默认跳过空字符串，避免覆盖已有内容（字段/页面可单独覆盖）
    skipEmpty: true,
    ui: { showButton: true, label: '自动填写（测试）' },
    pages: {}
  };

  var config = null;
  var currentPage = null;

  function merge() {
    var out = {};
    for (var i = 0; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) continue;
      for (var k in src) {
        if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
        if (k === 'ui' || k === 'pages') {
          out[k] = Object.assign({}, out[k] || {}, src[k] || {});
        } else {
          out[k] = src[k];
        }
      }
    }
    return out;
  }

  function loadConfig(url) {
    if (!url) return Promise.resolve(config || DEFAULTS);
    return fetch(url, { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .catch(function (e) {
        console.warn('[FormAutofill] 配置加载失败，使用内置默认：', e && e.message);
        return DEFAULTS;
      });
  }

  function waitFor(getter, timeoutMs, intervalMs) {
    return new Promise(function (resolve) {
      var started = Date.now();
      (function tick() {
        var value = null;
        try {
          value = getter();
        } catch (_) {
          value = null;
        }
        if (value) return resolve(value);
        if (Date.now() - started >= timeoutMs) return resolve(null);
        setTimeout(tick, intervalMs || 100);
      })();
    });
  }

  function todayStr() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function resolveValue(value) {
    if (value === '{today}') return todayStr();
    if (value === '{now}') return String(Date.now());
    return value;
  }

  function isValidDateStr(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var y = Number(s.slice(0, 4));
    var m = Number(s.slice(5, 7));
    var d = Number(s.slice(8, 10));
    var dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function isHidden(el) {
    if (el.type === 'hidden') return true;
    if (el.offsetParent === null) return true;
    var cs = global.getComputedStyle ? global.getComputedStyle(el) : null;
    return !!cs && (cs.display === 'none' || cs.visibility === 'hidden');
  }

  function setNativeValue(el, value) {
    var proto =
      el.tagName === 'TEXTAREA'
        ? global.HTMLTextAreaElement && global.HTMLTextAreaElement.prototype
        : global.HTMLInputElement && global.HTMLInputElement.prototype;
    var desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function fillOne(node, field, pageCfg) {
    var type = field.type || 'text';
    var raw = resolveValue(field.value);
    var value = raw === undefined || raw === null ? '' : String(raw);

    if (node.disabled || node.readOnly) return 'skipped';
    if (type === 'hidden' && !field.includeHidden) return 'skipped';
    if (type !== 'hidden' && isHidden(node)) return 'hidden';

    // 空值保护：字段 > 页面 > 全局，默认跳过空串（checkbox 不受影响）
    var skipEmpty =
      field.skipEmpty !== undefined
        ? !!field.skipEmpty
        : pageCfg && pageCfg.skipEmpty !== undefined
          ? !!pageCfg.skipEmpty
          : config.skipEmpty !== false;
    if (skipEmpty && type !== 'checkbox' && type !== 'radio' && value.trim() === '') return 'skipped';

    // 超长截断：显式 maxLength 优先，其次遵循控件自身的 maxlength
    var truncated = false;
    if (type !== 'select' && type !== 'checkbox' && type !== 'radio' && type !== 'date') {
      var limit = Number(field.maxLength) > 0 ? Number(field.maxLength) : node.maxLength > 0 ? node.maxLength : 0;
      if (limit > 0 && value.length > limit) {
        value = value.slice(0, limit);
        truncated = true;
      }
    }

    if (type === 'select') {
      var matched = false;
      for (var i = 0; i < node.options.length; i++) {
        if (node.options[i].value === value) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        for (var j = 0; j < node.options.length; j++) {
          if ((node.options[j].textContent || '').trim() === value) {
            node.selectedIndex = j;
            matched = true;
            break;
          }
        }
      }
      if (!matched) node.value = value;
      else if (node.value !== value) node.value = value;
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.dispatchEvent(new Event('change', { bubbles: true }));
      return 'filled';
    }

    if (type === 'checkbox') {
      node.checked = field.checked !== false;
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.dispatchEvent(new Event('change', { bubbles: true }));
      return 'filled';
    }

    if (type === 'radio') {
      node.checked = node.value === value;
      if (node.checked) {
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
        return 'filled';
      }
      return 'skipped';
    }

    if (type === 'date') {
      var date = value;
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        var d = new Date(date);
        if (!isNaN(d.getTime())) {
          date =
            d.getFullYear() +
            '-' +
            String(d.getMonth() + 1).padStart(2, '0') +
            '-' +
            String(d.getDate()).padStart(2, '0');
        }
      }
      // 非法日期不写入，避免浏览器静默清空原值；由汇总/提示告知用户
      if (date !== '' && !isValidDateStr(date)) return 'invalid';
      setNativeValue(node, date);
      return 'filled';
    }

    setNativeValue(node, value);
    return truncated ? 'truncated' : 'filled';
  }

  function showToast(text, durationMs) {
    var old = document.getElementById('qaxqjt-autofill-toast');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var tip = document.createElement('div');
    tip.id = 'qaxqjt-autofill-toast';
    tip.textContent = text;
    tip.style.cssText =
      'position:fixed;right:24px;bottom:84px;z-index:2147483000;background:#0f172a;color:#fff;' +
      'padding:10px 16px;border-radius:10px;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.28);';
    document.body.appendChild(tip);
    setTimeout(function () {
      if (tip.parentNode) tip.parentNode.removeChild(tip);
    }, durationMs || 2600);
  }

  async function fill(pageKey) {
    var key = pageKey || currentPage;
    if (!config) return { error: 'not-initialized' };
    if (config.enabled === false) return { skipped: 'disabled' };
    var page = config.pages && config.pages[key];
    if (!page) return { error: 'page-not-configured', page: key };

    var root = await waitFor(
      function () {
        return document.querySelector(page.root || 'body');
      },
      page.waitMs || 3000,
      100
    );
    if (!root) return { error: 'root-not-found', page: key, root: page.root };

    var summary = { page: key, filled: 0, skipped: 0, missing: 0, hidden: 0, truncated: 0, invalid: 0, details: [] };
    var fields = page.fields || [];
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      var selector = f.selector;
      var nodes = await waitFor(
        function () {
          var list = selector ? root.querySelectorAll(selector) : [];
          return list && list.length ? list : null;
        },
        f.waitMs || page.waitMs || 1500,
        100
      );
      if (!nodes) {
        summary.missing++;
        summary.details.push({ selector: selector, status: 'missing' });
        continue;
      }
      var status = 'skipped';
      for (var n = 0; n < nodes.length; n++) {
        var one = fillOne(nodes[n], f, page);
        if (one === 'filled' || one === 'truncated') {
          nodes[n].setAttribute('data-autofilled', '1');
          status = one;
          break;
        }
        if (one === 'hidden') status = 'hidden';
        else if (one === 'invalid') status = 'invalid';
        else if (one === 'skipped' && status === 'skipped') status = 'skipped';
      }
      if (status === 'filled' || status === 'truncated') summary.filled++;
      else if (status === 'hidden') summary.hidden++;
      else if (status === 'invalid') summary.invalid++;
      else summary.skipped++;
      if (status === 'truncated') summary.truncated++;
      summary.details.push({ selector: selector, status: status });
    }

    // 仅当显式开启 autoSubmit（页面级可覆盖）且表单通过原生校验时才提交；默认关闭
    var autoSubmit = config.autoSubmit === true && page.autoSubmit !== false;
    if (autoSubmit) {
      var form = root.tagName === 'FORM' ? root : root.querySelector('form');
      if (form && form.checkValidity && form.checkValidity()) {
        form.requestSubmit ? form.requestSubmit() : form.submit();
      } else {
        console.warn('[FormAutofill] autoSubmit 已开启，但表单未通过校验，已跳过提交');
      }
    }
    return summary;
  }

  function report(summary) {
    if (summary && summary.filled !== undefined) {
      var text = '已填充 ' + summary.filled + ' 项，跳过 ' + (summary.skipped + summary.hidden) + ' 项，缺失 ' + summary.missing + ' 项';
      if (summary.truncated) text += '，超长截断 ' + summary.truncated + ' 项';
      if (summary.invalid) text += '，日期格式无效 ' + summary.invalid + ' 项（已保留原值）';
      showToast(text, summary.truncated || summary.invalid ? 4600 : 2600);
      if (summary.invalid) {
        var bad = (summary.details || []).filter(function (d) {
          return d.status === 'invalid';
        });
        console.warn('[FormAutofill] 日期格式无效，已跳过：', bad);
      }
      console.info('[FormAutofill]', summary);
    } else {
      showToast('自动填写未执行：' + ((summary && (summary.error || summary.skipped)) || 'unknown'));
    }
  }

  function mountButton() {
    if (document.getElementById('qaxqjt-autofill-btn')) return;
    if (!config || !config.ui || config.ui.showButton === false) return;
    var btn = document.createElement('button');
    btn.id = 'qaxqjt-autofill-btn';
    btn.type = 'button';
    btn.textContent = config.ui.label || '自动填写（测试）';
    // 后台各页的 SuperPatch / DeadButtonFallback 在 document 捕获阶段会拦截所有未标记按钮并
    // stopPropagation（如 content.html 的其它按钮兜底分支），导致浮动按钮点击失效。
    // 本按钮已自行绑定 click，标记为「已绑定」让这些兜底逻辑跳过。
    btn.__superPatchBound = 1;
    btn.__bindDone = 1;
    btn.__ctE2Done = 1;
    btn.__deadBtnChecked = 1;
    btn.setAttribute('data-autofill-skip', '1');
    btn.style.cssText =
      'position:fixed;right:24px;bottom:24px;z-index:2147483000;background:#8b0000;color:#ffe8b0;' +
      'border:1px solid #6b0000;border-radius:10px;padding:10px 16px;font-size:14px;cursor:pointer;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.3);';
    btn.addEventListener('click', function () {
      fill().then(report);
    });
    document.body.appendChild(btn);
  }

  function autoInit(options) {
    options = options || {};
    var query = new URLSearchParams(global.location.search);
    var enabled =
      query.get('autofill') === '1' ||
      (global.localStorage && global.localStorage.getItem('qaxqjt_autofill') === '1');
    if (!enabled) return Promise.resolve({ skipped: 'switch-off' });
    return loadConfig(options.configUrl).then(function (loaded) {
      config = merge(DEFAULTS, loaded || {}, options.config || {});
      currentPage = options.page || null;
      if (config.enabled === false) return { skipped: 'disabled' };
      mountButton();
      if (query.get('autofillRun') === '1') return fill();
      return { ready: true };
    });
  }

  function init(options) {
    options = options || {};
    config = merge(DEFAULTS, options.config || {});
    currentPage = options.page || null;
    if (config.enabled !== false && options.mountButton) mountButton();
    return config;
  }

  global.FormAutofill = {
    autoInit: autoInit,
    init: init,
    fill: fill,
    getConfig: function () {
      return config;
    }
  };
})(window);
