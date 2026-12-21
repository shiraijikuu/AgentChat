// 阅读状态存储与冲突合并单元测试。
//   node --test test/read-state.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ReadStateStore, mergeReadStates } from '../src/read-state.mjs';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-readstate-'));
}

test('upsert 后可读取并落盘，重开实例仍在', () => {
  const dir = tmpDir();
  const s1 = new ReadStateStore(dir);
  s1.upsert('general', {
    lastReadId: 'msg-10',
    lastReadCount: 10,
    lastReadTs: '2026-12-17T10:00:00+08:00',
    mentionUnread: 2,
  });

  const file = path.join(dir, 'read-state.json');
  assert.ok(fs.existsSync(file), 'read-state.json 应落在数据目录');

  const s2 = new ReadStateStore(dir);
  const got = s2.get('general');
  assert.equal(got.lastReadId, 'msg-10');
  assert.equal(got.lastReadCount, 10);
  assert.equal(got.mentionUnread, 2);
  assert.ok(got.updatedAt);
});

test('upsert 按频道合并字段，不覆盖未传字段', () => {
  const dir = tmpDir();
  const s = new ReadStateStore(dir);
  s.upsert('general', { lastReadCount: 3, lastReadId: 'a' });
  s.upsert('general', { mentionUnread: 1 });
  const got = s.get('general');
  assert.equal(got.lastReadId, 'a');
  assert.equal(got.lastReadCount, 3);
  assert.equal(got.mentionUnread, 1);
});

test('滚动锚点随频道持久化且非法字段被清洗', () => {
  const dir = tmpDir();
  const s = new ReadStateStore(dir);
  s.upsert('general', {
    lastReadCount: 8,
    scroll: { bottom: false, id: 'm8', offset: 18, top: 420, updatedAt: 123 },
  });
  assert.deepEqual(s.get('general').scroll, {
    version: 2, bottom: false, id: 'm8', offset: 18, top: 420, updatedAt: 123,
  });

  const reopened = new ReadStateStore(dir);
  assert.equal(reopened.get('general').scroll.id, 'm8');
  reopened.upsert('general', { scroll: { bottom: true } });
  assert.equal(reopened.get('general').scroll.bottom, true);
});

test('计数被规整为非负整数，非法频道名拒绝', () => {
  const s = new ReadStateStore(tmpDir());
  const got = s.upsert('general', { lastReadCount: -8.7, mentionUnread: '3' });
  assert.equal(got.lastReadCount, 0);
  assert.equal(got.mentionUnread, 3);
  assert.throws(() => s.upsert('../escape', { lastReadCount: 1 }));
});

test('remove 清除单个频道', () => {
  const s = new ReadStateStore(tmpDir());
  s.upsert('a', { lastReadCount: 1 });
  s.upsert('b', { lastReadCount: 2 });
  s.remove('a');
  assert.equal(s.get('a'), null);
  assert.equal(s.get('b').lastReadCount, 2);
});

test('损坏的 read-state.json 不阻断启动，回落空状态', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'read-state.json'), '{ not json');
  const s = new ReadStateStore(dir);
  assert.deepEqual(s.all(), {});
  // 之后仍可正常写入恢复。
  s.upsert('general', { lastReadCount: 1 });
  assert.equal(new ReadStateStore(dir).get('general').lastReadCount, 1);
});

test('合并：序号更靠后的一方整体采用', () => {
  const target = { channels: { g: { lastReadCount: 5, lastReadId: 'e', mentionUnread: 3 } } };
  const source = { channels: { g: { lastReadCount: 9, lastReadId: 'i', mentionUnread: 0 } } };
  const { data, changed } = mergeReadStates(target, source);
  assert.equal(changed, true);
  assert.equal(data.channels.g.lastReadId, 'i');
  assert.equal(data.channels.g.lastReadCount, 9);
  // 已读更靠后的一方不应被旧的未读计数污染。
  assert.equal(data.channels.g.mentionUnread, 0);
});

test('合并：同一位点分叉时未读 @ 取较大值', () => {
  const target = { channels: { g: { lastReadCount: 5, mentionUnread: 1 } } };
  const source = { channels: { g: { lastReadCount: 5, mentionUnread: 4 } } };
  const { data } = mergeReadStates(target, source);
  assert.equal(data.channels.g.mentionUnread, 4);
  assert.equal(data.channels.g.lastReadCount, 5);
});

test('合并：目标位点更新时保留目标，源独有频道补入', () => {
  const target = { channels: { g: { lastReadCount: 20, mentionUnread: 0 } } };
  const source = {
    channels: {
      g: { lastReadCount: 3, mentionUnread: 9 },
      h: { lastReadCount: 2, mentionUnread: 1 },
    },
  };
  const { data } = mergeReadStates(target, source);
  assert.equal(data.channels.g.lastReadCount, 20);
  assert.equal(data.channels.g.mentionUnread, 0);
  assert.equal(data.channels.h.lastReadCount, 2);
});

test('合并：空源不产生变更', () => {
  const target = { channels: { g: { lastReadCount: 1 } } };
  const { changed } = mergeReadStates(target, null);
  assert.equal(changed, false);
});

test('renameKey 把位点整体迁到新频道名并删除旧键', () => {
  const s = new ReadStateStore(tmpDir());
  s.upsert('oldchan', { lastReadId: 'm9', lastReadCount: 9, mentionUnread: 2 });
  s.renameKey('oldchan', 'newchan');
  assert.equal(s.get('oldchan'), null);
  const got = s.get('newchan');
  assert.equal(got.lastReadId, 'm9');
  assert.equal(got.lastReadCount, 9);
  assert.equal(got.mentionUnread, 2);
});

test('renameKey 新旧键撞车时按单调位点合并，不丢未读 @', () => {
  const s = new ReadStateStore(tmpDir());
  // 新键已存在且阅读位点相同，@ 计数取较大的旧键值。
  s.upsert('newchan', { lastReadId: 'm5', lastReadCount: 5, mentionUnread: 1 });
  s.upsert('oldchan', { lastReadId: 'm5', lastReadCount: 5, mentionUnread: 4 });
  s.renameKey('oldchan', 'newchan');
  assert.equal(s.get('oldchan'), null);
  assert.equal(s.get('newchan').lastReadCount, 5);
  assert.equal(s.get('newchan').mentionUnread, 4);

  // 旧键位点更旧时整体采用更新的新键，不被旧 @ 计数回退污染。
  const s2 = new ReadStateStore(tmpDir());
  s2.upsert('newchan', { lastReadId: 'm20', lastReadCount: 20, mentionUnread: 0 });
  s2.upsert('oldchan', { lastReadId: 'm3', lastReadCount: 3, mentionUnread: 9 });
  s2.renameKey('oldchan', 'newchan');
  assert.equal(s2.get('newchan').lastReadCount, 20);
  assert.equal(s2.get('newchan').mentionUnread, 0);
});

test('renameKey 同名或旧键不存在时安全无操作', () => {
  const s = new ReadStateStore(tmpDir());
  s.upsert('a', { lastReadCount: 1 });
  s.renameKey('a', 'a');
  s.renameKey('missing', 'b');
  assert.equal(s.get('a').lastReadCount, 1);
  assert.equal(s.get('b'), null);
});
