'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { chromium } = require('D:/pwtest/node_modules/playwright-core');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  await page.goto(pathToFileURL(path.join(__dirname, 'harness.html')).href);

  const summary = await page.evaluate(() => window.__result);
  const state = await page.evaluate(() => {
    const q = s => document.querySelector(s);
    const radio2 = document.querySelector('input[name="fRadio"][value="r2"]');
    return {
      name: q('#fName').value,
      email: q('#fEmail').value,
      num: q('#fNum').value,
      date: q('#fDate').value,
      sel: q('#fSel').value,
      radio2: radio2.checked,
      agree: q('#fAgree').checked,
      desc: q('#fDesc').value,
      hidden: q('#fHidden').value,
      disabled: q('#fDisabled').value,
      dynamic: q('#fDynamic') ? q('#fDynamic').value : null,
      submitted: !!window.__submitted,
      errorText: q('#errMsg').textContent,
      ariaInvalid: document.querySelectorAll('[aria-invalid="true"]').length
    };
  });

  const checks = [
    ['文本填充', state.name === '张三'],
    ['邮箱填充', state.email === 'demo@example.com'],
    ['数字填充', state.num === '3'],
    ['日期填充', state.date === '2026-12-05'],
    ['下拉填充', state.sel === 'B'],
    ['单选框填充', state.radio2 === true],
    ['复选框填充', state.agree === true],
    ['文本域填充', state.desc === '测试描述'],
    ['隐藏字段未覆盖', state.hidden === 'keep'],
    ['禁用字段未覆盖', state.disabled === 'disabled'],
    ['动态字段填充', state.dynamic === '动态值'],
    ['未触发提交', state.submitted === false],
    ['无校验错误提示', state.errorText === ''],
    ['无 aria-invalid', state.ariaInvalid === 0],
    ['汇总统计', summary && summary.filled >= 9 && summary.missing === 0]
  ];

  let failed = 0;
  for (const [name, ok] of checks) {
    console.log((ok ? 'PASS ' : 'FAIL ') + name);
    if (!ok) failed++;
  }
  console.log('SUMMARY', JSON.stringify({ filled: summary && summary.filled, skipped: summary && summary.skipped, hidden: summary && summary.hidden, missing: summary && summary.missing }));
  console.log('STATE', JSON.stringify(state));
  await browser.close();
  console.log(failed === 0 ? 'ALL PASS (' + checks.length + ')' : failed + ' FAILED / ' + checks.length);
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => {
  console.error('RUN ERROR', e && e.stack ? e.stack : e);
  process.exit(1);
});
