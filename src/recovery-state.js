'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');

function normalizeTargetPath(asarPath) {
  const resolved = path.resolve(asarPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function defaultStateDirectory() {
  if (process.env.ANTIGRAVITY_I18N_STATE_DIR) {
    return path.resolve(process.env.ANTIGRAVITY_I18N_STATE_DIR);
  }
  if (process.platform === 'win32') {
    const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(roaming, 'Antigravity-Chinese-Localization', 'recovery');
  }
  return path.join(os.homedir(), '.config', 'antigravity-chinese-localization', 'recovery');
}

function stateError(message, code = 'STATE_ERROR') {
  const error = new Error(message);
  error.recoveryCode = code;
  return error;
}

class RecoveryStateStore {
  constructor({ directory } = {}) {
    this.directory = path.resolve(directory || defaultStateDirectory());
  }

  paths(asarPath) {
    const targetPath = path.resolve(asarPath);
    const key = crypto.createHash('sha256').update(normalizeTargetPath(targetPath)).digest('hex');
    return {
      targetPath,
      statePath: path.join(this.directory, `${key}.json`),
      lockPath: path.join(this.directory, `${key}.lock`)
    };
  }

  async ensureDirectory() {
    await fsp.mkdir(this.directory, { recursive: true });
    const stat = await fsp.lstat(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw stateError('恢复状态目录必须是普通目录，不能是符号链接');
    }
  }

  async readTarget(asarPath) {
    const { targetPath, statePath } = this.paths(asarPath);
    let raw;
    try {
      raw = await fsp.readFile(statePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw stateError(`无法读取恢复状态: ${error.message}`);
    }
    let value;
    try {
      value = JSON.parse(raw);
    } catch (error) {
      throw stateError(`恢复状态不是有效 JSON: ${error.message}`);
    }
    if (!value || value.schemaVersion !== 1 || value.targetPath !== targetPath ||
        !['localized', 'official'].includes(value.desiredState)) {
      throw stateError('恢复状态格式或目标身份无效');
    }
    return value;
  }

  async writeTarget(asarPath, value) {
    const { statePath } = this.paths(asarPath);
    await this.ensureDirectory();
    const stage = `${statePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(5).toString('hex')}.stage`;
    try {
      await fsp.writeFile(stage, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
      await fsp.rename(stage, statePath);
    } catch (error) {
      try { await fsp.unlink(stage); } catch (_) {}
      throw stateError(`无法写入恢复状态: ${error.message}`);
    }
    return value;
  }

  async setDesiredState({ asarPath, desiredState, appVersion = null }) {
    if (!['localized', 'official'].includes(desiredState)) {
      throw stateError('未知的目标汉化状态');
    }
    const { targetPath } = this.paths(asarPath);
    const previous = await this.readTarget(targetPath);
    return this.writeTarget(targetPath, {
      schemaVersion: 1,
      targetPath,
      desiredState,
      appVersion: appVersion || null,
      fileHash: null,
      updatedAt: new Date().toISOString(),
      previousFileHash: previous && previous.fileHash || null
    });
  }

  async recordSuccess({ asarPath, desiredState, appVersion, fileHash }) {
    if (!['localized', 'official'].includes(desiredState) || !/^[a-f0-9]{64}$/i.test(fileHash || '')) {
      throw stateError('恢复成功状态缺少有效的目标状态或 SHA256');
    }
    const { targetPath } = this.paths(asarPath);
    await this.readTarget(targetPath);
    return this.writeTarget(targetPath, {
      schemaVersion: 1,
      targetPath,
      desiredState,
      appVersion: appVersion || null,
      fileHash: String(fileHash).toLowerCase(),
      updatedAt: new Date().toISOString(),
      previousFileHash: null
    });
  }

  async acquireLock(lockPath, owner) {
    try {
      await fsp.mkdir(lockPath);
    } catch (error) {
      if (error.code === 'EEXIST') return false;
      throw stateError(`无法创建恢复操作锁: ${error.message}`);
    }
    try {
      await fsp.writeFile(path.join(lockPath, 'owner.json'), JSON.stringify(owner), { flag: 'wx' });
      return true;
    } catch (error) {
      try { await fsp.rm(lockPath, { recursive: true, force: true }); } catch (_) {}
      throw stateError(`无法登记恢复操作锁: ${error.message}`);
    }
  }

  processAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      if (error.code === 'EPERM') return true;
      return null;
    }
  }

  async reclaimDeadLock(lockPath) {
    let owner;
    try {
      owner = JSON.parse(await fsp.readFile(path.join(lockPath, 'owner.json'), 'utf8'));
    } catch (_) {
      return false;
    }
    if (!owner || owner.hostname !== os.hostname() || this.processAlive(owner.pid) !== false) {
      return false;
    }
    const stalePath = `${lockPath}.stale-${owner.token || 'unknown'}`;
    try {
      await fsp.rename(lockPath, stalePath);
      await fsp.rm(stalePath, { recursive: true, force: true });
      return true;
    } catch (_) {
      return false;
    }
  }

  async withTargetLock(asarPath, work) {
    await this.ensureDirectory();
    const { lockPath } = this.paths(asarPath);
    const owner = {
      pid: process.pid,
      hostname: os.hostname(),
      token: crypto.randomBytes(16).toString('hex'),
      createdAt: new Date().toISOString()
    };
    let acquired = await this.acquireLock(lockPath, owner);
    if (!acquired && await this.reclaimDeadLock(lockPath)) {
      acquired = await this.acquireLock(lockPath, owner);
    }
    if (!acquired) return { acquired: false };

    let result;
    let workError;
    let warning = null;
    try {
      result = await work();
    } catch (error) {
      workError = error;
    }
    try {
      const ownerPath = path.join(lockPath, 'owner.json');
      const current = JSON.parse(await fsp.readFile(ownerPath, 'utf8'));
      if (current.token === owner.token) {
        await fsp.rm(lockPath, { recursive: true, force: true });
      }
    } catch (error) {
      warning = `恢复操作锁清理失败: ${error.message}`;
    }
    if (workError) throw workError;
    return { acquired: true, result, warning };
  }
}

function createRecoveryStateStore(options) {
  return new RecoveryStateStore(options);
}

module.exports = {
  RecoveryStateStore,
  createRecoveryStateStore,
  defaultStateDirectory,
  normalizeTargetPath
};
