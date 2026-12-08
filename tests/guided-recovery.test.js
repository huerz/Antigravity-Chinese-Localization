'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { executeAutoRestore, hashFile } = require('../auto-restore');
const { createRecoveryStateStore } = require('../src/recovery-state');
const { runGuidedRecovery } = require('../src/guided-recovery');

function archive(tree, data = Buffer.alloc(0)) {
  const json = Buffer.from(JSON.stringify(tree), 'utf8');
  const headerSize = 8 + Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(headerSize);
  header.writeUInt32LE(headerSize - 4, 0);
  header.writeInt32LE(json.length, 4);
  json.copy(header, 8);
  const prefix = Buffer.alloc(8);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(headerSize, 4);
  return Buffer.concat([prefix, header, data]);
}

function packed(version, localized) {
  const metadata = Buffer.from(JSON.stringify({
    name: 'antigravity-client',
    version,
    ...(localized ? { description: '// Antigravity 2.0 Chinese Localization Engine' } : {})
  }));
  const preceding = Buffer.from(localized ? 'localized_binary_data' : 'official_binary_data');
  return archive({ files: { 'package.json': { size: metadata.length, offset: String(preceding.length) } } },
    Buffer.concat([preceding, metadata]));
}

async function fixture(t, { intent = null, version = '2.38.0' } = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'agy-guided-recovery-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const appDir = path.join(root, 'app');
  const resourcesDir = path.join(appDir, 'resources');
  await fsp.mkdir(resourcesDir, { recursive: true });
  const asarPath = path.join(resourcesDir, 'app.asar');
  const official = packed(version, false);
  const localized = packed(version, true);
  await fsp.writeFile(asarPath, official);
  await fsp.writeFile(path.join(root, 'app.asar.ready'), localized);
  const stateStore = createRecoveryStateStore({ directory: path.join(root, 'state') });
  if (intent) {
    await stateStore.setDesiredState({ asarPath, desiredState: intent, appVersion: version });
  }
  return { root, appDir, resourcesDir, asarPath, official, localized, stateStore, version };
}

function options(f, overrides = {}) {
  return {
    appDir: f.appDir,
    workspaceDir: f.root,
    stateStore: f.stateStore,
    getResourcesDir: dir => path.join(dir, 'resources'),
    isAppRunning: async () => false,
    forceStop: false,
    ...overrides
  };
}

test('post-switch recovery never adopts an unknown English installation', async t => {
  const f = await fixture(t);
  const result = await runGuidedRecovery(options(f));
  assert.equal(result.success, true);
  assert.equal(result.code, 'NO_RECOVERY_INTENT');
  assert.deepEqual(await fsp.readFile(f.asarPath), f.official);
  await assert.rejects(fsp.stat(path.join(f.resourcesDir, 'app.asar.bak')), { code: 'ENOENT' });
});

test('explicit official preference blocks automatic localization', async t => {
  const f = await fixture(t, { intent: 'official' });
  const result = await runGuidedRecovery(options(f));
  assert.equal(result.success, true);
  assert.equal(result.code, 'AUTO_RECOVERY_DISABLED');
  assert.deepEqual(await fsp.readFile(f.asarPath), f.official);
});

test('localized intent restores only while stopped and persists the resulting hash', async t => {
  const f = await fixture(t, { intent: 'localized' });
  let stopCalled = false;
  const running = await runGuidedRecovery(options(f, {
    isAppRunning: async () => true,
    stopProcesses: async () => { stopCalled = true; }
  }));
  assert.equal(running.code, 'APP_RUNNING');
  assert.equal(stopCalled, false);
  assert.deepEqual(await fsp.readFile(f.asarPath), f.official);

  const restored = await runGuidedRecovery(options(f));
  assert.equal(restored.success, true);
  assert.equal(restored.code, 'RESTORED');
  assert.deepEqual(await fsp.readFile(f.asarPath), f.localized);
  const target = await f.stateStore.readTarget(f.asarPath);
  assert.equal(target.desiredState, 'localized');
  assert.equal(target.fileHash, await hashFile(f.asarPath));
});

test('a held target lock returns IN_PROGRESS without touching ASAR', async t => {
  const f = await fixture(t, { intent: 'localized' });
  const held = await f.stateStore.withTargetLock(f.asarPath, async () => {
    const result = await runGuidedRecovery(options(f));
    assert.equal(result.success, false);
    assert.equal(result.code, 'IN_PROGRESS');
    assert.deepEqual(await fsp.readFile(f.asarPath), f.official);
  });
  assert.equal(held.acquired, true);
});

test('external target changes during preparation are preserved', async t => {
  const f = await fixture(t, { intent: 'localized' });
  const originalCopy = fsp.copyFile;
  const external = Buffer.concat([packed('2.38.0', false), Buffer.from('external-updater')]);
  fsp.copyFile = async (source, destination, flags) => {
    await originalCopy(source, destination, flags);
    if (String(destination).includes('.app.asar.restore-')) {
      await fsp.writeFile(f.asarPath, external);
    }
  };
  try {
    const result = await runGuidedRecovery(options(f));
    assert.equal(result.success, false);
    assert.equal(result.code, 'TARGET_CHANGED');
    assert.deepEqual(await fsp.readFile(f.asarPath), external);
  } finally {
    fsp.copyFile = originalCopy;
  }
});

test('journal failure after a successful install is recoverable without another ASAR write', async t => {
  const f = await fixture(t, { intent: 'localized' });
  const originalRecord = f.stateStore.recordSuccess;
  f.stateStore.recordSuccess = async () => { throw new Error('mock journal write failure'); };
  const installed = await runGuidedRecovery(options(f));
  assert.equal(installed.success, true);
  assert.equal(installed.code, 'RESTORED');
  assert.match(installed.stateWarning, /mock journal write failure/);
  assert.deepEqual(await fsp.readFile(f.asarPath), f.localized);
  f.stateStore.recordSuccess = originalRecord;

  const before = await fsp.stat(f.asarPath);
  const reconciled = await runGuidedRecovery(options(f));
  const after = await fsp.stat(f.asarPath);
  assert.equal(reconciled.code, 'ALREADY_LOCALIZED');
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal((await f.stateStore.readTarget(f.asarPath)).fileHash, await hashFile(f.asarPath));
});

test('existing auto-restore API remains compatible for explicit callers', async t => {
  const f = await fixture(t);
  const result = await executeAutoRestore({
    appDir: f.appDir,
    workspaceDir: f.root,
    getResourcesDir: dir => path.join(dir, 'resources'),
    isAppRunning: async () => false
  });
  assert.equal(result.code, 'RESTORED');
});
