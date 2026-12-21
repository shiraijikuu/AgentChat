import test from 'node:test';
import assert from 'node:assert/strict';

import { nextOptionIndex, findTypeAheadIndex } from '../ui/custom-select-core.mjs';

test('方向键在可用选项间移动并跳过禁用项', () => {
  const enabled = (i) => i !== 1;
  assert.equal(nextOptionIndex(-1, 'ArrowDown', 4, enabled), 0);
  assert.equal(nextOptionIndex(0, 'ArrowDown', 4, enabled), 2);
  assert.equal(nextOptionIndex(2, 'ArrowUp', 4, enabled), 0);
  assert.equal(nextOptionIndex(3, 'ArrowDown', 4, enabled), 3);
  assert.equal(nextOptionIndex(0, 'Home', 4, enabled), 0);
  assert.equal(nextOptionIndex(0, 'End', 4, enabled), 3);
});

test('全部禁用时返回 -1，空列表不越界', () => {
  assert.equal(nextOptionIndex(0, 'ArrowDown', 3, () => false), -1);
  assert.equal(nextOptionIndex(0, 'End', 0), -1);
});

test('键入前缀循环匹配，禁用项不参与', () => {
  const options = [
    { label: '浅色' },
    { label: '深色', disabled: true },
    { label: '跟随系统' },
  ];
  assert.equal(findTypeAheadIndex(options, '深'), -1);
  assert.equal(findTypeAheadIndex(options, '跟', 0), 2);
  assert.equal(findTypeAheadIndex(options, '不存在'), -1);
});
