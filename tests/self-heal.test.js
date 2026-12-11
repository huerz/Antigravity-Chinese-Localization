'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { shouldRebuildFromInstalled, needsHeal, healLocalization } = require('../src/self-heal');
const { createRecoveryStateStore } = require('../src/recovery-state');
const guard = require('../scripts/update-guard');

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

function packedOfficial(version = '2.39.0') {
  const metadata = Buffer.from(JSON.stringify({ name: 'antigravity-client', version }));
  const preceding = Buffer.from('official_binary_data');
  const entry = { size: metadata.length, offset: String(preceding.length) };
  return archive(
    { files: { 'official.bin': { offset: '0', size: String(preceding.length) }, 'package.json': entry } },
    Buffer.concat([preceding, metadata])
  );
}

function packedLocalized(version = '2.39.0') {
  const metadata = Buffer.from(JSON.stringify({
    name: 'antigravity-client',
    version,
    description: '// Antigravity 2.0 Chinese Localization Engine'
  }));
  const preceding = Buffer.from('localized_binary_data');
  const entry = { size: metadata.length, offset: String(preceding.length) };
  return archive(
    { files: { 'localized.bin': { offset: '0', size: String(preceding.length) }, 'package.json': entry } },
    Buffer.concat([preceding, metadata])
  );
}

async function tmpdir(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'antigravity-self-heal-test-'));
  t.after(async () => {
    const resolved = path.resolve(dir);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.match(path.basename(resolved), /^antigravity-self-heal-test-/);
    await fsp.rm(resolved, { recursive: true, force: true });
  });
  return dir;
}

test('shouldRebuildFromInstalled 只对“无同版本预置补丁”放行现场重建', () => {
  assert.equal(shouldRebuildFromInstalled({ success: false, code: 'VERSION_MISMATCH' }), true);
  assert.equal(shouldRebuildFromInstalled({ success: false, code: 'NO_PATCH_FOUND' }), true);
  assert.equal(shouldRebuildFromInstalled({ success: false, code: 'APP_RUNNING' }), false);
  assert.equal(shouldRebuildFromInstalled({ success: false, code: 'PROCESS_CHECK_FAILED' }), false);
  assert.equal(shouldRebuildFromInstalled({ success: false, code: 'BACKUP_FAILED' }), false);
  assert.equal(shouldRebuildFromInstalled({ success: true, code: 'ALREADY_LOCALIZED' }), false);
  assert.equal(shouldRebuildFromInstalled(null), false);
});

test('needsHeal 尊重用户选择的官方英文状态', () => {
  const base = { isInstalled: true, isLocalized: false };
  assert.equal(needsHeal(base, null), true);
  assert.equal(needsHeal(base, 'localized'), true);
  assert.equal(needsHeal(base, 'official'), false);
  assert.equal(needsHeal({ isInstalled: true, isLocalized: true }, 'localized'), false);
  assert.equal(needsHeal({ isInstalled: false, isLocalized: false }, 'localized'), false);
  assert.equal(needsHeal(null, 'localized'), false);
});

test('healLocalization 未安装时不调用重建', async t => {
  const dir = await tmpdir(t);
  let rebuilt = false;
  const result = await healLocalization({
    appDir: path.join(dir, 'not-installed'),
    rebuild: async () => { rebuilt = true; }
  });
  assert.equal(result.success, false);
  assert.equal(result.code, 'NOT_INSTALLED');
  assert.equal(rebuilt, false);
});

test('healLocalization 已汉化时直接返回，不重复重建', async t => {
  const dir = await tmpdir(t);
  const appDir = path.join(dir, 'app');
  const resDir = path.join(appDir, 'resources');
  await fsp.mkdir(resDir, { recursive: true });
  const asarPath = path.join(resDir, 'app.asar');
  await fsp.writeFile(asarPath, packedLocalized('2.39.0'));

  let rebuilt = false;
  const result = await healLocalization({
    appDir,
    rebuild: async () => { rebuilt = true; }
  });
  assert.equal(result.success, true);
  assert.equal(result.code, 'ALREADY_LOCALIZED');
  assert.equal(result.rebuilt, false);
  assert.equal(rebuilt, false);
});

test('healLocalization 用户选择官方英文时保持停用', async t => {
  const dir = await tmpdir(t);
  const appDir = path.join(dir, 'app');
  const resDir = path.join(appDir, 'resources');
  await fsp.mkdir(resDir, { recursive: true });
  const asarPath = path.join(resDir, 'app.asar');
  const officialBytes = packedOfficial('2.39.0');
  await fsp.writeFile(asarPath, officialBytes);

  const stateStore = createRecoveryStateStore({ directory: path.join(dir, 'state') });
  await stateStore.setDesiredState({ asarPath, desiredState: 'official', appVersion: '2.39.0' });

  let rebuilt = false;
  const result = await healLocalization({
    appDir,
    stateStore,
    rebuild: async () => { rebuilt = true; }
  });
  assert.equal(result.success, true);
  assert.equal(result.code, 'AUTO_RECOVERY_DISABLED');
  assert.equal(rebuilt, false);
  assert.deepEqual(await fsp.readFile(asarPath), officialBytes);
});

test('healLocalization 官方更新覆盖后用现场文件重建并写入状态账本', async t => {
  const dir = await tmpdir(t);
  const appDir = path.join(dir, 'app');
  const resDir = path.join(appDir, 'resources');
  await fsp.mkdir(resDir, { recursive: true });
  const asarPath = path.join(resDir, 'app.asar');
  await fsp.writeFile(asarPath, packedOfficial('2.40.0'));

  const stateStore = createRecoveryStateStore({ directory: path.join(dir, 'state') });
  await stateStore.setDesiredState({ asarPath, desiredState: 'localized', appVersion: '2.39.0' });

  let rebuildCalls = 0;
  const result = await healLocalization({
    appDir,
    stateStore,
    rebuild: async () => {
      rebuildCalls += 1;
      // 模拟 runLocalizationWorkflow：以当前官方文件为基础重打包并覆盖
      await fsp.writeFile(asarPath, packedLocalized('2.40.0'));
    }
  });

  assert.equal(rebuildCalls, 1);
  assert.equal(result.success, true);
  assert.equal(result.code, 'REBUILT');
  assert.equal(result.rebuilt, true);
  assert.equal(result.appVersion, '2.40.0');
  assert.equal(result.previousVersion, '2.40.0');

  const state = await stateStore.readTarget(asarPath);
  assert.equal(state.desiredState, 'localized');
  assert.match(state.fileHash || '', /^[a-f0-9]{64}$/);
});

test('healLocalization 重建抛错时保留官方原版并报错', async t => {
  const dir = await tmpdir(t);
  const appDir = path.join(dir, 'app');
  const resDir = path.join(appDir, 'resources');
  await fsp.mkdir(resDir, { recursive: true });
  const asarPath = path.join(resDir, 'app.asar');
  const officialBytes = packedOfficial('2.40.0');
  await fsp.writeFile(asarPath, officialBytes);

  const result = await healLocalization({
    appDir,
    rebuild: async () => { throw new Error('解包失败'); }
  });
  assert.equal(result.success, false);
  assert.equal(result.code, 'REBUILD_FAILED');
  assert.match(result.message, /解包失败/);
  assert.deepEqual(await fsp.readFile(asarPath), officialBytes);
});

test('healLocalization 重建后仍未汉化时报 REBUILD_INCOMPLETE', async t => {
  const dir = await tmpdir(t);
  const appDir = path.join(dir, 'app');
  const resDir = path.join(appDir, 'resources');
  await fsp.mkdir(resDir, { recursive: true });
  const asarPath = path.join(resDir, 'app.asar');
  await fsp.writeFile(asarPath, packedOfficial('2.40.0'));

  const result = await healLocalization({
    appDir,
    rebuild: async () => { /* 什么都没改成 */ }
  });
  assert.equal(result.success, false);
  assert.equal(result.code, 'REBUILD_INCOMPLETE');
});

test('update-guard 单实例锁与签名检测', async t => {
  const dir = await tmpdir(t);
  const lockA = guard.acquirePidLock(dir);
  assert.equal(lockA.acquired, true);

  // 同进程重复获取视为可继续（同一 pid）
  const lockB = guard.acquirePidLock(dir);
  assert.equal(lockB.acquired, true);

  guard.releasePidLock(lockA.pidPath);
  assert.equal(fs.existsSync(lockA.pidPath), false);

  const asarPath = path.join(dir, 'app.asar');
  assert.equal(guard.asarSignature(asarPath), null);
  fs.writeFileSync(asarPath, packedOfficial('2.39.0'));
  const first = guard.asarSignature(asarPath);
  assert.ok(first);
  await new Promise((resolve) => setTimeout(resolve, 25));
  fs.writeFileSync(asarPath, packedOfficial('2.40.0'));
  const second = guard.asarSignature(asarPath);
  assert.notEqual(first, second);
});
