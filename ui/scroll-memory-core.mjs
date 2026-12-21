// 频道阅读位置策略的纯函数部分。DOM 测量仍在 index.html，
// 这里固定归一化、贴底/未读分隔线优先级，方便 Node 回归测试。

export const CHAT_BOTTOM_GAP = 60;

export function distanceToBottom(scrollHeight, scrollTop, clientHeight) {
  const sh = Number(scrollHeight);
  const st = Number(scrollTop);
  const ch = Number(clientHeight);
  if (![sh, st, ch].every(Number.isFinite)) return Number.POSITIVE_INFINITY;
  return Math.max(0, sh - st - ch);
}

export function isNearBottom(scrollHeight, scrollTop, clientHeight, gap = CHAT_BOTTOM_GAP) {
  return distanceToBottom(scrollHeight, scrollTop, clientHeight) <= gap;
}

function finiteNonNegative(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// 首条可见消息可能已经滚到容器上沿之外，因此视口相对偏移允许小范围负数。
// 无界负值通常来自失效 DOM 测量，不能作为锚点恢复。
function finiteAnchorOffset(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= -100000 && n <= 100000 ? n : null;
}

export function normalizeScrollAnchor(input) {
  if (!input || typeof input !== 'object') return null;
  const bottom = input.bottom === true || input.pinned === true;
  const id = typeof input.id === 'string' && input.id.trim() && input.id.length <= 160
    ? input.id.trim()
    : null;
  const offset = finiteAnchorOffset(input.offset);
  const top = finiteNonNegative(input.top);
  const updatedAt = finiteNonNegative(input.updatedAt)
    || (typeof input.ts === 'number' ? finiteNonNegative(input.ts) : null)
    || Date.parse(input.updatedAt || input.ts || '')
    || 0;

  if (!bottom && !id && top === null) return { bottom: true, updatedAt };
  return {
    version: 2,
    bottom,
    ...(id ? { id } : {}),
    ...(offset !== null ? { offset } : {}),
    ...(top !== null ? { top } : {}),
    updatedAt,
  };
}

export function newerScrollAnchor(local, remote) {
  const a = normalizeScrollAnchor(local);
  const b = normalizeScrollAnchor(remote);
  if (!a) return b;
  if (!b) return a;
  return (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a;
}

// forceBottom：用户明确点“回到最新”。
// locate：搜索/日历跳转，目标居中优先。
// pending：进入频道时仍有未读消息，首次未读分隔线优先于旧的贴底状态；
//          但用户已经上翻后保存的消息锚点优先，避免返回频道被拽到底部。
export function shouldUseSavedAnchor(saved, context = {}) {
  if (context.forceBottom || context.locate) return false;
  const pos = normalizeScrollAnchor(saved);
  if (!pos) return false;
  if (pos.bottom && Number(context.pending || 0) > 0) return false;
  return true;
}
