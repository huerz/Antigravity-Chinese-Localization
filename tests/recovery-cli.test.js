'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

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

function officialAsar(version = '2.38.0') {
  const metadata = Buffer.from(JSON.stringify({ name: 'antigravity-client', version }));
  return archive({ files: { 'package.json': { size: metadata.length, offset: '0' } } }, metadata);
}

test('public post-account-switch CLI emits JSON and leaves an unowned English client unchanged', {
  skip: process.platform !== 'win32'
}, async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'agy-recovery-cli-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const local = path.join(root, 'Local');
  const roaming = path.join(root, 'Roaming');
  const resources = path.join(local, 'Programs', 'antigravity', 'resources');
  await fsp.mkdir(resources, { recursive: true });
  const target = path.join(resources, 'app.asar');
  const original = officialAsar();
  await fsp.writeFile(target, original);

  const stdout = execFileSync(process.execPath, [path.join(ROOT, 'localize.js'), '--post-account-switch', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      LOCALAPPDATA: local,
      APPDATA: roaming,
      ANTIGRAVITY_I18N_STATE_DIR: path.join(root, 'state')
    },
    windowsHide: true
  });
  const result = JSON.parse(stdout);
  assert.equal(result.success, true);
  assert.equal(result.code, 'NO_RECOVERY_INTENT');
  assert.deepEqual(await fsp.readFile(target), original);
  await assert.rejects(fsp.stat(path.join(resources, 'app.asar.bak')), { code: 'ENOENT' });
});

test('--json is rejected as a standalone flag instead of starting the dashboard', () => {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'localize.js'), '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--json.*修饰/);
  assert.doesNotMatch(result.stdout, /汉化服务已在后台运行/);
});

test('Windows localized launcher delegates to the one-shot CLI and starts the self-heal guard', async () => {
  const launcherBat = await fsp.readFile(path.join(ROOT, '启动汉化版.bat'), 'utf8');
  assert.match(launcherBat, /scripts[\\/]launcher\.js/);
  assert.match(launcherBat, /where node/i);
  // 批处理本身必须保持极简，不得内联轮询或计划任务
  assert.doesNotMatch(launcherBat, /schtasks|Register-WmiEvent|setInterval|while\s*\(/i);
  const launcherSource = await fsp.readFile(path.join(ROOT, 'scripts', 'launcher.js'), 'utf8');
  assert.match(launcherSource, /--launch-localized/);
  // 官方更新覆盖后要能自动重建，因此启动器需要拉起自愈守护
  assert.match(launcherSource, /update-guard\.js/);
  const cliSource = await fsp.readFile(path.join(ROOT, 'localize.js'), 'utf8');
  assert.match(cliSource, /--post-account-switch/);
  assert.match(cliSource, /--launch-localized/);
  const entrypoint = cliSource.slice(
    cliSource.indexOf("process.argv.includes('--post-account-switch') || process.argv.includes('--launch-localized')"),
    cliSource.indexOf("process.argv.includes('--apply-only')")
  );
  // 启动“汉化版”即代表本地化意图；账号切换钩子仍保持 null，不能强改
  assert.match(
    entrypoint,
    /intent:\s*launchLocalized\s*\?\s*'localized'\s*:\s*null/,
    '启动“汉化版”必须声明 localized 意图，账号切换钩子仍保持不强制'
  );
});
