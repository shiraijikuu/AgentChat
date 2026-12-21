import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectWorkspace } from '../src/project-workspace.mjs';

function mkTemp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ac-pw-'));
}

function seed(root) {
  fs.mkdirSync(path.join(root, 'alpha', '总结'), { recursive: true });
  fs.mkdirSync(path.join(root, 'alpha', '日记'), { recursive: true });
  fs.mkdirSync(path.join(root, 'alpha', '调研'), { recursive: true });
  fs.mkdirSync(path.join(root, 'alpha', '技术报告'), { recursive: true });
  fs.writeFileSync(path.join(root, 'alpha', '总结', 'PROJECT-SUMMARY.md'), '# Alpha\n总结', 'utf8');
  fs.writeFileSync(path.join(root, 'alpha', '日记', '2026-12-20.md'), '# 日记\n正文', 'utf8');
  fs.writeFileSync(path.join(root, 'alpha', '调研', '报告.md'), '# 报告', 'utf8');
  fs.writeFileSync(path.join(root, 'alpha', '技术报告', 'R1.md'), '# R1', 'utf8');
  const diaryFile = path.join(root, 'alpha', '日记', '2026-12-20.md');
  const later = new Date(Date.now() + 10000);
  fs.utimesSync(diaryFile, later, later);
  fs.mkdirSync(path.join(root, 'beta'), { recursive: true });
  fs.writeFileSync(path.join(root, 'beta', 'README.txt'), 'beta', 'utf8');
}

test('列出项目、分类文档并关联频道别名', () => {
  const root = mkTemp();
  const data = mkTemp();
  seed(root);
  const ws = new ProjectWorkspace({ dataDir: data, roots: [root] });
  const channels = [
    { name: 'web', dir: 'alpha', note: '别名频道' },
    { name: 'alpha', dir: 'alpha' },
  ];
  const projects = ws.listProjects(channels);
  assert.equal(projects.length, 2);
  const alpha = projects.find((p) => p.key === 'alpha');
  assert.ok(alpha.id.startsWith('prj_'));
  assert.deepEqual(alpha.channelNames.sort(), ['alpha', 'web']);
  assert.equal(alpha.lastRecord.category, 'diary');

  const detail = ws.describeProject(alpha.id, channels);
  const ids = detail.groups.map((g) => g.id);
  assert.deepEqual(ids, ['summary', 'diary', 'report', 'files']);
  assert.equal(detail.groups.find((g) => g.id === 'summary').files.length, 1);
  const reports = detail.groups.find((g) => g.id === 'report').files;
  assert.equal(reports.length, 2);
  assert.ok(reports.some((f) => f.name === '报告.md'));
  assert.ok(reports.some((f) => f.path.includes('技术报告')));
});

test('项目 ID 跨扫描稳定且不依赖频道名', () => {
  const root = mkTemp();
  const data = mkTemp();
  seed(root);
  const a = new ProjectWorkspace({ dataDir: data, roots: [root] });
  const id1 = a.listProjects([]).find((p) => p.key === 'alpha').id;
  const b = new ProjectWorkspace({ dataDir: data, roots: [root] });
  const id2 = b.listProjects([]).find((p) => p.key === 'alpha').id;
  assert.equal(id1, id2);
});

test('读取文档并拒绝工作区外路径与超大文件', () => {
  const root = mkTemp();
  const data = mkTemp();
  seed(root);
  const ws = new ProjectWorkspace({ dataDir: data, roots: [root] });
  const file = path.join(root, 'alpha', '日记', '2026-12-20.md');
  const doc = ws.readDoc(file);
  assert.match(doc.content, /正文/);
  assert.equal(doc.rel, 'alpha/日记/2026-12-20.md');

  const html = path.join(root, 'alpha', '技术报告', 'demo.html');
  fs.writeFileSync(html, '<!doctype html><title>成果</title>', 'utf8');
  assert.equal(ws.readDoc(html).ext, '.html');
  assert.equal(ws.isBrowserArtifact(html), true);
  assert.equal(ws.resolveAllowedEntry(path.join(root, 'alpha')).isDirectory, true);

  assert.throws(() => ws.readDoc(path.join(data, 'outside.md')), /工作区/);
  assert.throws(() => ws.readDoc(path.join(root, 'missing.md')), /不存在/);
});

test('阅读位置原子保存并可按项目恢复', () => {
  const root = mkTemp();
  const data = mkTemp();
  seed(root);
  const ws = new ProjectWorkspace({ dataDir: data, roots: [root] });
  const alpha = ws.listProjects([]).find((p) => p.key === 'alpha');
  const saved = ws.saveReading(alpha.id, { docPath: 'x.md', offset: 128 });
  assert.equal(saved.offset, 128);
  const again = new ProjectWorkspace({ dataDir: data, roots: [root] });
  assert.equal(again.readingFor(alpha.id).docPath, 'x.md');
  assert.equal(again.readingFor(alpha.id).source, 'agentchat');
});

test('生成 QP 打开请求并限制在 QP 的 AGENTS 文档目录内', () => {
  const base = mkTemp();
  const root = path.join(base, 'AGENTS');
  const qp = path.join(base, 'ProjectQuickPanel');
  const data = mkTemp();
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(qp, { recursive: true });
  seed(root);
  const ws = new ProjectWorkspace({ dataDir: data, roots: [root], quickPanelDir: qp });
  const alpha = ws.listProjects([]).find((p) => p.key === 'alpha');
  const file = path.join(root, 'alpha', '日记', '2026-12-20.md');

  const queued = ws.queueQuickPanelOpen(alpha.id, { docPath: file, offset: 88 });
  assert.equal(queued.project, 'alpha');
  assert.equal(queued.offset, 88);
  assert.equal(queued.executable, path.join(qp, 'ProjectQuickPanel.exe'));
  const request = fs.readFileSync(queued.requestFile, 'utf8');
  assert.match(request, /^project=alpha\r?$/m);
  assert.match(request, new RegExp(`^file=${file.replace(/[\\/]/g, '[\\\\/]')}\\r?$`, 'm'));
  assert.match(request, /^position=88\r?$/m);

  const html = path.join(root, 'alpha', '技术报告', 'demo.html');
  fs.writeFileSync(html, '<html></html>', 'utf8');
  assert.throws(
    () => ws.queueQuickPanelOpen(alpha.id, { docPath: html, offset: 0 }),
    /Markdown\/TXT/,
  );

  const otherRoot = mkTemp();
  const outside = path.join(otherRoot, 'outside.md');
  fs.writeFileSync(outside, 'x', 'utf8');
  assert.throws(
    () => ws.queueQuickPanelOpen(alpha.id, { docPath: outside, offset: 0 }),
    /AGENTS/,
  );
});

test('安装态 QP 数据目录可与 AGENTS 工作区分离并生成启动参数', () => {
  const codeWorkspace = mkTemp();
  const agentsRoot = path.join(codeWorkspace, 'AGENTS');
  const userDataDir = mkTemp();
  const qpDataDir = path.join(userDataDir, 'ProjectQuickPanel');
  const chatData = mkTemp();
  fs.mkdirSync(agentsRoot, { recursive: true });
  fs.mkdirSync(qpDataDir, { recursive: true });
  seed(agentsRoot);

  const ws = new ProjectWorkspace({
    dataDir: chatData,
    roots: [agentsRoot],
    agentsRoot,
    quickPanelDir: qpDataDir,
    quickPanelWorkspace: codeWorkspace,
  });
  const alpha = ws.listProjects([]).find((p) => p.key === 'alpha');
  const file = path.join(agentsRoot, 'alpha', '日记', '2026-12-20.md');
  const queued = ws.queueQuickPanelOpen(alpha.id, { docPath: file, offset: 12 });

  assert.equal(queued.requestFile, path.join(qpDataDir, '.agentchat-open.request'));
  assert.deepEqual(queued.launchArgs, [
    '--workspace', codeWorkspace,
    '--agents-root', agentsRoot,
    '--data-dir', qpDataDir,
  ]);
  assert.match(fs.readFileSync(queued.requestFile, 'utf8'), /^position=12\r?$/m);
});

test('QP 外观契约兼容旧单行主题并原子往返强调色', () => {
  const root = mkTemp();
  const qp = mkTemp();
  const data = mkTemp();
  seed(root);
  const ws = new ProjectWorkspace({ dataDir: data, roots: [root], quickPanelDir: qp });
  const appearanceFile = path.join(qp, '.appearance');

  fs.writeFileSync(appearanceFile, 'night\n', 'utf8');
  assert.deepEqual(ws.readQuickPanelAppearance(), { theme: 'dark', accent: null });

  const saved = ws.writeQuickPanelAppearance('light', '#315eae');
  assert.equal(saved.theme, 'light');
  assert.equal(saved.accent, '#315EAE');
  assert.match(fs.readFileSync(appearanceFile, 'utf8'), /^mode=light\naccent=#315EAE\n$/);
  assert.deepEqual(ws.readQuickPanelAppearance(), { theme: 'light', accent: '#315EAE' });

  ws.writeQuickPanelAppearance('dark', 'not-a-color');
  assert.equal(ws.readQuickPanelAppearance().accent, '#2563EB');
});

test('本地图片只接受授权根内的图片文件并支持中文路径', () => {
  const root = mkTemp();
  const data = mkTemp();
  const codeRoot = mkTemp();
  seed(root);
  const imgDir = path.join(root, 'alpha', '附件');
  fs.mkdirSync(imgDir, { recursive: true });
  const img = path.join(imgDir, '验收 截图.png');
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const codeImg = path.join(codeRoot, 'assets', 'card.jpg');
  fs.mkdirSync(path.dirname(codeImg), { recursive: true });
  fs.writeFileSync(codeImg, 'jpg');
  const ws = new ProjectWorkspace({
    dataDir: data,
    roots: [root],
    assetRoots: [codeRoot],
  });

  assert.equal(ws.resolveImage(img).full, path.normalize(img));
  assert.equal(ws.resolveImage(codeImg).full, path.normalize(codeImg));
  assert.throws(() => ws.resolveImage(path.join(root, 'alpha', '日记', '2026-12-20.md')), (e) => e.code === 'UNSUPPORTED_TYPE');
  assert.throws(() => ws.resolveImage('relative.png'), (e) => e.code === 'PATH_FORBIDDEN');
  assert.throws(() => ws.resolveImage(path.join(os.tmpdir(), 'outside.png')), (e) => e.code === 'PATH_FORBIDDEN');
  assert.throws(() => ws.resolveImage(path.join(imgDir, 'missing.gif')), (e) => e.code === 'FILE_MISSING');
});

test('只读导入 QP 阅读历史且坏行不影响', () => {
  const root = mkTemp();
  const data = mkTemp();
  const qp = mkTemp();
  seed(root);
  fs.writeFileSync(path.join(qp, '.reading-history'), [
    'alpha\t3427\tE:/docs/a.md',
    'bad-line',
    'beta\t0\tE:/docs/b.txt',
  ].join('\n'), 'utf8');
  const ws = new ProjectWorkspace({ dataDir: data, roots: [root], quickPanelDir: qp });
  const alpha = ws.listProjects([]).find((p) => p.key === 'alpha');
  assert.equal(alpha.quickPanel.offset, 3427);
  assert.equal(alpha.reading.source, 'quickpanel-import');
});
