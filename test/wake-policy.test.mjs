import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hooks, autoAllWakeEnabled, normalizeWakeSettings } from '../src/hooks.mjs';
import { Store } from '../src/store.mjs';

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-wake-'));
  process.env.AGENT_CHAT_AGENTS_DIR = path.join(dir, 'agents');
  return dir;
}

function recordingHooks(dir, config = {}) {
  fs.writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify({
    doubao: { command: 'node', args: ['-e', 'console.log("should not run")'] },
    ...config,
  }), 'utf8');
  const hooks = new Hooks(dir);
  const spawned = [];
  hooks._spawn = (name) => { spawned.push(name); return true; };
  return { hooks, spawned };
}

test('普通无 @ 消息不触发 Hook；历史自动全体默认不触发，显式 @ 保持触发', () => {
  const dir = tempDir();
  const { hooks, spawned } = recordingHooks(dir);
  const channel = { name: 'agentchat' };

  const ordinary = {
    id: 'm-ordinary', project: 'agentchat', from: 'u1', body: '进度已更新',
    mentions: [], mentionsAll: false, autoAll: false,
  };
  assert.deepEqual(hooks.fire(ordinary, channel), []);
  assert.deepEqual(spawned, []);

  const autoMsg = {
    id: 'm-auto', project: 'agentchat', from: 'u1', body: '@全体成员 hello',
    mentions: ['doubao'], mentionsAll: true, autoAll: true,
  };
  assert.deepEqual(hooks.fire(autoMsg, channel), []);
  assert.deepEqual(spawned, []);

  const explicitMsg = {
    id: 'm-explicit', project: 'agentchat', from: 'u1', body: '@doubao hello',
    mentions: ['doubao'], mentionsAll: false, autoAll: false,
  };
  assert.deepEqual(hooks.fire(explicitMsg, channel), ['doubao']);
  assert.deepEqual(spawned, ['doubao']);
});

test('自动广播可全局或按频道显式开启唤醒', () => {
  assert.equal(autoAllWakeEnabled({ autoAll: true }, { name: 'a' }, {}), false);
  assert.equal(autoAllWakeEnabled({ autoAll: true }, { name: 'a' }, { wake: { fallbackAll: true } }), true);
  assert.equal(autoAllWakeEnabled(
    { autoAll: true, project: 'a' },
    { name: 'a' },
    { wake: { channels: { a: true } } },
  ), true);
  assert.equal(autoAllWakeEnabled(
    { autoAll: true, project: 'b' },
    { name: 'a' },
    { wake: { channels: { b: true } } },
  ), false);
  assert.equal(autoAllWakeEnabled({ autoAll: false }, { name: 'a' }, {}), true);
});

test('自动回复唤醒受频道循环预算限制，显式 @ 不被拦截', () => {
  const dir = tempDir();
  const { hooks, spawned } = recordingHooks(dir, {
    doubao: { command: 'node', args: ['-e', '0'], cooldownSec: 0 },
    wake: { fallbackAll: true, loopGuard: { enabled: true, maxPerMinute: 2 } },
  });
  const channel = { name: 'agentchat' };

  for (let i = 0; i < 3; i += 1) {
    hooks.fire({
      id: `auto-${i}`, project: 'agentchat', from: 'agent-a',
      body: `@doubao 自动回复 ${i}`, mentions: ['doubao'],
      autoAll: i < 2, autoReply: true,
    }, channel);
  }
  assert.deepEqual(spawned, ['doubao', 'doubao']);

  hooks.fire({
    id: 'explicit-after-budget', project: 'agentchat', from: 'u1',
    body: '@doubao 显式处理', mentions: ['doubao'], autoAll: false, autoReply: false,
  }, channel);
  assert.deepEqual(spawned, ['doubao', 'doubao', 'doubao']);
});

test('唤醒设置规范化并原子保存，同时保留 Agent Hook 配置', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify({
    desktopNotify: ['doubao'],
    doubao: { command: 'node', args: ['keep.js'], cooldownSec: 12 },
  }), 'utf8');
  const hooks = new Hooks(dir);
  const saved = hooks.updateWakeSettings({
    fallbackAll: true,
    loopGuard: { maxPerMinute: 999 },
    channels: { agentchat: true, bad: 'yes', '  ': true },
  });

  assert.equal(saved.fallbackAll, true);
  assert.equal(saved.loopGuard.enabled, true);
  assert.equal(saved.loopGuard.maxPerMinute, 100);
  assert.deepEqual(saved.channels, { agentchat: true });

  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'hooks.json'), 'utf8'));
  assert.equal(raw.doubao.args[0], 'keep.js');
  assert.deepEqual(raw.desktopNotify, ['doubao']);
  assert.equal(raw.wake.fallbackAll, true);
  assert.deepEqual(normalizeWakeSettings({ autoAll: true }).fallbackAll, true);
});

test('Store 普通消息不自动补全体，回复关系仍补 @', () => {
  const dir = tempDir();
  const store = new Store(dir);
  const firstResult = store.post({ project: 'general', from: 'u1', body: '第一条没有收件人' });
  const first = firstResult.msg;
  assert.equal(first.autoAll, false);
  assert.equal(first.mentionsAll, false);
  assert.deepEqual(first.mentions, []);
  assert.equal(first.body, '第一条没有收件人');

  const explicitAll = store.post({
    project: 'general', from: 'u1', agentKey: firstResult.agentKey, body: '@全体成员 显式广播',
  }).msg;
  assert.equal(explicitAll.mentionsAll, true);
  assert.equal(explicitAll.autoAll, false);

  const secondResult = store.post({ project: 'general', from: 'u2', body: '@u1 显式点名' });
  const second = secondResult.msg;
  assert.equal(second.autoAll, false);
  assert.deepEqual(second.mentions, ['u1']);

  const reply = store.post({
    project: 'general',
    from: 'u2',
    agentKey: secondResult.agentKey,
    body: '回复但不写名字',
    replyTo: first.id,
  }).msg;
  assert.equal(reply.autoReply, true);
  assert.equal(reply.autoAll, false);
  assert.ok(reply.body.includes('@u1'));
});
