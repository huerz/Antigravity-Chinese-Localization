'use strict';

const path = require('path');
const {
  checkClientStatus,
  executeAutoRestore,
  hashFile
} = require('../auto-restore');

function messageResult(success, code, message, extra = {}) {
  return { success, code, message, ...extra };
}

async function runGuidedRecovery(options = {}) {
  const {
    appDir,
    getResourcesDir,
    stateStore,
    intent = null,
    forceStop = false
  } = options;
  if (!stateStore || typeof stateStore.withTargetLock !== 'function') {
    throw new Error('runGuidedRecovery 需要 stateStore');
  }
  const resourcesDir = path.resolve((getResourcesDir || (dir => path.join(dir, 'resources')))(appDir));
  const asarPath = path.join(resourcesDir, 'app.asar');

  let locked;
  try {
    locked = await stateStore.withTargetLock(asarPath, async () => {
      let status = await checkClientStatus({ appDir, getResourcesDir });
      if (!status.isInstalled) {
        return messageResult(false, 'NOT_INSTALLED', `未在目标目录找到 Antigravity 程序：${appDir}`);
      }

      if (intent) {
        await stateStore.setDesiredState({
          asarPath,
          desiredState: intent,
          appVersion: status.appVersion
        });
      }
      const target = await stateStore.readTarget(asarPath);
      const desiredState = intent || (target && target.desiredState) || null;
      if (desiredState === 'official') {
        return messageResult(true, 'AUTO_RECOVERY_DISABLED', '用户已选择官方英文版，自动恢复保持停用。', {
          appVersion: status.appVersion
        });
      }

      if (status.isLocalized) {
        let stateWarning = null;
        try {
          await stateStore.recordSuccess({
            asarPath,
            desiredState: 'localized',
            appVersion: status.appVersion,
            fileHash: await hashFile(asarPath)
          });
        } catch (error) {
          stateWarning = error.message;
        }
        return messageResult(true, 'ALREADY_LOCALIZED', `当前客户端 (v${status.appVersion || '未知'}) 已处于汉化状态。`, {
          appVersion: status.appVersion,
          stateWarning
        });
      }

      if (desiredState !== 'localized') {
        return messageResult(true, 'NO_RECOVERY_INTENT', '未发现此前启用汉化的记录，本次只检查，不修改官方英文客户端。', {
          appVersion: status.appVersion
        });
      }

      const result = await executeAutoRestore({
        ...options,
        forceStop
      });
      if (!result.success) return result;

      let stateWarning = null;
      try {
        status = await checkClientStatus({ appDir, getResourcesDir });
        await stateStore.recordSuccess({
          asarPath,
          desiredState: 'localized',
          appVersion: status.appVersion || result.appVersion,
          fileHash: await hashFile(asarPath)
        });
      } catch (error) {
        stateWarning = error.message;
      }
      return { ...result, stateWarning };
    });
  } catch (error) {
    return messageResult(false, error.recoveryCode || 'STATE_ERROR', error.message);
  }

  if (!locked.acquired) {
    return messageResult(false, 'IN_PROGRESS', '同一客户端已有汉化检查或恢复操作正在进行。');
  }
  if (locked.warning) {
    return { ...locked.result, lockWarning: locked.warning };
  }
  return locked.result;
}

module.exports = { runGuidedRecovery };
