// AgentChat 声明式卡片协议 v1。
//
// 设计边界：
// - 不接受 HTML/CSS/JS，只接受白名单组件和声明式动作。
// - 解析器同时给服务端测试、CLI 校验和未来消息字段复用；当前传输兼容普通 Markdown：
//   Agent 在消息中发送 ```agentchat-card JSON 代码块，旧客户端仍按代码块降级展示。
// - 未知组件不拖垮整张卡：替换成 unsupported 占位；不支持的主版本返回 unsupported，由 UI 保留原文。

export const CARD_PROTOCOL_VERSION = '1.0';
export const CARD_FENCE_LANG = 'agentchat-card';
export const MAX_CARD_DEPTH = 8;
export const MAX_COMPONENTS = 200;
export const MAX_STRING_LEN = 4000;

const COMPONENT_TYPES = new Set([
  'card', 'heading', 'text', 'row', 'column', 'grid', 'divider',
  'stat', 'progress', 'table', 'list', 'checklist', 'code',
  'image', 'button', 'file', 'link',
]);

const ACTION_TYPES = new Set(['openUrl', 'copy', 'revealPath', 'openBrowser', 'sendDraft']);
const TONES = new Set(['default', 'accent', 'success', 'warning', 'danger', 'muted']);

function str(v, max = MAX_STRING_LEN) {
  return String(v ?? '').slice(0, max);
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function bool(v, fallback = false) {
  return typeof v === 'boolean' ? v : fallback;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, num(v, 0)));
}

function safeUrl(v) {
  const s = str(v, 2000).trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return s;
  } catch { /* 非 http(s) URL 不进链接组件 */ }
  return '';
}

function safePath(v) {
  // 只做基础字符串约束；真正的工作区越界校验在打开/图片接口执行。
  const s = str(v, 4000).trim();
  return s && !s.includes('\0') ? s : '';
}

function safeImageRef(input) {
  const url = safeUrl(input.url || input.src);
  if (url) return { url };
  const p = safePath(input.path || input.localPath);
  if (p && /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(p)) return { path: p };
  return null;
}

function sanitizeAction(action) {
  if (!action || typeof action !== 'object') return null;
  const type = str(action.type, 40);
  if (!ACTION_TYPES.has(type)) return null;
  const out = { type };
  if (type === 'openUrl') {
    const url = safeUrl(action.url || action.href);
    if (!url) return null;
    out.url = url;
  } else if (type === 'copy') {
    out.text = str(action.text, MAX_STRING_LEN);
  } else if (type === 'revealPath' || type === 'openBrowser') {
    const p = safePath(action.path);
    if (!p) return null;
    out.path = p;
    if (type === 'openBrowser') out.browser = true;
  } else if (type === 'sendDraft') {
    out.text = str(action.text, MAX_STRING_LEN);
  }
  return out;
}

function sanitizeComponent(input, depth, count) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { type: 'unsupported', reason: 'component-not-object' };
  }
  if (depth > MAX_CARD_DEPTH || count.n >= MAX_COMPONENTS) {
    return { type: 'unsupported', reason: 'limit-exceeded' };
  }
  count.n += 1;

  const requestedType = str(input.type, 40);
  if (!COMPONENT_TYPES.has(requestedType)) {
    return { type: 'unsupported', originalType: requestedType || 'unknown' };
  }

  const base = { type: requestedType };
  if (input.id != null) base.id = str(input.id, 120);
  if (input.tone && TONES.has(str(input.tone))) base.tone = str(input.tone);

  switch (requestedType) {
    case 'heading':
      base.text = str(input.text || input.title);
      base.level = Math.max(1, Math.min(4, Math.round(num(input.level, 2))));
      break;
    case 'text':
      base.text = str(input.text || input.content);
      base.muted = bool(input.muted);
      break;
    case 'row':
    case 'column':
    case 'grid': {
      const children = Array.isArray(input.children) ? input.children : [];
      base.gap = Math.max(0, Math.min(48, num(input.gap, 10)));
      if (requestedType === 'grid') base.columns = Math.max(1, Math.min(6, Math.round(num(input.columns, 2))));
      base.children = children.slice(0, 100).map((c) => sanitizeComponent(c, depth + 1, count));
      break;
    }
    case 'divider':
      break;
    case 'stat':
      base.label = str(input.label, 120);
      base.value = str(input.value, 240);
      if (input.hint != null) base.hint = str(input.hint, 500);
      break;
    case 'progress':
      base.label = str(input.label, 200);
      base.value = clamp01(input.value);
      if (input.status != null) base.status = str(input.status, 200);
      break;
    case 'table': {
      const columns = Array.isArray(input.columns) ? input.columns.slice(0, 12) : [];
      base.columns = columns.map((c) => typeof c === 'string'
        ? { key: c, label: c }
        : { key: str(c.key || c.label, 80), label: str(c.label || c.key, 120) });
      const rows = Array.isArray(input.rows) ? input.rows.slice(0, 200) : [];
      base.rows = rows.map((row) => {
        if (Array.isArray(row)) return row.slice(0, 12).map((v) => str(v, 1000));
        if (row && typeof row === 'object') {
          const out = {};
          for (const col of base.columns) out[col.key] = str(row[col.key], 1000);
          return out;
        }
        return [];
      });
      break;
    }
    case 'list':
      base.items = (Array.isArray(input.items) ? input.items : []).slice(0, 200).map((x) => str(x, 1000));
      base.ordered = bool(input.ordered);
      break;
    case 'checklist':
      base.items = (Array.isArray(input.items) ? input.items : []).slice(0, 200).map((x, i) => {
        if (typeof x === 'string') return { id: `item-${i}`, text: x, checked: false };
        return {
          id: str(x.id || `item-${i}`, 120),
          text: str(x.text || x.label, 1000),
          checked: bool(x.checked),
        };
      });
      break;
    case 'code':
      base.code = str(input.code || input.text, MAX_STRING_LEN * 2);
      base.language = str(input.language, 40);
      break;
    case 'image': {
      const image = safeImageRef(input);
      if (!image) return { type: 'unsupported', originalType: 'image', reason: 'invalid-image' };
      if (image.url) base.url = image.url;
      if (image.path) base.path = image.path;
      base.alt = str(input.alt, 300);
      break;
    }
    case 'button':
      base.label = str(input.label || input.text, 120);
      base.primary = bool(input.primary);
      base.action = sanitizeAction(input.action);
      if (!base.label || !base.action) return { type: 'unsupported', originalType: 'button', reason: 'invalid-action' };
      break;
    case 'file':
      base.label = str(input.label || input.name, 240);
      base.path = safePath(input.path);
      base.kind = str(input.kind, 40);
      if (!base.label || !base.path) return { type: 'unsupported', originalType: 'file', reason: 'missing-path' };
      break;
    case 'link': {
      base.label = str(input.label || input.text, 240);
      base.url = safeUrl(input.url || input.href);
      if (!base.label || !base.url) return { type: 'unsupported', originalType: 'link', reason: 'invalid-url' };
      break;
    }
  }
  return base;
}

export function validateCard(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: '卡片必须是对象' };
  }
  const version = str(input.version || input.protocol, 20);
  const major = Number(version.split('.')[0]);
  if (!version || !Number.isInteger(major)) {
    return { ok: false, error: '缺少有效的卡片协议版本' };
  }
  if (major !== 1) {
    return { ok: false, supported: false, error: `不支持的卡片协议主版本 v${major}` };
  }

  const rawComponents = Array.isArray(input.components)
    ? input.components
    : input.type === 'card' && Array.isArray(input.children) ? input.children : null;
  if (!rawComponents) return { ok: false, error: '卡片缺少 components 数组' };

  const count = { n: 0 };
  const components = rawComponents.slice(0, MAX_COMPONENTS).map((c) => sanitizeComponent(c, 0, count));
  return {
    ok: true,
    card: {
      version: CARD_PROTOCOL_VERSION,
      title: input.title != null ? str(input.title, 240) : '',
      subtitle: input.subtitle != null ? str(input.subtitle, 500) : '',
      components,
    },
  };
}

const FENCE_RE = /```agentchat-card[^\n]*\n([\s\S]*?)```/gi;

export function parseCardFences(messageBody) {
  const text = String(messageBody || '');
  const cards = [];
  for (const m of text.matchAll(FENCE_RE)) {
    const raw = m[1].trim();
    let parsed = null;
    let error = '';
    try {
      parsed = JSON.parse(raw);
      const result = validateCard(parsed);
      if (result.ok) {
        cards.push({ index: m.index, raw, card: result.card });
      } else {
        error = result.error;
        cards.push({ index: m.index, raw, card: null, error, supported: result.supported !== false });
      }
    } catch (e) {
      cards.push({ index: m.index, raw, card: null, error: e.message, supported: true });
    }
  }
  return cards;
}

function collectSearchable(value, out, depth = 0) {
  if (value == null || depth > 10) return;
  if (typeof value === 'string') {
    const s = value.trim();
    if (s) out.push(s);
    return;
  }
  if (typeof value === 'number') {
    out.push(String(value));
    return;
  }
  if (typeof value === 'boolean') return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 300)) collectSearchable(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    // 表格行会使用动态列名，因此不能只按固定字段名收集；跳过协议控制字段即可。
    const skipKeys = new Set([
      'type', 'version', 'id', 'tone', 'primary', 'checked',
      'supported', 'reason', 'originalType',
    ]);
    for (const [key, child] of Object.entries(value)) {
      if (!skipKeys.has(key)) collectSearchable(child, out, depth + 1);
    }
  }
}

export function cardSearchText(card) {
  const out = [];
  collectSearchable(card, out);
  return [...new Set(out)].join('\n');
}

// 搜索索引/结果摘要使用：普通正文保留，卡片 fence 转成可读字段，避免命中和展示 JSON 协议。
export function messageSearchText(body) {
  const text = String(body ?? '');
  return text.replace(FENCE_RE, (whole, raw) => {
    try {
      const result = validateCard(JSON.parse(raw));
      if (result.ok) return cardSearchText(result.card);
    } catch { /* 非法卡片按原文参与搜索，避免内容丢失。 */ }
    return whole;
  });
}

export function cardExample() {
  return {
    version: CARD_PROTOCOL_VERSION,
    title: '测试报告',
    subtitle: 'Agent 自主组合的声明式结果，不执行任意脚本',
    components: [
      {
        type: 'row',
        columns: 3,
        children: [
          { type: 'stat', label: '通过', value: '128', tone: 'success' },
          { type: 'stat', label: '失败', value: '0', tone: 'default' },
          { type: 'stat', label: '耗时', value: '42s' },
        ],
      },
      { type: 'progress', label: '覆盖率', value: 0.86, status: '86%' },
      {
        type: 'table',
        columns: ['模块', '结果'],
        rows: [['core', 'PASS'], ['ui', 'PASS']],
      },
      { type: 'checklist', items: [{ text: '历史消息恢复', checked: true }, { text: '系统浏览器打开 HTML', checked: true }] },
      {
        type: 'row',
        children: [
          { type: 'button', label: '复制结论', primary: true, action: { type: 'copy', text: '全部通过' } },
          { type: 'file', label: '完整报告.md', path: 'E:/example/report.md' },
        ],
      },
    ],
  };
}
