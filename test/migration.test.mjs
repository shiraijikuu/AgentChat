// 安装版数据迁移和解：最近活跃选择、消息并集去重排序、身份一致合并/冲突留档、
// 频道绑定保留、坏行不丢、备份与源保留、显式数据目录不自动迁移。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  analyzeChatDir,
  pickMoreActive,
  reconcileChatDirs,
  shouldReconcile,
  listLegacyBackups,
} from '../src/data-migration.mjs';
import { resolveDataDirEx, resetConfigCache } from '../src/paths.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-migrate-'));
const originalEnvDir = process.env.AGENT_CHAT_DIR;
const originalHome = process.env.AGENT_CHAT_HOME;

beforeEach(() => {
  delete process.env.AGENT_CHAT_DIR;
  delete process.env.AGENT_CHAT_HOME;
  resetConfigCache();
});
afterEach(() => {
  if (originalEnvDir === undefined) delete process.env.AGENT_CHAT_DIR;
  else process.env.AGENT_CHAT_DIR = originalEnvDir;
  if (originalHome === undefined) delete process.env.AGENT_CHAT_HOME;
  else process.env.AGENT_CHAT_HOME = originalHome;
  resetConfigCache();
});

let seq = 0;
function makeChat(base, { messages = [], agents = null, channels = null, badLines = [] } = {}) {
  const dir = path.join(root, `${base}-${seq++}`);
  fs.mkdirSync(dir, { recursive: true });
  if (messages.length || badLines.length) {
    const lines = messages.map((m) => JSON.stringify({
      id: m.id,
      ts: m.ts,
      project: 'general',
      from: m.from || 'tester',
      body: m.body || m.id,
      ...m,
    }));
    for (const b of badLines) lines.push(b);
    fs.writeFileSync(path.join(dir, 'general.jsonl'), `${lines.join('\n')}\n`, 'utf8');
  }
  if (agents) fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify(agents, null, 2), 'utf8');
  if (channels) fs.writeFileSync(path.join(dir, 'channels.json'), JSON.stringify(channels, null, 2), 'utf8');
  return dir;
}

const msg = (id, ts, extra = {}) => ({ id, ts, ...extra });
const agent = (id, keyHash, lastSeen, extra = {}) => ({
  id, keyHash, lastSeen,
  createdAt: '2026-12-01T00:00:00+08:00',
  projects: ['general'], spoken: ['general'], resetCount: 0, ...extra,
});

test('消息按 id 取并集、按时间排序，重复 id 不重复追加', () => {
  const target = makeChat('t', { messages: [msg('m1', '2026-12-17T10:00:00+08:00'), msg('m3', '2026-12-17T12:00:00+08:00')] });
  const source = makeChat('s', { messages: [msg('m2', '2026-12-17T11:00:00+08:00'), msg('m1', '2026-12-17T10:00:00+08:00')] });
  const backupRoot = path.join(root, 'bak1');

  const r = reconcileChatDirs({ target, sources: [source], backupRoot });
  assert.equal(r.action, 'merged');
  assert.equal(r.addedMessages, 1);

  const ids = fs.readFileSync(path.join(target, 'general.jsonl'), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l).id);
  assert.deepEqual(ids, ['m1', 'm2', 'm3']);
  // 源目录保留
  assert.ok(fs.existsSync(path.join(source, 'general.jsonl')));
  // 合并前 target 已备份
  assert.ok(fs.existsSync(path.join(r.backupDir, 'target', 'general.jsonl')));
});

test('身份一致（id+keyHash 相同）时合并频道列表，不产生冲突', () => {
  const target = makeChat('t2', {
    messages: [msg('a', '2026-12-17T10:00:00+08:00')],
    agents: { doubao: agent('ag_1', 'hashsame', '2026-12-17T10:00:00+08:00', { projects: ['general'] }) },
  });
  const source = makeChat('s2', {
    messages: [msg('b', '2026-12-17T11:00:00+08:00')],
    agents: { doubao: agent('ag_1', 'hashsame', '2026-12-17T11:00:00+08:00', { projects: ['agentdesk'] }) },
  });
  const r = reconcileChatDirs({ target, sources: [source], backupRoot: path.join(root, 'bak2') });
  assert.equal(r.conflicts.length, 0);
  const agents = JSON.parse(fs.readFileSync(path.join(target, 'agents.json'), 'utf8'));
  assert.equal(agents.doubao.keyHash, 'hashsame');
  assert.deepEqual([...agents.doubao.projects].sort(), ['agentdesk', 'general']);
  assert.equal(agents.doubao.lastSeen, '2026-12-17T11:00:00+08:00');
});

test('同名身份密钥冲突：来源更近时采用来源，旧身份进备份与冲突报告，不丢弃', () => {
  const target = makeChat('t3', {
    messages: [msg('a', '2026-12-10T10:00:00+08:00')],
    agents: { doubao: agent('ag_old', 'oldhash', '2026-12-10T10:00:00+08:00') },
  });
  const source = makeChat('s3', {
    messages: [msg('b', '2026-12-16T10:00:00+08:00')],
    agents: { doubao: agent('ag_new', 'newhash', '2026-12-16T10:00:00+08:00') },
  });
  const r = reconcileChatDirs({ target, sources: [source], backupRoot: path.join(root, 'bak3') });
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].type, 'agent-identity');
  assert.equal(r.conflicts[0].kept, 'source');

  const agents = JSON.parse(fs.readFileSync(path.join(target, 'agents.json'), 'utf8'));
  assert.equal(agents.doubao.id, 'ag_new');
  assert.equal(agents.doubao.keyHash, 'newhash');

  // 旧 target 身份完整保留在合并前备份
  const backed = JSON.parse(fs.readFileSync(path.join(r.backupDir, 'target', 'agents.json'), 'utf8'));
  assert.equal(backed.doubao.keyHash, 'oldhash');
  // 报告落盘
  assert.ok(fs.existsSync(path.join(path.dirname(r.backupDir), 'migration-report.json')));
});

test('同名身份冲突：当前目录更近时保留当前密钥，来源进备份', () => {
  const target = makeChat('t4', {
    messages: [msg('a', '2026-12-17T10:00:00+08:00')],
    agents: { doubao: agent('ag_cur', 'curhash', '2026-12-17T10:00:00+08:00') },
  });
  const source = makeChat('s4', {
    messages: [msg('b', '2026-12-01T10:00:00+08:00')],
    agents: { doubao: agent('ag_older', 'olderhash', '2026-12-01T10:00:00+08:00') },
  });
  const r = reconcileChatDirs({ target, sources: [source], backupRoot: path.join(root, 'bak4') });
  assert.equal(r.conflicts[0].kept, 'target');
  const agents = JSON.parse(fs.readFileSync(path.join(target, 'agents.json'), 'utf8'));
  assert.equal(agents.doubao.keyHash, 'curhash');
  // 来源快照保留
  assert.ok(fs.existsSync(path.join(r.backupDir, 'source-1', 'agents.json')));
});

test('频道绑定：独有频道（含项目 dir）合并；同名绑定冲突不覆盖并记录', () => {
  const target = makeChat('t5', {
    messages: [msg('a', '2026-12-17T10:00:00+08:00')],
    channels: {
      general: { title: '常规', dir: 'E:\\codex\\chat', boundAt: 'x' },
      onlyTarget: { title: '目标独有' },
    },
  });
  const source = makeChat('s5', {
    messages: [msg('b', '2026-12-17T11:00:00+08:00')],
    channels: {
      general: { title: '常规', dir: 'D:\\other', boundAt: 'y' },
      agentchat: { title: 'AgentChat', dir: 'E:\\codex\\AgentChat' },
    },
  });
  const r = reconcileChatDirs({ target, sources: [source], backupRoot: path.join(root, 'bak5') });
  const channels = JSON.parse(fs.readFileSync(path.join(target, 'channels.json'), 'utf8'));
  assert.equal(channels.agentchat.dir, 'E:\\codex\\AgentChat');
  assert.equal(channels.onlyTarget.title, '目标独有');
  // 同名 general 保留当前绑定，不被来源覆盖
  assert.equal(channels.general.dir, 'E:\\codex\\chat');
  assert.ok(r.conflicts.some((c) => c.type === 'channel-binding' && c.name === 'general'));
});

test('无法解析的坏行原样保留，不被合并丢弃', () => {
  const target = makeChat('t6', { messages: [msg('a', '2026-12-17T10:00:00+08:00')] });
  const source = makeChat('s6', {
    messages: [msg('b', '2026-12-17T11:00:00+08:00')],
    badLines: ['{broken json line 保留'],
  });
  reconcileChatDirs({ target, sources: [source], backupRoot: path.join(root, 'bak6') });
  const text = fs.readFileSync(path.join(target, 'general.jsonl'), 'utf8');
  assert.match(text, /broken json line/);
});

test('目标无有效数据时，从更活跃完整的旧副本复制（排除索引/锁）', () => {
  const older = makeChat('old7', { messages: [msg('o1', '2026-12-01T10:00:00+08:00')] });
  const newer = makeChat('new7', {
    messages: [msg('n1', '2026-12-16T10:00:00+08:00'), msg('n2', '2026-12-16T11:00:00+08:00')],
    agents: { x: agent('ag', 'h', '2026-12-16T11:00:00+08:00') },
  });
  fs.mkdirSync(path.join(newer, '.search'), { recursive: true });
  fs.writeFileSync(path.join(newer, '.search', 'index.sqlite'), 'idx');
  fs.writeFileSync(path.join(newer, '_server.lock'), 'pid');

  const target = path.join(root, 'empty-target-7');
  const r = reconcileChatDirs({ target, sources: [older, newer], backupRoot: path.join(root, 'bak7') });
  assert.equal(r.action, 'copied');
  assert.equal(path.resolve(r.selected), path.resolve(newer));
  assert.ok(fs.existsSync(path.join(target, 'general.jsonl')));
  assert.ok(!fs.existsSync(path.join(target, '.search')));
  assert.ok(!fs.existsSync(path.join(target, '_server.lock')));
});

test('pickMoreActive：内容时间优先于复制刷新的 mtime；完整性在时间接近时生效', () => {
  const a = analyzeChatDir(makeChat('pa', { messages: [msg('a', '2026-12-10T10:00:00+08:00')] }));
  const b = analyzeChatDir(makeChat('pb', { messages: [msg('b1', '2026-12-16T10:00:00+08:00'), msg('b2', '2026-12-16T11:00:00+08:00')] }));
  // 即使 a 的文件 mtime 被刷新到更晚，内容时间更旧仍判 b 活跃
  const now = Date.now() / 1000;
  for (const f of fs.readdirSync(a.dir)) {
    try { fs.utimesSync(path.join(a.dir, f), now, now); } catch {}
  }
  const a2 = analyzeChatDir(a.dir);
  assert.equal(pickMoreActive(a2, b), 'b');
});

test('shouldReconcile 仅在安装版 + default 来源 + 默认目录时成立', () => {
  const fb = 'D:\\app\\data\\chat';
  assert.equal(shouldReconcile({ installed: true, source: 'default', dir: fb, fallback: fb }), true);
  assert.equal(shouldReconcile({ installed: true, source: 'env', dir: fb, fallback: fb }), false);
  assert.equal(shouldReconcile({ installed: true, source: 'config', dir: 'E:\\real', fallback: fb }), false);
  assert.equal(shouldReconcile({ installed: false, source: 'default', dir: fb, fallback: fb }), false);
  assert.equal(shouldReconcile({ installed: true, source: 'default', dir: 'E:\\real', fallback: fb }), false);
});

test('显式 AGENT_CHAT_DIR 解析为 env，因此不会触发自动迁移', () => {
  process.env.AGENT_CHAT_DIR = path.join(root, 'explicit-data');
  const r = resolveDataDirEx(path.join(root, 'fallback'));
  assert.equal(r.source, 'env');
  assert.equal(shouldReconcile({ installed: true, source: r.source, dir: r.dir, fallback: path.join(root, 'fallback') }), false);
});

test('listLegacyBackups 只识别 NSIS 抢救快照目录', () => {
  const backupRoot = path.join(root, 'backups');
  const ok = path.join(backupRoot, 'exe-chat-1');
  const other = path.join(backupRoot, 'pre-merge-x');
  fs.mkdirSync(ok, { recursive: true });
  fs.writeFileSync(path.join(ok, 'general.jsonl'), '{}\n');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'general.jsonl'), '{}\n');
  const list = listLegacyBackups(backupRoot).map((d) => path.basename(d));
  assert.deepEqual(list, ['exe-chat-1']);
});
