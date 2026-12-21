// 统一工作台增量前端：极窄导航 + 项目空间。
// 不替代既有频道逻辑；频道模式仍由 index.html 原有脚本负责。
import { createImage, watchMessageImages } from './image-viewer.js';

(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, attrs = {}, children = []) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'html') n.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (v !== null && v !== undefined) n.setAttribute(k, v);
    }
    for (const c of [].concat(children)) {
      if (c == null) continue;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return n;
  };

  const COLORS = ['#2563eb', '#0f766e', '#7c3aed', '#d97706', '#dc2626', '#0891b2'];
  const colorFor = (s) => COLORS[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  const fmtDate = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d)) return '';
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const state = {
    mode: 'channel',
    projects: [],
    selectedId: null,
    detail: null,
    tab: 'overview',
    query: '',
    docPath: null,
    saveTimer: null,
  };

  let railBtnChannel, railBtnProject, listEl, mainEl, searchInput;

  async function api(path, options) {
    const r = await fetch(path, options);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `请求失败 ${r.status}`);
    return data;
  }

  function toast(msg) {
    let t = $('#wbToast');
    if (!t) {
      t = el('div', { id: 'wbToast', style: 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#111827;color:#fff;padding:9px 15px;border-radius:9px;font-size:12.5px;z-index:999;opacity:0;transition:opacity .18s;max-width:80vw' });
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(t._timer);
    t._timer = setTimeout(() => { t.style.opacity = '0'; }, 2400);
  }

  function setMode(mode) {
    if (mode === 'project' && state.mode === 'channel') {
      window.ACChatScroll?.suspend?.();
    }
    state.mode = mode;
    document.body.classList.toggle('wb-project', mode === 'project');
    document.body.classList.remove('wb-list-open');
    railBtnChannel.classList.toggle('active', mode === 'channel');
    railBtnProject.classList.toggle('active', mode === 'project');
    if (mode === 'project' && !state.projects.length) loadProjects();
    if (mode === 'channel') {
      requestAnimationFrame(() => requestAnimationFrame(() => window.ACChatScroll?.resume?.()));
    }
  }

  function buildShell() {
    const link = el('link', { rel: 'stylesheet', href: './workbench.css' });
    document.head.appendChild(link);

    const icon = (name) => {
      const paths = {
        chat: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H3l2.5-4A8.5 8.5 0 1 1 21 11.5Z"/>',
        folder: '<path d="M3 19V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2"/><path d="M3 19l3-9h16l-3 9Z"/>',
        settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.35a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.65 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.65a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.65a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.35 9c.24.6.82 1.03 1.56 1.03H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15Z"/>',
      };
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      svg.innerHTML = paths[name] || '';
      return svg;
    };
    const navLabel = (text) => el('span', { class: 'wb-nav-label' }, text);
    railBtnChannel = el('button', { class: 'wb-nav active', type: 'button', onclick: () => setMode('channel') }, [icon('chat'), navLabel('频道')]);
    railBtnProject = el('button', { class: 'wb-nav', type: 'button', onclick: () => setMode('project') }, [icon('folder'), navLabel('项目')]);
    const settingsBtn = el('button', { class: 'wb-nav wb-nav-bottom', type: 'button', title: '设置', onclick: () => $('#btnSettings')?.click() }, [icon('settings'), navLabel('设置')]);
    const brand = el('div', { class: 'wb-brand', title: 'AgentChat' }, [
      el('img', { class: 'wb-brand-icon', src: './icon.png', alt: '' }),
    ]);
    const rail = el('nav', { class: 'wb-rail' }, [
      brand,
      el('div', { class: 'wb-rail-sep' }),
      railBtnChannel, railBtnProject,
      el('div', { class: 'wb-spacer' }),
      settingsBtn,
    ]);

    searchInput = el('input', { type: 'search', placeholder: '搜索项目 / 日记 / 总结…', oninput: (e) => { state.query = e.target.value; renderList(); } });
    listEl = el('div', { class: 'wb-rows' });
    const list = el('aside', { class: 'wb-list' }, [
      el('div', { class: 'wb-list-head' }, [el('h2', {}, '项目')]),
      el('div', { class: 'wb-search' }, [searchInput]),
      listEl,
      el('div', { class: 'wb-foot', id: 'wbFoot' }, '文档仅在本机按需读取'),
    ]);

    mainEl = el('section', { class: 'wb-main' }, [
      el('header', { class: 'wb-top' }, [
        el('button', { class: 'wb-back hbtn', type: 'button', onclick: () => document.body.classList.add('wb-list-open') }, '☰'),
        el('div', { class: 'wb-title' }, [el('h1', { id: 'wbTitle' }, '项目空间'), el('div', { class: 'sub', id: 'wbSub' }, '选择一个项目查看记录')]),
        el('div', { class: 'wb-actions', id: 'wbActions' }),
      ]),
      el('div', { class: 'wb-content', id: 'wbContent' }, [el('div', { class: 'wb-empty' }, '从左侧选择项目')]),
    ]);

    const resizer = el('div', { class: 'wb-resizer', title: '拖动调整项目列表宽度', role: 'separator', 'aria-orientation': 'vertical' });
    const app = $('.app');
    app.prepend(rail);
    app.appendChild(list);
    app.appendChild(resizer);
    app.appendChild(mainEl);
    initListResizer(list, resizer);
    document.body.classList.add('wb-ready');
  }

  function initListResizer(list, handle) {
    try {
      const saved = Number(localStorage.getItem('ac.wbListWidth'));
      if (Number.isFinite(saved) && saved >= 230 && saved <= 420) {
        document.documentElement.style.setProperty('--wb-list-w', `${saved}px`);
      }
    } catch { /* 隐私模式忽略宽度记忆 */ }
    let startX = 0;
    let startW = 0;
    const onMove = (e) => {
      const w = Math.min(420, Math.max(230, startW + e.clientX - startX));
      document.documentElement.style.setProperty('--wb-list-w', `${w}px`);
    };
    const onUp = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.body.classList.remove('wb-resizing');
      try {
        const w = Math.round(list.getBoundingClientRect().width);
        localStorage.setItem('ac.wbListWidth', String(w));
      } catch { /* ignore */ }
    };
    handle.addEventListener('pointerdown', (e) => {
      if (window.matchMedia('(max-width: 860px)').matches) return;
      e.preventDefault();
      startX = e.clientX;
      startW = list.getBoundingClientRect().width;
      document.body.classList.add('wb-resizing');
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });
  }

  async function loadProjects() {
    listEl.innerHTML = '<div class="wb-empty">加载中…</div>';
    try {
      const d = await api('/api/project-space/projects');
      state.projects = d.projects || [];
      if (!state.selectedId && state.projects[0]) state.selectedId = state.projects[0].id;
      renderList();
      if (state.selectedId) await selectProject(state.selectedId);
    } catch (e) {
      listEl.innerHTML = '';
      listEl.appendChild(el('div', { class: 'wb-empty' }, `项目加载失败：${e.message}`));
    }
  }

  function projectListSubtitle(p) {
    const note = String(p.note || '').trim();
    if (note) return note;
    if (p.lastRecord?.categoryLabel) return `${p.lastRecord.categoryLabel}更新`;
    if (p.lastRecord?.title && p.lastRecord.title !== 'PROJECT-SUMMARY') return p.lastRecord.title;
    return p.workspaceLabel || 'AGENTS 工作区';
  }

  function renderList() {
    const q = state.query.trim().toLowerCase();
    const rows = state.projects
      .filter((p) => !q || [p.key, p.displayName, p.note, p.lastRecord?.title]
        .some((v) => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => Date.parse(b.lastRecord?.mtime || 0) - Date.parse(a.lastRecord?.mtime || 0));
    listEl.innerHTML = '';
    if (!rows.length) {
      listEl.appendChild(el('div', { class: 'wb-empty' }, '没有匹配项目'));
      return;
    }
    for (const p of rows) {
      const active = p.id === state.selectedId;
      const row = el('div', { class: `wb-row${active ? ' active' : ''}`, onclick: () => selectProject(p.id) }, [
        el('div', { class: 'wb-avatar', style: `background:linear-gradient(135deg,${colorFor(p.key)},${colorFor(p.key + 'x')})` }, p.key.slice(0, 1).toUpperCase()),
        el('div', { class: 'mid' }, [
          el('div', { class: 'l1' }, [el('span', {}, p.displayName), el('time', {}, fmtDate(p.lastRecord?.mtime))]),
          el('div', { class: 'l2' }, [
            el('span', {}, projectListSubtitle(p)),
            p.lastRecord ? el('span', { class: 'wb-dot' }) : null,
          ]),
        ]),
      ]);
      listEl.appendChild(row);
    }
    $('#wbFoot').textContent = `${state.projects.length} 个工作区项目 · 文件系统为权威来源`;
  }

  async function selectProject(id) {
    state.selectedId = id;
    state.tab = 'overview';
    state.docPath = null;
    document.body.classList.remove('wb-list-open');
    renderList();
    const content = $('#wbContent');
    content.innerHTML = '<div class="wb-empty">读取项目记录…</div>';
    try {
      const d = await api(`/api/project-space/project?id=${encodeURIComponent(id)}`);
      state.detail = d.project;
      state.selectedId = d.project.id;
      renderList();
      renderProject();
    } catch (e) {
      content.innerHTML = '';
      content.appendChild(el('div', { class: 'wb-empty' }, `读取失败：${e.message}`));
    }
  }

  function actionButton(label, primary, fn) {
    return el('button', { class: `wb-btn${primary ? ' primary' : ''}`, type: 'button', onclick: fn }, label);
  }

  function renderProject() {
    const p = state.detail;
    $('#wbTitle').textContent = p.displayName;
    const sub = $('#wbSub');
    sub.textContent = p.channelNames?.length
      ? `关联频道：${p.channelNames.join('、')}`
      : (p.workspaceLabel || 'AGENTS 工作区');
    sub.title = p.recordsPath;
    const actions = $('#wbActions');
    actions.innerHTML = '';
    const channel = p.channelNames?.[0];
    if (channel) actions.appendChild(actionButton('进入关联频道', true, () => jumpChannel(channel)));
    if (p.reading?.docPath && /\.(md|markdown|txt)$/i.test(p.reading.docPath)) {
      actions.appendChild(actionButton('继续阅读', false, () => openInQuickPanel(p.reading.docPath, p.reading.offset || 0)));
    }
    actions.appendChild(actionButton('打开目录', false, () => openLocal(p.recordsPath, 'reveal')));
    actions.appendChild(actionButton('复制路径', false, () => copyPath(p.recordsPath)));

    const content = $('#wbContent');
    content.innerHTML = '';
    const allFiles = (p.groups || [])
      .flatMap((g) => g.files.map((f) => ({ ...f, categoryLabel: g.label })))
      .sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
    const latestFile = allFiles[0];
    const heroSubtitle = latestFile
      ? `${allFiles.length} 个本地文档 · 最近更新 ${fmtDate(latestFile.mtime)}`
      : '总结、日记、报告和文件会直接从本地 AGENTS 目录读取。';
    const chips = [
      el('span', { class: 'wb-chip', title: `${p.recordsPath}\n点击复制完整路径` }, [
        el('span', { class: 'wb-chip-k' }, '路径'),
        el('span', { class: 'wb-chip-v wb-path', onclick: () => copyPath(p.recordsPath) }, p.recordsPath),
      ]),
    ];
    if (!p.channelNames?.length) {
      chips.push(el('span', { class: 'wb-chip quiet' }, '未绑定频道'));
    }
    if (p.reading?.docPath) {
      chips.push(el('span', { class: 'wb-chip quiet' }, '有继续阅读位置'));
    }
    const hero = el('section', { class: 'wb-context' }, [
      el('div', { class: 'wb-context-head' }, [
        el('div', { class: 'wb-context-mark', style: `background:linear-gradient(135deg,${colorFor(p.key)},${colorFor(p.key + 'x')})` }, p.key.slice(0, 1).toUpperCase()),
        el('div', { class: 'wb-context-copy' }, [
          el('h2', {}, p.displayName || p.key),
          el('p', {}, heroSubtitle),
        ]),
      ]),
      el('div', { class: 'wb-chips' }, chips),
    ]);
    content.appendChild(hero);

    const tabs = [['overview', '概览'], ['summary', '总结'], ['diary', '日记'], ['report', '报告'], ['files', '文件']];
    const tabBar = el('div', { class: 'wb-tabs' });
    for (const [id, label] of tabs) {
      tabBar.appendChild(el('button', { class: state.tab === id ? 'active' : '', onclick: () => { state.tab = id; renderProject(); } }, label));
    }
    content.appendChild(tabBar);

    if (state.tab === 'overview') {
      content.appendChild(fileCard('近期记录', allFiles.slice(0, 12), '近期'));
    } else {
      const group = p.groups.find((g) => g.id === state.tab) || { files: [] };
      const label = { summary: '总结', diary: '日记', report: '报告', files: '文件' }[state.tab];
      content.appendChild(fileCard(label, group.files, label));
    }
  }

  function fileSubtitle(f, fallbackCategory) {
    const parts = [];
    const category = f.categoryLabel || fallbackCategory;
    if (category) parts.push(category);
    const parent = f.rel && f.rel.includes('/') ? f.rel.split('/').slice(0, -1).join('/') : '';
    if (parent && parent !== category && !parent.endsWith(`/${category}`)) parts.push(parent);
    if (Number.isFinite(f.size) && f.size > 0) {
      parts.push(f.size > 1024 * 1024
        ? `${(f.size / 1024 / 1024).toFixed(1)} MB`
        : `${Math.max(1, Math.round(f.size / 1024))} KB`);
    }
    return parts.join(' · ');
  }

  function fileCard(title, files, category = '') {
    const card = el('section', { class: 'wb-surface wb-filecard' }, [
      el('header', { class: 'wb-card-head' }, [el('h3', {}, title), el('span', { class: 'wb-count' }, String(files.length))]),
    ]);
    if (!files.length) {
      card.appendChild(el('div', { class: 'wb-empty compact' }, '该分类暂无文档'));
      return card;
    }
    const list = el('div', { class: 'wb-doclist' });
    for (const f of files) {
      const badge = (f.ext || '.md').replace('.', '').slice(0, 4).toUpperCase();
      const subtitle = fileSubtitle(f, category);
      const rowChildren = [
        el('span', { class: `wb-file-badge ext-${badge.toLowerCase()}` }, badge),
        el('div', { class: 'wb-file-main' }, [
          el('div', { class: 'wb-file-title' }, f.title),
          subtitle ? el('div', { class: 'wb-file-meta' }, subtitle) : null,
        ]),
      ];
      if (f.ext === '.html' || f.ext === '.htm') {
        rowChildren.push(el('button', {
          class: 'wb-btn subtle wb-open-browser', type: 'button',
          title: '使用系统默认浏览器打开成果',
          onclick: (e) => { e.stopPropagation(); openLocal(f.path, 'browser'); },
        }, '浏览器打开'));
      }
      rowChildren.push(el('button', {
        class: 'wb-icon-btn', type: 'button', title: '在资源管理器中定位', 'aria-label': '打开文件所在目录',
        onclick: (e) => { e.stopPropagation(); openLocal(f.path, 'reveal'); },
      }, '↗'));
      rowChildren.push(el('time', { class: 'wb-file-time' }, fmtDate(f.mtime)));
      list.appendChild(el('div', {
        class: 'wb-docrow', tabindex: '0', title: f.path,
        onclick: () => openDoc(f.path),
        onkeydown: (e) => { if (e.key === 'Enter') openDoc(f.path); },
      }, rowChildren));
    }
    card.appendChild(list);
    return card;
  }

  async function openDoc(filePath) {
    state.docPath = filePath;
    const content = $('#wbContent');
    content.innerHTML = '<div class="wb-empty">打开文档…</div>';
    try {
      const d = await api(`/api/project-space/file?path=${encodeURIComponent(filePath)}`);
      const f = d.file;
      const reader = el('article', { class: 'wb-reader' });
      reader.innerHTML = renderMarkdown(f.content);
      mountMarkdownImages(reader, f.path);
      const pos = el('span', { class: 'wb-pos' }, '阅读位置自动保存');
      const topBar = el('div', { class: 'wb-reader-bar' }, [
        actionButton('返回', false, () => renderProject()),
        el('div', { class: 'wb-reader-title', title: f.path }, f.name),
      ]);
      if (f.ext === '.html' || f.ext === '.htm') {
        topBar.appendChild(actionButton('系统浏览器打开', true, () => openLocal(f.path, 'browser')));
      }
      if (['.md', '.markdown', '.txt'].includes(f.ext)) {
        topBar.appendChild(actionButton('在项目面板打开', false, () => {
          const max = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
          const ratio = Math.max(0, Math.min(1, scroller.scrollTop / max));
          openInQuickPanel(f.path, Math.round(ratio * f.content.length));
        }));
      }
      const wrap = el('div', { class: 'wb-reader-wrap' }, [topBar, reader, pos]);
      content.innerHTML = '';
      content.appendChild(wrap);
      const scroller = content;
      const saved = state.detail?.reading;
      if (saved?.docPath === filePath && saved.offset && f.content.length) {
        const ratio = Math.min(0.99, saved.offset / f.content.length);
        const restore = () => {
          scroller.style.scrollBehavior = 'auto';
          scroller.scrollTop = ratio * Math.max(1, scroller.scrollHeight - scroller.clientHeight);
        };
        let userTookOver = false;
        const cancelRestore = () => { userTookOver = true; };
        scroller.addEventListener('wheel', cancelRestore, { once: true, passive: true });
        scroller.addEventListener('touchmove', cancelRestore, { once: true, passive: true });
        requestAnimationFrame(() => {
          if (!userTookOver) restore();
          // Markdown 图片/表格完成布局后再校准一次；用户一旦主动滚动就不再抢位置。
          setTimeout(() => { if (!userTookOver) restore(); }, 160);
        });
      }
      scroller.onscroll = () => {
        clearTimeout(state.saveTimer);
        state.saveTimer = setTimeout(() => savePosition(f, scroller), 500);
      };
    } catch (e) {
      content.innerHTML = '';
      content.appendChild(el('div', { class: 'wb-empty' }, [
        el('div', {}, `无法打开：${e.message}`),
        actionButton('返回', false, () => renderProject()),
      ]));
    }
  }

  async function savePosition(f, scroller) {
    if (!state.selectedId || !f?.content) return;
    const max = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
    const ratio = Math.max(0, Math.min(1, scroller.scrollTop / max));
    const offset = Math.round(ratio * f.content.length);
    try {
      await api('/api/project-space/reading-state', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: state.selectedId, docPath: f.path, offset }),
      });
    } catch { /* 阅读位置失败不影响阅读 */ }
  }

  async function jumpChannel(name) {
    if (!name) {
      toast('该项目没有关联频道');
      return;
    }
    setMode('channel');
    try {
      if (typeof window.switchProject === 'function') {
        await window.switchProject(name);
        return;
      }
      throw new Error('频道控制器未就绪');
    } catch (e) {
      toast(`无法进入频道 ${name}：${e.message || e}`);
    }
  }

  async function openChannelProject(channelName) {
    if (!channelName) return;
    setMode('project');
    if (!state.projects.length) await loadProjects();
    const target = state.projects.find((p) => p.channelNames?.includes(channelName));
    if (target) {
      await selectProject(target.id);
    } else {
      toast('当前频道未绑定可阅读的项目记忆目录');
    }
  }

  async function copyPath(p) {
    try { await navigator.clipboard.writeText(p); toast('路径已复制'); } catch { toast(p); }
  }

  async function openLocal(targetPath, action = 'reveal') {
    try {
      const r = await api('/api/project-space/open', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: targetPath, action }),
      });
      toast(r.message || (action === 'browser' ? '已用系统默认程序打开' : '已打开资源管理器'));
      return r;
    } catch (e) {
      toast(`打开失败：${e.message}`);
    }
  }

  async function openInQuickPanel(docPath, offset = 0) {
    if (!state.selectedId || !docPath) return;
    try {
      await api('/api/project-space/open-quick-panel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: state.selectedId, docPath, offset }),
      });
      toast('已请求项目面板打开当前位置');
    } catch (e) {
      toast(`项目面板打开失败：${e.message}`);
    }
  }

  // 受限 Markdown：先转义原始 HTML，再做常见标记；不执行文档中的脚本。
  function renderMarkdown(src) {
    const esc = String(src).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const blocks = [];
    const codeRe = /```[^\n]*\n([\s\S]*?)```/g;
    let last = 0, m;
    while ((m = codeRe.exec(esc))) {
      blocks.push(renderProse(esc.slice(last, m.index)));
      blocks.push(`<pre><code>${m[1]}</code></pre>`);
      last = codeRe.lastIndex;
    }
    blocks.push(renderProse(esc.slice(last)));
    return blocks.join('\n');
  }

  function inline(s) {
    const attr = (value) => String(value).replace(/"/g, '&quot;');
    return s
      .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
        (_, alt, src) => `<span class="wb-md-image" data-src="${attr(src)}" data-alt="${attr(alt)}"></span>`)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
  }

  function resolveDocImage(src, docPath) {
    const value = String(src || '').trim();
    if (/^https?:\/\//i.test(value)) return { url: value };
    let absolute = value;
    if (!/^[a-z]:[\\/]/i.test(value) && !value.startsWith('\\\\')) {
      const base = docPath.split(/[\\/]/).slice(0, -1).join('\\');
      absolute = `${base}\\${value.replace(/\//g, '\\')}`;
    }
    return { path: absolute };
  }

  function mountMarkdownImages(reader, docPath) {
    reader.querySelectorAll('.wb-md-image').forEach((placeholder) => {
      const ref = resolveDocImage(placeholder.dataset.src, docPath);
      const image = createImage({ ...ref, alt: placeholder.dataset.alt || '' });
      placeholder.replaceWith(image);
    });
  }

  function splitTableRow(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  }

  function isTableSeparator(line) {
    return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
  }

  function renderProse(text) {
    const lines = text.split(/\r?\n/);
    const out = [];
    let list = null;
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = line.trim();
      if (!t) { closeList(); continue; }

      if (t.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        closeList();
        const head = splitTableRow(t);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        i--;
        out.push('<div class="wb-table-scroll"><table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>'
          + rows.map((r) => '<tr>' + head.map((_, j) => `<td>${inline(r[j] || '')}</td>`).join('') + '</tr>').join('')
          + '</tbody></table></div>');
        continue;
      }

      const h = t.match(/^(#{1,4})\s+(.*)$/);
      if (h) { closeList(); const lv = Math.min(4, h[1].length + 1); out.push(`<h${lv}>${inline(h[2])}</h${lv}>`); continue; }
      if (/^[-*]\s+/.test(t)) {
        if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
        out.push(`<li>${inline(t.replace(/^[-*]\s+/, ''))}</li>`);
        continue;
      }
      if (/^\d+\.\s+/.test(t)) {
        if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
        out.push(`<li>${inline(t.replace(/^\d+\.\s+/, ''))}</li>`);
        continue;
      }
      closeList();
      out.push(`<p>${inline(t)}</p>`);
    }
    closeList();
    return out.join('\n');
  }

  function boot() {
    if (!$('.app') || $('#wbRail')) return;
    buildShell();
    watchMessageImages();
    const params = new URLSearchParams(location.search);
    if (params.get('view') === 'project') {
      const pid = params.get('project');
      if (pid) state.selectedId = pid;
      setMode('project');
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.AgentChatWorkbench = {
    setMode,
    reload: loadProjects,
    renderMarkdown,
    openChannelProject,
    selectProject,
  };
})();
