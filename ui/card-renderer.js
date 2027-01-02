// AgentChat 声明式卡片渲染器。只根据 card-protocol 白名单结果创建文本节点和控件，
// 不使用 innerHTML 拼接 Agent 内容，不执行卡片中的脚本。
import { validateCard } from '/vendor/card-protocol.mjs';
import { createImage } from './image-viewer.js';
import { t,bindText,bindAttr } from './i18n.mjs';

const CSS_HREF = './cards.css';
const processed = new WeakSet();
let cardSeq = 0;

function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of [].concat(children)) {
    if (child == null || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function toast(message) {
  let t = document.querySelector('#acCardToast');
  if (!t) {
    t = h('div', {
      id: 'acCardToast',
      style: 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#111827;color:#fff;padding:8px 14px;border-radius:9px;font-size:12.5px;z-index:999;opacity:0;transition:opacity .18s',
    });
    document.body.appendChild(t);
  }
  t.textContent = message;
  t.style.opacity = '1';
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.style.opacity = '0'; }, 2200);
}

async function postOpen(pathValue, action) {
  try {
    const r = await fetch('/api/project-space/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: pathValue, action }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || t('error.request',{status:r.status}));
    toast(data.message || t(action==='browser'?'project.openedDefault':'project.openedExplorer'));
  } catch (e) {
    toast(e.message);
  }
}

function runAction(action) {
  if (!action || !action.type) {
    toast(t('card.badAction'));
    return;
  }
  if (action.type === 'openUrl') {
    if (!action.url) return toast(t('card.badLink'));
    const win = window.open(action.url, '_blank', 'noopener,noreferrer');
    if (!win) toast(t('card.blockedPopup'));
  } else if (action.type === 'copy') {
    const text = action.text || '';
    if (!text) return toast(t('card.nothingCopy'));
    const done = () => toast(t('card.copyDone'));
    const fail = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        done();
      } catch {
        toast(t('card.copyFailed'));
      }
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, fail);
    else fail();
  } else if (action.type === 'revealPath') {
    if (!action.path) return toast(t('card.missingReveal'));
    postOpen(action.path, 'reveal');
  } else if (action.type === 'openBrowser') {
    if (!action.path) return toast(t('card.missingOpen'));
    postOpen(action.path, 'browser');
  } else if (action.type === 'sendDraft') {
    const input = document.querySelector('#msgBody');
    if (!input) return toast(t('card.noInput'));
    input.value = action.text || '';
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    toast(t('card.prefilled'));
  } else {
    toast(t('card.unsupportedAction',{type:action.type}));
  }
}

function checkStateKey(messageId, cardIndex) {
  return `ac-card-check:${messageId || 'draft'}:${cardIndex}`;
}

function loadChecks(key) {
  try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch { return {}; }
}

function saveChecks(key, state) {
  try { localStorage.setItem(key, JSON.stringify(state)); } catch { /* 隐私模式不影响当前交互 */ }
}

function renderComponent(c, ctx) {
  switch (c.type) {
    case 'heading':
      return h(`h${c.level || 2}`, { class: 'ac-heading', 'data-level': c.level || 2, text: c.text });
    case 'text':
      return h('p', { class: `ac-text${c.muted ? ' muted' : ''}`, text: c.text });
    case 'divider':
      return h('hr', { class: 'ac-divider' });
    case 'row':
      return h('div', { class: 'ac-row', style: `gap:${c.gap ?? 10}px` }, c.children.map((x) => renderComponent(x, ctx)));
    case 'column':
      return h('div', { class: 'ac-col', style: `gap:${c.gap ?? 10}px` }, c.children.map((x) => renderComponent(x, ctx)));
    case 'grid':
      return h('div', {
        class: 'ac-grid',
        style: `grid-template-columns:repeat(${c.columns || 2},minmax(0,1fr));gap:${c.gap ?? 10}px`,
      }, c.children.map((x) => renderComponent(x, ctx)));
    case 'stat':
      return h('div', { class: `ac-stat ${c.tone && c.tone !== 'default' ? c.tone : ''}` }, [
        h('div', { class: 'l', text: c.label }),
        h('div', { class: 'v', text: c.value }),
        c.hint ? h('div', { class: 'h', text: c.hint }) : null,
      ]);
    case 'progress': {
      const pct = `${Math.round((c.value || 0) * 100)}%`;
      return h('div', { class: 'ac-progress' }, [
        h('div', { class: 'top' }, [h('span', { text: c.label || '' }), h('span', { text: c.status || pct })]),
        h('div', { class: 'track' }, [h('div', { class: 'fill', style: `width:${pct}` })]),
      ]);
    }
    case 'table': {
      const table = h('table');
      const thead = h('thead');
      const headRow = h('tr');
      for (const col of c.columns) headRow.appendChild(h('th', { text: col.label || col.key }));
      thead.appendChild(headRow);
      table.appendChild(thead);
      const tbody = h('tbody');
      for (const row of c.rows) {
        const tr = h('tr');
        for (const col of c.columns) {
          const value = Array.isArray(row) ? row[c.columns.indexOf(col)] : row[col.key];
          tr.appendChild(h('td', { text: value ?? '' }));
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      return h('div', { class: 'ac-table-wrap' }, [table]);
    }
    case 'list':
      return h(c.ordered ? 'ol' : 'ul', { class: 'ac-list' }, c.items.map((x) => h('li', { text: x })));
    case 'checklist': {
      const state = loadChecks(ctx.stateKey);
      return h('div', { class: 'ac-stack' }, c.items.map((item, i) => {
        const checked = Object.prototype.hasOwnProperty.call(state, item.id || i) ? !!state[item.id || i] : item.checked;
        const box = h('input', { type: 'checkbox', checked });
        const text = h('span', { text: item.text });
        const label = h('label', { class: `ac-check${checked ? ' done' : ''}` }, [box, text]);
        box.addEventListener('change', () => {
          const key = item.id || String(i);
          state[key] = box.checked;
          saveChecks(ctx.stateKey, state);
          label.classList.toggle('done', box.checked);
        });
        return label;
      }));
    }
    case 'code':
      return h('pre', { class: 'ac-code', 'data-language': c.language || '' }, [h('code', { text: c.code })]);
    case 'image':
      return createImage({ url: c.url, path: c.path, alt: c.alt || '' }, { compact: true });
    case 'link':
      return h('a', { class: 'ac-link', href: c.url, target: '_blank', rel: 'noopener noreferrer', text: c.label });
    case 'button':
      return h('button', {
        type: 'button',
        class: `ac-btn${c.primary ? ' primary' : ''}`,
        onClick: () => runAction(c.action),
      }, c.label);
    case 'file':
      return bindAttr(h('div', {
        class: 'ac-file',
        role: 'button',
        tabindex: '0',
        onClick: () => postOpen(c.path, 'reveal'),
        onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); postOpen(c.path, 'reveal'); } },
      }, ['📄 ', h('span', { text: c.label })]),'title','project.reveal');
    case 'unsupported':
      return bindText(h('div',{class:'ac-unsupported'}),'card.unsupportedComponent',{type:c.originalType||c.reason||'unknown'});
    default:
      return bindText(h('div',{class:'ac-unsupported'}),'card.unknownComponent');
  }
}

export function renderCard(card, { messageId = '', cardIndex = 0 } = {}) {
  const ctx = { stateKey: checkStateKey(messageId, cardIndex) };
  const head = (card.title || card.subtitle) ? h('div', { class: 'ac-card-head' }, [
    card.title ? h('h3', { class: 'ac-card-title', text: card.title }) : null,
    card.subtitle ? h('div', { class: 'ac-card-sub', text: card.subtitle }) : null,
  ]) : null;
  const body = h('div', { class: 'ac-stack' }, card.components.map((c) => renderComponent(c, ctx)));
  return h('div', { class: 'ac-card', 'data-card-protocol': card.version }, [head, body]);
}

function replaceCodeBlock(codeEl, card, messageId, cardIndex) {
  const pre = codeEl.closest('pre');
  if (!pre || processed.has(pre)) return;
  processed.add(pre);
  pre.replaceWith(renderCard(card, { messageId, cardIndex }));
}

function scanStream(root = document) {
  const blocks = root.querySelectorAll('pre.language-agentchat-card > code');
  blocks.forEach((codeEl) => {
    const pre = codeEl.closest('pre');
    if (!pre || processed.has(pre)) return;
    let parsed;
    try { parsed = JSON.parse(codeEl.textContent || ''); } catch { return; }
    const result = validateCard(parsed);
    const messageEl = codeEl.closest('.msg');
    const messageId = messageEl?.dataset?.id || '';
    if (result.ok) {
      const sameMessageCards = messageEl ? messageEl.querySelectorAll('.ac-card').length : cardSeq++;
      replaceCodeBlock(codeEl, result.card, messageId, sameMessageCards);
    } else if (result.supported === false) {
      processed.add(pre);
      pre.replaceWith(bindText(h('div',{class:'ac-error'}),'card.protocolError',{error:result.error}));
      // 原始代码仍在 DOM 中被替换掉了；为降级保留可展开原文。
      const details = h('details', { style: 'margin-top:8px' }, [
        bindText(h('summary'),'card.showOriginal'),
        h('pre', { class: 'ac-code', text: codeEl.textContent || '' }),
      ]);
      pre.after(details);
    }
  });
}

export function initCardRenderer() {
  if (document.querySelector('link[data-ac-cards]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = CSS_HREF;
  link.dataset.acCards = '1';
  document.head.appendChild(link);

  const stream = document.querySelector('#stream') || document.body;
  scanStream(document);
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      m.addedNodes.forEach((node) => {
        if (node.nodeType !== 1) return;
        if (node.matches?.('pre.language-agentchat-card')) scanStream(node.parentElement || document);
        else if (node.querySelector?.('pre.language-agentchat-card')) scanStream(node);
      });
    }
  });
  observer.observe(stream, { childList: true, subtree: true });
  window.AgentChatCards = { renderCard, scanStream };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initCardRenderer);
else initCardRenderer();
