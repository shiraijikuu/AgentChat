// 搜索索引 + 历史分页/定位 自动化测试。
//   node --test test/search.test.mjs
//
// 自包含：在系统临时目录造 JSONL，不依赖开发机真实聊天数据，也不联网。
// 覆盖：中文短词/trigram/英文代码路径、发送者/日期/频道组合、仅筛选无关键词、
// 排序分页、增量追加、改名、删频道、外部截断对账、损坏库自愈、跨天跨年时区、
// store.readAround / readHistory。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Store, localDateOf } from '../src/store.mjs';
import { SearchIndex, localYmd, dayStartMs, nextDayStartMs, SCHEMA_VERSION } from '../src/search-index.mjs';

let dir;
let store;
let search;

// 固定 +08:00 时间串。断言日期时用 localYmd 动态算，避免在其他时区机器上写死。
function iso(y, mo, d, h = 10, mi = 0) {
  const p = (n) => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:00+08:00`;
}

let seq = 0;
function msg(project, from, ts, body, extra = {}) {
  seq += 1;
  return {
    id: `t-${String(seq).padStart(4, '0')}`,
    ts,
    project,
    from,
    fromId: `id-${from}`,
    type: 'post',
    body,
    mentions: [],
    mentionsAll: false,
    files: [],
    replyTo: null,
    ck: null,
    ...extra,
  };
}

function writeJsonl(project, msgs) {
  const file = path.join(dir, `${project}.jsonl`);
  fs.writeFileSync(file, msgs.map((m) => JSON.stringify(m)).join('\n') + '\n', 'utf8');
  return file;
}

const CHAT = [
  msg('agentchat', 'codex', iso(2025, 12, 31, 23, 50), '今年最后一次提交，update.json 的 build 号要递增。'),
  msg('agentchat', 'aili', iso(2026, 1, 1, 0, 9), '新年快乐，跨年消息日期分隔线要正确。'),
  msg('agentchat', 'shirai', iso(2026, 12, 16, 9, 0), '搜索索引选型：Electron 内置 node:sqlite 带 FTS5。'),
  msg('agentchat', 'codex', iso(2026, 12, 16, 10, 30), 'trigram 对三个字符以上有效，短词用 LIKE 兜底，例如“验收”。'),
  msg('agentchat', 'shirai', iso(2026, 12, 17, 8, 15), '源码在 E:\\codex\\AgentChat\\src\\search-index.mjs，配置 update.json。'),
  msg('agentchat', 'codex', iso(2026, 12, 17, 9, 40), 'const db = new DatabaseSync(path); 支持 search-index.mjs 与数字 1.0.0。'),
  msg('agentchat', 'fish', iso(2026, 12, 17, 11, 0), '好，单字也要能搜到。'),
];

const DESK = [
  msg('agentdesk', 'buddy', iso(2026, 12, 17, 9, 24), '日期分隔线显示今天和昨天，顶部悬浮日期跟随滚动。'),
  msg('agentdesk', 'codex', iso(2026, 12, 17, 9, 40), '组合筛选：发送者加日期范围加关键词，三个条件是 AND。'),
  msg('agentdesk', 'shirai', iso(2026, 12, 17, 11, 20), '也允许只选发送者或日期、不填关键词。'),
];

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-search-'));
  writeJsonl('agentchat', CHAT);
  writeJsonl('agentdesk', DESK);
  store = new Store(dir);
  search = new SearchIndex(dir, { store });
  await search.rebuildAll();
});

test.after(() => {
  try { search.close(); } catch {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});

test('首次全量构建：消息数与频道数正确', () => {
  const st = search.getStatus();
  assert.equal(st.ready, true);
  assert.equal(st.messages, CHAT.length + DESK.length);
  assert.equal(st.projects, 2);
  assert.equal(st.version, SCHEMA_VERSION);
});

test('中文两字词（LIKE 兜底）可搜', () => {
  const r = search.search({ q: '验收' });
  assert.equal(r.total, 1);
  assert.match(r.items[0].body, /验收/);
});

test('中文单字可搜（trigram 不覆盖的短词）', () => {
  const r = search.search({ q: '好' });
  assert.ok(r.total >= 1);
  assert.ok(r.items.some((m) => m.body.includes('单字')));
});

test('较长中文词走 FTS/trigram 也能命中', () => {
  const r = search.search({ q: '日期分隔线' });
  assert.ok(r.total >= 1);
});

test('英文、代码标识符、文件名可搜', () => {
  for (const q of ['FTS5', 'DatabaseSync', 'search-index.mjs', 'update.json', '1.0.0']) {
    const r = search.search({ q });
    assert.ok(r.total >= 1, `应命中 ${q}`);
  }
});

test('Windows 完整路径（含冒号/反斜杠/空格语义）可搜且不被 FTS 语法误伤', () => {
  const r = search.search({ q: String.raw`E:\codex\AgentChat\src\search-index.mjs` });
  assert.equal(r.total, 1);
  assert.equal(r.items[0].project, 'agentchat');
});

test('搜索结果按时间倒序，字段完整', () => {
  const r = search.search({ project: 'agentchat', limit: 50 });
  const times = r.items.map((m) => m.tsMs);
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  const m = r.items.find((x) => x.id === CHAT[4].id);
  assert.equal(m.sender, 'shirai');
  assert.equal(m.senderId, 'id-shirai');
  assert.equal(m.date, localYmd(Date.parse(CHAT[4].ts)));
});

test('发送者筛选（id 或名称）', () => {
  const byId = search.search({ sender: 'id-codex' });
  const byName = search.search({ sender: 'codex' });
  assert.ok(byId.total >= 3);
  assert.equal(byId.total, byName.total);
  assert.ok(byId.items.every((m) => m.sender === 'codex'));
});

test('日期范围：单日、跨年区间', () => {
  const d2026 = localYmd(Date.parse('2026-01-01T00:10:00+08:00'));
  const single = search.search({ startMs: dayStartMs(d2026), endMs: nextDayStartMs(d2026) });
  assert.equal(single.total, 1);
  assert.match(single.items[0].body, /新年快乐/);

  const start = dayStartMs(localYmd(Date.parse(CHAT[0].ts)));
  const end = nextDayStartMs(localYmd(Date.parse(CHAT[1].ts)));
  const crossYear = search.search({ startMs: start, endMs: end });
  assert.equal(crossYear.total, 2);
});

test('组合查询：关键词 + 发送者 + 日期 + 频道为 AND', () => {
  const d = localYmd(Date.parse('2026-12-17T00:00:00+08:00'));
  const r = search.search({
    q: '组合',
    sender: 'codex',
    project: 'agentdesk',
    startMs: dayStartMs(d),
    endMs: nextDayStartMs(d),
  });
  assert.equal(r.total, 1);
  // 换一个不匹配的发送者应为 0
  const none = search.search({ q: '组合', sender: 'aili', project: 'agentdesk' });
  assert.equal(none.total, 0);
});

test('允许无关键词：仅发送者 / 仅日期 / 仅频道', () => {
  assert.ok(search.search({ sender: 'codex' }).total >= 3);
  const d = localYmd(Date.parse('2026-12-17T00:00:00+08:00'));
  assert.ok(search.search({ startMs: dayStartMs(d), endMs: nextDayStartMs(d) }).total >= 5);
  assert.equal(search.search({ project: 'agentdesk' }).total, DESK.length);
});

test('频道范围：当前频道与全局 projects 列表', () => {
  assert.equal(search.search({ project: 'agentchat' }).total, CHAT.length);
  const all = search.search({ projects: ['agentchat', 'agentdesk'] });
  assert.equal(all.total, CHAT.length + DESK.length);
  const one = search.search({ projects: ['agentdesk'] });
  assert.equal(one.total, DESK.length);
});

test('分页 limit/offset 不重不漏', () => {
  const p1 = search.search({ project: 'agentchat', limit: 3, offset: 0 });
  const p2 = search.search({ project: 'agentchat', limit: 3, offset: 3 });
  assert.equal(p1.items.length, 3);
  const ids = new Set([...p1.items, ...p2.items].map((m) => m.id));
  assert.equal(ids.size, 6);
});

test('新消息 upsert 即时可搜（幂等）', () => {
  const m = msg('agentchat', 'dot', iso(2026, 12, 17, 13, 0), '增量索引关键字 GPTLINK-XYZ');
  assert.equal(search.upsertMessage(m), true);
  assert.equal(search.upsertMessage(m), true); // 重复不报错
  const r = search.search({ q: 'GPTLINK-XYZ' });
  assert.equal(r.total, 1);
  assert.equal(search.getStatus().messages, CHAT.length + DESK.length + 1);
});

test('文件追加后增量同步能读到新行', async () => {
  const before = search.getStatus().messages;
  const extra = msg('agentdesk', 'dot', iso(2026, 12, 17, 14, 0), '追加到文件的增量消息 TRIGRAM-APPEND');
  fs.appendFileSync(path.join(dir, 'agentdesk.jsonl'), JSON.stringify(extra) + '\n', 'utf8');
  const r = await search.syncProject('agentdesk');
  assert.ok(r.appended >= 1);
  const found = search.search({ q: 'TRIGRAM-APPEND' });
  assert.equal(found.total, 1);
  assert.equal(search.getStatus().messages, before + 1);
});

test('频道改名：id 不变、project 迁移，不产生重复', async () => {
  const oldFile = path.join(dir, 'agentchat.jsonl');
  const rows = fs.readFileSync(oldFile, 'utf8').trim().split('\n').map(JSON.parse);
  const renamed = rows.map((m) => ({ ...m, project: 'agentchat2' }));
  fs.writeFileSync(path.join(dir, 'agentchat2.jsonl'), renamed.map((m) => JSON.stringify(m)).join('\n') + '\n');
  fs.rmSync(oldFile);
  await search.syncAll();

  assert.equal(search.search({ project: 'agentchat' }).total, 0);
  // upsert 测试加的 dot 消息也属于旧 agentchat，改名文件未含它，按“文件即真相”被移除，
  // 这是预期：文件同步以 JSONL 为准；即时 upsert 的消息本就应已落盘。
  const inNew = search.search({ project: 'agentchat2' });
  assert.equal(inNew.total, CHAT.length);
  const ids = inNew.items.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('删除频道：文件移走后索引清除', async () => {
  fs.rmSync(path.join(dir, 'agentdesk.jsonl'));
  await search.syncAll();
  assert.equal(search.search({ project: 'agentdesk' }).total, 0);
  assert.equal(search.getStatus().projects, 1);
});

test('文件被截断/外部重写：自动全量对账，与文件一致', async () => {
  // 重建一个频道并同步
  const msgs = Array.from({ length: 10 }, (_, i) =>
    msg('general', 'codex', iso(2026, 12, 17, 9, i), `截断对账消息编号 ${i} TRUNC-${i}`));
  writeJsonl('general', msgs);
  await search.syncAll();
  assert.equal(search.search({ project: 'general' }).total, 10);

  // 外部把文件截断成只剩前 3 行（size 小于记录偏移）
  writeJsonl('general', msgs.slice(0, 3));
  await search.syncProject('general');
  assert.equal(search.search({ project: 'general' }).total, 3);
});

test('索引损坏：删库后自动重建，JSONL 不受影响', async () => {
  search.close();
  const dbFile = path.join(dir, '.search', 'index.sqlite');
  fs.writeFileSync(dbFile, 'this is not a sqlite database !!!', 'utf8');
  search = new SearchIndex(dir, { store });
  assert.equal(search.ready, true);
  await search.rebuildAll();
  // 此时磁盘上有 agentchat2(7) 与 general(3)
  assert.equal(search.getStatus().messages, CHAT.length + 3);
  assert.ok(search.search({ q: '跨年' }).total >= 1);
});

test('store.readAround：按 id 取前后文，边界正确', () => {
  const many = Array.from({ length: 40 }, (_, i) =>
    msg('paging', 'codex', iso(2026, 12, 17, 8, 0) , `分页消息 ${i}`));
  // 分钟不能都为 00 且同 ts 也不影响顺序（按数组顺序 findIndex）
  writeJsonl('paging', many);
  const target = many[20].id;
  const r = store.readAround('paging', { id: target, before: 5, after: 5 });
  assert.equal(r.messages.length, 11);
  assert.equal(r.targetId, target);
  assert.equal(r.index, 5);
  assert.equal(r.hasEarlier, true);
  assert.equal(r.hasLater, true);
  assert.equal(r.messages[r.index].id, target);

  const head = store.readAround('paging', { id: many[0].id, before: 5, after: 2 });
  assert.equal(head.messages.length, 3);
  assert.equal(head.hasEarlier, false);
});

test('store.readHistory：向上分页游标不重不漏', () => {
  const page1 = store.readHistory('paging', { limit: 10 });
  assert.equal(page1.messages.length, 10);
  assert.equal(page1.hasEarlier, true);
  // 最后 10 条是 index 30..39
  assert.match(page1.messages[0].body, /分页消息 30/);

  const page2 = store.readHistory('paging', { beforeId: page1.oldestId, limit: 10 });
  assert.match(page2.messages[0].body, /分页消息 20/);
  assert.equal(page2.messages.length, 10);
});

test('readAround 按日期定位当天第一条', () => {
  const date = localDateOf(CHAT[1].ts); // 2026-01-01
  const r = store.readAround('agentchat2', { date, before: 0, after: 2 });
  assert.equal(r.messages[0].id, CHAT[1].id);
});

test('时区工具：日期边界与本地口径', () => {
  // UTC 2025-12-31T16:10Z == 北京 2026-01-01 00:10
  const ms = Date.parse('2025-12-31T16:10:00Z');
  assert.equal(localYmd(ms), '2026-01-01');
  const s = dayStartMs('2026-01-01');
  const e = nextDayStartMs('2026-01-01');
  assert.equal(e - s, 86400000);
  assert.ok(ms >= s && ms < e);
  assert.equal(localDateOf('not-a-date'), '');
});
