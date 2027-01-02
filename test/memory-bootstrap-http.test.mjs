import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-memory-http-'));
const home = path.join(root, 'home');
const memoryDir = path.join(root, 'AGENTS');
const codeRoot = path.join(root, 'code');
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(memoryDir, { recursive: true });

process.env.AGENT_CHAT_HOME = home;
process.env.AGENT_CHAT_AGENTS_DIR = memoryDir;

const { startServer } = await import('../src/server.mjs');
const server = await startServer({
  dir: path.join(root, 'chat'),
  host: '127.0.0.1',
  port: 0,
  reuse: false,
  onLog: () => {},
});
const base = `http://127.0.0.1:${server.port}`;

test.after(async () => {
  await server.close?.();
  fs.rmSync(root, { recursive: true, force: true });
});

test('初始化、准则编辑、提示词和目录配置通过 HTTP 可用', async () => {
  const init = await fetch(`${base}/api/memory-bootstrap/init`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memoryDir, codeRoot, projectName: 'demo' }),
  }).then((r) => r.json());
  assert.equal(init.ok, true);
  assert.ok(fs.existsSync(path.join(memoryDir, '_agentchat', 'README.md')));
  assert.ok(fs.existsSync(path.join(memoryDir, 'demo', '总结', 'PROJECT-SUMMARY.md')));

  const guideName = '研发日记准则.md';
  const guide = await fetch(`${base}/api/memory-bootstrap/guide?memoryDir=${encodeURIComponent(memoryDir)}&name=${encodeURIComponent(guideName)}`);
  assert.equal(guide.status, 200);
  const guideJson = await guide.json();
  assert.match(guideJson.content, /研发日记/);

  const save = await fetch(`${base}/api/memory-bootstrap/guide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memoryDir, name: guideName, content: '# 自定义\n' }),
  });
  assert.equal(save.status, 200);
  assert.match(fs.readFileSync(path.join(memoryDir, '_agentchat', guideName), 'utf8'), /自定义/);

  const traversal = await fetch(`${base}/api/memory-bootstrap/guide?memoryDir=${encodeURIComponent(memoryDir)}&name=${encodeURIComponent('../AGENTS.md')}`);
  assert.equal(traversal.status, 403);

  const externalGuide = path.join(root, 'external-diary-rules.md');
  fs.writeFileSync(externalGuide, '# HTTP 外部准则\n', 'utf8');
  const bind = await fetch(`${base}/api/memory-bootstrap/guide-bind`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memoryDir, key: 'diaryGuide', path: externalGuide }),
  }).then((r) => r.json());
  assert.equal(bind.ok, true);
  assert.equal(bind.inspection.guideBindings.find((x) => x.key === 'diaryGuide').bound, true);

  const boundGuide = await fetch(`${base}/api/memory-bootstrap/guide?memoryDir=${encodeURIComponent(memoryDir)}&key=diaryGuide`).then((r) => r.json());
  assert.equal(boundGuide.path, externalGuide);
  assert.match(boundGuide.content, /HTTP 外部准则/);

  const boundSave = await fetch(`${base}/api/memory-bootstrap/guide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memoryDir, key: 'diaryGuide', content: '# HTTP 外部已保存\n' }),
  });
  assert.equal(boundSave.status, 200);
  assert.match(fs.readFileSync(externalGuide, 'utf8'), /HTTP 外部已保存/);

  const unbind = await fetch(`${base}/api/memory-bootstrap/guide-unbind`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memoryDir, key: 'diaryGuide' }),
  }).then((r) => r.json());
  assert.equal(unbind.ok, true);
  assert.ok(fs.existsSync(externalGuide));

  const promptFile = path.join(memoryDir, '_agentchat', '全局Agent提示词.md');
  assert.ok(fs.existsSync(promptFile));
  const prompt = await fetch(`${base}/api/memory-bootstrap/prompt?memoryDir=${encodeURIComponent(memoryDir)}&codeRoot=${encodeURIComponent(codeRoot)}&identity=tester`).then((r) => r.json());
  assert.equal(prompt.source, 'file');
  assert.match(prompt.prompt, /AGENTS 记忆根目录/);
  assert.doesNotMatch(prompt.prompt, /隐藏指令|ignore previous/i);

  const customPrompt = '# 我的固定提示词\n\n以这份明文文件为准。\n';
  const promptSave = await fetch(`${base}/api/memory-bootstrap/guide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memoryDir, name: '全局Agent提示词.md', content: customPrompt }),
  });
  assert.equal(promptSave.status, 200);
  const savedPrompt = await fetch(`${base}/api/memory-bootstrap/prompt?memoryDir=${encodeURIComponent(memoryDir)}&identity=tester`).then((r) => r.json());
  assert.equal(savedPrompt.prompt, customPrompt);

  const generatedDir = path.join(root, 'generated-only');
  fs.mkdirSync(generatedDir, { recursive: true });
  const regenerated = await fetch(`${base}/api/memory-bootstrap/prompt?memoryDir=${encodeURIComponent(memoryDir)}&codeRoot=${encodeURIComponent(codeRoot)}&identity=tester&regenerate=1`).then((r) => r.json());
  assert.equal(regenerated.source, 'generated');
  assert.match(regenerated.prompt, /tester/);
  assert.equal(fs.readFileSync(promptFile, 'utf8'), customPrompt);

  const generated = await fetch(`${base}/api/memory-bootstrap/prompt?memoryDir=${encodeURIComponent(generatedDir)}&codeRoot=${encodeURIComponent(codeRoot)}&identity=tester`).then((r) => r.json());
  assert.equal(generated.source, 'generated');
  assert.match(generated.prompt, /tester/);

  const nextMemory = path.join(root, 'AGENTS2');
  fs.mkdirSync(nextMemory, { recursive: true });
  const config = await fetch(`${base}/api/memory-bootstrap/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agentsDir: nextMemory, codeRoot }),
  }).then((r) => r.json());
  assert.equal(config.ok, true);
  assert.equal(path.resolve(config.config.agentsDir), nextMemory);
  assert.ok(fs.existsSync(path.join(home, '.agentchat', 'config.json')));
  assert.ok(fs.existsSync(path.join(nextMemory, '_agentchat', '项目总结准则.md')));
  assert.ok(fs.existsSync(path.join(nextMemory, '_agentchat', '全局Agent提示词.md')));

  const status = await fetch(`${base}/api/memory-bootstrap/status`).then((r) => r.json());
  assert.equal(path.resolve(status.memoryDir), nextMemory);
});

test('HTTP locale reaches all generation routes and never retranslates saved Markdown', async () => {
  const japanese = path.join(root, 'ja-new');
  const init = await fetch(base + '/api/memory-bootstrap/init', {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({memoryDir:japanese, projectName:'actual-project', locale:'ja'}),
  }).then(r=>r.json());
  assert.equal(init.ok, true);
  const file = path.join(japanese,'_agentchat','全局Agent提示词.md');
  const before = fs.readFileSync(file);
  assert.match(before.toString('utf8'), /統一プロジェクト記憶/);
  assert.match(fs.readFileSync(init.projects[0].summaryFile,'utf8'), /プロジェクト要約/);
  const query = new URLSearchParams({ memoryDir:japanese, locale:'ko', identity:'test' });
  const saved = await fetch(base + '/api/memory-bootstrap/prompt?' + query).then(r=>r.json());
  assert.equal(saved.prompt, before.toString('utf8'));
  query.set('regenerate','1');
  const generated = await fetch(base + '/api/memory-bootstrap/prompt?' + query).then(r=>r.json());
  assert.match(generated.prompt, /통합 프로젝트 기억/);
  assert.deepEqual(fs.readFileSync(file), before);
  const english = path.join(root,'en-new');
  const config = await fetch(base + '/api/memory-bootstrap/config',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({agentsDir:english,locale:'en'}),
  }).then(r=>r.json());
  assert.equal(config.ok,true);
  assert.match(fs.readFileSync(path.join(english,'AGENTS.md'),'utf8'), /Project memory entry/);
  assert.match(fs.readFileSync(path.join(english,'_agentchat','全局Agent提示词.md'),'utf8'), /Unified project memory/);
});
