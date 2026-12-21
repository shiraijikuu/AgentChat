// 阅读状态与 @ 导航 HTTP 接口集成测试。
//   node --test test/reading-api.test.mjs
// 起真实服务（临时数据目录、随机端口），验证 read-state 持久化与 mentions 位点过滤。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { startServer } from '../src/server.mjs';

let dir;
let base;
let closeServer;
const PORT = 7900 + Math.floor(Math.random() * 80);

function iso(min) {
  return `2026-12-17T10:${String(min).padStart(2, '0')}:00+08:00`;
}
function msg(id, min, from, mentions, body = '') {
  return {
    id, ts: iso(min), project: 'rsdemo', from, fromId: `id-${from}`,
    type: 'post', body, mentions, mentionsAll: false, files: [], replyTo: null, ck: null,
  };
}

const DATA = [
  msg('m1', 0, 'alice', ['me'], '@me 第一条'),
  msg('m2', 1, 'bob', [], '普通消息'),
  msg('m3', 2, 'carol', ['me'], '@me 第二条'),
  msg('m4', 3, 'me', ['me'], '自己发的不算'),
  msg('m5', 4, 'dave', ['other'], '提到别人'),
];

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-reading-'));
  fs.writeFileSync(
    path.join(dir, 'rsdemo.jsonl'),
    DATA.map((x) => JSON.stringify(x)).join('\n') + '\n',
  );
  const srv = await startServer({ dir, port: PORT, host: '127.0.0.1', reuse: false, onLog: () => {} });
  closeServer = srv.close;
  base = `http://127.0.0.1:${srv.port}`;
});

test.after(async () => {
  try { await closeServer(); } catch {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});

test('read-state 初始为空，POST 后 GET 回来且落盘', async () => {
  const before = await fetch(`${base}/api/read-state`).then((r) => r.json());
  assert.deepEqual(before.channels, {});

  const post = await fetch(`${base}/api/read-state`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project: 'rsdemo', lastReadId: 'm3', lastReadCount: 3,
      lastReadTs: iso(2), mentionUnread: 0,
    }),
  }).then((r) => r.json());
  assert.equal(post.ok, true);
  assert.equal(post.state.lastReadId, 'm3');

  const got = await fetch(`${base}/api/read-state`).then((r) => r.json());
  assert.equal(got.channels.rsdemo.lastReadCount, 3);
  assert.ok(fs.existsSync(path.join(dir, 'read-state.json')));
});

test('滚动锚点通过 read-state API 保存并随 GET 返回', async () => {
  const r = await fetch(`${base}/api/read-state`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project: 'rsdemo',
      scroll: { bottom: false, id: 'm2', offset: 24, top: 180 },
    }),
  }).then((x) => x.json());
  assert.equal(r.ok, true);
  assert.equal(r.state.scroll.id, 'm2');
  assert.equal(r.state.scroll.bottom, false);

  const got = await fetch(`${base}/api/read-state`).then((x) => x.json());
  assert.equal(got.channels.rsdemo.scroll.top, 180);
});

test('read-state 拒绝非法频道名', async () => {
  const r = await fetch(`${base}/api/read-state`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: '../x', lastReadCount: 1 }),
  });
  assert.equal(r.status, 400);
});

test('mentions 返回提到我的消息，排除自己与未提及', async () => {
  const u = `${base}/api/mentions?project=rsdemo&name=me`;
  const d = await fetch(u).then((r) => r.json());
  assert.deepEqual(d.messages.map((m) => m.id), ['m1', 'm3']);
});

test('mentions 按 afterId 只返回其后的提及', async () => {
  const u = `${base}/api/mentions?project=rsdemo&name=me&afterId=m1`;
  const d = await fetch(u).then((r) => r.json());
  assert.deepEqual(d.messages.map((m) => m.id), ['m3']);
});

test('mentions 按 afterTs 过滤；afterId 丢失时回退时间', async () => {
  const byTs = await fetch(`${base}/api/mentions?project=rsdemo&name=me&afterTs=${encodeURIComponent(iso(1))}`)
    .then((r) => r.json());
  assert.deepEqual(byTs.messages.map((m) => m.id), ['m3']);

  const fallback = await fetch(
    `${base}/api/mentions?project=rsdemo&name=me&afterId=missing&afterTs=${encodeURIComponent(iso(1))}`,
  ).then((r) => r.json());
  assert.deepEqual(fallback.messages.map((m) => m.id), ['m3']);
});

test('mentions 只给找不到的 afterId 且无时间时不返回全部历史', async () => {
  const d = await fetch(`${base}/api/mentions?project=rsdemo&name=me&afterId=missing`)
    .then((r) => r.json());
  assert.deepEqual(d.messages, []);
});

test('mentions 缺 name 返回 400', async () => {
  const r = await fetch(`${base}/api/mentions?project=rsdemo`);
  assert.equal(r.status, 400);
});

async function postJson(p, body) {
  const r = await fetch(`${base}${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, d: await r.json().catch(() => ({})) };
}

test('频道设置：保存关联项目与说明并在频道列表回填', async () => {
  const { status, d } = await postJson('/api/channel-meta', {
    project: 'rsdemo', dir: 'proj-a', note: '主协作频道',
  });
  assert.equal(status, 200);
  assert.equal(d.meta.dir, 'proj-a');
  assert.equal(d.meta.note, '主协作频道');

  const list = await fetch(`${base}/api/projects`).then((r) => r.json());
  const p = list.projects.find((x) => x.name === 'rsdemo');
  assert.ok(p, '列表里应有 rsdemo');
  assert.equal(p.dir, 'proj-a');
  assert.equal(p.note, '主协作频道');
});

test('频道设置：非法关联目录名被拒，不落库', async () => {
  const { status } = await postJson('/api/channel-meta', {
    project: 'rsdemo', dir: '../escape',
  });
  assert.ok(status >= 400);
  const list = await fetch(`${base}/api/projects`).then((r) => r.json());
  const p = list.projects.find((x) => x.name === 'rsdemo');
  assert.equal(p.dir, 'proj-a');
});

test('频道改名：元数据、阅读位点、消息文件与 Agent 成员关系一起迁移', async () => {
  // 独立频道，避免影响上面的 mentions 用例。
  fs.writeFileSync(
    path.join(dir, 'setchan.jsonl'),
    JSON.stringify({
      id: 's1', ts: iso(0), project: 'setchan', from: 'alice', fromId: 'id-alice',
      type: 'post', body: '改名前', mentions: [], mentionsAll: false, files: [], replyTo: null,
    }) + '\n',
  );
  await postJson('/api/channel-meta', { project: 'setchan', dir: 'proj-b', note: '设置测试' });
  const reg = await postJson('/api/register', { name: 'setbot', project: 'setchan' });
  assert.equal(reg.status, 200);
  assert.deepEqual(reg.d.agent.projects, ['setchan']);

  await postJson('/api/read-state', {
    project: 'setchan', lastReadId: 's1', lastReadCount: 1, mentionUnread: 2,
  });

  const ren = await postJson('/api/rename-project', { from: 'setchan', to: 'setchan2' });
  assert.equal(ren.status, 200);
  assert.equal(ren.d.renamed, true);
  assert.equal(ren.d.meta.note, '设置测试', 'channels.json 元数据应随键迁移');
  assert.equal(ren.d.meta.dir, 'proj-b');

  // 阅读位点迁移。
  const rs = await fetch(`${base}/api/read-state`).then((r) => r.json());
  assert.equal(rs.channels.setchan, undefined);
  assert.equal(rs.channels.setchan2.lastReadId, 's1');
  assert.equal(rs.channels.setchan2.mentionUnread, 2);

  // 消息文件改名且行内 project 字段更新，原始内容保留。
  assert.ok(fs.existsSync(path.join(dir, 'setchan2.jsonl')));
  assert.ok(!fs.existsSync(path.join(dir, 'setchan.jsonl')));
  const lines = fs.readFileSync(path.join(dir, 'setchan2.jsonl'), 'utf8').trim().split('\n');
  assert.equal(JSON.parse(lines[0]).project, 'setchan2');
  assert.equal(JSON.parse(lines[0]).body, '改名前');

  // Agent 成员关系迁移，身份/key 不变，无需重新接入。
  const who = await fetch(`${base}/api/who`).then((r) => r.json());
  assert.deepEqual(who.agents.setbot.projects, ['setchan2']);
});

test('general 主频道不允许改名，但可保存频道设置元数据', async () => {
  const ren = await postJson('/api/rename-project', { from: 'general', to: 'general2' });
  assert.ok(ren.status >= 400);

  const meta = await postJson('/api/channel-meta', {
    project: 'general', note: '主频道说明',
  });
  assert.equal(meta.status, 200);
  assert.equal(meta.d.meta.note, '主频道说明');
});
