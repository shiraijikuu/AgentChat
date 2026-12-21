// 每频道「阅读位置」的独立持久化。
//
// 只存界面用的已读位点（最后一条消息 id / 序号 / 时间）和未读 @ 计数，
// 绝不写进 <project>.jsonl，也不参与 Agent 协议、hooks 或搜索索引。
// 删掉这个文件只会让界面重新按未读基线计算，原始聊天记录、Agent 身份与密钥
// 完全不受影响。文件放在实际数据目录，随自定义数据目录 / 绿色版 / 迁移一起走。

import path from 'node:path';
import { isValidName, readJsonSafe, writeJsonAtomic } from './store.mjs';

const FILE_NAME = 'read-state.json';

function emptyData() {
  return { version: 1, channels: {} };
}

function finiteNonNegative(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function finiteAnchorOffset(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= -100000 && n <= 100000 ? n : null;
}

export function sanitizeScrollAnchor(input) {
  if (!input || typeof input !== 'object') return null;
  const bottom = input.bottom === true || input.pinned === true;
  const id = typeof input.id === 'string' && input.id.trim() && input.id.length <= 160
    ? input.id.trim()
    : null;
  const offset = finiteAnchorOffset(input.offset);
  const top = finiteNonNegative(input.top);
  const updatedAt = finiteNonNegative(input.updatedAt)
    || Date.parse(input.updatedAt || input.ts || '')
    || Date.now();
  if (!bottom && !id && top === null) return null;
  return {
    version: 2,
    bottom,
    ...(id ? { id } : {}),
    ...(offset !== null ? { offset } : {}),
    ...(top !== null ? { top } : {}),
    updatedAt,
  };
}

export class ReadStateStore {
  constructor(dir) {
    this.file = path.join(dir, FILE_NAME);
    this.data = emptyData();
    const loaded = readJsonSafe(this.file, null);
    // 损坏 / 被手改坏时回落到空状态，不阻断服务启动；原文件由 readJsonSafe 留底。
    if (loaded && typeof loaded === 'object' && loaded.channels && typeof loaded.channels === 'object') {
      this.data = { version: 1, channels: loaded.channels };
    }
  }

  all() {
    return this.data.channels;
  }

  get(project) {
    return this.data.channels[project] || null;
  }

  upsert(project, patch = {}) {
    if (!isValidName(project)) throw new Error('非法频道名');
    const cur = this.data.channels[project] || {};
    const next = { ...cur };

    if (patch.lastReadId != null && String(patch.lastReadId)) {
      next.lastReadId = String(patch.lastReadId);
    }
    if (patch.lastReadTs != null && String(patch.lastReadTs)) {
      next.lastReadTs = String(patch.lastReadTs);
    }
    for (const key of ['lastReadCount', 'mentionUnread']) {
      if (patch[key] != null && Number.isFinite(Number(patch[key]))) {
        next[key] = Math.max(0, Math.trunc(Number(patch[key])));
      }
    }
    if (patch.scroll !== undefined) {
      const scroll = sanitizeScrollAnchor(patch.scroll);
      if (scroll) next.scroll = scroll;
      else if (patch.scroll === null) delete next.scroll;
    }
    next.updatedAt = new Date().toISOString();

    this.data.channels[project] = next;
    this.save();
    return next;
  }

  remove(project) {
    if (this.data.channels[project]) {
      delete this.data.channels[project];
      this.save();
    }
  }

  // 频道改名时把阅读位点整体迁到新键。若新键已存在（极端并发/重复改名），
  // 按单调位点合并，不丢未读 @ 计数。
  renameKey(oldName, newName) {
    if (!oldName || !newName) return;
    const ch = this.data.channels;
    const findKey = (name) => Object.keys(ch)
      .find((k) => k === name || k.toLowerCase() === String(name).toLowerCase());
    const oldKey = findKey(oldName);
    if (!oldKey) return;
    if (oldKey === newName && oldName === newName) return;

    const existingNewKey = Object.keys(ch)
      .find((k) => k !== oldKey && k.toLowerCase() === String(newName).toLowerCase());
    const targetKey = existingNewKey || newName;

    if (ch[targetKey] && targetKey !== oldKey) {
      // 合并器按频道名对齐，而这里两个键名不同；把旧键记录映射到新键再比位点。
      const { data } = mergeReadStates(
        { channels: { [targetKey]: ch[targetKey] } },
        { channels: { [targetKey]: ch[oldKey] } },
      );
      ch[targetKey] = data.channels[targetKey];
    } else {
      ch[targetKey] = ch[oldKey];
    }
    if (targetKey !== oldKey) delete ch[oldKey];
    this.save();
  }

  save() {
    // 写盘失败只影响阅读位点记忆，不能影响发消息主链路；调用方也会 catch。
    try {
      writeJsonAtomic(this.file, this.data);
    } catch {
      /* 忽略持久化失败，内存态仍可服务本次运行 */
    }
  }
}

function positionOf(c) {
  const count = Number(c?.lastReadCount) || 0;
  const ts = Date.parse(c?.lastReadTs || '') || 0;
  return { count, ts };
}

// 两份阅读状态的非破坏合并（用于旧安装目录 / AppData 冲突和解）。
// 阅读位点本质单调：序号更大（序号相同看时间）的一方读得更靠后，整体采用；
// 位点完全相同（同一基线的两个分叉）时，未读 @ 计数取较大值，避免漏掉提醒。
// 这是纯 UI 状态合并，不触碰任何消息；源文件在合并前已由迁移流程完整备份。
export function mergeReadStates(target, source) {
  const out = emptyData();
  const tc = target?.channels;
  if (tc && typeof tc === 'object') out.channels = { ...tc };

  const sc = source?.channels;
  if (!sc || typeof sc !== 'object') return { data: out, changed: false };

  let changed = false;
  for (const [name, raw] of Object.entries(sc)) {
    if (!raw || typeof raw !== 'object') continue;
    const t = out.channels[name];
    if (!t) {
      out.channels[name] = { ...raw };
      changed = true;
      continue;
    }

    const a = positionOf(t);
    const b = positionOf(raw);
    if (b.count > a.count || (b.count === a.count && b.ts > a.ts)) {
      if (b.count === a.count) {
        // 同序号、仅时间略新：可能只是写入时刻不同，保留两边较大的 @ 计数。
        out.channels[name] = {
          ...t,
          ...raw,
          mentionUnread: Math.max(Number(t.mentionUnread) || 0, Number(raw.mentionUnread) || 0),
        };
      } else {
        // 源方位点明显更靠后：采用源方记录（其未读计数通常已随阅读清零），
        // 不把旧位点的未读数叠加到已读位点上。
        out.channels[name] = { ...raw };
      }
      changed = true;
    } else if (a.count === b.count) {
      const mu = Math.max(Number(t.mentionUnread) || 0, Number(raw.mentionUnread) || 0);
      if (mu !== (Number(t.mentionUnread) || 0)) {
        out.channels[name] = { ...t, mentionUnread: mu };
        changed = true;
      }
    }
  }

  return { data: out, changed };
}
