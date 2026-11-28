/* 代码自动补全 · 后台页面接入初始化
 * 用法一（静态声明）：<textarea data-code-autocomplete="html"></textarea>
 *   取值：js / html / css / auto（缺省 auto，自动识别）
 * 用法二（动态元素）：window.mountCodeAutocomplete(el, 'js')
 * 依赖：js/autocomplete.js（提供 window.CodeAutocomplete）
 */
(function (global) {
  'use strict';

  var mounted = [];

  function mount(el, lang) {
    if (!el || el.__qacInstance || !global.CodeAutocomplete) return null;
    var instance = new global.CodeAutocomplete(el, {
      language: lang || el.getAttribute('data-code-autocomplete') || 'auto',
      maxItems: 10
    });
    el.__qacInstance = instance;
    mounted.push(instance);
    return instance;
  }

  function scan(root) {
    var scope = root || document;
    var nodes = scope.querySelectorAll('[data-code-autocomplete]');
    for (var i = 0; i < nodes.length; i++) {
      mount(nodes[i]);
    }
    return nodes.length;
  }

  function boot() {
    scan(document);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  global.mountCodeAutocomplete = mount;
  global.scanCodeAutocomplete = scan;
  global.codeAutocompleteInstances = mounted;
})(window);
