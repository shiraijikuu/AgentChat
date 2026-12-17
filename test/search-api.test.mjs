// 搜索/日期/上下文 HTTP 接口集成测试。
//   node --test test/search-api.test.mjs
// 起真实 HTTP 服务（临时数据目录、随机端口），验证路由、参数校验、跨频道与纯读行为。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { startServer } from '../src/server.mjs';

let dir;
let base;
let closeServer;
const PORT = 7900 + Math.floor(Math.random() * 80);

function iso(y, mo, d, h = 10, mi = 0) {
  const p = (n) => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:00+08:00`;
}
let seq = 0;
function m(project, from, ts, body) {
  seq += 1;
  return {
    id: `api-${String(seq).padStart(4, '0')}`, ts, project, from, fromId: `id-${from}`,
    type: 'post', body, mentions: [], mentionsAll: false, files: [], replyTo: null, ck: null,
  };
}

const DATA = [
  m('agentchat', 'codex', iso(2026, 12, 16, 10), '接口测试：搜索索引与日期跳转 SEARCHAPI'),
  m('agentchat', 'aili', iso(2026, 12, 17, 9), '今天的消息，关键词 路径 E:\\codex\\AgentChat\\src\\server.mjs'),
  m('agentdesk', 'buddy', iso(2026, 12, 17, 11), '另一个频道的消息 AND 组合'),
];

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-api-'));
  for (const p of ['agentchat', 'agentdesk']) {
    fs.writeFileSync(path.join(dir, `${p}.jsonl`),
      DATA.filter((x) => x.project === p).map((x) => JSON.stringify(x)).join('\n') + '\n');
  }
  const srv = await startServer({ dir, port: PORT, host: '127.0.0.1', reuse: false, onLog: () => {} });
  closeServer = srv.close;
  base = `http://127.0.0.1:${srv.port}`;

  // 等后台索引完成（最多 ~3s）。
  for (let i = 0; i < 30; i += 1) {
    const r = await fetch(`${base}/api/search/status`).then((x) => x.json()).catch(() => null);
    if (r && r.messages === DATA.length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
});

test.after(async () => {
  try { await closeServer(); } catch {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});

test('GET /api/search/status 返回就绪状态', async () => {
  const r = await fetch(`${base}/api/search/status`).then((x) => x.json());
  assert.equal(r.ready, true);
  assert.equal(r.messages, DATA.length);
});

test('当前频道关键词搜索', async () => {
  const u = `${base}/api/search?project=agentchat&q=${encodeURIComponent('SEARCHAPI')}`;
  const r = await fetch(u).then((x) => x.json());
  assert.equal(r.total, 1);
  assert.equal(r.items[0].project, 'agentchat');
  assert.equal(r.items[0].sender, 'codex');
});

test('中文两字短词与路径搜索', async () => {
  const a = await fetch(`${base}/api/search?project=agentchat&q=${encodeURIComponent('索引')}`).then((x) => x.json());
  assert.equal(a.total, 1);
  const b = await fetch(`${base}/api/search?scope=all&q=${encodeURIComponent('server.mjs')}`).then((x) => x.json());
  assert.equal(b.total, 1);
});

test('scope=all 跨频道，scope=current 限当前', async () => {
  const all = await fetch(`${base}/api/search?scope=all&project=agentchat`).then((x) => x.json());
  assert.equal(all.total, DATA.length);
  const cur = await fetch(`${base}/api/search?scope=current&project=agentchat`).then((x) => x.json());
  assert.equal(cur.total, 2);
});

test('发送者 + 日期 + 无关键词组合', async () => {
  const d = '2026-12-17';
  const r = await fetch(`${base}/api/search?scope=all&sender=aili&start=${d}&end=${d}`).then((x) => x.json());
  assert.equal(r.total, 1);
  assert.equal(r.items[0].id, DATA[1].id);

  const onlySender = await fetch(`${base}/api/search?scope=all&sender=buddy`).then((x) => x.json());
  assert.equal(onlySender.total, 1);
});

test('非法日期返回 400', async () => {
  const res = await fetch(`${base}/api/search?start=not-a-date`);
  assert.equal(res.status, 400);
});

test('around 按 id 返回上下文与目标下标', async () => {
  const id = DATA[1].id;
  const r = await fetch(`${base}/api/messages/around?project=agentchat&id=${id}&before=5&after=5`).then((x) => x.json());
  assert.equal(r.targetId, id);
  assert.ok(r.messages.some((x) => x.id === id));
  assert.equal(typeof r.index, 'number');
});

test('around 按日期定位', async () => {
  const r = await fetch(`${base}/api/messages/around?project=agentchat&date=2026-12-16`).then((x) => x.json());
  assert.equal(r.messages[0].id, DATA[0].id);
});

test('history 向上分页', async () => {
  const r = await fetch(`${base}/api/messages/history?project=agentchat&limit=1`).then((x) => x.json());
  assert.equal(r.messages.length, 1);
  assert.equal(r.oldestId, DATA[1].id);
  assert.equal(r.hasEarlier, true);
});

test('dates 返回有消息日期计数', async () => {
  const r = await fetch(`${base}/api/dates?project=agentchat`).then((x) => x.json());
  assert.equal(r.dates['2026-12-16'], 1);
  assert.equal(r.dates['2026-12-17'], 1);
});

test('搜索是只读的：不产生新消息、不触发发送', async () => {
  const before = (await fetch(`${base}/api/messages?project=agentchat&limit=50`).then((x) => x.json())).count;
  await fetch(`${base}/api/search?scope=all&q=${encodeURIComponent('随便搜')}`);
  await fetch(`${base}/api/search?scope=all&sender=codex`);
  const after = (await fetch(`${base}/api/messages?project=agentchat&limit=50`).then((x) => x.json())).count;
  assert.equal(after, before);
});
