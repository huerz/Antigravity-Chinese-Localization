'use strict';

const path = require('path');
const { checkClientStatus, hashFile } = require('../auto-restore');

// 只有“本地没有与当前官方版本匹配的预置补丁”才需要现场重建。
// 进程占用、权限不足、版本未知、文件被并发修改等失败必须原样返回，
// 不能把安全门禁降级成强行覆盖。
const REBUILD_REQUIRED_CODES = new Set(['VERSION_MISMATCH', 'NO_PATCH_FOUND']);

function shouldRebuildFromInstalled(result) {
  return Boolean(result && result.success === false && REBUILD_REQUIRED_CODES.has(result.code));
}

// 是否需要在启动/自检时重建汉化：
// - 已安装但 app.asar 不含汉化标记（官方更新覆盖、或手动还原）
// - 且用户没有明确选择官方英文版
function needsHeal(status, desiredState) {
  if (!status || !status.isInstalled) return false;
  if (status.isLocalized) return false;
  if (desiredState === 'official') return false;
  return true;
}

async function readDesiredState(stateStore, asarPath) {
  if (!stateStore || typeof stateStore.readTarget !== 'function') return null;
  try {
    const target = await stateStore.readTarget(asarPath);
    return target ? target.desiredState : null;
  } catch (_) {
    // 状态账本损坏时按“未记录”处理，由调用方决定是否重建。
    return null;
  }
}

/**
 * 用本机当前官方 app.asar 现场重建汉化包并覆盖。
 * 不依赖 app.asar.ready 的版本匹配，因此官方更新到新版本后依然可以自愈。
 * 重建本身由 rebuild() 承担（runLocalizationWorkflow 内部有独立锁与备份保护），
 * 本函数不持有目标锁，避免与重建流程重复加锁。
 */
async function healLocalization({
  appDir,
  getResourcesDir,
  stateStore = null,
  rebuild,
  force = false,
  logger = () => {}
} = {}) {
  if (typeof rebuild !== 'function') {
    return {
      success: false,
      code: 'NO_REBUILDER',
      rebuilt: false,
      appVersion: null,
      message: '缺少现场重建函数，无法自动恢复汉化。'
    };
  }

  const status = await checkClientStatus({ appDir, getResourcesDir });
  if (!status.isInstalled) {
    return {
      success: false,
      code: 'NOT_INSTALLED',
      rebuilt: false,
      appVersion: null,
      message: `未在目标目录找到 Antigravity 程序：${appDir}`
    };
  }

  if (status.isLocalized) {
    return {
      success: true,
      code: 'ALREADY_LOCALIZED',
      rebuilt: false,
      appVersion: status.appVersion,
      message: `当前客户端 (v${status.appVersion || '未知'}) 已处于汉化状态。`
    };
  }

  const desiredState = await readDesiredState(stateStore, status.asarPath);
  if (!force && !needsHeal(status, desiredState)) {
    return {
      success: true,
      code: 'AUTO_RECOVERY_DISABLED',
      rebuilt: false,
      appVersion: status.appVersion,
      message: '用户已选择官方英文版，自动汉化保持停用。'
    };
  }

  logger(`[自愈] 检测到客户端 v${status.appVersion || '未知'} 为官方原版，正在用当前文件现场重建汉化包...`);

  let rebuildError = null;
  try {
    await rebuild();
  } catch (error) {
    rebuildError = error;
  }

  const after = await checkClientStatus({ appDir, getResourcesDir });
  if (!after.isLocalized) {
    return {
      success: false,
      code: rebuildError ? 'REBUILD_FAILED' : 'REBUILD_INCOMPLETE',
      rebuilt: true,
      appVersion: after.appVersion,
      previousVersion: status.appVersion,
      message: `自动重建汉化失败：${rebuildError ? rebuildError.message : '重建后的 app.asar 未包含汉化标记'}`
    };
  }

  let stateWarning = null;
  if (stateStore && typeof stateStore.recordSuccess === 'function') {
    try {
      await stateStore.recordSuccess({
        asarPath: after.asarPath,
        desiredState: 'localized',
        appVersion: after.appVersion,
        fileHash: await hashFile(after.asarPath)
      });
    } catch (error) {
      stateWarning = error.message;
    }
  }

  return {
    success: true,
    code: 'REBUILT',
    rebuilt: true,
    appVersion: after.appVersion,
    previousVersion: status.appVersion,
    stateWarning,
    message: `客户端已更新到 v${after.appVersion || '未知'}，汉化已按当前官方文件自动重建并覆盖。`
  };
}

module.exports = {
  REBUILD_REQUIRED_CODES,
  shouldRebuildFromInstalled,
  needsHeal,
  healLocalization
};
