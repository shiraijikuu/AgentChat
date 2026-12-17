// 安装版数据迁移与多副本和解。
//
// 背景：旧 Windows 安装版把聊天数据放在 exe 旁 data/chat，而覆盖安装会清空安装目录；
// 新版安装版改用系统用户目录（%APPDATA%/AgentChat/chat）。升级抢救、绿色覆盖、手动
// 复制都可能让「旧安装目录」和「用户目录」同时存在一份有效数据。
//
// 原则（用户明确要求）：
//   1. 不机械地优先某一个目录：按消息时间、身份活跃时间与数据完整性判断最近实际使用；
//   2. 两份数据都完整保留：合并/重写前先备份，源目录不删除；
//   3. 各自独有的消息、频道绑定、Agent 身份不静默丢弃，也不盲目覆盖：
//      - 消息按 id 取并集并按时间排序；
//      - 频道/身份元数据只补缺失项；同名但内容冲突时保留活动版本，另一份进备份与报告；
//      - 同名但 id/密钥不一致的身份冲突不合并成一条，按最近活跃选活动条目，败方留档；
//   4. 显式 AGENT_CHAT_DIR / config.dataDir 优先级最高，那种情况下不调用本模块。
//
// 搜索索引 .search 是可重建产物，合并改动消息后直接删除，由服务启动全量重建；
// 原始 jsonl、agents.json、channels.json、.agents 凭据不删除。

import fs from 'node:fs';
import path from 'node:path';
import { looksLikeChatDir, migrateLegacyChatDir } from './paths.mjs';
import { mergeReadStates } from './read-state.mjs';

function parseTime(value) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

function maxTime(values) {
  let max = 0;
  for (const v of values) {
    const t = parseTime(v);
    if (t > max) max = t;
  }
  return max;
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// 顶层频道消息文件：<project>.jsonl。channels.json / agents.json 不以 .jsonl 结尾，
// cursors/.search 是目录，天然排除。
export function listMessageFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.jsonl'))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

// 读取一个消息文件：有效消息（保留对象）、无法解析的原始行、最后消息时间。
function readMessages(file) {
  const result = { messages: [], badLines: [], lastMs: 0, count: 0 };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return result;
  }
  for (const line of text.split('\n')) {
    if (!line) continue;
    result.count += 1;
    try {
      const msg = JSON.parse(line);
      result.messages.push(msg);
      const t = parseTime(msg?.ts);
      if (t > result.lastMs) result.lastMs = t;
    } catch {
      result.badLines.push(line);
    }
  }
  return result;
}

// 分析一个聊天目录的活跃程度与完整性。时间优先取内容（消息 ts、身份 lastSeen），
// 文件 mtime 只在没有任何内容时间时兜底——复制/安装动作会刷新 mtime，不能代表使用。
export function analyzeChatDir(dir) {
  const info = {
    dir,
    valid: looksLikeChatDir(dir),
    messageCount: 0,
    badLines: 0,
    lastMessageMs: 0,
    lastSeenMs: 0,
    mtimeMs: 0,
    channelFiles: [],
    agents: null,
    agentCount: 0,
    activityMs: 0,
  };
  if (!info.valid) return info;

  for (const name of listMessageFiles(dir)) {
    const r = readMessages(path.join(dir, name));
    info.messageCount += r.messages.length;
    info.badLines += r.badLines.length;
    info.channelFiles.push(name);
    if (r.lastMs > info.lastMessageMs) info.lastMessageMs = r.lastMs;
  }

  const agents = readJson(path.join(dir, 'agents.json'), null);
  if (agents && typeof agents === 'object' && !Array.isArray(agents)) {
    info.agents = agents;
    info.agentCount = Object.keys(agents).length;
    info.lastSeenMs = maxTime(Object.values(agents).map((a) => a?.lastSeen));
  }

  // mtime 仅兜底：取顶层文件/目录的最大修改时间。
  try {
    let mtime = fs.statSync(dir).mtimeMs || 0;
    for (const name of fs.readdirSync(dir)) {
      try { mtime = Math.max(mtime, fs.statSync(path.join(dir, name)).mtimeMs || 0); } catch {}
    }
    info.mtimeMs = mtime;
  } catch {}

  const contentMs = Math.max(info.lastMessageMs, info.lastSeenMs);
  info.activityMs = contentMs > 0 ? contentMs : info.mtimeMs;
  return info;
}

// 选择更可能是「最近实际使用」的目录。返回 'a' | 'b'。
// 内容活跃时间接近（60s 内，可能是同批迁移/时钟误差）时，用完整性（有效消息多、
// 坏行少、身份多）决定；仍打平则保持调用方给定的优先级（默认 a，即当前活动目录）。
export function pickMoreActive(a, b) {
  if (!a?.valid) return 'b';
  if (!b?.valid) return 'a';
  const NEAR = 60_000;
  if (Math.abs(a.activityMs - b.activityMs) > NEAR) {
    return a.activityMs > b.activityMs ? 'a' : 'b';
  }
  const completeness = (x) =>
    x.messageCount - x.badLines * 5 + x.agentCount * 0.1;
  const ca = completeness(a);
  const cb = completeness(b);
  if (Math.abs(ca - cb) > 0.5) return ca > cb ? 'a' : 'b';
  return 'a';
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function copyPreserving(src, dst) {
  fs.cpSync(src, dst, {
    recursive: true,
    force: true,
    filter: (s) => {
      const rel = path.relative(src, s);
      if (!rel) return true;
      const parts = rel.split(path.sep);
      if (parts.includes('.search')) return false;
      if (parts[parts.length - 1] === '_server.lock') return false;
      return true;
    },
  });
}

// 合并单个频道消息文件：按 id 去重并集，按 ts 升序；无法解析的坏行原样保留在末尾。
// 返回 { changed, added, duplicate, badKept }。
function mergeMessageFile(targetFile, sourceFile) {
  const t = readMessages(targetFile);
  const s = readMessages(sourceFile);
  const byId = new Map();
  for (const m of t.messages) {
    if (m && typeof m === 'object' && m.id != null) byId.set(String(m.id), m);
  }
  const before = byId.size;
  let added = 0;
  let duplicate = 0;
  for (const m of s.messages) {
    if (m && typeof m === 'object' && m.id != null) {
      const id = String(m.id);
      if (byId.has(id)) { duplicate += 1; continue; }
      byId.set(id, m);
      added += 1;
    }
  }

  const knownBad = new Set(t.badLines);
  const badToAppend = s.badLines.filter((line) => !knownBad.has(line));

  const changed = added > 0 || badToAppend.length > 0 || !fs.existsSync(targetFile);
  if (changed) {
    const sorted = [...byId.values()].sort((x, y) => parseTime(x.ts) - parseTime(y.ts));
    const lines = sorted.map((m) => JSON.stringify(m));
    // 坏行不参与排序（无法判断时间），原样保留，store 读取时会跳过且不丢原文。
    for (const line of t.badLines) lines.push(line);
    for (const line of badToAppend) lines.push(line);
    const tmp = `${targetFile}.merge-tmp`;
    fs.writeFileSync(tmp, lines.length ? `${lines.join('\n')}\n` : '', 'utf8');
    fs.renameSync(tmp, targetFile);
  }
  return { changed, added, duplicate, badKept: badToAppend.length, before, after: byId.size };
}

function mergeChannels(targetDir, sourceDir, conflicts) {
  const targetFile = path.join(targetDir, 'channels.json');
  const sourceFile = path.join(sourceDir, 'channels.json');
  const src = readJson(sourceFile, null);
  if (!src || typeof src !== 'object' || Array.isArray(src)) return { changed: false, added: 0 };

  let tgt = readJson(targetFile, null);
  if (!tgt || typeof tgt !== 'object' || Array.isArray(tgt)) {
    // 目标没有可用频道表：直接采用来源（频道绑定 dir/title/note 等完整保留）。
    fs.writeFileSync(targetFile, JSON.stringify(src, null, 2) + '\n', 'utf8');
    return { changed: true, added: Object.keys(src).length, adoptedWhole: true };
  }

  let added = 0;
  let changed = false;
  for (const [name, val] of Object.entries(src)) {
    if (!(name in tgt)) {
      tgt[name] = val;
      added += 1;
      changed = true;
    } else if (JSON.stringify(tgt[name]) !== JSON.stringify(val)) {
      // 同名频道绑定不一致：不覆盖当前值，来源随备份保留，显式记录冲突。
      conflicts.push({
        type: 'channel-binding',
        name,
        kept: 'target',
        target: tgt[name],
        source: val,
      });
    }
  }
  if (changed) fs.writeFileSync(targetFile, JSON.stringify(tgt, null, 2) + '\n', 'utf8');
  return { changed, added };
}

function mergeAgents(targetDir, sourceDir, sourceActivityMs, conflicts) {
  const targetFile = path.join(targetDir, 'agents.json');
  const sourceFile = path.join(sourceDir, 'agents.json');
  const src = readJson(sourceFile, null);
  if (!src || typeof src !== 'object' || Array.isArray(src)) return { changed: false, added: 0 };

  let tgt = readJson(targetFile, null);
  if (!tgt || typeof tgt !== 'object' || Array.isArray(tgt)) {
    fs.writeFileSync(targetFile, JSON.stringify(src, null, 2) + '\n', 'utf8');
    copyCredentialFiles(sourceDir, targetDir);
    return { changed: true, added: Object.keys(src).length, adoptedWhole: true };
  }

  let added = 0;
  let changed = false;

  const mergeSameIdentity = (a, b) => {
    const newerLastSeen = parseTime(b.lastSeen) > parseTime(a.lastSeen)
      ? (b.lastSeen || a.lastSeen)
      : (a.lastSeen || b.lastSeen);
    return {
      ...a,
      ...b,
      id: a.id || b.id,
      keyHash: a.keyHash || b.keyHash,
      createdAt: [a.createdAt, b.createdAt].filter(Boolean).sort()[0],
      lastSeen: newerLastSeen,
      lockedAt: a.lockedAt || b.lockedAt,
      resetCount: Math.max(Number(a.resetCount) || 0, Number(b.resetCount) || 0),
      projects: [...new Set([...(a.projects || []), ...(b.projects || [])])],
      spoken: [...new Set([...(a.spoken || []), ...(b.spoken || [])])],
    };
  };

  for (const [name, sAgent] of Object.entries(src)) {
    if (!tgt[name]) {
      tgt[name] = sAgent;
      added += 1;
      changed = true;
      continue;
    }
    const tAgent = tgt[name];
    const sameIdentity = tAgent.id === sAgent.id && tAgent.keyHash === sAgent.keyHash;
    if (sameIdentity) {
      const merged = mergeSameIdentity(tAgent, sAgent);
      if (JSON.stringify(merged) !== JSON.stringify(tAgent)) {
        tgt[name] = merged;
        changed = true;
      }
      continue;
    }

    // 同名但 id 或密钥不同：身份冲突。按最近活跃选活动条目，败方完整留在备份与报告，
    // 绝不把两条揉成一条，也不用旧密钥静默顶替新密钥。
    const tTime = parseTime(tAgent.lastSeen);
    const sTime = parseTime(sAgent.lastSeen) || sourceActivityMs;
    const keepSource = sTime > tTime;
    conflicts.push({
      type: 'agent-identity',
      name,
      kept: keepSource ? 'source' : 'target',
      keptId: keepSource ? sAgent.id : tAgent.id,
      otherId: keepSource ? tAgent.id : sAgent.id,
      keptLastSeen: keepSource ? sAgent.lastSeen : tAgent.lastSeen,
      otherLastSeen: keepSource ? tAgent.lastSeen : sAgent.lastSeen,
      targetKeyHashPrefix: String(tAgent.keyHash || '').slice(0, 12),
      sourceKeyHashPrefix: String(sAgent.keyHash || '').slice(0, 12),
    });
    if (keepSource) {
      tgt[name] = sAgent;
      changed = true;
    }
  }

  if (changed) fs.writeFileSync(targetFile, JSON.stringify(tgt, null, 2) + '\n', 'utf8');
  copyCredentialFiles(sourceDir, targetDir);
  return { changed, added };
}

// 复制 .agents 凭据文件，但目标已存在同名文件时不覆盖（冲突身份的密钥留备份）。
function copyCredentialFiles(sourceDir, targetDir) {
  const sCred = path.join(sourceDir, '.agents');
  const tCred = path.join(targetDir, '.agents');
  if (!fs.existsSync(sCred)) return { copied: 0, skipped: 0 };
  fs.mkdirSync(tCred, { recursive: true });
  let copied = 0;
  let skipped = 0;
  for (const name of fs.readdirSync(sCred)) {
    const s = path.join(sCred, name);
    const t = path.join(tCred, name);
    try {
      if (!fs.statSync(s).isFile()) continue;
      if (fs.existsSync(t)) { skipped += 1; continue; }
      fs.copyFileSync(s, t);
      copied += 1;
    } catch {}
  }
  return { copied, skipped };
}

// 列出 NSIS 在目标已有数据时留下的旧安装目录抢救快照：migration-backup/exe-chat-N。
export function listLegacyBackups(backupRoot) {
  try {
    return fs.readdirSync(backupRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^exe-chat-\d+$/.test(e.name))
      .map((e) => path.join(backupRoot, e.name))
      .filter((d) => looksLikeChatDir(d));
  } catch {
    return [];
  }
}

// 是否允许桌面端对该目录执行自动迁移/合并。只有「安装版 + 默认兜底目录」才介入；
// env/config 显式数据目录、绿色版、开发态都不自动搬动。
export function shouldReconcile({ installed, source, dir, fallback } = {}) {
  return Boolean(
    installed
    && source === 'default'
    && dir
    && fallback
    && path.resolve(dir) === path.resolve(fallback),
  );
}

// 主入口：让 target（安装版用户聊天目录）与若干旧副本达成不丢数据的和解。
// 返回结构化报告；不抛异常到调用方之外（失败时返回 action:'error'，由主进程记录）。
export function reconcileChatDirs({ target, sources = [], backupRoot = null } = {}) {
  const report = {
    at: new Date().toISOString(),
    target,
    action: 'none',
    sources: [],
    selected: null,
    addedMessages: 0,
    addedChannels: 0,
    addedAgents: 0,
    conflicts: [],
    backupDir: null,
    rebuiltIndex: false,
  };

  try {
    if (!target) return { ...report, action: 'error', error: 'no-target' };

    const validSources = [...new Set((Array.isArray(sources) ? sources : [sources])
      .filter((s) => s && path.resolve(s) !== path.resolve(target) && looksLikeChatDir(s)))];

    const targetInfo = analyzeChatDir(target);

    // 目标还不是有效聊天库：选最活跃/完整的旧副本整体复制（源保留、排除索引锁）。
    if (!targetInfo.valid) {
      if (!validSources.length) return report;
      const ranked = validSources.map(analyzeChatDir)
        .sort((a, b) => (pickMoreActive(a, b) === 'a' ? -1 : 1));
      const best = ranked[0].dir;
      const moved = migrateLegacyChatDir({ sources: [best], target });
      report.action = moved.migrated ? 'copied' : 'copy-skipped';
      report.selected = best;
      report.sources = validSources;
      if (!moved.migrated) report.error = moved.reason;
      return report;
    }

    if (!validSources.length) return report;

    const root = backupRoot || path.join(path.dirname(target), 'migration-backup');
    fs.mkdirSync(root, { recursive: true });
    const backupDir = path.join(root, `pre-merge-${stamp()}`);
    fs.mkdirSync(backupDir, { recursive: true });
    report.backupDir = backupDir;

    // 合并前完整保留当前 target 的原始数据（不含可重建索引/缓存）。
    copyPreserving(target, path.join(backupDir, 'target'));

    // 旧副本按活跃时间从旧到新依次合并，较新的身份冲突后处理。
    const infos = validSources.map((dir) => analyzeChatDir(dir));
    infos.sort((a, b) => (a.activityMs || 0) - (b.activityMs || 0));

    let messageChanged = false;
    for (const info of infos) {
      const source = info.dir;
      report.sources.push(source);
      const sourceBackup = path.join(backupDir, `source-${report.sources.length}`);
      // 已经在备份根里的 NSIS 快照不必再复制一份；其余（如 exe 旁目录）留快照。
      if (path.resolve(path.dirname(source)) !== path.resolve(root)) {
        try { copyPreserving(source, sourceBackup); } catch {}
      }

      // 频道消息文件并集。
      const names = new Set([...listMessageFiles(target), ...listMessageFiles(source)]);
      for (const name of names) {
        const tf = path.join(target, name);
        const sf = path.join(source, name);
        if (!fs.existsSync(sf)) continue;
        if (!fs.existsSync(tf)) {
          fs.copyFileSync(sf, tf);
          messageChanged = true;
          const r = readMessages(tf);
          report.addedMessages += r.messages.length;
        } else {
          const r = mergeMessageFile(tf, sf);
          if (r.changed) messageChanged = true;
          report.addedMessages += r.added;
        }
      }

      const ch = mergeChannels(target, source, report.conflicts);
      report.addedChannels += ch.added || 0;

      const ag = mergeAgents(target, source, info.activityMs, report.conflicts);
      report.addedAgents += ag.added || 0;

      // 阅读位点 / 未读 @ 是独立 UI 状态：按频道单调合并，不覆盖消息与身份；
      // 源 read-state.json 已随 sourceBackup 完整留档。
      try {
        const rsTargetFile = path.join(target, 'read-state.json');
        const rsSourceFile = path.join(source, 'read-state.json');
        const sRs = readJson(rsSourceFile, null);
        if (sRs) {
          const tRs = readJson(rsTargetFile, { version: 1, channels: {} });
          const { data, changed } = mergeReadStates(tRs, sRs);
          if (changed) {
            fs.writeFileSync(rsTargetFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
            report.readStateMerged = true;
          }
        }
      } catch { /* 阅读状态合并不影响消息迁移主流程 */ }
    }

    // 消息有新增/重写：旧 FTS 索引可能缺数据或与重写文件不一致，删除后启动重建。
    if (messageChanged || report.addedMessages > 0) {
      try {
        fs.rmSync(path.join(target, '.search'), { recursive: true, force: true });
        report.rebuiltIndex = true;
      } catch {}
    }

    report.action = 'merged';
    fs.writeFileSync(path.join(root, 'migration-report.json'),
      JSON.stringify(report, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(backupDir, 'report.json'),
      JSON.stringify(report, null, 2) + '\n', 'utf8');
    return report;
  } catch (e) {
    report.action = 'error';
    report.error = String(e && e.stack || e);
    try {
      fs.writeFileSync(path.join(target, 'migration-error.json'),
        JSON.stringify(report, null, 2) + '\n', 'utf8');
    } catch {}
    return report;
  }
}
