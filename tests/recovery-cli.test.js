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

test('Windows localized launcher delegates to the one-shot CLI and never installs a watcher', async () => {
  const launcher = await fsp.readFile(path.join(ROOT, '启动汉化版.bat'), 'utf8');
  assert.match(launcher, /--launch-localized/);
  assert.match(launcher, /where node/i);
  assert.doesNotMatch(launcher, /schtasks|Register-WmiEvent|setInterval|while\s*\(/i);
  const cliSource = await fsp.readFile(path.join(ROOT, 'localize.js'), 'utf8');
  assert.match(cliSource, /--post-account-switch/);
  assert.match(cliSource, /--launch-localized/);
  const entrypoint = cliSource.slice(
    cliSource.indexOf("process.argv.includes('--post-account-switch') || process.argv.includes('--launch-localized')"),
    cliSource.indexOf("process.argv.includes('--apply-only')")
  );
  assert.match(entrypoint, /intent:\s*null/, '启动自检必须保留官方英文意图，不得强制改写为 localized');
});
