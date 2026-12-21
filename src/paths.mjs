// 数据目录解析。
//
// 优先级：环境变量 AGENT_CHAT_DIR → 本机配置 → 调用方给的默认位置。
//
// 早先这里写死了作者自己的盘符路径，别人克隆下来会读到一个不存在的目录，
// 打包给用户也一样。现在源码里不出现任何绝对路径，个性化配置放仓库外面。
//
// 本机配置找几个地方，先找到的算数：
//   <exe 目录>\agentchat.local.json         打包版
//   %USERPROFILE%\.agentchat\config.json    机器级，开发态和打包版都能读到
//   <项目根>\agentchat.local.json           仓库内覆盖，已 gitignore
// 内容长这样：
//   { "dataDir": "D:\\AgentChatData", "defaultName": "me" }
//
// 桌面端第一次为「新用户/绿色版」选定一个稳定目录后，会调用 rememberDataDir
// 把它写进用户级 config，CLI、后台服务和更新后的程序就都能找到同一份数据；
// 已经显式配置过的 dataDir 永远不会被覆盖。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

// 用户主目录。允许用 AGENT_CHAT_HOME 覆盖，主要给测试和便携部署一个隔离入口；
// 正常用户不设这个变量，行为与 os.homedir() 完全一致。
function homeDir() {
  return process.env.AGENT_CHAT_HOME || os.homedir();
}

// 用户级配置/数据根。Windows 下与 Electron 的 app.getPath('appData') 对齐
// （%APPDATA%\AgentChat），其它平台落在 ~/.agentchat。
export function userDataRoot() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(homeDir(), 'AppData', 'Roaming');
    return path.join(appData, 'AgentChat');
  }
  return path.join(homeDir(), '.agentchat');
}

// CLI / 独立服务在没有任何显式配置时的默认聊天目录：用户目录下，不随当前
// 工作目录漂移，也不放进可能被覆盖的程序安装目录。
export function defaultChatDir() {
  return path.join(userDataRoot(), 'chat');
}

function userConfigFile() {
  return path.join(homeDir(), '.agentchat', 'config.json');
}

function configCandidates() {
  const list = [];
  // 打包后 src 在 app.asar 里，exe 所在目录才是人真正会放配置的地方
  try {
    list.push(path.join(path.dirname(process.execPath), 'agentchat.local.json'));
  } catch { /* 拿不到就算了 */ }
  list.push(userConfigFile());
  list.push(path.join(ROOT, 'agentchat.local.json'));
  list.push(path.join(process.cwd(), 'agentchat.local.json'));
  return [...new Set(list)];
}

let cached = null;

export function readLocalConfig() {
  if (cached) return cached;
  cached = {};
  for (const file of configCandidates()) {
    try {
      if (!fs.existsSync(file)) continue;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        cached = raw;
        break;
      }
    } catch {
      // 配置文件写坏了就当没有。启动不能挂在一个可选文件上。
    }
  }
  return cached;
}

// 测试需要在同一进程里切换 AGENT_CHAT_HOME / 配置文件时清缓存。
export function resetConfigCache() {
  cached = null;
}

// 目录是否可创建且可写。不抛异常，供桌面端在「程序目录只读 / 用户目录」之间选择。
export function isWritableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// 一个目录看起来是不是已经有聊天数据。旧版本/绿色版的数据就在 exe 旁 data/chat，
// 升级时靠这个探测原地沿用，而不是当成空目录换到用户目录让人以为记录丢了。
export function looksLikeChatDir(dir) {
  try {
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return false;
    if (fs.existsSync(path.join(dir, 'channels.json'))) return true;
    if (fs.existsSync(path.join(dir, 'agents.json'))) return true;
    if (fs.existsSync(path.join(dir, '.agents'))) return true;
    return fs.readdirSync(dir).some((name) => name.endsWith('.jsonl'));
  } catch {
    return false;
  }
}

// 旧版本把聊天数据放在程序目录（exe 旁 data/chat）。NSIS 覆盖安装会先静默卸载旧版并
// 清空安装目录，因此桌面端在首次切到「用户数据目录」时，需要把旧记录复制迁移过来。
//
// 原则：
//   - 只复制，不删除源目录；原始 jsonl/身份/游标留在原处，迁移失败也不丢数据；
//   - 目标已经像一个聊天目录时整体跳过，绝不覆盖新数据（冲突由安装器/用户另行备份）；
//   - .search 是可重建的 FTS 索引、_server.lock 是运行期锁，不搬，避免把旧锁/旧索引
//     状态带过来；索引在新目录自动重建。
// sources 按优先级传入（如 exe 旁 data/chat、安装器抢救备份），取第一个有效源。
export function migrateLegacyChatDir({ sources = [], target } = {}) {
  if (!target) return { migrated: false, reason: 'no-target' };
  if (looksLikeChatDir(target)) return { migrated: false, reason: 'target-has-data', target };

  const from = (Array.isArray(sources) ? sources : [sources])
    .find((candidate) => candidate && looksLikeChatDir(candidate));
  if (!from) return { migrated: false, reason: 'no-source', target };

  try {
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(from, target, {
      recursive: true,
      force: true,
      filter: (src) => {
        const rel = path.relative(from, src);
        if (!rel) return true;
        const parts = rel.split(path.sep);
        if (parts.includes('.search')) return false;
        if (parts[parts.length - 1] === '_server.lock') return false;
        return true;
      },
    });
    const marker = path.join(target, '.migrated-from-exe.json');
    fs.writeFileSync(marker, JSON.stringify({
      from,
      at: new Date().toISOString(),
      note: 'copied, source retained',
    }, null, 2), 'utf8');
    return { migrated: true, from, target };
  } catch (e) {
    return { migrated: false, reason: 'copy-failed', error: String(e && e.message || e), from, target };
  }
}

// 与 resolveDataDir 相同，但额外返回目录来源：
//   env     来自 AGENT_CHAT_DIR（测试/一次性指定，不应回写全局 config）
//   config  来自某个 agentchat.local.json 或用户 config
//   default 来自调用方 fallback（首次启动的新用户/绿色版）
export function resolveDataDirEx(fallback) {
  const fromEnv = process.env.AGENT_CHAT_DIR;
  if (fromEnv && fromEnv.trim()) {
    const dir = fromEnv.trim();
    fs.mkdirSync(dir, { recursive: true });
    return { dir, source: 'env' };
  }

  const configured = readLocalConfig().dataDir;
  if (typeof configured === 'string' && configured.trim()) {
    const dir = configured.trim();
    fs.mkdirSync(dir, { recursive: true });
    return { dir, source: 'config' };
  }

  const fb = fallback || defaultChatDir();
  fs.mkdirSync(fb, { recursive: true });
  return { dir: fb, source: 'default' };
}

export function resolveDataDir(fallback) {
  return resolveDataDirEx(fallback).dir;
}

// 桌面端首次为 default 来源选定目录后，把它固化到用户级 config，
// 让 CLI / 后台服务 / 更新后的程序解析到同一份数据。
//
// 规则：
//   - env 显式指定（自动化测试、临时副本）不写，避免污染用户真实配置；
//   - 用户 config 已存在有效 dataDir 时不覆盖（旧用户/高级用户优先）；
//   - 其它键（defaultName 等）原样保留。
// configFile 可注入，仅用于测试。
export function rememberDataDir(dir, { source = 'default', configFile = null } = {}) {
  if (!dir) return { written: false, reason: 'empty' };
  if (source === 'env') return { written: false, reason: 'env' };

  const file = configFile || userConfigFile();
  try {
    let raw = {};
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed;
      } catch {
        // 原文件损坏时不强行覆盖，避免抹掉用户其它设置；交给用户手动修。
        return { written: false, reason: 'bad-existing-config' };
      }
    }
    if (typeof raw.dataDir === 'string' && raw.dataDir.trim()) {
      return { written: false, reason: 'exists' };
    }
    raw.dataDir = dir;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(raw, null, 2), 'utf8');
    resetConfigCache();
    return { written: true, file };
  } catch (e) {
    return { written: false, reason: 'error', error: e.message };
  }
}

// 更新用户级机器配置（不是安装目录里的便携配置）。用于首次引导中的记忆根目录等
// 通用设置。已有配置损坏时拒绝覆盖，避免抹掉 dataDir/defaultName 等用户数据。
export function updateUserConfig(patch, { configFile = null } = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { written: false, reason: 'invalid-patch' };
  }
  const file = configFile || userConfigFile();
  let raw = {};
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { written: false, reason: 'bad-existing-config' };
      }
      raw = parsed;
    } catch {
      return { written: false, reason: 'bad-existing-config' };
    }
  }

  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null || String(value).trim() === '') delete raw[key];
    else raw[key] = value;
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  resetConfigCache();
  return { written: true, file, config: raw };
}

// 界面首次打开时用的名字。
//
// 名字一旦发出第一条消息就锁死，所以这个默认值必须能改，不能像以前那样写死在
// 界面里。没配置就用系统用户名，剔掉不合法字符（名字只允许字母数字下划线连字符，
// 中文用户名会整个被剔空），剔空了退到 agent。
export function resolveDefaultName() {
  const configured = readLocalConfig().defaultName;
  if (typeof configured === 'string' && configured.trim()) return configured.trim();
  let name = '';
  try {
    name = String(os.userInfo().username || '').replace(/[^A-Za-z0-9_-]/g, '');
  } catch { /* 有些环境拿不到 */ }
  return name || 'agent';
}
