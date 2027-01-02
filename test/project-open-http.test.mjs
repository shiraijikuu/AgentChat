import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-open-http-'));
const dataDir = path.join(root, 'chat');
const agentsDir = path.join(root, 'AGENTS');
const projectDir = path.join(agentsDir, 'demo', '总结');
fs.mkdirSync(projectDir, { recursive: true });
const htmlFile = path.join(projectDir, 'report.html');
const txtFile = path.join(projectDir, 'note.txt');
const imageDir = path.join(agentsDir, 'demo', '附件');
const imageFile = path.join(imageDir, '验收 截图.png');
fs.mkdirSync(imageDir, { recursive: true });
fs.writeFileSync(htmlFile, '<!doctype html><meta charset="utf-8"><title>demo</title>', 'utf8');
fs.writeFileSync(txtFile, 'plain', 'utf8');
fs.writeFileSync(imageFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

process.env.AGENT_CHAT_AGENTS_DIR = agentsDir;
process.env.AGENT_CHAT_HOME = root;
const qpDir=path.join(root,'optional-panel');
process.env.PROJECT_QUICK_PANEL_DIR=qpDir;
process.env.PROJECT_QUICK_PANEL_WORKSPACE=path.join(root,'panel-workspace');
delete process.env.PROJECT_QUICK_PANEL_EXE;

const server = await startServer({
  dir: dataDir,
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

test('vendor 卡片协议与工作区接口可访问', async () => {
  const vendor = await fetch(`${base}/vendor/card-protocol.mjs`);
  assert.equal(vendor.status, 200);
  const js = await vendor.text();
  assert.match(js, /validateCard/);

  const ws = await fetch(`${base}/api/workspaces`).then((r) => r.json());
  assert.ok(ws.workspaces.some((w) => path.resolve(w.root) === path.resolve(agentsDir)));
});

test('打开接口拒绝越界、缺失和非 HTML 浏览器动作，且不产生打开副作用', async () => {
  const post = (body) => fetch(`${base}/api/project-space/open`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  const outside = await post({ path: path.join(root, 'outside.txt'), action: 'reveal' });
  assert.equal(outside.status, 403);

  const missing = await post({ path: path.join(projectDir, 'missing.html'), action: 'reveal' });
  assert.equal(missing.status, 404);

  const badBrowser = await post({ path: txtFile, action: 'browser' });
  assert.equal(badBrowser.status, 400);
  const badBody = await badBrowser.json();
  assert.equal(badBody.code, 'UNSUPPORTED_TYPE');

  const badAction = await post({ path: htmlFile, action: 'execute' });
  assert.equal(badAction.status, 400);
});

test('本地图片接口返回图片、ETag，并拒绝越界和非图片类型', async () => {
  const url = `${base}/api/local-image?path=${encodeURIComponent(imageFile)}`;
  const first = await fetch(url);
  assert.equal(first.status, 200);
  assert.match(first.headers.get('content-type'), /^image\/png/);
  assert.match(first.headers.get('cache-control'), /max-age=300/);
  const body = Buffer.from(await first.arrayBuffer());
  assert.equal(body.length, 8);
  const etag = first.headers.get('etag');
  assert.ok(etag);

  const cached = await fetch(url, { headers: { 'if-none-match': etag } });
  assert.equal(cached.status, 304);

  const outside = await fetch(`${base}/api/local-image?path=${encodeURIComponent(path.join(root, 'outside.png'))}`);
  assert.equal(outside.status, 403);

  const text = await fetch(`${base}/api/local-image?path=${encodeURIComponent(txtFile)}`);
  assert.equal(text.status, 415);
});

test('optional project quick panel is unavailable until configured executable exists; detail reads are side-effect free',async()=>{
 const projects=await fetch(base+'/api/project-space/projects').then(r=>r.json());
 const id=projects.projects.find(p=>p.key==='demo').id;
 const get=()=>fetch(base+'/api/project-space/project?id='+encodeURIComponent(id)).then(r=>r.json());
 assert.equal((await get()).quickPanelAvailable,false);
 fs.mkdirSync(qpDir);
 assert.equal((await get()).quickPanelAvailable,false);
 const missingDir=await fetch(base+'/api/project-space/open-quick-panel',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({projectId:id,docPath:txtFile,offset:0})});
 assert.equal(missingDir.status,404);assert.equal(fs.existsSync(path.join(qpDir,'.agentchat-open.request')),false);
 const exe=path.join(qpDir,'ProjectQuickPanel.exe');
 fs.mkdirSync(exe);
 assert.equal((await get()).quickPanelAvailable,false);
 fs.rmdirSync(exe);
 fs.writeFileSync(exe,'synthetic file - never execute');
 assert.equal((await get()).quickPanelAvailable,true);
 assert.equal(fs.existsSync(path.join(qpDir,'.agentchat-open.request')),false);
 fs.unlinkSync(exe);
 assert.equal((await get()).quickPanelAvailable,false);
 assert.equal(fs.readFileSync(txtFile,'utf8'),'plain');
});