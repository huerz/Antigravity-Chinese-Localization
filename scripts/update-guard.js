'use strict';

/**
 * Antigravity 汉化自愈守护进程
 *
 * 背景：Antigravity 自动更新会直接用官方英文 app.asar 覆盖汉化包，
 * 原来的“等社区发同版本预置补丁”方案在更新后必然失效。
 *
 * 本守护进程常驻后台，轮询客户端 resources/app.asar：
 *   1. 发现文件被换掉（大小/修改时间变化）且不含汉化标记；
 *   2. 等待文件稳定，避开更新器还在写入的瞬间；
 *   3. 调 `localize.js --ensure --quiet`，用当前官方文件现场重建汉化并覆盖；
 *   4. 如果客户端原本在运行，重建完成后自动重新启动。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { checkClientStatus, isLocalizedAsar } = require('../auto-restore');

const ROOT_DIR = path.join(__dirname, '..');
const LOCALIZE_ENTRY = path.join(ROOT_DIR, 'localize.js');
const DEFAULT_INTERVAL_MS = 15000;
const STABLE_TICKS_REQUIRED = 2;
const LOG_MAX_BYTES = 256 * 1024;

function resolveStateDir() {
  if (process.env.ANTIGRAVITY_I18N_STATE_DIR) {
    return path.resolve(process.env.ANTIGRAVITY_I18N_STATE_DIR);
  }
  const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(base, 'Antigravity-Chinese-Localization');
}

function resolveAppDir() {
  if (process.env.ANTIGRAVITY_APP_DIR) {
    return path.resolve(process.env.ANTIGRAVITY_APP_DIR);
  }
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(local, 'Programs', 'antigravity');
  }
  if (process.platform === 'darwin') {
    return '/Applications/Antigravity.app/Contents';
  }
  return path.join(os.homedir(), 'Antigravity', 'Antigravity-x64');
}

function asarSignature(asarPath) {
  try {
    const stat = fs.statSync(asarPath);
    if (!stat.isFile()) return null;
    return `${stat.size}:${stat.mtimeMs}`;
  } catch (_) {
    return null;
  }
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

// 单实例锁：同一个状态目录只允许一个守护进程
function acquirePidLock(stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  const pidPath = path.join(stateDir, 'guard.pid');
  try {
    const existing = JSON.parse(fs.readFileSync(pidPath, 'utf8'));
    if (existing && processAlive(existing.pid) && existing.pid !== process.pid) {
      return { acquired: false, pidPath, owner: existing };
    }
  } catch (_) {}
  const payload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
  fs.writeFileSync(pidPath, payload, 'utf8');
  return { acquired: true, pidPath };
}

function releasePidLock(pidPath) {
  try {
    const current = JSON.parse(fs.readFileSync(pidPath, 'utf8'));
    if (current && current.pid !== process.pid) return;
  } catch (_) {
    return;
  }
  try { fs.unlinkSync(pidPath); } catch (_) {}
}

function appendLog(stateDir, line) {
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    const logPath = path.join(stateDir, 'guard.log');
    try {
      const stat = fs.statSync(logPath);
      if (stat.size > LOG_MAX_BYTES) {
        fs.renameSync(logPath, `${logPath}.1`);
      }
    } catch (_) {}
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch (_) {}
}

function runEnsure() {
  const result = spawnSync(process.execPath, [LOCALIZE_ENTRY, '--ensure', '--quiet'], {
    cwd: ROOT_DIR,
    stdio: 'ignore',
    windowsHide: true,
    timeout: 15 * 60 * 1000
  });
  return result.status === 0;
}

function relaunchApp(appDir) {
  const candidates = process.platform === 'win32'
    ? [path.join(appDir, 'Antigravity.exe')]
    : [path.join(appDir, 'Antigravity')];
  const exe = candidates.find((candidate) => fs.existsSync(candidate));
  if (!exe) return false;
  try {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch (_) {
    return false;
  }
}

async function isAppRunning(appDir) {
  const { isAppRunningStrict } = require('../process-check');
  try {
    return Boolean(isAppRunningStrict());
  } catch (_) {
    return false;
  }
}

/**
 * 单次检查：返回本次采取的动作，便于测试与 `--once` 使用。
 */
async function guardOnce({ appDir = resolveAppDir(), stateDir = resolveStateDir(), dryRun = false } = {}) {
  const status = await checkClientStatus({ appDir });
  if (!status.isInstalled) return { action: 'not-installed' };
  if (status.isLocalized) return { action: 'already-localized' };

  const wasRunning = await isAppRunning(appDir);
  if (dryRun) return { action: 'would-heal', appVersion: status.appVersion, wasRunning };

  appendLog(stateDir, `检测到官方原版 v${status.appVersion || '未知'}，开始现场重建汉化...`);
  const ok = runEnsure();
  const after = await checkClientStatus({ appDir });
  if (!ok || !after.isLocalized) {
    appendLog(stateDir, `自愈失败（v${after.appVersion || '未知'}），保留官方原版，等待下次重试。`);
    return { action: 'heal-failed', appVersion: after.appVersion, wasRunning };
  }
  if (wasRunning) {
    relaunchApp(appDir);
  }
  appendLog(stateDir, `自愈完成：v${after.appVersion || '未知'} 已重新汉化${wasRunning ? '，客户端已重新启动' : ''}。`);
  return { action: 'healed', appVersion: after.appVersion, wasRunning };
}

async function watch({ appDir = resolveAppDir(), stateDir = resolveStateDir(), intervalMs = DEFAULT_INTERVAL_MS } = {}) {
  const lock = acquirePidLock(stateDir);
  if (!lock.acquired) {
    console.log(`[自愈守护] 已有守护进程在运行 (pid ${lock.owner.pid})，本进程退出。`);
    return;
  }

  const cleanup = () => releasePidLock(lock.pidPath);
  process.on('exit', cleanup);
  process.on('SIGINT', () => { cleanup(); process.exit(0); });
  process.on('SIGTERM', () => { cleanup(); process.exit(0); });

  console.log(`[自愈守护] 已启动，监视 ${path.join(appDir, 'resources')}，轮询间隔 ${intervalMs}ms`);
  appendLog(stateDir, '守护进程启动');

  let lastSignature = null;
  let stableTicks = 0;

  // 启动后先静默观察，避免和更新器/客户端启动抢文件
  await new Promise((resolve) => setTimeout(resolve, 5000));

  for (;;) {
    try {
      const status = await checkClientStatus({ appDir });
      if (status.isInstalled) {
        const signature = asarSignature(status.asarPath);
        if (signature !== lastSignature) {
          lastSignature = signature;
          stableTicks = 0;
        } else {
          stableTicks += 1;
        }

        if (!status.isLocalized && stableTicks >= STABLE_TICKS_REQUIRED) {
          const result = await guardOnce({ appDir, stateDir });
          if (result.action === 'healed') {
            console.log(`[自愈守护] 已自动重建汉化：v${result.appVersion}`);
          }
          // 重建会改写文件，下次循环重新取签名
          lastSignature = null;
          stableTicks = 0;
        }
      } else {
        lastSignature = null;
        stableTicks = 0;
      }
    } catch (error) {
      appendLog(stateDir, `检查失败: ${error && error.message ? error.message : String(error)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function main() {
  const args = process.argv.slice(2);
  const intervalArg = args.indexOf('--interval');
  let intervalMs = DEFAULT_INTERVAL_MS;
  if (intervalArg !== -1) {
    const parsed = Number.parseInt(args[intervalArg + 1], 10);
    if (Number.isFinite(parsed) && parsed >= 2000) intervalMs = parsed;
  }

  if (args.includes('--once')) {
    const result = await guardOnce({ dryRun: args.includes('--dry-run') });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  await watch({ intervalMs });
}

module.exports = {
  resolveAppDir,
  resolveStateDir,
  asarSignature,
  acquirePidLock,
  releasePidLock,
  guardOnce
};

if (require.main === module) {
  main().catch((error) => {
    console.error('[自愈守护] 异常退出:', error && error.message ? error.message : String(error));
    process.exit(1);
  });
}
