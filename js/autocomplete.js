/**
 * 上下文感知代码自动补全组件（零依赖、纯本地）
 * 支持 JavaScript / HTML / CSS 三种语言
 *
 * 用法：
 *   const ac = new CodeAutocomplete(textarea, {
 *     language: 'js',        // 'js' | 'html' | 'css' | 'auto'
 *     maxItems: 12,
 *     onStats: function (info) { ... }   // { elapsed, count, prefix }
 *   });
 *   ac.setLanguage('css');
 *   ac.destroy();
 *
 * 快捷键：Ctrl+Space 手动触发 / Tab 或 Enter 选中 / Esc 取消 / ↑↓ 切换
 */
(function (global) {
  'use strict';

  /* ---------------------------------------------------------------- 类型定义 */

  var TYPES = {
    keyword: { text: '关键字', base: 62 },
    snippet: { text: '片段', base: 70 },
    variable: { text: '变量', base: 80 },
    function: { text: '函数', base: 78 },
    tag: { text: '标签', base: 74 },
    attribute: { text: '属性', base: 74 },
    property: { text: '属性', base: 74 },
    value: { text: '取值', base: 56 },
    member: { text: '成员', base: 76 }
  };

  /* ---------------------------------------------------------------- JS 词典 */

  var JS_KEYWORDS = [
    ['const', '声明块级作用域常量，初始化后不可重新赋值'],
    ['let', '声明块级作用域变量，可重新赋值'],
    ['var', '声明函数作用域变量（旧语法，建议改用 let/const）'],
    ['function', '声明函数'],
    ['return', '结束函数执行并返回指定值'],
    ['if', '条件判断'],
    ['else', 'if 条件不成立时执行'],
    ['for', '循环语句'],
    ['while', '条件为真时循环'],
    ['switch', '多分支选择'],
    ['case', 'switch 分支'],
    ['break', '跳出当前循环或 switch'],
    ['continue', '跳过本次循环剩余逻辑'],
    ['try', '捕获异常的代码块'],
    ['catch', '处理 try 中抛出的异常'],
    ['finally', '无论是否异常都会执行'],
    ['throw', '抛出异常对象'],
    ['new', '调用构造函数创建实例'],
    ['typeof', '返回操作数的类型字符串'],
    ['instanceof', '判断对象是否为某构造函数的实例'],
    ['class', '声明类'],
    ['extends', '类继承'],
    ['super', '调用父类构造函数或方法'],
    ['this', '当前执行上下文对象'],
    ['async', '声明异步函数'],
    ['await', '等待 Promise 结果'],
    ['import', '导入模块'],
    ['export', '导出模块成员'],
    ['null', '空值'],
    ['undefined', '未定义值'],
    ['true', '布尔真'],
    ['false', '布尔假'],
    ['delete', '删除对象属性'],
    ['in', '判断属性是否存在于对象中']
  ];

  var JS_SNIPPETS = [
    ['fori', 'for 经典索引循环', 'for (let i = 0; i < arr.length; i++) {\n  |\n}', '按索引遍历数组，适合需要下标的场景'],
    ['foreach', '数组 forEach 遍历', 'arr.forEach(function (item) {\n  |\n});', '遍历数组元素，无返回值'],
    ['tryc', 'try/catch 异常处理', 'try {\n  |\n} catch (err) {\n  console.error(err);\n}', '捕获同步异常并输出到控制台'],
    ['asyncfn', 'async 函数', 'async function name() {\n  |\n}', '声明异步函数，内部可使用 await'],
    ['fetchjson', 'fetch 请求 JSON', "fetch(url)\n  .then(function (res) { return res.json(); })\n  .then(function (data) {\n    |\n  });", '发起 GET 请求并解析 JSON 响应'],
    ['qs', 'querySelector 选取元素', "const el = document.querySelector('|');", '返回第一个匹配的元素，未找到时为 null'],
    ['on', 'addEventListener 绑定事件', "el.addEventListener('click', function (e) {\n  |\n});", '为元素绑定事件监听器'],
    ['clog', 'console.log 输出', "console.log('|');", '向控制台输出调试信息'],
    ['iife', '立即执行函数', "(function () {\n  'use strict';\n  |\n})();", '创建独立作用域，避免污染全局'],
    ['promise', 'Promise 封装', 'return new Promise(function (resolve, reject) {\n  |\n});', '创建 Promise 实例，手动控制成功/失败']
  ];

  /* ------------------------------------------- 项目约定词典（qaxqjt）
   * 依据：js/api-request.js（QAXQJT_API）、js/api-config.js（QAXQJT_API_CONFIG）、
   *       js/pagination.js（debounce）、后台页通用 showToast；统一 2 空格缩进 + 单引号 + 分号结尾
   */

  // 项目全局 API 符号：默认上下文与成员上下文都可命中
  var PROJECT_JS_SYMBOLS = [
    ['QAXQJT_API.request', 'function', '统一请求入口',
      '项目统一 fetch 封装：QAXQJT_API.request(method, path, opts)，自动注入 Bearer Token，401 自动 refresh',
      "QAXQJT_API.request('GET', '|', {})"],
    ['QAXQJT_API.get', 'function', 'GET 请求',
      '等价于 request(\'GET\', path, opts)；路径建议取自 QAXQJT_API_CONFIG.PATHS',
      "QAXQJT_API.get('|').then(function (res) {\n  \n});"],
    ['QAXQJT_API.post', 'function', 'POST 请求',
      '等价于 request(\'POST\', path, { body })',
      "QAXQJT_API.post('|', {}).then(function (res) {\n  \n});"],
    ['QAXQJT_API.put', 'function', 'PUT 请求',
      '等价于 request(\'PUT\', path, { body })',
      "QAXQJT_API.put('|', {}).then(function (res) {\n  \n});"],
    ['QAXQJT_API.patch', 'function', 'PATCH 请求',
      '等价于 request(\'PATCH\', path, { body })',
      "QAXQJT_API.patch('|', {}).then(function (res) {\n  \n});"],
    ['QAXQJT_API.del', 'function', 'DELETE 请求',
      '等价于 request(\'DELETE\', path, opts)',
      "QAXQJT_API.del('|').then(function (res) {\n  \n});"],
    ['QAXQJT_API_CONFIG.resolveUrl', 'function', '拼接 API 地址',
      '把相对路径解析为最终地址（页面注入变量 > localStorage > /api > 本机 3001），业务脚本禁止硬编码 URL',
      "QAXQJT_API_CONFIG.resolveUrl('|')"],
    ['QAXQJT_API_CONFIG.getAccessToken', 'function', '读取登录 Token',
      '返回当前 accessToken，未登录返回空字符串',
      'QAXQJT_API_CONFIG.getAccessToken()'],
    ['QAXQJT_API_CONFIG.PATHS', 'variable', '接口路径常量表',
      '后端路径常量，如 PATHS.ORDERS、PATHS.ACCOUNTS_BY_ID(id)，避免手写 /v1/...',
      'QAXQJT_API_CONFIG.PATHS.'],
    ['QAXQJT_API_CONFIG.STORAGE_KEYS', 'variable', 'localStorage 键常量',
      '存储键常量：API_BASE / ACCESS_TOKEN / REFRESH_TOKEN / CURRENT_USER / FALLBACK_MODE',
      'QAXQJT_API_CONFIG.STORAGE_KEYS.'],
    ['__QAXQJT_API_BASE__', 'variable', '页面注入的 API 基址',
      'window.__QAXQJT_API_BASE__，由 EdgeOne Pages / Nginx SSI 在页面注入，优先级最高',
      'window.__QAXQJT_API_BASE__'],
    ['showToast', 'function', '统一轻提示',
      '项目通用提示函数 showToast(msg, type)，type 取 success / error / warn / info',
      "showToast('|', 'success');"],
    ['debounce', 'function', '防抖',
      'debounce(fn, delay)：高频事件（输入、滚动、resize）包装后再执行',
      'debounce(function () {\n  |\n}, 300)'],
    ['escapeHtml', 'function', 'HTML 转义',
      '插入用户内容到 innerHTML 前转义，防止 XSS',
      'escapeHtml(text)']
  ];

  // 项目风格代码片段：函数表达式 + 单引号 + 分号，与现有页面脚本保持一致
  var PROJECT_JS_SNIPPETS = [
    ['qaxiife', '项目 IIFE 模块', "(function (global) {\n  'use strict';\n\n  |\n})(typeof window !== 'undefined' ? window : this);", '项目脚本统一外层：严格模式 + 局部作用域，避免污染全局'],
    ['qaxbind', '事件绑定', "el.addEventListener('click', function (e) {\n  |\n});", '项目统一用 addEventListener 绑定，不使用 onclick 属性'],
    ['qaxel', '按 id 取元素', "var el = document.getElementById('|');", '项目后台页最常见的取元素写法'],
    ['qaxtoast', '轻提示调用', "showToast('|', 'success');", '统一提示，禁止直接 alert'],
    ['qaxreq', '接口请求 + 错误提示', "QAXQJT_API.get('|')\n  .then(function (res) {\n    \n  })\n  .catch(function (err) {\n    showToast(err.message, 'error');\n  });", '带统一错误提示的请求模板，符合项目响应包 { ok, data, meta }'],
    ['qaxdeb', '防抖包装', 'var handler = debounce(function () {\n  |\n}, 300);', '输入框实时搜索等高频场景统一加防抖'],
    ['qaxstore', '读取登录态存储', "var token = localStorage.getItem('qaxqjt_access_token');", '存储键使用 qaxqjt_ 前缀常量，避免拼写漂移']
  ];

  // 项目对象成员（输入 QAXQJT_API. / QAXQJT_API_CONFIG. 时命中）
  var PROJECT_API_MEMBERS = [
    ['request', '统一请求入口（method, path, opts）', "QAXQJT_API.request('GET', path, {})"],
    ['get', 'GET 请求', "QAXQJT_API.get(path)"],
    ['post', 'POST 请求', "QAXQJT_API.post(path, body)"],
    ['put', 'PUT 请求', "QAXQJT_API.put(path, body)"],
    ['patch', 'PATCH 请求', "QAXQJT_API.patch(path, body)"],
    ['del', 'DELETE 请求', "QAXQJT_API.del(path)"],
    ['me', '当前登录用户', 'QAXQJT_API.me()'],
    ['login', '登录', 'QAXQJT_API.login(username, password, captcha, captchaId)'],
    ['logout', '退出登录', 'QAXQJT_API.logout()'],
    ['getCaptcha', '获取图形验证码', 'QAXQJT_API.getCaptcha()'],
    ['isNetworkHealthy', '后端连通性状态', 'QAXQJT_API.isNetworkHealthy()']
  ];

  var PROJECT_CONFIG_MEMBERS = [
    ['resolveUrl', '相对路径转最终地址', 'QAXQJT_API_CONFIG.resolveUrl(path)'],
    ['getAccessToken', '读取 accessToken', 'QAXQJT_API_CONFIG.getAccessToken()'],
    ['setAccessToken', '写入 accessToken', 'QAXQJT_API_CONFIG.setAccessToken(token)'],
    ['getRefreshToken', '读取 refreshToken', 'QAXQJT_API_CONFIG.getRefreshToken()'],
    ['getCurrentUser', '读取当前用户', 'QAXQJT_API_CONFIG.getCurrentUser()'],
    ['clearAuth', '清空登录态', 'QAXQJT_API_CONFIG.clearAuth()'],
    ['isFallbackMode', '是否离线降级', 'QAXQJT_API_CONFIG.isFallbackMode()'],
    ['PATHS', '接口路径常量表', 'QAXQJT_API_CONFIG.PATHS'],
    ['STORAGE_KEYS', '存储键常量表', 'QAXQJT_API_CONFIG.STORAGE_KEYS'],
    ['BASE', '当前 API 基址', 'QAXQJT_API_CONFIG.BASE']
  ];

  var JS_MEMBERS = {
    document: [
      ['getElementById', '按 id 获取元素', 'document.getElementById(id)'],
      ['querySelector', '返回首个匹配元素', 'document.querySelector(sel)'],
      ['querySelectorAll', '返回全部匹配元素（NodeList）', 'document.querySelectorAll(sel)'],
      ['createElement', '创建元素节点', 'document.createElement(tag)'],
      ['addEventListener', '绑定文档级事件', "document.addEventListener('click', fn)"],
      ['body', '文档 body 元素', 'document.body'],
      ['head', '文档 head 元素', 'document.head'],
      ['documentElement', '文档根元素 html', 'document.documentElement'],
      ['readyState', '文档加载状态', 'document.readyState'],
      ['cookie', '读写 Cookie 字符串', 'document.cookie']
    ],
    window: [
      ['addEventListener', '绑定窗口事件', "window.addEventListener('resize', fn)"],
      ['location', '地址栏信息对象', 'window.location'],
      ['localStorage', '本地持久化存储', 'window.localStorage'],
      ['sessionStorage', '会话级存储', 'window.sessionStorage'],
      ['setTimeout', '延迟执行一次', 'window.setTimeout(fn, ms)'],
      ['setInterval', '周期性执行', 'window.setInterval(fn, ms)'],
      ['innerWidth', '视口宽度（含滚动条）', 'window.innerWidth'],
      ['scrollTo', '滚动到指定位置', 'window.scrollTo(x, y)']
    ],
    console: [
      ['log', '输出普通信息', "console.log(msg)"],
      ['warn', '输出警告', "console.warn(msg)"],
      ['error', '输出错误', "console.error(msg)"],
      ['info', '输出提示信息', "console.info(msg)"],
      ['table', '以表格形式输出对象数组', "console.table(list)"],
      ['time', '开始计时', "console.time('tag')"],
      ['timeEnd', '结束计时并输出耗时', "console.timeEnd('tag')"]
    ],
    JSON: [
      ['parse', '字符串转对象', 'JSON.parse(text)'],
      ['stringify', '对象转字符串', 'JSON.stringify(obj)']
    ],
    Math: [
      ['round', '四舍五入取整', 'Math.round(num)'],
      ['floor', '向下取整', 'Math.floor(num)'],
      ['ceil', '向上取整', 'Math.ceil(num)'],
      ['random', '0~1 随机数', 'Math.random()'],
      ['abs', '绝对值', 'Math.abs(num)'],
      ['max', '最大值', 'Math.max(a, b)'],
      ['min', '最小值', 'Math.min(a, b)'],
      ['pow', '幂运算', 'Math.pow(base, exp)']
    ],
    Object: [
      ['keys', '返回自身可枚举键数组', 'Object.keys(obj)'],
      ['values', '返回自身可枚举值数组', 'Object.values(obj)'],
      ['assign', '浅合并对象', 'Object.assign(target, source)'],
      ['entries', '返回键值对数组', 'Object.entries(obj)']
    ],
    Array: [
      ['isArray', '判断是否为数组', 'Array.isArray(value)'],
      ['from', '类数组转数组', 'Array.from(list)']
    ],
    Promise: [
      ['all', '等待全部完成', 'Promise.all(list)'],
      ['race', '取最先完成的结果', 'Promise.race(list)'],
      ['resolve', '返回成功态 Promise', 'Promise.resolve(value)'],
      ['reject', '返回失败态 Promise', 'Promise.reject(err)']
    ],
    localStorage: [
      ['getItem', '读取字符串值', "localStorage.getItem('key')"],
      ['setItem', '写入字符串值', "localStorage.setItem('key', value)"],
      ['removeItem', '删除指定键', "localStorage.removeItem('key')"],
      ['clear', '清空全部存储', 'localStorage.clear()']
    ],
    // 项目 DOM 普遍使用 data-* 驱动交互，dataset 成员按实际键名给出
    dataset: [
      ['id', '数据行 id', 'dataset.id'],
      ['role', '角色标记', 'dataset.role'],
      ['key', '素材键', 'dataset.key'],
      ['action', '动作类型', 'dataset.action'],
      ['status', '状态值', 'dataset.status'],
      ['toggle', '交互开关', 'dataset.toggle'],
      ['reveal', '入场动画标记', 'dataset.reveal'],
      ['page', '分页值', 'dataset.page']
    ]
  };

  var JS_INSTANCE_MEMBERS = [
    ['addEventListener', '绑定事件', "el.addEventListener('click', fn)"],
    ['querySelector', '查找子元素', 'el.querySelector(sel)'],
    ['querySelectorAll', '查找全部子元素', 'el.querySelectorAll(sel)'],
    ['setAttribute', '设置属性', "el.setAttribute('data-id', id)"],
    ['getAttribute', '读取属性', "el.getAttribute('data-id')"],
    ['classList', '类名操作集合', "el.classList.add('active')"],
    ['dataset', 'data-* 数据集', 'el.dataset.id'],
    ['innerHTML', '内部 HTML 内容', 'el.innerHTML'],
    ['textContent', '纯文本内容', 'el.textContent'],
    ['appendChild', '追加子节点', 'el.appendChild(node)'],
    ['removeChild', '移除子节点', 'el.removeChild(node)'],
    ['remove', '移除自身', 'el.remove()'],
    ['focus', '获取焦点', 'el.focus()'],
    ['blur', '失去焦点', 'el.blur()'],
    ['closest', '向上查找最近匹配祖先', "el.closest('.item')"],
    ['style', '行内样式对象', 'el.style.display'],
    ['value', '表单控件值', 'el.value'],
    ['checked', '复选框选中状态', 'el.checked']
  ];

  var JS_ARRAY_MEMBERS = [
    ['forEach', '遍历元素', 'arr.forEach(function (item) {})'],
    ['map', '映射为新数组', 'arr.map(function (item) { return item; })'],
    ['filter', '过滤数组', 'arr.filter(function (item) { return true; })'],
    ['reduce', '累积计算', 'arr.reduce(function (sum, item) { return sum; }, 0)'],
    ['find', '查找首个匹配项', 'arr.find(function (item) { return true; })'],
    ['includes', '判断是否包含', 'arr.includes(value)'],
    ['join', '拼接为字符串', "arr.join(',')"],
    ['slice', '截取片段', 'arr.slice(start, end)'],
    ['splice', '增删元素', 'arr.splice(start, count)'],
    ['push', '尾部追加', 'arr.push(item)'],
    ['pop', '尾部移除', 'arr.pop()'],
    ['shift', '头部移除', 'arr.shift()'],
    ['unshift', '头部插入', 'arr.unshift(item)'],
    ['indexOf', '查找下标', 'arr.indexOf(value)'],
    ['sort', '排序', 'arr.sort(function (a, b) { return a - b; })'],
    ['some', '是否存在满足项', 'arr.some(function (item) { return true; })'],
    ['every', '是否全部满足', 'arr.every(function (item) { return true; })']
  ];

  /* --------------------------------------------------------------- HTML 词典 */

  var HTML_TAGS = [
    ['div', '块级容器'], ['span', '行内容器'], ['p', '段落'],
    ['a', '超链接'], ['img', '图片'], ['button', '按钮'],
    ['input', '输入控件'], ['textarea', '多行文本域'], ['select', '下拉选择'],
    ['option', '下拉选项'], ['label', '表单标签'], ['form', '表单'],
    ['table', '表格'], ['thead', '表头'], ['tbody', '表体'], ['tr', '表格行'],
    ['th', '表头单元格'], ['td', '表格单元格'], ['ul', '无序列表'], ['ol', '有序列表'],
    ['li', '列表项'], ['section', '区块'], ['header', '页头'], ['footer', '页脚'],
    ['nav', '导航'], ['main', '主体内容'], ['h1', '一级标题'], ['h2', '二级标题'],
    ['h3', '三级标题'], ['script', '脚本'], ['style', '样式'], ['link', '外部资源引用'],
    ['meta', '元信息'], ['template', '模板'], ['iframe', '内嵌框架'], ['canvas', '画布'],
    ['svg', '矢量图形']
  ];

  var HTML_ATTRS = [
    ['class', '元素类名，多个用空格分隔'], ['id', '元素唯一标识'],
    ['style', '行内样式'], ['src', '资源地址'], ['href', '链接地址'],
    ['alt', '图片替代文本'], ['title', '悬停提示'], ['type', '控件类型'],
    ['name', '表单字段名'], ['value', '控件值'], ['placeholder', '占位提示'],
    ['required', '必填（布尔属性）'], ['disabled', '禁用（布尔属性）'],
    ['checked', '选中（布尔属性）'], ['readonly', '只读（布尔属性）'],
    ['colspan', '跨列数'], ['rowspan', '跨行数'], ['target', '打开方式'],
    ['rel', '链接关系'], ['charset', '字符编码'], ['content', '元信息内容'],
    ['lang', '语言代码'], ['role', 'ARIA 角色'], ['aria-label', '无障碍标签'],
    ['data-id', '自定义数据属性'], ['onclick', '点击事件（建议用 addEventListener）'],
    // 项目实际使用的 data-* 约定
    ['data-header', '页头吸顶钩子'], ['data-nav-toggle', '移动端菜单开关'],
    ['data-nav-menu', '导航菜单容器'], ['data-reveal', '滚动进入动画标记'],
    ['data-asset-key', '站点素材可替换键'], ['data-asset-key-bg', '背景图素材可替换键'],
    ['data-toggle', '交互开关标记'], ['loading', '懒加载图片'], ['defer', '脚本延迟执行']
  ];

  var HTML_SNIPPETS = [
    ['divbox', 'div 容器', '<div class="|"></div>', '常用块级容器'],
    ['alink', '超链接', '<a href="|"></a>', '跳转到指定地址'],
    ['imgtag', '图片', '<img src="|" alt="">', '插入图片'],
    ['btntag', '按钮', '<button type="button" class="|"></button>', '普通按钮'],
    ['inputtext', '文本输入框', '<input type="text" name="|">', '单行文本输入'],
    ['formtag', '表单', '<form action="|" method="post"></form>', '表单容器'],
    ['tabletag', '表格骨架', '<table>\n  <thead>\n    <tr><th>|</th></tr>\n  </thead>\n  <tbody></tbody>\n</table>', '带表头的表格']
  ];

  /* ---------------------------------------------------------------- CSS 词典 */

  var CSS_PROPS = [
    ['display', '显示模式：block / flex / grid / none'],
    ['position', '定位方式：relative / absolute / fixed / sticky'],
    ['top', '定位偏移'], ['right', '定位偏移'], ['bottom', '定位偏移'], ['left', '定位偏移'],
    ['width', '宽度'], ['height', '高度'],
    ['min-width', '最小宽度'], ['max-width', '最大宽度'],
    ['margin', '外边距'], ['padding', '内边距'],
    ['border', '边框'], ['border-radius', '圆角'],
    ['background', '背景'], ['background-color', '背景色'], ['background-image', '背景图'],
    ['color', '文字颜色'], ['font-size', '字号'], ['font-family', '字体族'],
    ['font-weight', '字重'], ['line-height', '行高'],
    ['text-align', '水平对齐'], ['text-decoration', '文本装饰'],
    ['letter-spacing', '字间距'], ['white-space', '空白处理'], ['word-break', '断词规则'],
    ['flex', '弹性布局简写'], ['flex-direction', '主轴方向'],
    ['justify-content', '主轴对齐'], ['align-items', '交叉轴对齐'], ['gap', '间距'],
    ['grid-template-columns', '网格列定义'], ['grid-area', '网格区域'],
    ['overflow', '溢出处理'], ['opacity', '不透明度'],
    ['transition', '过渡动画'], ['transform', '形变'], ['box-shadow', '阴影'],
    ['z-index', '层叠顺序'], ['cursor', '鼠标指针样式']
  ];

  var CSS_VALUES = [
    ['flex', '弹性布局'], ['grid', '网格布局'], ['block', '块级'],
    ['inline-block', '行内块'], ['none', '无 / 不显示'],
    ['relative', '相对定位'], ['absolute', '绝对定位'], ['fixed', '固定定位'], ['sticky', '粘性定位'],
    ['center', '居中'], ['space-between', '两端对齐'], ['space-around', '均匀分布'],
    ['column', '纵向'], ['row', '横向'],
    ['hidden', '隐藏溢出'], ['auto', '自动'],
    ['pointer', '手型指针'],
    ['var(--', '引用 CSS 变量']
  ];

  var CSS_AT_RULES = [
    ['@media', '媒体查询'], ['@keyframes', '关键帧动画'],
    ['@supports', '特性检测'], ['@font-face', '自定义字体']
  ];

  var CSS_VARS = [
    ['--primary', '主色（深蓝）'], ['--primary-dark', '主色加深'],
    ['--primary-light', '主色浅调'], ['--secondary', '辅助色'],
    ['--gold', '金色'], ['--gold-dark', '金色加深'], ['--gold-light', '金色浅调'],
    ['--cream', '米白背景'], ['--cream-dark', '米白加深'],
    ['--text-dark', '正文深色'], ['--text-light', '次要文字色'],
    ['--bg-light', '浅背景'], ['--border-light', '浅边框'],
    ['--bamboo', '竹青'], ['--cinnabar', '朱砂'],
    ['--shadow', '标准阴影'], ['--shadow-hover', '悬停阴影'],
    ['--radius', '标准圆角'], ['--radius-lg', '大圆角'],
    ['--transition', '标准过渡']
  ];

  // 项目通用类名（css/style.css 实际存在），用于选择器与 class="" 取值补全
  var PROJECT_CSS_CLASSES = [
    'container', 'section', 'section-header', 'section-title',
    'page-banner', 'btn', 'btn-primary', 'btn-secondary',
    'service-grid', 'service-item', 'pricing-card', 'mp-entry'
  ];

  /* ------------------------------------------------------------ 工具函数 */

  function item(label, type, detail, doc, insert) {
    return {
      label: label,
      type: type,
      detail: detail || '',
      doc: doc || detail || '',
      insert: insert || label
    };
  }

  function fromPairs(list, type, docPrefix) {
    return list.map(function (row) {
      return item(row[0], type, row[1], docPrefix ? docPrefix + row[1] : row[1]);
    });
  }

  /** 子序列模糊匹配，返回 0~1 的匹配质量 */
  function fuzzyScore(label, prefix) {
    if (!prefix) return 0.5;
    var l = label.toLowerCase();
    var p = prefix.toLowerCase();
    if (l === p) return 1;
    if (l.indexOf(p) === 0) return 0.95;
    var idx = l.indexOf(p);
    if (idx > 0) return 0.72;
    var li = 0;
    var gaps = 0;
    for (var pi = 0; pi < p.length; pi++) {
      var found = -1;
      for (var k = li; k < l.length; k++) {
        if (l.charAt(k) === p.charAt(pi)) { found = k; break; }
      }
      if (found < 0) return 0;
      gaps += found - li;
      li = found + 1;
    }
    return Math.max(0.2, 0.55 - gaps * 0.03);
  }

  /** 判断光标是否位于字符串或注释中（行级粗判，足够避免误补全） */
  function inStringOrComment(text, pos, lang) {
    var start = text.lastIndexOf('\n', pos - 1) + 1;
    var line = text.slice(start, pos);
    if (lang === 'js') {
      if (/\/\//.test(line)) return true;
      var single = (line.match(/'/g) || []).length;
      var dbl = (line.match(/"/g) || []).length;
      return single % 2 === 1 || dbl % 2 === 1;
    }
    if (lang === 'css') {
      return /\/\*/.test(line);
    }
    return false;
  }

  /** 从当前缓冲区提取局部符号 */
  function extractSymbols(text, lang) {
    var out = [];
    var seen = {};
    function push(name, type, detail) {
      if (!name || seen[name]) return;
      seen[name] = 1;
      out.push(item(name, type, detail, '当前代码中已定义：' + name));
    }
    if (lang === 'js') {
      var re = /(?:function\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)|class\s+([A-Za-z_$][\w$]*))/g;
      var m;
      while ((m = re.exec(text))) {
        var name = m[1] || m[2] || m[3];
        push(name, m[1] ? 'function' : 'variable', m[1] ? '当前文件定义的函数' : '当前文件定义的变量');
      }
    } else if (lang === 'html') {
      var idRe = /\bid\s*=\s*"([^"]+)"/g;
      var m2;
      while ((m2 = idRe.exec(text))) push(m2[1], 'variable', '当前页面元素的 id');
      var clsRe = /\bclass\s*=\s*"([^"]+)"/g;
      var m3;
      while ((m3 = clsRe.exec(text))) {
        m3[1].split(/\s+/).forEach(function (c) {
          if (c) push(c, 'value', '当前页面使用的类名');
        });
      }
    } else if (lang === 'css') {
      var selRe = /\.([A-Za-z_][\w-]*)/g;
      var m4;
      while ((m4 = selRe.exec(text))) push(m4[1], 'value', '当前样式表定义的类名');
      var varRe = /(--[\w-]+)\s*:/g;
      var m5;
      while ((m5 = varRe.exec(text))) push(m5[1], 'variable', '当前样式表定义的 CSS 变量');
    }
    return out;
  }

  /** 计算 textarea 光标像素坐标 */
  function caretCoords(textarea) {
    var cs = global.getComputedStyle(textarea);
    var mirror = global.document.createElement('div');
    var props = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight',
      'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent',
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
      'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
      'boxSizing', 'tabSize'];
    props.forEach(function (p) { mirror.style[p] = cs[p]; });
    mirror.style.position = 'absolute';
    mirror.style.visibility = 'hidden';
    mirror.style.top = '0';
    mirror.style.left = '0';
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.overflowWrap = 'break-word';
    mirror.style.width = textarea.clientWidth + 'px';
    mirror.textContent = textarea.value.slice(0, textarea.selectionStart);
    var marker = global.document.createElement('span');
    marker.textContent = '\u200b';
    mirror.appendChild(marker);
    global.document.body.appendChild(mirror);
    var rect = textarea.getBoundingClientRect();
    var coords = {
      left: rect.left + marker.offsetLeft - textarea.scrollLeft,
      top: rect.top + marker.offsetTop - textarea.scrollTop,
      lineHeight: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5 || 18
    };
    global.document.body.removeChild(mirror);
    return coords;
  }

  /* ------------------------------------------------------------ 主组件 */

  function CodeAutocomplete(textarea, options) {
    if (!textarea) throw new Error('CodeAutocomplete: 需要传入 textarea 元素');
    options = options || {};
    this.ta = textarea;
    this.lang = options.language || 'auto';
    this.maxItems = options.maxItems || 12;
    this.onStats = options.onStats || null;
    this.freq = {};
    this.items = [];
    this.active = -1;
    this.open = false;
    this.ctx = null;
    this._buildPopup();
    this._bind();
  }

  CodeAutocomplete.prototype._buildPopup = function () {
    var pop = global.document.createElement('div');
    pop.className = 'qac-pop';
    pop.setAttribute('role', 'listbox');
    pop.hidden = true;
    pop.innerHTML = '<div class="qac-list"></div><div class="qac-doc"></div>';
    global.document.body.appendChild(pop);
    this.pop = pop;
    this.listEl = pop.querySelector('.qac-list');
    this.docEl = pop.querySelector('.qac-doc');
    this._injectStyle();
  };

  CodeAutocomplete.prototype._injectStyle = function () {
    if (global.document.getElementById('qac-style')) return;
    var style = global.document.createElement('style');
    style.id = 'qac-style';
    style.textContent = [
      '.qac-pop{position:fixed;z-index:99999;display:flex;width:520px;max-width:94vw;',
      'background:#fff;border:1px solid #d8dee9;border-radius:8px;',
      'box-shadow:0 12px 32px rgba(15,76,129,.18);overflow:hidden;',
      'font:13px/1.5 "Consolas","Menlo",monospace;color:#1f2d3d}',
      '.qac-pop[hidden]{display:none}',
      '.qac-list{width:60%;max-height:260px;overflow-y:auto;padding:4px 0}',
      '.qac-item{display:flex;align-items:center;gap:8px;padding:5px 10px;cursor:pointer;white-space:nowrap}',
      '.qac-item:hover{background:#f2f6fb}',
      '.qac-item.on{background:#e8f0fa}',
      '.qac-badge{flex:none;font-size:11px;padding:0 5px;border-radius:3px;border:1px solid currentColor;opacity:.85}',
      '.qac-badge.keyword{color:#7c4dff}.qac-badge.snippet{color:#d97706}',
      '.qac-badge.variable{color:#0f766e}.qac-badge.function{color:#1d4ed8}',
      '.qac-badge.tag{color:#be123c}.qac-badge.attribute{color:#9333ea}',
      '.qac-badge.property{color:#0369a1}.qac-badge.value{color:#4d7c0f}',
      '.qac-badge.member{color:#b45309}',
      '.qac-label{overflow:hidden;text-overflow:ellipsis}',
      '.qac-label mark{background:#ffe58f;color:inherit;padding:0}',
      '.qac-detail{margin-left:auto;color:#8492a6;font-size:11px;overflow:hidden;text-overflow:ellipsis}',
      '.qac-doc{width:40%;border-left:1px solid #eef2f7;background:#fafbfd;padding:10px 12px;overflow-y:auto;max-height:260px}',
      '.qac-doc h4{margin:0 0 6px;font-size:13px;color:#0f4c81;word-break:break-all}',
      '.qac-doc p{margin:0 0 8px;font-size:12px;color:#4a5a6a;line-height:1.6}',
      '.qac-doc pre{margin:0;padding:8px;background:#f0f4f9;border-radius:5px;font-size:11px;',
      'color:#22364a;white-space:pre-wrap;word-break:break-all}',
      '.qac-empty{padding:10px 12px;color:#8492a6;font-size:12px}'
    ].join('');
    global.document.head.appendChild(style);
  };

  CodeAutocomplete.prototype._bind = function () {
    var self = this;
    this._onInput = function () { self.refresh(false); };
    this._onKeyDown = function (e) { self._handleKey(e); };
    this._onBlur = function () { global.setTimeout(function () { self.close(); }, 120); };
    this._onScroll = function () { if (self.open) self._place(); };
    this.ta.addEventListener('input', this._onInput);
    this.ta.addEventListener('keydown', this._onKeyDown);
    this.ta.addEventListener('blur', this._onBlur);
    this.ta.addEventListener('click', this._onInput);
    global.addEventListener('resize', this._onScroll);
    global.addEventListener('scroll', this._onScroll, true);
  };

  CodeAutocomplete.prototype.setLanguage = function (lang) {
    this.lang = lang;
    this.refresh(true);
  };

  CodeAutocomplete.prototype.detectLanguage = function () {
    if (this.lang !== 'auto') return this.lang;
    var v = this.ta.value;
    if (/<[a-zA-Z][^>]*>/.test(v)) return 'html';
    if (/[{;]\s*$|^\s*[.#][\w-]+\s*\{/m.test(v)) return 'css';
    return 'js';
  };

  /** 分析上下文，返回 { mode, prefix, replaceFrom, receiver } */
  CodeAutocomplete.prototype._context = function () {
    var ta = this.ta;
    var text = ta.value;
    var pos = ta.selectionStart;
    var lang = this.detectLanguage();
    var lineStart = text.lastIndexOf('\n', pos - 1) + 1;
    var linePrefix = text.slice(lineStart, pos);
    var ctx = { lang: lang, mode: 'default', prefix: '', replaceFrom: pos, receiver: '' };

    if (inStringOrComment(text, pos, lang)) {
      ctx.mode = 'silent';
      return ctx;
    }

    if (lang === 'js') {
      var member = /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.\s*([A-Za-z_$][\w$]*)?$/.exec(linePrefix);
      if (member) {
        var chain = member[1].split('.');
        ctx.mode = 'member';
        ctx.receiver = chain[chain.length - 1];
        ctx.prefix = member[2] || '';
        ctx.replaceFrom = pos - ctx.prefix.length;
        return ctx;
      }
      var word = /([A-Za-z_$][\w$]*)$/.exec(linePrefix);
      ctx.prefix = word ? word[1] : '';
      ctx.replaceFrom = pos - ctx.prefix.length;
      return ctx;
    }

    if (lang === 'html') {
      var attrVal = /([\w:-]+)\s*=\s*"([^"]*)$/.exec(linePrefix) ||
        /([\w:-]+)\s*=\s*'([^']*)$/.exec(linePrefix);
      if (attrVal) {
        ctx.mode = 'attr-value';
        ctx.attr = attrVal[1];
        ctx.prefix = attrVal[2];
        ctx.replaceFrom = pos - ctx.prefix.length;
        return ctx;
      }
      if (/<\/?[a-zA-Z][\w-]*$/.test(linePrefix)) {
        var tag = /<\/?([a-zA-Z][\w-]*)$/.exec(linePrefix);
        ctx.mode = 'tag';
        ctx.prefix = tag[1];
        ctx.replaceFrom = pos - ctx.prefix.length;
        return ctx;
      }
      if (/<[a-zA-Z][\w-]*\s+[^<>]*$/.test(linePrefix)) {
        var attr = /([\w:-]+)$/.exec(linePrefix);
        ctx.mode = 'attr';
        ctx.prefix = attr ? attr[1] : '';
        ctx.replaceFrom = pos - ctx.prefix.length;
        return ctx;
      }
      return ctx;
    }

    if (lang === 'css') {
      var head = text.slice(0, pos);
      var depth = 0;
      for (var i = 0; i < head.length; i++) {
        if (head.charAt(i) === '{') depth++;
        else if (head.charAt(i) === '}') depth = Math.max(0, depth - 1);
      }
      if (/var\(\s*--[\w-]*$/.test(linePrefix)) {
        var v = /(--[\w-]*)$/.exec(linePrefix);
        ctx.mode = 'css-var';
        ctx.prefix = v ? v[1] : '--';
        ctx.replaceFrom = pos - ctx.prefix.length;
        return ctx;
      }
      if (/@[\w-]*$/.test(linePrefix)) {
        ctx.mode = 'at-rule';
        ctx.prefix = linePrefix.slice(linePrefix.lastIndexOf('@') + 1);
        ctx.replaceFrom = pos - ctx.prefix.length;
        return ctx;
      }
      var decl = linePrefix.slice(Math.max(linePrefix.lastIndexOf(';'), linePrefix.lastIndexOf('{')) + 1);
      if (depth > 0 && /:\s*[^;}]*$/.test(decl)) {
        var val = /:\s*([^;}]*)$/.exec(decl);
        ctx.mode = 'css-value';
        ctx.prefix = (val ? val[1] : '').trim();
        ctx.replaceFrom = pos - ctx.prefix.length;
        return ctx;
      }
      var prop = /([\w-]+)$/.exec(linePrefix);
      ctx.mode = depth > 0 ? 'css-prop' : 'css-selector';
      ctx.prefix = prop ? prop[1] : '';
      ctx.replaceFrom = pos - ctx.prefix.length;
      return ctx;
    }

    return ctx;
  };

  /** 依据上下文组装候选集 */
  CodeAutocomplete.prototype._candidates = function (ctx) {
    var lang = ctx.lang;
    var list = [];
    var symbols = extractSymbols(this.ta.value, lang);

    if (lang === 'js') {
      if (ctx.mode === 'member') {
        var bucket = JS_MEMBERS[ctx.receiver] || JS_INSTANCE_MEMBERS;
        if (ctx.receiver === 'QAXQJT_API') bucket = PROJECT_API_MEMBERS;
        else if (ctx.receiver === 'QAXQJT_API_CONFIG') bucket = PROJECT_CONFIG_MEMBERS;
        if (ctx.receiver === 'arr' || ctx.receiver === 'list' || ctx.receiver === 'items') {
          bucket = JS_ARRAY_MEMBERS.concat(JS_INSTANCE_MEMBERS.slice(0, 6));
        }
        bucket.forEach(function (row) {
          list.push(item(row[0], 'member', row[2], row[1] + '（' + row[2] + '）'));
        });
      } else {
        JS_KEYWORDS.forEach(function (row) {
          list.push(item(row[0], 'keyword', '', row[1]));
        });
        JS_SNIPPETS.forEach(function (row) {
          list.push(item(row[0], 'snippet', row[1], row[3], row[2]));
        });
        // 项目既有 API 与风格片段优先展示
        PROJECT_JS_SYMBOLS.forEach(function (row) {
          list.push(item(row[0], row[1], row[2], row[3], row[4]));
        });
        PROJECT_JS_SNIPPETS.forEach(function (row) {
          list.push(item(row[0], 'snippet', row[1], row[3], row[2]));
        });
        symbols.forEach(function (s) { list.push(s); });
      }
      return list;
    }

    if (lang === 'html') {
      if (ctx.mode === 'tag') {
        HTML_TAGS.forEach(function (row) {
          list.push(item(row[0], 'tag', row[1], 'HTML 标签 <' + row[0] + '>：' + row[1]));
        });
      } else if (ctx.mode === 'attr') {
        HTML_ATTRS.forEach(function (row) {
          list.push(item(row[0], 'attribute', row[1], 'HTML 属性：' + row[1]));
        });
      } else if (ctx.mode === 'attr-value') {
        // 属性取值只给取值类候选：页面已有类名/id + 项目通用类名
        symbols.forEach(function (s) { if (s.type === 'value') list.push(s); });
        if (ctx.attr === 'class') {
          PROJECT_CSS_CLASSES.forEach(function (c) {
            list.push(item(c, 'value', '项目通用类名', '项目通用类名 .' + c + '（见 css/style.css）'));
          });
        }
      } else {
        HTML_SNIPPETS.forEach(function (row) {
          list.push(item(row[0], 'snippet', row[1], row[3], row[2]));
        });
        HTML_TAGS.forEach(function (row) {
          list.push(item(row[0], 'tag', row[1], 'HTML 标签 <' + row[0] + '>：' + row[1]));
        });
        symbols.forEach(function (s) { list.push(s); });
      }
      return list;
    }

    if (lang === 'css') {
      if (ctx.mode === 'css-value') {
        CSS_VALUES.forEach(function (row) {
          list.push(item(row[0], 'value', row[1], 'CSS 取值：' + row[1]));
        });
        CSS_VARS.forEach(function (row) {
          list.push(item(row[0], 'variable', row[1], '项目自定义变量：' + row[1]));
        });
      } else if (ctx.mode === 'css-var') {
        CSS_VARS.forEach(function (row) {
          list.push(item(row[0], 'variable', row[1], '项目自定义变量：' + row[1]));
        });
      } else if (ctx.mode === 'at-rule') {
        CSS_AT_RULES.forEach(function (row) {
          list.push(item(row[0], 'keyword', row[1], '@ 规则：' + row[1]));
        });
      } else if (ctx.mode === 'css-prop') {
        CSS_PROPS.forEach(function (row) {
          list.push(item(row[0], 'property', row[1], 'CSS 属性：' + row[1]));
        });
      } else if (ctx.mode === 'css-selector') {
        // 选择器位置不给属性，只给类名（当前文件 + 项目通用类名）
        symbols.forEach(function (s) {
          if (s.type === 'value') list.push(s);
        });
        PROJECT_CSS_CLASSES.forEach(function (c) {
          list.push(item(c, 'value', '项目通用类名', '选择器 .' + c + '（见 css/style.css）'));
        });
      } else {
        symbols.forEach(function (s) { list.push(s); });
        CSS_PROPS.forEach(function (row) {
          list.push(item(row[0], 'property', row[1], 'CSS 属性：' + row[1]));
        });
        CSS_AT_RULES.forEach(function (row) {
          list.push(item(row[0], 'keyword', row[1], '@ 规则：' + row[1]));
        });
      }
      return list;
    }

    return list;
  };

  CodeAutocomplete.prototype._rank = function (candidates, prefix) {
    var freq = this.freq;
    var scored = [];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      var q = fuzzyScore(c.label, prefix);
      if (q <= 0) continue;
      var type = TYPES[c.type] || TYPES.keyword;
      var score = type.base + q * 30;
      if (freq[c.label]) score += Math.min(12, freq[c.label] * 2);
      if (q === 1) score += 10;
      scored.push({ it: c, score: score, q: q });
    }
    scored.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return a.it.label.length - b.it.label.length;
    });
    return scored.slice(0, this.maxItems);
  };

  CodeAutocomplete.prototype.refresh = function (force) {
    var t0 = global.performance && global.performance.now ? global.performance.now() : Date.now();
    var ctx = this._context();
    this.ctx = ctx;

    if (this._suppress) { this._suppress = false; this.close(); return; }
    if (ctx.mode === 'silent' && !force) { this.close(); return; }

    // 成员/标签/属性这几类上下文即使还没有输入也应立即给出建议
    var eagerModes = { member: 1, tag: 1, attr: 1, 'attr-value': 1, 'css-selector': 1 };
    var hasTrigger = force || ctx.prefix.length > 0 || eagerModes[ctx.mode] === 1;
    if (!hasTrigger) { this.close(); return; }

    var all = this._candidates(ctx);
    var ranked = this._rank(all, ctx.prefix);
    var elapsed = (global.performance && global.performance.now ? global.performance.now() : Date.now()) - t0;

    if (this.onStats) {
      this.onStats({ elapsed: elapsed, count: ranked.length, prefix: ctx.prefix, mode: ctx.mode });
    }
    if (!ranked.length) { this.close(); return; }

    this.items = ranked.map(function (r) { return r.it; });
    this.matches = ranked.map(function (r) { return r.q; });
    this.active = 0;
    this._render(ctx.prefix);
    this._place();
    this.open = true;
    this.pop.hidden = false;
  };

  CodeAutocomplete.prototype._render = function (prefix) {
    var self = this;
    var html = '';
    for (var i = 0; i < this.items.length; i++) {
      var it = this.items[i];
      var type = TYPES[it.type] || TYPES.keyword;
      html += '<div class="qac-item' + (i === 0 ? ' on' : '') + '" role="option" data-i="' + i + '">' +
        '<span class="qac-badge ' + it.type + '">' + type.text + '</span>' +
        '<span class="qac-label">' + this._highlight(it.label, prefix) + '</span>' +
        '<span class="qac-detail">' + (it.detail || '') + '</span>' +
        '</div>';
    }
    this.listEl.innerHTML = html;
    this.listEl.querySelectorAll('.qac-item').forEach(function (el) {
      el.addEventListener('mousedown', function (e) {
        e.preventDefault();
        self.active = parseInt(el.getAttribute('data-i'), 10);
        self.accept();
      });
    });
    this._renderDoc();
  };

  CodeAutocomplete.prototype._highlight = function (label, prefix) {
    if (!prefix) return label;
    var i = label.toLowerCase().indexOf(prefix.toLowerCase());
    if (i < 0) return label;
    return label.slice(0, i) + '<mark>' + label.slice(i, i + prefix.length) + '</mark>' + label.slice(i + prefix.length);
  };

  CodeAutocomplete.prototype._renderDoc = function () {
    var it = this.items[this.active];
    if (!it) { this.docEl.innerHTML = ''; return; }
    var type = TYPES[it.type] || TYPES.keyword;
    this.docEl.innerHTML = '<h4>' + it.label + '</h4>' +
      '<p>' + (it.doc || it.detail || '') + '</p>' +
      '<pre>' + this._escape(it.insert) + '</pre>' +
      '<p style="color:#8492a6">类型：' + type.text + '</p>';
  };

  CodeAutocomplete.prototype._escape = function (s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  };

  CodeAutocomplete.prototype._place = function () {
    var c = caretCoords(this.ta);
    var pop = this.pop;
    var vw = global.innerWidth;
    var vh = global.innerHeight;
    var w = pop.offsetWidth || 520;
    var h = pop.offsetHeight || 240;
    var left = Math.min(c.left, vw - w - 12);
    var top = c.top + c.lineHeight + 4;
    if (top + h > vh - 8) top = Math.max(8, c.top - h - 4);
    pop.style.left = Math.max(8, left) + 'px';
    pop.style.top = top + 'px';
  };

  CodeAutocomplete.prototype._handleKey = function (e) {
    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      this.refresh(true);
      return;
    }
    if (!this.open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      var delta = e.key === 'ArrowDown' ? 1 : -1;
      this.active = (this.active + delta + this.items.length) % this.items.length;
      this._syncActive();
    } else if (e.key === 'Tab' || e.key === 'Enter') {
      e.preventDefault();
      this.accept();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    }
  };

  CodeAutocomplete.prototype._syncActive = function () {
    var nodes = this.listEl.querySelectorAll('.qac-item');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].classList.toggle('on', i === this.active);
      if (i === this.active) {
        if (nodes[i].scrollIntoView) nodes[i].scrollIntoView({ block: 'nearest' });
      }
    }
    this._renderDoc();
  };

  CodeAutocomplete.prototype.accept = function () {
    var it = this.items[this.active];
    var ctx = this.ctx;
    if (!it || !ctx) return;
    var ta = this.ta;
    var insert = it.insert || it.label;
    var caretOffset = insert.length;
    var marker = insert.indexOf('|');
    if (marker >= 0) {
      insert = insert.slice(0, marker) + insert.slice(marker + 1);
      caretOffset = marker;
    }
    var before = ta.value.slice(0, ctx.replaceFrom);
    var after = ta.value.slice(ta.selectionStart);
    ta.value = before + insert + after;
    var caret = ctx.replaceFrom + caretOffset;
    ta.setSelectionRange(caret, caret);
    this._suppress = true;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    this.freq[it.label] = (this.freq[it.label] || 0) + 1;
    this.close();
    ta.focus();
  };

  CodeAutocomplete.prototype.close = function () {
    this.open = false;
    this.items = [];
    this.active = -1;
    if (this.pop) this.pop.hidden = true;
  };

  CodeAutocomplete.prototype.destroy = function () {
    this.ta.removeEventListener('input', this._onInput);
    this.ta.removeEventListener('keydown', this._onKeyDown);
    this.ta.removeEventListener('blur', this._onBlur);
    this.ta.removeEventListener('click', this._onInput);
    global.removeEventListener('resize', this._onScroll);
    global.removeEventListener('scroll', this._onScroll, true);
    if (this.pop && this.pop.parentNode) this.pop.parentNode.removeChild(this.pop);
  };

  global.CodeAutocomplete = CodeAutocomplete;
})(window);
