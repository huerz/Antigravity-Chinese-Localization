'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const vm = require('vm');
const { loadExternalDictionary } = require('../src/external-dictionary');
const { buildExternalDictionaryIpcInjection } = require('../src/build-injection');
const { loadTranslatorSandbox } = require('./helpers/translator-loader');

async function dictionaryFixture(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'agy-external-dictionary-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, 'zh-CN.json');
  return { root, filePath };
}

function sandboxFor(filePath) {
  return loadTranslatorSandbox({
    require,
    process: { platform: 'win32', env: { ANTIGRAVITY_I18N_DICT: filePath } }
  });
}

test('external JSON overrides built-in entries on a fresh preload without changing injected bytes', async t => {
  const f = await dictionaryFixture(t);
  await fsp.writeFile(f.filePath, JSON.stringify({
    schemaVersion: 1,
    dictionary: { File: '自定义文件' },
    coreWords: { Run: '自定义运行' }
  }), 'utf8');
  const first = sandboxFor(f.filePath);
  assert.equal(first.translateString('File'), '自定义文件');
  assert.equal(first.sandbox.window.__agyI18nDictionaryStatus.status, 'loaded');

  await fsp.writeFile(f.filePath, JSON.stringify({
    schemaVersion: 1,
    dictionary: { File: '再次修改文件' }
  }), 'utf8');
  const second = sandboxFor(f.filePath);
  assert.equal(second.translateString('File'), '再次修改文件');
  assert.equal(second.injectionCode, first.injectionCode, '词典变更不应要求重新构建 ASAR 注入内容');
});

test('missing or malformed JSON falls back to built-in translations', async t => {
  const f = await dictionaryFixture(t);
  const missing = sandboxFor(f.filePath);
  assert.equal(missing.translateString('File'), '文件');
  assert.equal(missing.sandbox.window.__agyI18nDictionaryStatus.status, 'missing');

  await fsp.writeFile(f.filePath, '{bad json', 'utf8');
  const malformed = sandboxFor(f.filePath);
  assert.equal(malformed.translateString('File'), '文件');
  assert.equal(malformed.sandbox.window.__agyI18nDictionaryStatus.status, 'invalid');
});

test('non-string values and prototype-polluting keys are rejected as data', async t => {
  const f = await dictionaryFixture(t);
  await fsp.writeFile(f.filePath, JSON.stringify({
    schemaVersion: 1,
    dictionary: { __proto__: 'bad', Constructor: 'bad', File: 42 }
  }), 'utf8');
  const loaded = loadExternalDictionary({
    filePath: f.filePath,
    platform: 'win32',
    env: { ANTIGRAVITY_I18N_DICT: f.filePath }
  });
  assert.equal(loaded.status, 'invalid');
  assert.deepEqual(loaded.dictionary, {});
  const translated = sandboxFor(f.filePath);
  assert.equal(translated.translateString('File'), '文件');
  assert.equal({}.polluted, undefined);
});

test('sandboxed preload obtains external entries through main-process IPC without Node fs access', async t => {
  const f = await dictionaryFixture(t);
  await fsp.writeFile(f.filePath, JSON.stringify({
    schemaVersion: 1,
    dictionary: { File: '沙箱自定义文件' }
  }), 'utf8');

  let ipcListener;
  let ipcChannel;
  const mainContext = {
    require,
    process: { platform: 'win32', env: { ANTIGRAVITY_I18N_DICT: f.filePath } },
    electron_1: {
      ipcMain: {
        on(channel, listener) {
          ipcChannel = channel;
          ipcListener = listener;
        }
      }
    }
  };
  vm.runInNewContext(buildExternalDictionaryIpcInjection(), mainContext);
  assert.equal(typeof ipcListener, 'function');

  const preloadRequire = name => {
    if (name !== 'electron') throw new Error(`sandbox blocked Node module: ${name}`);
    return {
      ipcRenderer: {
        sendSync(channel) {
          assert.equal(channel, ipcChannel);
          const event = {};
          ipcListener(event);
          return event.returnValue;
        }
      }
    };
  };
  const translated = loadTranslatorSandbox({
    require: preloadRequire,
    process: { platform: 'win32', env: { ANTIGRAVITY_I18N_DICT: f.filePath } }
  });
  assert.equal(translated.translateString('File'), '沙箱自定义文件');
  assert.equal(translated.sandbox.window.__agyI18nDictionaryStatus.status, 'loaded');
});

test('unsupported runtimes keep the embedded dictionary and do not require Node globals', () => {
  const loaded = loadExternalDictionary({ platform: 'darwin', env: {} });
  assert.equal(loaded.status, 'unsupported');
  assert.deepEqual(loaded.dictionary, {});
  const translated = loadTranslatorSandbox({ process: { platform: 'darwin', env: {} } });
  assert.equal(translated.translateString('File'), '文件');
});
