// 频道标识大小写一致性测试。
// 对外显示名保留创建时拼写（LifeLink），但加入、查询、消息、游标和成员关系
// 按 ASCII 大小写不敏感解析；仅大小写改名也不能在大小写不敏感文件系统上丢消息。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Store } from '../src/store.mjs';
import { ReadStateStore } from '../src/read-state.mjs';
import { startServer } from '../src/server.mjs';

function makeDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('大写频道可通过小写标识加入、发消息、查成员和推进游标', () => {
  const dir = makeDir('agentchat-case-store-');
  try {
    const store = new Store(dir);
    const alice = store.registerAgent('alice');
    const bob = store.registerAgent('bob');

    store.createProject('LifeLink', { by: 'alice', note: '跨端协作' });
    const invited = store.inviteToProject('lifelink', 'bob');
    assert.equal(invited.project, 'LifeLink');

    const members = store.membersOf('LIFELINK').map((m) => m.name).sort();
    assert.deepEqual(members, ['alice', 'bob']);

    const posted = store.post({
      project: 'lifelink',
      from: 'bob',
      agentKey: bob.key,
      body: 'lowercase route',
      clientKey: 'case-1',
    });
    assert.equal(posted.msg.project, 'LifeLink');
    assert.equal(store.readMessages('LIFELINK').length, 1);
    assert.ok(fs.existsSync(path.join(dir, 'LifeLink.jsonl')));

    const cursor = store.setCursor('bob', 'Lifelink', posted.msg.id);
    assert.equal(cursor.lastId, posted.msg.id);
    assert.equal(store.getCursor('bob').LifeLink.lastId, posted.msg.id);

    assert.throws(
      () => store.createProject('LIFELINK', { by: 'alice' }),
      (e) => e.code === 'PROJECT_EXISTS' && e.project === 'LifeLink',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('仅大小写改名会迁移消息、元数据、成员、游标和阅读状态且不删文件', () => {
  const dir = makeDir('agentchat-case-rename-');
  try {
    const store = new Store(dir);
    const readState = new ReadStateStore(dir);
    const alice = store.registerAgent('alice');
    const bob = store.registerAgent('bob');

    store.createProject('LifeLink', { by: 'alice', dir: 'lifelink', note: '优惠模块' });
    store.inviteToProject('LifeLink', 'bob');
    const posted = store.post({
      project: 'LifeLink',
      from: 'bob',
      agentKey: bob.key,
      body: 'rename me',
      clientKey: 'rename-1',
    });
    store.setCursor('bob', 'LifeLink', posted.msg.id);
    readState.upsert('LifeLink', { lastReadId: posted.msg.id, lastReadCount: 1 });

    const result = store.renameProject('LIFELINK', 'lifelink', { by: 'alice' });
    assert.equal(result.renamed, true);
    assert.equal(result.from, 'LifeLink');
    assert.equal(result.project, 'lifelink');

    assert.ok(fs.existsSync(path.join(dir, 'lifelink.jsonl')));
    assert.equal(store.readMessages('LIFElink')[0].project, 'lifelink');
    assert.equal(store.channelOf('LIFELINK').dir, 'lifelink');

    const bobAgent = store.registry().bob;
    assert.ok(bobAgent.projects.includes('lifelink'));
    assert.ok(!bobAgent.projects.some((p) => p.toLowerCase() === 'lifelink' && p !== 'lifelink'));
    assert.equal(store.getCursor('bob').lifelink.lastId, posted.msg.id);

    readState.renameKey(result.from, result.project);
    assert.equal(readState.get('lifelink').lastReadId, posted.msg.id);
    assert.equal(readState.get('LifeLink'), null);

    // 改名后旧小写入口仍解析到新的规范拼写。
    assert.equal(store.resolveProjectName('LIFELINK'), 'lifelink');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP 加入、成员、消息和阅读状态接口统一大小写解析', async () => {
  const dir = makeDir('agentchat-case-http-');
  const port = 8100 + Math.floor(Math.random() * 80);
  const server = await startServer({ dir, port, host: '127.0.0.1', reuse: false, onLog: () => {} });
  const base = `http://127.0.0.1:${server.port}`;

  try {
    server.store.registerAgent('alice');
    const created = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'LifeLink', by: 'alice', note: 'http case' }),
    }).then((r) => r.json());
    assert.equal(created.ok, true);
    assert.equal(created.project, 'LifeLink');

    const bob = server.store.registerAgent('bob');

    const invited = await fetch(`${base}/api/invite`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: 'lifelink', name: 'bob' }),
    }).then((r) => r.json());
    assert.equal(invited.ok, true);
    assert.equal(invited.project, 'LifeLink');

    const members = await fetch(`${base}/api/members?project=LIFELINK`).then((r) => r.json());
    assert.equal(members.project, 'LifeLink');
    assert.deepEqual(members.members.map((m) => m.name).sort(), ['alice', 'bob']);

    const posted = await fetch(`${base}/api/post`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: 'lifelink',
        from: 'bob',
        agentKey: bob.key,
        body: 'http lowercase',
        clientKey: 'http-case-1',
      }),
    }).then((r) => r.json());
    assert.equal(posted.msg.project, 'LifeLink');

    const messages = await fetch(`${base}/api/messages?project=Lifelink&limit=10`).then((r) => r.json());
    assert.equal(messages.project, 'LifeLink');
    assert.equal(messages.messages.at(-1).body, 'http lowercase');

    const readState = await fetch(`${base}/api/read-state`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: 'lifelink', lastReadId: posted.msg.id, lastReadCount: 1 }),
    }).then((r) => r.json());
    assert.equal(readState.ok, true);

    const allReadState = await fetch(`${base}/api/read-state`).then((r) => r.json());
    assert.ok(allReadState.channels.LifeLink);
    assert.equal(allReadState.channels.lifelink, undefined);
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
