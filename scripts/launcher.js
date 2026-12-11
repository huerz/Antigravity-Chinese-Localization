'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');

const ROOT_DIR = path.join(__dirname, '..');
const LOCALIZE_ENTRY = path.join(ROOT_DIR, 'localize.js');
const GUARD_ENTRY = path.join(ROOT_DIR, 'scripts', 'update-guard.js');
const TASK_NAME = 'Antigravity汉化自愈';
const REQUIRED_MAJOR = 18;
const REQUIRED_MINOR = 18;

function assertSupportedNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const supported = major > REQUIRED_MAJOR || (major === REQUIRED_MAJOR && minor >= REQUIRED_MINOR);

  if (!supported) {
    console.error(`[错误] 需要 Node.js >= ${REQUIRED_MAJOR}.${REQUIRED_MINOR}.0，当前为 ${process.versions.node}。`);
    console.error('请先安装或升级 Node.js：https://nodejs.org');
    process.exit(1);
  }
}

function assertEntryExists(entry, label) {
  if (!fs.existsSync(entry)) {
    console.error(`[错误] 当前目录未找到 ${label}，请先完整解压汉化包后再运行。`);
    process.exit(1);
  }
}

function openDashboardWhenReady() {
  if (process.env.ANTIGRAVITY_NO_BROWSER === '1') return;

  const port = Number.parseInt(process.env.PORT, 10) || 3388;
  const url = `http://127.0.0.1:${port}`;
  const timer = setTimeout(() => {
    let command;
    let args;

    if (process.platform === 'win32') {
      command = 'cmd.exe';
      args = ['/c', 'start', '', url];
    } else if (process.platform === 'darwin') {
      command = 'open';
      args = [url];
    } else {
      command = 'xdg-open';
      args = [url];
    }

    spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }, 800);

  timer.unref();
}

function runLocalize(args) {
  const result = spawnSync(process.execPath, [LOCALIZE_ENTRY, ...args], { stdio: 'inherit' });
  process.exit(result.status === null ? 1 : result.status);
}

// 启动常驻自愈守护：官方自动更新覆盖 app.asar 后，由它自动重建汉化
function startGuard() {
  if (process.env.ANTIGRAVITY_NO_GUARD === '1') return;
  if (!fs.existsSync(GUARD_ENTRY)) return;
  try {
    const child = spawn(process.execPath, [GUARD_ENTRY], {
      cwd: ROOT_DIR,
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.on('error', () => {});
    child.unref();
  } catch (_) {}
}

function startupScriptPath() {
  const appData = process.env.APPDATA || path.join(require('node:os').homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Antigravity汉化自愈.vbs');
}

// 无管理员权限时 schtasks 会 Access denied，退回启动目录 + 隐藏 VBS 启动器
function installStartupScript() {
  const target = startupScriptPath();
  const content = [
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Run """${process.execPath}"" ""${GUARD_ENTRY}""", 0, False`,
    ''
  ].join('\r\n');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

function installGuardTask() {
  if (process.platform !== 'win32') {
    console.error('[提示] 自愈守护目前只在 Windows 上自动安装；macOS/Linux 请保持守护进程运行。');
    process.exit(1);
  }
  const tr = `"${process.execPath}" "${GUARD_ENTRY}"`;
  const result = spawnSync('schtasks', [
    '/Create',
    '/TN', TASK_NAME,
    '/SC', 'ONLOGON',
    '/DELAY', '0000:20',
    '/RL', 'LIMITED',
    '/TR', tr,
    '/F'
  ], { stdio: 'ignore', windowsHide: true });

  if (result.status === 0) {
    console.log(`[成功] 已安装登录自愈计划任务“${TASK_NAME}”。`);
  } else {
    const script = installStartupScript();
    console.log('[提示] 计划任务需要更高权限，已改用启动目录方案。');
    console.log(`[成功] 已写入开机自启脚本：${script}`);
  }
  console.log('Antigravity 每次自动更新后，汉化都会在文件落盘稳定后自动重建并覆盖。');
}

function uninstallGuardTask() {
  if (process.platform !== 'win32') process.exit(1);
  let removed = false;
  const result = spawnSync('schtasks', ['/Delete', '/TN', TASK_NAME, '/F'], { stdio: 'ignore', windowsHide: true });
  if (result.status === 0) {
    console.log(`[成功] 已删除计划任务“${TASK_NAME}”。`);
    removed = true;
  }
  const script = startupScriptPath();
  if (fs.existsSync(script)) {
    fs.unlinkSync(script);
    console.log(`[成功] 已删除开机自启脚本：${script}`);
    removed = true;
  }
  if (!removed) {
    console.error('[提示] 未找到自愈计划任务或自启脚本。');
    process.exit(1);
  }
}

function main() {
  const mode = process.argv[2];

  assertSupportedNode();

  if (mode === 'dashboard') {
    assertEntryExists(LOCALIZE_ENTRY, 'localize.js');
    openDashboardWhenReady();
    runLocalize([]);
    return;
  }

  if (mode === 'launch') {
    assertEntryExists(LOCALIZE_ENTRY, 'localize.js');
    startGuard();
    runLocalize(['--launch-localized']);
    return;
  }

  if (mode === 'ensure') {
    assertEntryExists(LOCALIZE_ENTRY, 'localize.js');
    runLocalize(['--ensure', '--quiet']);
    return;
  }

  if (mode === 'guard') {
    assertEntryExists(GUARD_ENTRY, 'scripts/update-guard.js');
    const result = spawnSync(process.execPath, [GUARD_ENTRY, ...process.argv.slice(3)], { stdio: 'inherit' });
    process.exit(result.status === null ? 1 : result.status);
  }

  if (mode === 'install-guard') {
    installGuardTask();
    startGuard();
    return;
  }

  if (mode === 'uninstall-guard') {
    uninstallGuardTask();
    return;
  }

  console.error('[错误] 启动器参数无效，仅支持 dashboard、launch、ensure、guard、install-guard、uninstall-guard。');
  process.exit(1);
}

main();
