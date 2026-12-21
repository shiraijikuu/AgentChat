import test from 'node:test';
import assert from 'node:assert/strict';

import {
  distanceToBottom,
  isNearBottom,
  normalizeScrollAnchor,
  newerScrollAnchor,
  shouldUseSavedAnchor,
} from '../ui/scroll-memory-core.mjs';

test('距离底部计算与阈值判断', () => {
  assert.equal(distanceToBottom(1000, 400, 500), 100);
  assert.equal(isNearBottom(1000, 450, 500, 60), true);
  assert.equal(isNearBottom(1000, 300, 500, 60), false);
});

test('锚点归一化保留消息 id、偏移和贴底状态', () => {
  assert.deepEqual(normalizeScrollAnchor({
    bottom: false, id: ' m1 ', offset: 12.5, top: 300, updatedAt: 10,
  }), {
    version: 2, bottom: false, id: 'm1', offset: 12.5, top: 300, updatedAt: 10,
  });
  assert.equal(normalizeScrollAnchor({ bottom: true }).bottom, true);
  assert.equal(normalizeScrollAnchor({ id: 'x', offset: -18.5 }).offset, -18.5);
  assert.equal(normalizeScrollAnchor({ id: 'x', offset: Number.NaN }).offset, undefined);
  assert.equal(normalizeScrollAnchor(null), null);
});

test('服务端与本地锚点按更新时间选择', () => {
  const a = { id: 'a', top: 10, updatedAt: 100 };
  const b = { id: 'b', top: 20, updatedAt: 200 };
  assert.equal(newerScrollAnchor(a, b).id, 'b');
  assert.equal(newerScrollAnchor(b, a).id, 'b');
});

test('有未读时旧贴底状态让位于首次未读分隔线，历史锚点仍恢复', () => {
  assert.equal(shouldUseSavedAnchor({ bottom: true }, { pending: 3 }), false);
  assert.equal(shouldUseSavedAnchor({ bottom: false, id: 'm8' }, { pending: 3 }), true);
  assert.equal(shouldUseSavedAnchor({ bottom: false, id: 'm8' }, { locate: true }), false);
  assert.equal(shouldUseSavedAnchor({ bottom: true }, {}), true);
});
