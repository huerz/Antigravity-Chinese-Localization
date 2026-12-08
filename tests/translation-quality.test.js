'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { dictionary } = require('../src/dictionary');

const corpusPath = path.join(__dirname, '..', 'scripts', 'export-i18n-corpus.js');

function corpusChineseValues() {
  const source = fs.readFileSync(corpusPath, 'utf8');
  return [...source.matchAll(/zhCN:\s*('(?:\\.|[^'\\])*')/g)].map(match =>
    vm.runInNewContext(`(${match[1]})`)
  );
}

test('approved high-frequency translations use natural, context-specific Chinese', () => {
  const expected = {
    'Setting up…': '正在设置…',
    'Setting up...': '正在设置…',
    'Failed': '失败',
    'Active Workspace': '当前工作区',
    'Create an agent to get started': '创建智能体开始使用',
    'Schedule': '调度',
    'Permission denied': '权限不足，无法访问',
    'Permission denied.': '权限不足，无法访问。',
    'Your Plan': '当前套餐',
    'Your Plan:': '当前套餐：',
    'Your Plan: Google AI Pro': '当前套餐：Google AI Pro',
    'Your Plan: Google AI Ultra': '当前套餐：Google AI Ultra',
    'Your Plan: Google AI Plus': '当前套餐：Google AI Plus',
    'Manage your plan, credentials, and general preferences.': '管理您的套餐、凭据和常规偏好。',
    'You are in control': '由您掌控',
    'Approve isn’t available: type this yourself.': '无法直接批准：请亲自输入。',
    "Approve isn't available: type this yourself.": '无法直接批准：请亲自输入。'
  };
  for (const [source, translation] of Object.entries(expected)) {
    assert.equal(dictionary[source], translation, source);
  }
});

test('Chinese dictionary values consistently use the formal second person', () => {
  const offenders = Object.entries(dictionary).filter(([, value]) => value.includes('你'));
  assert.deepEqual(offenders.slice(0, 20), []);
  assert.equal(offenders.length, 0);
});

test('Chinese dictionary values do not end with an ASCII ellipsis', () => {
  const offenders = Object.entries(dictionary).filter(([, value]) => value.endsWith('...'));
  assert.deepEqual(offenders.slice(0, 20), []);
  assert.equal(offenders.length, 0);
});

test('translation cleanup preserves dictionary size and technical names', () => {
  assert.equal(Object.keys(dictionary).length, 5895);
  assert.equal(dictionary.Antigravity, 'Antigravity');
  assert.equal(dictionary['Google DeepMind'], 'Google DeepMind');
  assert.equal(dictionary.MCP, 'MCP');
  assert.equal(dictionary['Gemini 3 Pro Image'], 'Gemini 3 Pro Image');
});

test('exported ICU corpus follows the same tone, ellipsis and subscription terminology', () => {
  const values = corpusChineseValues();
  assert.ok(values.length > 50);
  assert.deepEqual(values.filter(value => value.includes('你')), []);
  assert.deepEqual(values.filter(value => value.endsWith('...')), []);
  assert.ok(values.includes('当前套餐：{plan}'));
  assert.ok(values.includes('当前套餐：Pro'));
  assert.ok(!values.includes('当前方案：{plan}'));
});
