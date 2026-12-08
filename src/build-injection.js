'use strict';

const fs = require('fs');
const path = require('path');
const { dictionary, coreWords } = require('./dictionary');
const { loadExternalDictionary } = require('./external-dictionary');

const DOM_TRANSLATOR_SOURCE_PATH = path.join(__dirname, 'dom-translator.js');

/**
 * Assemble the self-contained browser preload IIFE payload from pure JS source
 * (`src/dom-translator.js`) and JSON-serialized dictionaries (`src/dictionary.js`).
 * Uses functional replacement callbacks to prevent `$` pattern corruption.
 */
function buildDomTranslatorInjection(customDictionary = dictionary, customCoreWords = coreWords) {
  const templateSource = fs.readFileSync(DOM_TRANSLATOR_SOURCE_PATH, 'utf8').replace(/\r\n?/g, '\n');
  const dictJson = JSON.stringify(customDictionary, null, 4);
  const coreJson = JSON.stringify(customCoreWords, null, 4);

  if (!templateSource.includes('/* __AGY_DICTIONARY__ */ {}')) {
    throw new Error('dom-translator.js missing /* __AGY_DICTIONARY__ */ {} placeholder');
  }
  if (!templateSource.includes('/* __AGY_CORE_WORDS__ */ {}')) {
    throw new Error('dom-translator.js missing /* __AGY_CORE_WORDS__ */ {} placeholder');
  }
  if (!templateSource.includes('/* __AGY_EXTERNAL_DICTIONARY_LOADER__ */ null')) {
    throw new Error('dom-translator.js missing external dictionary loader placeholder');
  }

  return templateSource
    .replace('/* __AGY_DICTIONARY__ */ {}', () => dictJson)
    .replace('/* __AGY_CORE_WORDS__ */ {}', () => coreJson)
    .replace('/* __AGY_EXTERNAL_DICTIONARY_LOADER__ */ null', () => `(${loadExternalDictionary.toString()})`)
    .trim();
}

const DOM_TRANSLATOR_INJECTION = buildDomTranslatorInjection();
const EXTERNAL_DICTIONARY_IPC_START_MARKER = '// Antigravity 2.0 External Dictionary IPC Start';
const EXTERNAL_DICTIONARY_IPC_END_MARKER = '// Antigravity 2.0 External Dictionary IPC End';

function buildExternalDictionaryIpcInjection() {
  return `${EXTERNAL_DICTIONARY_IPC_START_MARKER}
(function() {
  if (typeof electron_1 === 'undefined' || !electron_1.ipcMain ||
      typeof electron_1.ipcMain.on !== 'function') return;
  const loadExternalDictionary = (${loadExternalDictionary.toString()});
  electron_1.ipcMain.on('agy:i18n:external-dictionary-sync', function(event) {
    try {
      event.returnValue = loadExternalDictionary({ allowIpc: false });
    } catch (error) {
      event.returnValue = {
        dictionary: {}, coreWords: {}, path: null, status: 'invalid',
        error: error && error.message ? error.message : '外部词典读取失败'
      };
    }
  });
})();
${EXTERNAL_DICTIONARY_IPC_END_MARKER}`;
}

const EXTERNAL_DICTIONARY_IPC_INJECTION = buildExternalDictionaryIpcInjection();

module.exports = {
  buildDomTranslatorInjection,
  buildExternalDictionaryIpcInjection,
  DOM_TRANSLATOR_INJECTION,
  EXTERNAL_DICTIONARY_IPC_INJECTION,
  EXTERNAL_DICTIONARY_IPC_START_MARKER,
  EXTERNAL_DICTIONARY_IPC_END_MARKER,
  dictionary,
  coreWords
};
