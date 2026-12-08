'use strict';

// This function is deliberately self-contained: build-injection.js serializes it
// into the Electron preload, where project-local CommonJS modules are unavailable.
function loadExternalDictionary(options) {
  options = options || {};
  const result = function(status, filePath, error) {
    return { dictionary: {}, coreWords: {}, path: filePath || null, status: status, error: error || null };
  };
  const processRef = options.process || (typeof process !== 'undefined' ? process : null);
  const platform = options.platform || (processRef && processRef.platform) || null;
  if (platform !== 'win32') return result('unsupported', null, null);

  // Sandboxed Electron preloads may require electron, but not fs/path/os.
  // Ask the main process first; direct filesystem access below remains a
  // fallback for unsandboxed preloads and ordinary Node.js callers.
  if (options.allowIpc !== false) {
    try {
      const electron = options.electron || (typeof require === 'function' ? require('electron') : null);
      const ipc = options.ipcRenderer || (electron && electron.ipcRenderer);
      if (ipc && typeof ipc.sendSync === 'function') {
        const response = ipc.sendSync('agy:i18n:external-dictionary-sync');
        if (response && response.dictionary && response.coreWords && typeof response.status === 'string') {
          return response;
        }
      }
    } catch (_) {
      // No IPC bridge (ordinary Node) or an unavailable handler: use the
      // direct fallback when this runtime exposes Node built-in modules.
    }
  }

  const env = options.env || (processRef && processRef.env) || {};
  let fs;
  let path;
  let os;
  try {
    fs = options.fs || (typeof require === 'function' ? require('fs') : null);
    path = options.path || (typeof require === 'function' ? require('path') : null);
    os = options.os || (typeof require === 'function' ? require('os') : null);
  } catch (_) {
    return result('unavailable', null, '当前运行时无法读取外部词典');
  }
  if (!fs || !path || !os) return result('unavailable', null, '当前运行时无法读取外部词典');

  const roaming = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const filePath = path.resolve(options.filePath || env.ANTIGRAVITY_I18N_DICT ||
    path.join(roaming, 'Antigravity-Chinese-Localization', 'zh-CN.json'));

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error && error.code === 'ENOENT') return result('missing', filePath, null);
    return result('invalid', filePath, error.message || '外部词典读取失败');
  }

  try {
    if (!parsed || parsed.schemaVersion !== 1) throw new Error('schemaVersion 必须为 1');
    const readEntries = function(value, label) {
      if (value === undefined) return {};
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(label + ' 必须是 JSON 对象');
      }
      const output = {};
      Object.keys(value).forEach(function(key) {
        const normalized = key.toLowerCase();
        if (normalized === '__proto__' || normalized === 'prototype' || normalized === 'constructor') {
          throw new Error(label + ' 包含禁止的键名');
        }
        if (!key.trim() || typeof value[key] !== 'string' || !value[key].trim()) {
          throw new Error(label + ' 的键和值必须是非空字符串');
        }
        output[key] = value[key];
      });
      return output;
    };
    return {
      dictionary: readEntries(parsed.dictionary, 'dictionary'),
      coreWords: readEntries(parsed.coreWords, 'coreWords'),
      path: filePath,
      status: 'loaded',
      error: null
    };
  } catch (error) {
    return result('invalid', filePath, error.message || '外部词典格式无效');
  }
}

module.exports = { loadExternalDictionary };
