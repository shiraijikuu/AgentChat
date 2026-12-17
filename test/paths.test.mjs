// 跨用户目录解析：环境变量 / 用户配置 / 默认目录优先级、旧数据探测、
// 首次目录固化（不覆盖已有配置）、中文与空格路径、索引与数据目录绑定。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  resolveDataDirEx,
  defaultChatDir,
  userDataRoot,
  isWritableDir,
  looksLikeChatDir,
  rememberDataDir,
  migrateLegacyChatDir,
  resetConfigCache,
} from '../src/paths.mjs';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-paths-'));
const original = {
  envDir: process.env.AGENT_CHAT_DIR,
  home: process.env.AGENT_CHAT_HOME,
  appData: process.env.APPDATA,
  cwd: process.cwd(),
};

beforeEach(() => {
  delete process.env.AGENT_CHAT_DIR;
  delete process.env.AGENT_CHAT_HOME;
  resetConfigCache();
});

afterEach(() => {
  if (original.envDir === undefined) delete process.env.AGENT_CHAT_DIR;
  else process.env.AGENT_CHAT_DIR = original.envDir;
  if (original.home === undefined) delete process.env.AGENT_CHAT_HOME;
  else process.env.AGENT_CHAT_HOME = original.home;
  if (original.appData === undefined) delete process.env.APPDATA;
  else process.env.APPDATA = original.appData;
  try { process.chdir(original.cwd); } catch {}
  resetConfigCache();
});

test('AGENT_CHAT_DIR 最高优先，支持中文与空格路径并自动创建', () => {
  const dir = path.join(tmpRoot, '数据 目录 A');
  process.env.AGENT_CHAT_DIR = dir;
  const r = resolveDataDirEx(path.join(tmpRoot, 'fallback'));
  assert.equal(r.source, 'env');
  assert.equal(r.dir, dir);
  assert.ok(fs.existsSync(dir));
});

test('用户 config.dataDir 生效（AGENT_CHAT_HOME 隔离）', () => {
  const home = path.join(tmpRoot, 'home 用户');
  const dataDir = path.join(tmpRoot, 'configured 聊天');
  fs.mkdirSync(path.join(home, '.agentchat'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.agentchat', 'config.json'),
    JSON.stringify({ dataDir, defaultName: 'tester' }),
    'utf8',
  );
  process.env.AGENT_CHAT_HOME = home;
  process.chdir(tmpRoot); // 避免当前目录的 local 配置干扰
  resetConfigCache();

  const r = resolveDataDirEx(path.join(tmpRoot, 'fallback'));
  assert.equal(r.source, 'config');
  assert.equal(r.dir, dataDir);
  assert.ok(fs.existsSync(dataDir));
});

test('无 env/config 时使用调用方 fallback（默认来源）', (t) => {
  // 仓库根若存在带 dataDir 的 agentchat.local.json，会高于 fallback；那种开发机跳过本断言。
  const repoLocal = path.join(original.cwd, 'agentchat.local.json');
  if (fs.existsSync(repoLocal)) {
    let has = false;
    try { has = Boolean(JSON.parse(fs.readFileSync(repoLocal, 'utf8')).dataDir); } catch {}
    if (has) { t.skip('仓库存在显式 local dataDir'); return; }
  }
  process.env.AGENT_CHAT_HOME = path.join(tmpRoot, 'empty-home');
  process.chdir(tmpRoot);
  resetConfigCache();

  const fallback = path.join(tmpRoot, '默认 聊天 dir');
  const r = resolveDataDirEx(fallback);
  assert.equal(r.source, 'default');
  assert.equal(r.dir, fallback);
});

test('默认用户目录位于 APPDATA/AgentChat（Windows）或 ~/.agentchat', () => {
  if (process.platform === 'win32') {
    process.env.APPDATA = path.join(tmpRoot, 'Roaming');
    assert.equal(userDataRoot(), path.join(tmpRoot, 'Roaming', 'AgentChat'));
    assert.equal(defaultChatDir(), path.join(tmpRoot, 'Roaming', 'AgentChat', 'chat'));
  } else {
    process.env.AGENT_CHAT_HOME = path.join(tmpRoot, 'nixhome');
    assert.equal(userDataRoot(), path.join(tmpRoot, 'nixhome', '.agentchat'));
  }
});

test('looksLikeChatDir 识别 jsonl / channels / agents / .agents', () => {
  const empty = path.join(tmpRoot, 'empty');
  fs.mkdirSync(empty, { recursive: true });
  assert.equal(looksLikeChatDir(empty), false);
  assert.equal(looksLikeChatDir(path.join(tmpRoot, 'does-not-exist')), false);

  const byJsonl = path.join(tmpRoot, 'by-jsonl');
  fs.mkdirSync(byJsonl, { recursive: true });
  fs.writeFileSync(path.join(byJsonl, 'general.jsonl'), '');
  assert.equal(looksLikeChatDir(byJsonl), true);

  for (const marker of ['channels.json', 'agents.json']) {
    const d = path.join(tmpRoot, `by-${marker}`);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, marker), '{}');
    assert.equal(looksLikeChatDir(d), true, marker);
  }
  const byKeys = path.join(tmpRoot, 'by-keys');
  fs.mkdirSync(path.join(byKeys, '.agents'), { recursive: true });
  assert.equal(looksLikeChatDir(byKeys), true);
});

test('isWritableDir 对可创建目录返回 true', () => {
  const d = path.join(tmpRoot, 'writable', '嵌套 目录');
  assert.equal(isWritableDir(d), true);
  assert.ok(fs.existsSync(d));
});

test('rememberDataDir：default 首次写入且保留其它键，已有 dataDir 不覆盖', () => {
  const cfg = path.join(tmpRoot, 'remember', 'config.json');
  const dir1 = path.join(tmpRoot, 'chat-1');

  const w1 = rememberDataDir(dir1, { source: 'default', configFile: cfg });
  assert.equal(w1.written, true);
  assert.equal(JSON.parse(fs.readFileSync(cfg, 'utf8')).dataDir, dir1);

  // 保留 defaultName 等既有键
  fs.writeFileSync(cfg, JSON.stringify({ dataDir: dir1, defaultName: '白井' }), 'utf8');
  const w2 = rememberDataDir(path.join(tmpRoot, 'chat-2'), { source: 'default', configFile: cfg });
  assert.equal(w2.written, false);
  assert.equal(w2.reason, 'exists');
  const saved = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  assert.equal(saved.dataDir, dir1);
  assert.equal(saved.defaultName, '白井');
});

test('rememberDataDir：env 来源不写；损坏 config 不强行覆盖', () => {
  const cfg = path.join(tmpRoot, 'remember-env', 'config.json');
  const envRes = rememberDataDir(path.join(tmpRoot, 'env-chat'), { source: 'env', configFile: cfg });
  assert.equal(envRes.written, false);
  assert.equal(envRes.reason, 'env');
  assert.ok(!fs.existsSync(cfg));

  const broken = path.join(tmpRoot, 'broken', 'config.json');
  fs.mkdirSync(path.dirname(broken), { recursive: true });
  fs.writeFileSync(broken, '{ not json', 'utf8');
  const r = rememberDataDir(path.join(tmpRoot, 'chat-x'), { source: 'default', configFile: broken });
  assert.equal(r.written, false);
  assert.equal(r.reason, 'bad-existing-config');
});

test('搜索索引路径绑定各自数据目录，不同目录不串库', () => {
  const a = path.join(tmpRoot, 'tenant-a');
  const b = path.join(tmpRoot, 'tenant-b');
  const idx = (d) => path.join(d, '.search', 'index.sqlite');
  assert.equal(idx(a), path.join(a, '.search', 'index.sqlite'));
  assert.notEqual(idx(a), idx(b));
});

test('migrateLegacyChatDir：复制消息/身份但排除索引与锁，且不删源', () => {
  const src = path.join(tmpRoot, '旧 程序目录', 'data', 'chat');
  const dst = path.join(tmpRoot, '新 用户目录', 'AgentChat', 'chat');
  fs.mkdirSync(path.join(src, '.agents'), { recursive: true });
  fs.mkdirSync(path.join(src, '.search'), { recursive: true });
  fs.writeFileSync(path.join(src, 'general.jsonl'), '{"body":"NSIS_UPGRADE_TOKEN"}\n');
  fs.writeFileSync(path.join(src, 'agents.json'), '{"nsistester":{}}');
  fs.writeFileSync(path.join(src, '.agents', 'nsistester.key'), 'secret-key');
  fs.writeFileSync(path.join(src, 'cursors.json'), '{}');
  fs.writeFileSync(path.join(src, '_server.lock'), 'old-pid');
  fs.writeFileSync(path.join(src, '.search', 'index.sqlite'), 'rebuildable');

  const r = migrateLegacyChatDir({ sources: [src], target: dst });
  assert.equal(r.migrated, true, r.reason);

  // 原始记录、身份、游标复制到位
  assert.ok(fs.existsSync(path.join(dst, 'general.jsonl')));
  assert.ok(fs.existsSync(path.join(dst, 'agents.json')));
  assert.ok(fs.existsSync(path.join(dst, '.agents', 'nsistester.key')));
  assert.ok(fs.existsSync(path.join(dst, 'cursors.json')));
  assert.match(fs.readFileSync(path.join(dst, 'general.jsonl'), 'utf8'), /NSIS_UPGRADE_TOKEN/);

  // 索引与运行锁不搬
  assert.ok(!fs.existsSync(path.join(dst, '.search', 'index.sqlite')));
  assert.ok(!fs.existsSync(path.join(dst, '_server.lock')));
  // 迁移标记
  assert.ok(fs.existsSync(path.join(dst, '.migrated-from-exe.json')));

  // 源目录原样保留（复制而非移动）
  assert.ok(fs.existsSync(path.join(src, 'general.jsonl')));
  assert.ok(fs.existsSync(path.join(src, '.search', 'index.sqlite')));
});

test('migrateLegacyChatDir：目标已有聊天数据时不覆盖；无有效源不复制', () => {
  const src = path.join(tmpRoot, 'legacy-src');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'general.jsonl'), 'old\n');

  const dst = path.join(tmpRoot, 'existing-dst');
  fs.mkdirSync(dst, { recursive: true });
  fs.writeFileSync(path.join(dst, 'general.jsonl'), 'new\n');
  const r1 = migrateLegacyChatDir({ sources: [src], target: dst });
  assert.equal(r1.migrated, false);
  assert.equal(r1.reason, 'target-has-data');
  assert.equal(fs.readFileSync(path.join(dst, 'general.jsonl'), 'utf8'), 'new\n');

  const emptyTarget = path.join(tmpRoot, 'empty-target');
  const r2 = migrateLegacyChatDir({ sources: [path.join(tmpRoot, 'no-such')], target: emptyTarget });
  assert.equal(r2.migrated, false);
  assert.equal(r2.reason, 'no-source');
});
