'use strict';

/**
 * serve-uploads 路径安全回归测试（2026-12-07 加固）
 * 覆盖：正常路径、../ 穿越、编码穿越、反斜杠穿越、同级前缀绕过、
 *       绝对路径/盘符、畸形转义、NUL 字节。
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { resolveSafePath } = require('../src/middleware/serve-uploads');

const ROOT = path.resolve(__dirname, '..', 'uploads');

test('正常相对路径可解析且落在根目录内', () => {
  const abs = resolveSafePath(ROOT, '/2026/12/abc123-nanoid.jpg');
  assert.strictEqual(abs, path.join(ROOT, '2026', '12', 'abc123-nanoid.jpg'));
});

test('URL 编码的分隔符可正常解析', () => {
  const abs = resolveSafePath(ROOT, '/2026%2F12%2Fabc.jpg');
  assert.strictEqual(abs, path.join(ROOT, '2026', '12', 'abc.jpg'));
});

test('拒绝 ../ 目录穿越', () => {
  assert.strictEqual(resolveSafePath(ROOT, '/../../etc/passwd'), null);
});

test('拒绝 URL 编码的 ..%2F 穿越', () => {
  // %2e%2e%2f = ../
  assert.strictEqual(resolveSafePath(ROOT, '/%2e%2e%2f%2e%2e%2fetc/passwd'), null);
});

test('拒绝反斜杠 ..\\ 穿越（Windows 桌面版关键向量）', () => {
  assert.strictEqual(resolveSafePath(ROOT, '/..\\..\\secret.pdf'), null);
  // 混合分隔符
  assert.strictEqual(resolveSafePath(ROOT, '/..\\../secret.pdf'), null);
});

test('拒绝同级目录前缀绕过（原 startsWith 缺陷）', () => {
  // 父目录下构造与 uploads 同前缀的兄弟目录：uploads_evil
  const parent = path.dirname(ROOT);
  const sibling = path.join(parent, path.basename(ROOT) + '_evil', 'secret.jpg');
  const rel = path.relative(ROOT, sibling).split(path.sep).join('/'); // ../uploads_evil/secret.jpg
  assert.strictEqual(resolveSafePath(ROOT, '/' + rel), null);
});

test('拒绝盘符绝对路径', () => {
  assert.strictEqual(resolveSafePath(ROOT, '/C:/Windows/win.ini'), null);
  assert.strictEqual(resolveSafePath(ROOT, '/D:/secret.pdf'), null);
});

test('拒绝畸形 URL 转义，不抛异常', () => {
  assert.doesNotThrow(() => resolveSafePath(ROOT, '/%ZZ/bad'));
  assert.strictEqual(resolveSafePath(ROOT, '/%ZZ/bad'), null);
  assert.strictEqual(resolveSafePath(ROOT, '/%E0%A4%A'), null); // 截断的多字节序列
});

test('拒绝 NUL 字节', () => {
  assert.strictEqual(resolveSafePath(ROOT, '/abc%00.jpg'), null);
});

test('根目录本身可解析（后续由 isDirectory 拦截）', () => {
  assert.strictEqual(resolveSafePath(ROOT, '/'), ROOT);
});
