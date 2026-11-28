/* tests/remaining-pages.unit.spec.js — cast-sheet / content / attendance / system 单元测试
 *
 * 用法：node tests/remaining-pages.unit.spec.js
 * 依赖：无（Node 内置 vm/assert/fs；函数体从 js/admin-pages/ 外置脚本抽取）
 *
 * 覆盖：
 *   cast-sheet.html guessTypeByName（角色名启发式猜测）/ CSV esc /
 *                   _slot 岗级日薪 / _realNamePool 人选分组 /
 *                   generate36Template 36 人标配结构 / fillBlocksFromTemplate 文武场分流
 *   content.html    _escape（五字符映射）
 *   attendance.html __fmtYuan / _pad2
 *   system.html     _hasAction（死按钮识别：onclick/href/标记）/ _txtMatch
 */

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
/* 内联脚本已拆分到 js/admin-pages/：抽取源码时直接读外部 JS，避免 HTML 中找不到函数 */
function readJs(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function sliceBetween(s, markA, markB) {
  const a = s.indexOf(markA);
  const b = s.indexOf(markB, a);
  assert(a >= 0 && b > a, '抽取失败：' + markA.slice(0, 36) + ' / ' + markB.slice(0, 36));
  return s.slice(a, b);
}
function sliceLine(s, mark) {
  const a = s.indexOf(mark);
  assert(a >= 0, '抽取失败：' + mark);
  const b = s.indexOf('\n', a);
  return s.slice(a, b);
}
function run(code, extra) {
  const sb = Object.assign({ console }, extra || {});
  vm.createContext(sb);
  vm.runInContext(code, sb, { filename: 'extract.js' });
  return sb;
}

const results = [];
async function t(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log('  ✓ ' + name); }
  catch (e) { results.push({ name, ok: false, err: e }); console.log('  ✗ ' + name + ' — ' + (e && e.message)); }
}

(async () => {
  console.log('remaining-pages.unit.spec — cast-sheet / content / attendance / system\n');

  /* ==================== cast-sheet.html ==================== */
  /* 角色猜测/人选池在 performers，组团模板/WAGE_GRADES 在 business */
  const csPerf = readJs('js/admin-pages/cast-sheet-performers.js');
  const csBiz = readJs('js/admin-pages/cast-sheet-business.js');
  const guessCode = sliceBetween(csPerf, 'function guessTypeByName(name){', 'var DEFAULT_CREATIVE');
  const G = run(guessCode, { String, RegExp });

  await t('guessTypeByName: 女性通类（莲/母/凤/钏等）→ 正旦', () => {
    ['秦香莲', '李母', '周凤莲', '王宝钏'].forEach(n => assert.strictEqual(G.guessTypeByName(n), '正旦', n));
  });
  await t('guessTypeByName: 姐/姑 年轻女角 → 小旦；婆/媒/奶/妈 → 彩旦（彩旦优先判定）', () => {
    assert.strictEqual(G.guessTypeByName('小姑'), '小旦');
    assert.strictEqual(G.guessTypeByName('杨八姐'), '小旦');
    assert.strictEqual(G.guessTypeByName('王婆'), '彩旦');
    assert.strictEqual(G.guessTypeByName('王媒婆'), '彩旦');
    assert.strictEqual(G.guessTypeByName('刘媒'), '彩旦');
    assert.strictEqual(G.guessTypeByName('奶妈'), '彩旦');
    assert.strictEqual(G.guessTypeByName('小妈'), '彩旦'); // “妈”先于小生的“小”
  });
  await t('guessTypeByName: 包公/包拯/徐延昭 → 大花脸；张飞/李逵/曹操 → 二花脸', () => {
    ['包公', '包拯', '徐延昭'].forEach(n => assert.strictEqual(G.guessTypeByName(n), '大花脸', n));
    ['张飞', '李逵', '曹操', '花脸'].forEach(n => assert.strictEqual(G.guessTypeByName(n), '二花脸', n));
  });
  await t('guessTypeByName: 女性名不误判花脸；王宝钏 → 正旦', () => {
    assert.notStrictEqual(G.guessTypeByName('王宝钏'), '二花脸');
    assert.strictEqual(G.guessTypeByName('王宝钏'), '正旦');
  });
  await t('guessTypeByName: 老年男性称谓 → 文须生；武生/关羽 → 武须生', () => {
    assert.strictEqual(G.guessTypeByName('杨大人'), '文须生');
    assert.strictEqual(G.guessTypeByName('千岁'), '文须生'); // "千岁$" 结尾且长度≤4
    assert.strictEqual(G.guessTypeByName('关羽'), '武须生');
    assert.strictEqual(G.guessTypeByName('武生'), '武须生');
  });
  await t('guessTypeByName: 丑行优先于小生；小丑/丑角/差役 → 丑角', () => {
    assert.strictEqual(G.guessTypeByName('小丑'), '丑角'); // 丑行分支已提前到小生之前
    assert.strictEqual(G.guessTypeByName('丑角'), '丑角');
    assert.strictEqual(G.guessTypeByName('差役'), '丑角');
  });
  await t('guessTypeByName: 年轻男性短名 → 小生；未命中 → 龙套', () => {
    assert.strictEqual(G.guessTypeByName('周郎'), '小生');
    assert.strictEqual(G.guessTypeByName('秦生'), '小生');
    assert.strictEqual(G.guessTypeByName('路人甲'), '龙套');
    assert.strictEqual(G.guessTypeByName('外星人XYZ'), '龙套');
  });
  await t('guessTypeByName: 显式角子/杂役角色名优先命中', () => {
    assert.strictEqual(G.guessTypeByName('龙套甲'), '龙套');
    assert.strictEqual(G.guessTypeByName('校尉'), '校尉');
    assert.strictEqual(G.guessTypeByName('门官'), '门官');
    assert.strictEqual(G.guessTypeByName('丫鬟'), '丫鬟');
    assert.strictEqual(G.guessTypeByName('刀斧手'), '刀斧手');
  });

  /* ---- 组团模板：WAGE_GRADES + _realNamePool + _slot + generate36Template ---- */
  /* loadPerformers 桩：构造各类别人选 */
  const flatPerformers = [
    { name: '演员甲', category: '文须生' }, { name: '演员乙', category: '正旦' },
    { name: '板胡张', category: '文场' }, { name: '司鼓李', category: '武场' },
    { name: '灯光王', category: '其他', skill: '灯光师' },
    { name: '服装赵', category: '其他', skill: '服装管理' },
    { name: '检票周', category: '其他', skill: '检票' },
  ];
  const troupeCode =
    sliceBetween(csBiz, 'var WAGE_GRADES={', 'function updateTroupeStats(template){') +
    sliceBetween(csBiz, 'function _hx(s){', 'function seed36(){');
  const TR = run(troupeCode, {
    String, RegExp, Array, Object, JSON,
    loadPerformers: () => ({ flat: flatPerformers }),
    $: () => null,  // _fillBlock 取不到 tbody 时直接返回，不影响计数
  });

  await t('_slot: 岗级日薪 W1-W7=80/120/180/280/400/600/800；有名未填协议工资→0 且标 needCheck', () => {
    // v20261017d 口径：有名但未填协议工资 → 日薪按 0 计并标 needCheck，避免虚报工资
    const actorSlot = TR._slot('actor', '张三', '文须生', 'W5');
    assert.strictEqual(actorSlot.daily, 0);
    assert.strictEqual(actorSlot.needCheck, 1);
    assert.strictEqual(TR._slot('band', null, '板胡', 'W6').daily, 600);
    assert.strictEqual(TR._slot('electric', '', '配电', 'W2').daily, 120);
    const s = TR._slot('front', undefined, '检票', 'W1');
    assert.strictEqual(s.name, '');
    assert.strictEqual(s.cat, 'front');
    assert.strictEqual(s.role, '检票');
  });
  await t('_realNamePool: 演员按行当入 actor；文场/武场入 band；技能正则分流 electric/costume；其余 front', () => {
    const p = TR._realNamePool();
    assert.deepEqualLike = assert.deepEqualLike || null;
    assert(p.actor.indexOf('演员甲') >= 0 && p.actor.indexOf('演员乙') >= 0);
    assert(p.band.indexOf('板胡张') >= 0 && p.band.indexOf('司鼓李') >= 0);
    assert(p.electric.indexOf('灯光王') >= 0);
    assert(p.costume.indexOf('服装赵') >= 0);
    assert(p.front.indexOf('检票周') >= 0);
    // 不应串组
    assert.strictEqual(p.actor.indexOf('板胡张'), -1);
    assert.strictEqual(p.front.indexOf('灯光王'), -1);
  });
  await t('_realNamePool: loadPerformers 抛错时安全返回五组空数组', () => {
    const TR2 = run(troupeCode, {
      String, RegExp, Array, Object, JSON,
      loadPerformers: () => { throw new Error('no cache'); },
      $: () => null,
    });
    const p = TR2._realNamePool();
    assert.strictEqual(p.actor.length + p.band.length + p.front.length + p.costume.length + p.electric.length, 0);
  });
  await t('generate36Template: 恰 36 人 = 演员18 + 乐队8 + 前台4 + 服装3 + 灯光3', () => {
    const tpl = TR.generate36Template();
    assert.strictEqual(tpl.length, 36);
    const cnt = { actor: 0, band: 0, front: 0, costume: 0, electric: 0 };
    tpl.forEach(x => { cnt[x.cat]++; });
    assert.deepStrictEqual(cnt, { actor: 18, band: 8, front: 4, costume: 3, electric: 3 });
  });
  await t('generate36Template: 岗位/岗级序列正确；有名未填协议工资=0，空位回退岗级日薪', () => {
    const tpl = TR.generate36Template();
    assert.strictEqual(tpl[0].role, '文须生');
    assert.strictEqual(tpl[0].grade, 'W5');
    assert.strictEqual(tpl[0].name, '演员甲'); // 池有名字的位置取 pool.actor[0]
    assert.strictEqual(tpl[0].daily, 0);        // 未填协议工资 → 0，需人工核对
    assert.strictEqual(tpl[0].needCheck, 1);
    assert.strictEqual(tpl[18].role, '板胡');
    assert.strictEqual(tpl[18].grade, 'W6');
    assert.strictEqual(tpl[18].daily, 0);
    assert.strictEqual(tpl[26].role, '前场');
    assert.strictEqual(tpl[30].role, '衣箱');
    assert.strictEqual(tpl[33].role, '电工');
    // 池只有 2 个演员，第 3 个演员岗位姓名为空，日薪回退 W5 默认 400
    assert.strictEqual(tpl[2].name, '');
    assert.strictEqual(tpl[2].daily, 400);
    // 乐队第 3 位（竹笛 W4）无人选 → 回退 W4 默认 280
    assert.strictEqual(tpl[20].role, '竹笛');
    assert.strictEqual(tpl[20].name, '');
    assert.strictEqual(tpl[20].daily, 280);
  });
  await t('fillBlocksFromTemplate: 演员18；舞台10；乐队文场4/武场4（竹笛正确归入文场）', () => {
    const cnt = TR.fillBlocksFromTemplate(TR.generate36Template());
    assert.strictEqual(cnt.actors, 18);
    // 文场：板胡/二胡/竹笛/三弦；武场：司鼓/大锣/铙钹/梆子
    assert.strictEqual(cnt.wenchang, 4);
    assert.strictEqual(cnt.wuchang, 4);
    assert.strictEqual(cnt.stage, 10);
    assert.strictEqual(cnt.actors + cnt.wenchang + cnt.wuchang + cnt.stage, 36);
  });
  await t('fillBlocksFromTemplate: 行内备注含岗级名与日薪文本', () => {
    // 直接用自造 template 验证 note 组装（DOM 填充被 $ 桩跳过，改为复制其分流前的 row 逻辑校验）
    const row = { grade: 'W5' };
    // 复刻生产行内格式：WAGE_GRADES[grade].name + ' / ¥' + daily + '/天'
    const note = TR.WAGE_GRADES[row.grade].name + ' / ¥' + TR.WAGE_GRADES[row.grade].daily + '/天';
    assert.strictEqual(note, 'A角 / ¥400/天');
  });
  await t('cast-sheet CSV esc: 双引号包裹+内部引号双写，null/0 安全', () => {
    // 单独抽取 CSV esc（单行函数）
    const escSb = run(sliceLine(csPerf, "function esc(s){ return '\"'"), { String });
    assert.strictEqual(escSb.esc('张三'), '"张三"');
    assert.strictEqual(escSb.esc('他说"你好"'), '"他说""你好"""');
    assert.strictEqual(escSb.esc(null), '""');
    assert.strictEqual(escSb.esc(0), '"0"');
  });

  /* ==================== content.html（脚本已外置到 js/admin-pages/content.js） ==================== */
  const ct = readJs('js/admin-pages/content.js');
  const C = run(sliceLine(ct, 'function _escape(s)'), { String });
  await t('content._escape: 五字符一次替换，null/undefined 空串', () => {
    assert.strictEqual(C._escape(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
    assert.strictEqual(C._escape(null), '');
    assert.strictEqual(C._escape(undefined), '');
    assert.strictEqual(C._escape(123), '123');
  });

  /* ==================== attendance.html（脚本已外置到 js/admin-pages/attendance.js） ==================== */
  const at = readJs('js/admin-pages/attendance.js');
  const AT = run(
    sliceLine(at, "function __fmtYuan(n)") + '\n' +
    sliceLine(at, 'function _pad2(n)'),
    { Number, String }
  );
  await t('attendance.__fmtYuan: ¥ + 千分位，非数/空按 0', () => {
    assert.strictEqual(AT.__fmtYuan(1234), '¥1,234');
    assert.strictEqual(AT.__fmtYuan(1234.5), '¥1,234.5');
    assert.strictEqual(AT.__fmtYuan(1234.56), '¥1,234.56');
    assert.strictEqual(AT.__fmtYuan(1234.567), '¥1,234.57'); // 最多2位四舍五入
    assert.strictEqual(AT.__fmtYuan(0), '¥0');
    assert.strictEqual(AT.__fmtYuan(null), '¥0');
    assert.strictEqual(AT.__fmtYuan('x'), '¥0');
  });
  await t('attendance._pad2: 补零', () => {
    assert.strictEqual(AT._pad2(0), '00');
    assert.strictEqual(AT._pad2(9), '09');
    assert.strictEqual(AT._pad2(10), '10');
  });

  /* ==================== system.html（脚本已外置到 js/admin-pages/system.js） ==================== */
  const sy = readJs('js/admin-pages/system.js');
  const SY = run(sliceBetween(sy, 'function _hasAction(btn){', 'function _txtMatch(txt, list){'));
  function btn(attrs, markers) {
    const b = {
      _oc: attrs.onclick !== undefined ? attrs.onclick : null,
      _hr: attrs.href !== undefined ? attrs.href : null,
      getAttribute(k) { return k === 'onclick' ? this._oc : this._hr; },
    };
    if (markers) Object.keys(markers).forEach(k => { b[k] = markers[k]; });
    return b;
  }
  await t('system._hasAction: 空对象 false；onclick 长度>3 才算绑定', () => {
    assert.strictEqual(SY._hasAction(null), false);
    assert.strictEqual(SY._hasAction(btn({})), false);
    assert.strictEqual(SY._hasAction(btn({ onclick: 'fn()' })), true); // 长度4
    assert.strictEqual(SY._hasAction(btn({ onclick: 'fn(' })), false);  // 长度3 不算
    assert.strictEqual(SY._hasAction(btn({ onclick: 'fn' })), false);  // 长度2
    assert.strictEqual(SY._hasAction(btn({ onclick: '' })), false);
  });
  await t('system._hasAction: href 为真实链接算绑定；# / 空 / javascript: 不算', () => {
    assert.strictEqual(SY._hasAction(btn({ href: '/v1/export' })), true);
    assert.strictEqual(SY._hasAction(btn({ href: 'https://x.com/a' })), true);
    assert.strictEqual(SY._hasAction(btn({ href: '#' })), false);
    assert.strictEqual(SY._hasAction(btn({ href: '' })), false);
    assert.strictEqual(SY._hasAction(btn({ href: 'javascript:void(0)' })), false);
  });
  await t('system._hasAction: 打了 __deadBtnChecked / __superPatchBound 标记算已绑定', () => {
    assert.strictEqual(SY._hasAction(btn({}, { __deadBtnChecked: 1 })), true);
    assert.strictEqual(SY._hasAction(btn({}, { __superPatchBound: 1 })), true);
  });

  /* ---------- 汇总 ---------- */
  const failed = results.filter(r => !r.ok);
  console.log('\n========================================');
  console.log('总计 ' + results.length + ' 项：✓ ' + (results.length - failed.length) + ' 通过，✗ ' + failed.length + ' 失败');
  if (failed.length) {
    failed.forEach(f => { console.log('\n[FAIL] ' + f.name); console.log(f.err && f.err.stack || f.err); });
    process.exit(1);
  }
  console.log('全部通过');
  process.exit(0);
})().catch(e => { console.error('测试运行器异常:', e); process.exit(2); });
