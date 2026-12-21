import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  initializeMemoryRoot,
  initializeProjectMemory,
  buildGlobalPrompt,
  inspectMemoryRoot,
  readGuideFile,
  writeGuideFile,
  bindGuideFile,
  unbindGuideFile,
  listGuideBindings,
  GLOBAL_FILES,
  MANAGED_START,
  MANAGED_END,
} from '../src/memory-bootstrap.mjs';
import { updateUserConfig } from '../src/paths.mjs';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ac-memory-init-'));
}

test('全局准则和根入口只在缺失时创建，重复执行不覆盖用户修改', () => {
  const root = tmp();
  const first = initializeMemoryRoot(root, { workspaceRoot: 'D:/demo-code' });
  assert.equal(first.created.length >= 6, true);
  assert.ok(fs.existsSync(path.join(root, '_agentchat', '项目总结准则.md')));
  assert.ok(fs.existsSync(path.join(root, 'AGENTS.md')));

  const guide = path.join(root, '_agentchat', '研发日记准则.md');
  fs.writeFileSync(guide, '用户自定义日记规范，不得覆盖', 'utf8');
  const second = initializeMemoryRoot(root, { workspaceRoot: 'D:/demo-code' });
  assert.equal(second.created.length, 0);
  assert.match(fs.readFileSync(guide, 'utf8'), /用户自定义/);
});

test('已有 AGENTS.md 默认不改，显式合并时幂等维护托管块', () => {
  const root = tmp();
  const agents = path.join(root, 'AGENTS.md');
  fs.writeFileSync(agents, '# 我的现有规范\n\n保留。\n', 'utf8');

  const skipped = initializeMemoryRoot(root);
  assert.equal(skipped.rootAgentsStatus, 'manual-merge-required');
  assert.match(fs.readFileSync(agents, 'utf8'), /我的现有规范/);
  assert.doesNotMatch(fs.readFileSync(agents, 'utf8'), /AGENTCHAT-WORKBENCH/);

  initializeMemoryRoot(root, { mergeRootEntry: true });
  const merged = fs.readFileSync(agents, 'utf8');
  assert.match(merged, /我的现有规范/);
  assert.match(merged, new RegExp(MANAGED_START));
  assert.match(merged, /AgentChat 项目记忆入口/);

  initializeMemoryRoot(root, { mergeRootEntry: true });
  const twice = fs.readFileSync(agents, 'utf8');
  assert.equal(twice.match(new RegExp(MANAGED_START, 'g')).length, 1);
  assert.equal(twice.match(new RegExp(MANAGED_END, 'g')).length, 1);
});

test('项目标准目录与总结模板可重复初始化且不覆盖已有总结', () => {
  const root = tmp();
  const first = initializeProjectMemory(root, 'demo-app', { workspaceRoot: 'D:/demo' });
  assert.equal(first.summaryStatus, 'created');
  assert.ok(fs.existsSync(path.join(root, 'demo-app', '日记')));

  const summary = first.summaryFile;
  fs.writeFileSync(summary, '# demo-app 已有总结\n\n真实结论。', 'utf8');
  const second = initializeProjectMemory(root, 'demo-app');
  assert.equal(second.summaryStatus, 'skipped-exists');
  assert.match(fs.readFileSync(summary, 'utf8'), /真实结论/);

  assert.throws(() => initializeProjectMemory(root, '../escape'), /合法/);
});

test('全局提示词使用用户配置且不依赖固定开发者身份或路径', () => {
  const prompt = buildGlobalPrompt({
    memoryRoot: 'D:/my-agents',
    workspaceRoot: 'D:/my-code',
    baseUrl: 'http://127.0.0.1:17899',
  });
  assert.match(prompt, /D:[\\/]my-agents/);
  assert.match(prompt, /D:[\\/]my-code/);
  assert.match(prompt, /127\.0\.0\.1:17899/);
  assert.match(prompt, /同一个 AgentChat 身份/);
  assert.doesNotMatch(prompt, /白井时空|shiraijikuu|E:[\\/]codex/);

  const withIdentity = buildGlobalPrompt({ identity: 'worker-1' });
  assert.match(withIdentity, /worker-1/);
});

test('inspect 能识别缺失、已有托管块和未托管 AGENTS.md', () => {
  const root = tmp();
  assert.equal(inspectMemoryRoot(root).rootEntry, 'missing');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'old', 'utf8');
  assert.equal(inspectMemoryRoot(root).rootEntry, 'existing-unmanaged');
  initializeMemoryRoot(root, { mergeRootEntry: true });
  assert.equal(inspectMemoryRoot(root).rootEntry, 'managed');
});

test('准则可明文读写，且不能通过文件名跳出 _agentchat', () => {
  const root = tmp();
  initializeMemoryRoot(root);
  const name = GLOBAL_FILES.summaryGuide;
  const loaded = readGuideFile(root, name);
  assert.match(loaded.content, /项目总结准则/);

  writeGuideFile(root, name, '# 用户修改后的准则\n');
  assert.match(readGuideFile(root, name).content, /用户修改后的准则/);

  assert.throws(() => readGuideFile(root, '../AGENTS.md'), /非法|_agentchat/);
  assert.throws(() => writeGuideFile(root, 'evil.txt', 'x'), /Markdown/);
});

test('准则可绑定外部 Markdown：只存引用、直接读写、解绑不删原文件', () => {
  const root = tmp();
  initializeMemoryRoot(root);
  const externalDir = tmp();
  const external = path.join(externalDir, '团队总结规范.markdown');
  fs.writeFileSync(external, '# 外部总结准则\n', 'utf8');

  const bound = bindGuideFile(root, 'summaryGuide', external);
  assert.equal(bound.path, external);
  assert.equal(fs.existsSync(path.join(root, '_agentchat', '准则绑定.json')), true);

  const listed = listGuideBindings(root).find((x) => x.key === 'summaryGuide');
  assert.equal(listed.bound, true);
  assert.equal(listed.external, true);
  assert.equal(listed.exists, true);

  const loaded = readGuideFile(root, 'summaryGuide');
  assert.equal(loaded.path, external);
  assert.equal(loaded.bound, true);
  assert.match(loaded.content, /外部总结准则/);

  writeGuideFile(root, 'summaryGuide', '# 外部文件已编辑\n');
  assert.match(fs.readFileSync(external, 'utf8'), /外部文件已编辑/);
  assert.match(fs.readFileSync(path.join(root, '_agentchat', GLOBAL_FILES.summaryGuide), 'utf8'), /项目总结准则/);

  const prompt = buildGlobalPrompt({ memoryRoot: root });
  assert.match(prompt, /实际准则文件路径/);
  assert.ok(prompt.includes(external));

  const promptPath = path.join(root, '_agentchat', '全局Agent提示词.md');
  fs.writeFileSync(promptPath, prompt, 'utf8');
  const external2 = path.join(externalDir, '团队总结规范-v2.md');
  fs.writeFileSync(external2, '# 第二份外部准则\n');
  const rebound = bindGuideFile(root, 'summaryGuide', external2);
  assert.equal(rebound.promptSync.updated, true);
  assert.ok(fs.readFileSync(promptPath, 'utf8').includes(external2));

  const unbound = unbindGuideFile(root, 'summaryGuide');
  assert.equal(unbound.deletedFile, false);
  assert.ok(fs.existsSync(external));
  const fallback = readGuideFile(root, 'summaryGuide');
  assert.equal(fallback.bound, false);
  assert.match(fallback.content, /项目总结准则/);

  assert.throws(() => bindGuideFile(root, 'summaryGuide', path.join(externalDir, 'missing.md')), /不存在/);
  assert.throws(() => bindGuideFile(root, 'readme', external), /不支持绑定/);
});

test('updateUserConfig 合并保留旧键，损坏配置不覆盖', () => {
  const dir = tmp();
  const cfg = path.join(dir, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ dataDir: 'D:/chat', defaultName: 'me' }), 'utf8');
  const saved = updateUserConfig({ agentsDir: 'D:/agents', codeRoot: 'D:/code' }, { configFile: cfg });
  assert.equal(saved.written, true);
  const parsed = JSON.parse(fs.readFileSync(cfg, 'utf8'));
  assert.deepEqual(parsed, { dataDir: 'D:/chat', defaultName: 'me', agentsDir: 'D:/agents', codeRoot: 'D:/code' });

  fs.writeFileSync(cfg, '{broken', 'utf8');
  const bad = updateUserConfig({ agentsDir: 'D:/x' }, { configFile: cfg });
  assert.equal(bad.written, false);
  assert.equal(bad.reason, 'bad-existing-config');
});
