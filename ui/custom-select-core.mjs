// 轻量自定义下拉的纯键盘状态逻辑。DOM 渲染留在 custom-select.mjs，
// 这里只处理可单测的方向键 / Home / End 边界，避免再靠静态 CSS 断言冒充交互。

export function nextOptionIndex(current, key, count, isEnabled = () => true) {
  const n = Math.max(0, Number(count) || 0);
  if (!n) return -1;
  const from = Number.isInteger(current) ? current : -1;
  const enabled = (i) => {
    const idx = ((i % n) + n) % n;
    return isEnabled(idx);
  };
  const firstEnabled = () => {
    for (let i = 0; i < n; i += 1) if (enabled(i)) return i;
    return -1;
  };
  const lastEnabled = () => {
    for (let i = n - 1; i >= 0; i -= 1) if (enabled(i)) return i;
    return -1;
  };
  const step = (delta) => {
    if (from < 0) return delta > 0 ? firstEnabled() : lastEnabled();
    for (let guard = 0; guard < n; guard += 1) {
      const candidate = from + delta * (guard + 1);
      if (candidate < 0 || candidate >= n) return delta > 0 ? lastEnabled() : firstEnabled();
      if (enabled(candidate)) return candidate;
    }
    return from;
  };

  switch (key) {
    case 'ArrowDown':
    case 'Down':
      return step(1);
    case 'ArrowUp':
    case 'Up':
      return step(-1);
    case 'Home':
      return firstEnabled();
    case 'End':
      return lastEnabled();
    default:
      return from;
  }
}

export function findTypeAheadIndex(options, text, startIndex = -1) {
  const query = String(text || '').trim().toLocaleLowerCase();
  if (!query || !Array.isArray(options) || !options.length) return -1;
  const n = options.length;
  const start = Number.isInteger(startIndex) ? (startIndex + 1 + n) % n : 0;
  for (let step = 0; step < n; step += 1) {
    const i = (start + step) % n;
    const label = String(options[i]?.label || '').toLocaleLowerCase();
    if (options[i]?.disabled) continue;
    if (label.startsWith(query)) return i;
  }
  return -1;
}
