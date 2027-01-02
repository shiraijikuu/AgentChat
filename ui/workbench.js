// 统一工作台增量前端：极窄导航 + 项目空间。
// 不替代既有频道逻辑；频道模式仍由 index.html 原有脚本负责。
import { createImage, watchMessageImages } from './image-viewer.js';
import { t, bindText, bindAttr, bindComputed, clearTextBinding, formatYmd, projectCategory } from './i18n.mjs';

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

  const lt=(tag,attrs,key,params)=>bindText(el(tag,attrs),key,params);
  const lc=(tag,attrs,render)=>bindComputed(el(tag,attrs),render);
  const COLORS = ['#2563eb', '#0f766e', '#7c3aed', '#d97706', '#dc2626', '#0891b2'];
  const colorFor = (s) => COLORS[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  const fmtDate = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d)) return '';
    return formatYmd(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`);
  };

  const state = {
    mode: 'channel',
    projects: [],
    selectedId: null,
    detail: null,
    quickPanelAvailable: false,
    tab: 'overview',
    query: '',
    docPath: null,
    saveTimer: null,
  };

  let railBtnChannel, railBtnProject, railBtnWork, listEl, mainEl, searchInput;

  async function api(path, options) {
    const r = await fetch(path, options);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || t('error.request',{status:r.status}));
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

  function setMode(mode, options={}) {
    if(state.mode!==mode&&!options.locate) window.ACWorkPanel?.cancelLocate?.();
    if (mode==='work') {
      if(state.mode==='work')return;
      if(state.mode==='channel')window.ACChatScroll?.suspendWork?.();
      state.mode='work';document.body.classList.add('wb-work');
      for(const child of $('.app').children)if(!child.matches('.wb-rail,.workPage')){if(!child.inert){child.inert=true;child.dataset.workInert='1';}}
      railBtnChannel.classList.remove('active');railBtnProject.classList.remove('active');railBtnWork.classList.add('active');railBtnWork.setAttribute('aria-current','page');
      void window.ACWorkPanel?.open?.();return;
    }
    if(state.mode==='work'){
      window.ACWorkPanel?.close?.();document.body.classList.remove('wb-work');
      for(const child of $('.app').children)if(child.dataset.workInert==='1'){child.inert=false;delete child.dataset.workInert;}
    }else if (mode === 'project' && state.mode === 'channel') window.ACChatScroll?.suspend?.();
    state.mode = mode;
    document.body.classList.toggle('wb-project', mode === 'project');
    document.body.classList.remove('wb-list-open','nav-open');
    railBtnChannel.classList.toggle('active', mode === 'channel');
    railBtnProject.classList.toggle('active', mode === 'project');
    railBtnWork.classList.remove('active');railBtnWork.removeAttribute('aria-current');
    if (mode === 'project' && !state.projects.length) loadProjects();
    if (mode === 'channel' && !options.locate) requestAnimationFrame(() => requestAnimationFrame(() => window.ACChatScroll?.resume?.()));
  }

  function buildShell() {
    const link = el('link', { rel: 'stylesheet', href: './workbench.css' });
    document.head.appendChild(link);

    const icon = (name) => {
      const paths = {
        chat: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H3l2.5-4A8.5 8.5 0 1 1 21 11.5Z"/>',
        folder: '<path d="M3 19V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2"/><path d="M3 19l3-9h16l-3 9Z"/>',
        work: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 12h8M8 15h5"/>',
        settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.35a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.65 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.65a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.65a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.35 9c.24.6.82 1.03 1.56 1.03H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15Z"/>',
      };
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      svg.innerHTML = paths[name] || '';
      return svg;
    };
    const navLabel = (key) => bindText(el('span', { class: 'wb-nav-label' }),key);
    railBtnChannel = el('button', { class: 'wb-nav active', type: 'button', onclick: () => setMode('channel') }, [icon('chat'), navLabel('nav.channels')]);
    railBtnProject = el('button', { class: 'wb-nav', type: 'button', onclick: () => setMode('project') }, [icon('folder'), navLabel('nav.projects')]);
    railBtnWork = el('button', { id:'btnWork', class:'wb-nav', type:'button', 'aria-controls':'workPage', onclick:()=>setMode('work') },[icon('work'),navLabel('nav.work')]);
    const settingsBtn = el('button', { class: 'wb-nav wb-nav-bottom', type: 'button', title: '设置', onclick: () => $('#btnSettings')?.click() }, [icon('settings'), navLabel('nav.settings')]);
    bindAttr(settingsBtn,'title','nav.settings');
    const brand = el('div', { class: 'wb-brand', title: 'AgentChat' }, [
      el('img', { class: 'wb-brand-icon', src: './icon.png', alt: '' }),
    ]);
    const rail = el('nav', { class: 'wb-rail' }, [
      brand,
      el('div', { class: 'wb-rail-sep' }),
      railBtnChannel, railBtnProject, railBtnWork,
      el('div', { class: 'wb-spacer' }),
      settingsBtn,
    ]);

    searchInput = el('input', { type: 'search', placeholder: '搜索项目 / 日记 / 总结…', oninput: (e) => { state.query = e.target.value; renderList(); } });
    bindAttr(searchInput,'placeholder','project.search');
    listEl = el('div', { class: 'wb-rows' });
    const list = el('aside', { class: 'wb-list' }, [
      el('div', { class: 'wb-list-head' }, [lt('h2', {},'nav.projects')]),
      el('div', { class: 'wb-search' }, [searchInput]),
      listEl,
      lt('div', { class: 'wb-foot', id: 'wbFoot' },'project.localOnly'),
    ]);

    mainEl = el('section', { class: 'wb-main' }, [
      el('header', { class: 'wb-top' }, [
        el('button', { class: 'wb-back hbtn', type: 'button', onclick: () => document.body.classList.add('wb-list-open') }, '☰'),
        el('div', { class: 'wb-title' }, [lt('h1', { id: 'wbTitle' },'project.space'), lt('div', { class: 'sub', id: 'wbSub' },'project.selectProject')]),
        el('div', { class: 'wb-actions', id: 'wbActions' }),
      ]),
      el('div', { class: 'wb-content', id: 'wbContent' }, [lt('div', { class: 'wb-empty' },'project.chooseLeft')]),
    ]);

    const resizer = el('div', { class: 'wb-resizer', title: '拖动调整项目列表宽度', role: 'separator', 'aria-orientation': 'vertical' });
    bindAttr(resizer,'title','project.resize');
    const app = $('.app');
    app.prepend(rail);
    app.appendChild(list);
    app.appendChild(resizer);
    app.appendChild(mainEl);
    window.ACWorkPanel?.mount?.(app);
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
    listEl.replaceChildren(lt('div',{class:'wb-empty'},'common.loading'));
    try {
      const d = await api('/api/project-space/projects');
      state.projects = d.projects || [];
      if (!state.selectedId && state.projects[0]) state.selectedId = state.projects[0].id;
      renderList();
      if (state.selectedId) await selectProject(state.selectedId);
    } catch (e) {
      listEl.innerHTML = '';
      listEl.appendChild(lt('div',{class:'wb-empty'},'project.loadFailed',{error:e.message}));
    }
  }

  function projectListSubtitle(p) {
    const note = String(p.note || '').trim();
    if (note) return note;
    if (p.lastRecord?.categoryLabel) return t('project.categoryUpdated',{category:projectCategory(p.lastRecord.category,p.lastRecord.categoryLabel)});
    if (p.lastRecord?.title && p.lastRecord.title !== 'PROJECT-SUMMARY') return p.lastRecord.title;
    return p.workspaceLabel || t('project.workspace');
  }

  function renderList() {
    const q = state.query.trim().toLowerCase();
    const rows = state.projects
      .filter((p) => !q || [p.key, p.displayName, p.note, p.lastRecord?.title]
        .some((v) => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => Date.parse(b.lastRecord?.mtime || 0) - Date.parse(a.lastRecord?.mtime || 0));
    listEl.innerHTML = '';
    if (!rows.length) {
      listEl.appendChild(lt('div', { class: 'wb-empty' },'project.noMatches'));
      return;
    }
    for (const p of rows) {
      const active = p.id === state.selectedId;
      const row = el('div', { class: `wb-row${active ? ' active' : ''}`, onclick: () => selectProject(p.id) }, [
        el('div', { class: 'wb-avatar', style: `background:linear-gradient(135deg,${colorFor(p.key)},${colorFor(p.key + 'x')})` }, p.key.slice(0, 1).toUpperCase()),
        el('div', { class: 'mid' }, [
          el('div', { class: 'l1' }, [el('span', {}, p.displayName), lc('time',{},()=>fmtDate(p.lastRecord?.mtime))]),
          el('div', { class: 'l2' }, [
            lc('span',{},()=>projectListSubtitle(p)),
            p.lastRecord ? el('span', { class: 'wb-dot' }) : null,
          ]),
        ]),
      ]);
      listEl.appendChild(row);
    }
    bindText($('#wbFoot'),'project.count',{n:state.projects.length});
  }

  async function selectProject(id) {
    state.selectedId = id;
    state.quickPanelAvailable = false;
    state.tab = 'overview';
    state.docPath = null;
    document.body.classList.remove('wb-list-open');
    renderList();
    const content = $('#wbContent');
    content.replaceChildren(lt('div',{class:'wb-empty'},'project.loadingRecords'));
    try {
      const d = await api(`/api/project-space/project?id=${encodeURIComponent(id)}`);
      state.detail = d.project;
      state.quickPanelAvailable = d.quickPanelAvailable === true;
      state.selectedId = d.project.id;
      renderList();
      renderProject();
    } catch (e) {
      content.innerHTML = '';
      content.appendChild(lt('div',{class:'wb-empty'},'project.readFailed',{error:e.message}));
    }
  }

  function actionButton(label, primary, fn) {
    return lt('button', { class: `wb-btn${primary ? ' primary' : ''}`, type: 'button', onclick: fn }, label);
  }

  function renderProject() {
    const p = state.detail;
    clearTextBinding($('#wbTitle'));$('#wbTitle').textContent=p.displayName;
    const sub = $('#wbSub');
    bindComputed(sub,()=>p.channelNames?.length?t('project.linkedChannels',{channels:p.channelNames.join('、')}):(p.workspaceLabel||t('project.workspace')));
    sub.title = p.recordsPath;
    const actions = $('#wbActions');
    actions.innerHTML = '';
    const channel = p.channelNames?.[0];
    if (channel) actions.appendChild(actionButton('project.enterChannel', true, () => jumpChannel(channel)));
    if (p.reading?.docPath && /\.(md|markdown|txt)$/i.test(p.reading.docPath)) {
      actions.appendChild(actionButton('project.continueReading', false, () => state.quickPanelAvailable ? openInQuickPanel(p.reading.docPath, p.reading.offset || 0) : openDoc(p.reading.docPath)));
    }
    actions.appendChild(actionButton('project.openFolder', false, () => openLocal(p.recordsPath, 'reveal')));
    actions.appendChild(actionButton('project.copyPath', false, () => copyPath(p.recordsPath)));

    const content = $('#wbContent');
    content.innerHTML = '';
    const allFiles = (p.groups || [])
      .flatMap((g) => g.files.map((f) => ({ ...f, categoryLabel: g.label })))
      .sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
    const latestFile = allFiles[0];
    const heroSubtitle=()=>latestFile?t('project.documents',{n:allFiles.length,date:fmtDate(latestFile.mtime)}):t('project.emptyDesc');
    const chips = [
      bindAttr(el('span', { class:'wb-chip' }, [
        lt('span', { class: 'wb-chip-k' },'project.path'),
        el('span', { class: 'wb-chip-v wb-path', onclick: () => copyPath(p.recordsPath) }, p.recordsPath),
      ]),'title','project.copyPathHint',{path:p.recordsPath}),
    ];
    if (!p.channelNames?.length) {
      chips.push(lt('span', { class: 'wb-chip quiet' },'project.unlinked'));
    }
    if (p.reading?.docPath) {
      chips.push(lt('span', { class: 'wb-chip quiet' },'project.readingPosition'));
    }
    const hero = el('section', { class: 'wb-context' }, [
      el('div', { class: 'wb-context-head' }, [
        el('div', { class: 'wb-context-mark', style: `background:linear-gradient(135deg,${colorFor(p.key)},${colorFor(p.key + 'x')})` }, p.key.slice(0, 1).toUpperCase()),
        el('div', { class: 'wb-context-copy' }, [
          el('h2', {}, p.displayName || p.key),
          lc('p',{},heroSubtitle),
        ]),
      ]),
      el('div', { class: 'wb-chips' }, chips),
    ]);
    content.appendChild(hero);

    const tabs = ['overview','summary','diary','report','files'].map(id=>[id,'project.'+id]);
    const tabBar = el('div', { class: 'wb-tabs' });
    for (const [id, label] of tabs) {
      tabBar.appendChild(lt('button',{class:state.tab===id?'active':'',onclick:()=>{state.tab=id;renderProject();}},label));
    }
    content.appendChild(tabBar);

    if (state.tab === 'overview') {
      content.appendChild(fileCard('project.recent',allFiles.slice(0,12),'近期','recent'));
    } else {
      const group = p.groups.find((g) => g.id === state.tab) || { files: [] };
      const label=group.label||{summary:'总结',diary:'日记',report:'报告',files:'文件'}[state.tab];
      content.appendChild(fileCard('project.'+state.tab,group.files,label,state.tab));
    }
  }

  function fileSubtitle(f, fallbackCategory, fallbackId) {
    const parts = [];
    const category = f.categoryLabel || fallbackCategory;
    if(category)parts.push(projectCategory(f.category||fallbackId,category));
    const parent = f.rel && f.rel.includes('/') ? f.rel.split('/').slice(0, -1).join('/') : '';
    if (parent && parent !== category && !parent.endsWith(`/${category}`)) parts.push(parent);
    if (Number.isFinite(f.size) && f.size > 0) {
      parts.push(f.size > 1024 * 1024
        ? `${(f.size / 1024 / 1024).toFixed(1)} MB`
        : `${Math.max(1, Math.round(f.size / 1024))} KB`);
    }
    return parts.join(' · ');
  }

  function fileCard(title, files, category = '', categoryId='') {
    const card = el('section', { class: 'wb-surface wb-filecard' }, [
      el('header', { class: 'wb-card-head' }, [lt('h3',{},title), el('span', { class: 'wb-count' }, String(files.length))]),
    ]);
    if (!files.length) {
      card.appendChild(lt('div', { class: 'wb-empty compact' },'project.noDocuments'));
      return card;
    }
    const list = el('div', { class: 'wb-doclist' });
    for (const f of files) {
      const badge = (f.ext || '.md').replace('.', '').slice(0, 4).toUpperCase();
      const subtitle=()=>fileSubtitle(f,category,categoryId);
      const rowChildren = [
        el('span', { class: `wb-file-badge ext-${badge.toLowerCase()}` }, badge),
        el('div', { class: 'wb-file-main' }, [
          el('div', { class: 'wb-file-title' }, f.title),
          subtitle()?lc('div',{class:'wb-file-meta'},subtitle):null,
        ]),
      ];
      if (f.ext === '.html' || f.ext === '.htm') {
        rowChildren.push(bindAttr(lt('button',{class:'wb-btn subtle wb-open-browser',type:'button',onclick:(e)=>{e.stopPropagation();openLocal(f.path,'browser');}},'project.openBrowser'),'title','project.browserHint'));
      }
      rowChildren.push(bindAttr(bindAttr(el('button',{class:'wb-icon-btn',type:'button',onclick:(e)=>{e.stopPropagation();openLocal(f.path,'reveal');}},'↗'),'title','project.reveal'),'aria-label','project.revealHint'));
      rowChildren.push(lc('time',{class:'wb-file-time'},()=>fmtDate(f.mtime)));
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
    content.replaceChildren(lt('div',{class:'wb-empty'},'project.openingDoc'));
    try {
      const d = await api(`/api/project-space/file?path=${encodeURIComponent(filePath)}`);
      const f = d.file;
      const reader = el('article', { class: 'wb-reader' });
      reader.innerHTML = renderMarkdown(f.content);
      mountMarkdownImages(reader, f.path);
      const pos = lt('span', { class: 'wb-pos' },'project.reader');
      const topBar = el('div', { class: 'wb-reader-bar' }, [
        actionButton('project.back', false, () => renderProject()),
        el('div', { class: 'wb-reader-title', title: f.path }, f.name),
      ]);
      if (f.ext === '.html' || f.ext === '.htm') {
        topBar.appendChild(actionButton('project.openBrowser', true, () => openLocal(f.path, 'browser')));
      }
      if (state.quickPanelAvailable && ['.md', '.markdown', '.txt'].includes(f.ext)) {
        topBar.appendChild(actionButton('project.openPanel', false, () => {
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
        lt('div',{},'project.cannotOpen',{error:e.message}),
        actionButton('project.back', false, () => renderProject()),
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
      toast(t('project.noChannel'));
      return;
    }
    setMode('channel');
    try {
      if (typeof window.switchProject === 'function') {
        await window.switchProject(name);
        return;
      }
      throw new Error(t('project.channelNotReady'));
    } catch (e) {
      toast(t('project.channelFailed',{name,error:e.message||e}));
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
      toast(t('project.noLinkedMemory'));
    }
  }

  async function copyPath(p) {
    try { await navigator.clipboard.writeText(p); toast(t('project.pathCopied')); } catch { toast(p); }
  }

  async function openLocal(targetPath, action = 'reveal') {
    try {
      const r = await api('/api/project-space/open', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: targetPath, action }),
      });
      toast(r.message || t(action==='browser'?'project.openedDefault':'project.openedExplorer'));
      return r;
    } catch (e) {
      toast(t('project.cannotOpen',{error:e.message}));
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
      toast(t('project.panelRequested'));
    } catch (e) {
      toast(t('project.panelFailed',{error:e.message}));
    }
  }

  // 受限 Markdown：先转义原始 HTML，再做常见标记；不执行文档中的脚本。
  // The reader owns the small Markdown dialect. Literal HTML stays text;
  // only color-only span/font syntax is converted into validated ink tokens.
  function escapeMd(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function escapeMdAttr(s) { return escapeMd(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function renderMarkdown(src) {
    const raw = String(src);
    const blocks = [];
    const codeRe = /```[^\n]*\n([\s\S]*?)```/g;
    let last = 0, m;
    while ((m = codeRe.exec(raw))) {
      blocks.push(renderProse(raw.slice(last, m.index)));
      blocks.push(`<pre><code>${escapeMd(m[1])}</code></pre>`);
      last = codeRe.lastIndex;
    }
    blocks.push(renderProse(raw.slice(last)));
    return blocks.join('\n');
  }

  const mdColors = Object.freeze({red:'#ff0000',green:'#008000',blue:'#0000ff',orange:'#ffa500',yellow:'#ffff00',purple:'#800080',gray:'#808080',grey:'#808080',black:'#000000',white:'#ffffff',pink:'#ffc0cb',cyan:'#00ffff',teal:'#008080',magenta:'#ff00ff',brown:'#a52a2a',lime:'#00ff00',navy:'#000080',gold:'#ffd700',rebeccapurple:'#663399'});
  function mdRgb(color) {
    let hex = String(color).trim().toLowerCase();
    if (Object.hasOwn(mdColors, hex)) hex = mdColors[hex];
    if (/^#[0-9a-f]{3}$/.test(hex)) hex = '#'+[...hex.slice(1)].map(c=>c+c).join('');
    if (!/^#[0-9a-f]{6}$/.test(hex)) return null;
    return [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
  }
  function mdLum(rgb) {
    return rgb.map(v=>{const c=v/255;return c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;}).reduce((s,v,i)=>s+v*[0.2126,0.7152,0.0722][i],0);
  }
  function contrastInk(rgb,bg,toward) {
    const bgL=mdLum(bg);const ratio=c=>{const l=mdLum(c);return (Math.max(l,bgL)+0.05)/(Math.min(l,bgL)+0.05);};
    for(let t=0;t<=100;t++) {
      const c=rgb.map(v=>Math.round(v+(toward-v)*t/100));
      if(ratio(c)>=4.5) return '#'+c.map(v=>v.toString(16).padStart(2,'0')).join('');
    }
    return toward?'#ffffff':'#000000';
  }
  function colorSpan(value, content, depth) {
    const rgb=mdRgb(value);
    if(!rgb)return null;
    const light=contrastInk(rgb,[255,255,255],0),dark=contrastInk(rgb,[29,32,36],255);
    return `<span class="wb-md-color" style="--md-ink-light:${light};--md-ink-dark:${dark}">${inline(content,depth+1)}</span>`;
  }
  function inline(s, depth=0) {
    s=String(s); if(depth>12)return escapeMd(s);
    const tokens=/\\[\\`*_{}\[\]()#+.!~=>-]|`[^`\n]+`|!\[[^\]\n]*\]\([^\s)]+(?:\s+"[^"\n]*")?\)|\[[^\]\n]+\]\(https?:[^)\n]+\)|<span\s+style\s*=\s*(?:"color\s*:\s*[^";<>]+;?"|'color\s*:\s*[^';<>]+;?')\s*>[^\n]*?<\/span\s*>|<font\s+color\s*=\s*(?:"[^"<>]+"|'[^'<>]+')\s*>[^\n]*?<\/font\s*>|\*\*\*[^*\n]+\*\*\*|\*\*[^\n]+?\*\*|__[^\n]+?__|~~[^~\n]+~~|==[^=\n]+==|\*[^*\n]+\*|(?<![\w])_[^_\n]+_(?![\w])/gi;
    let out='',last=0,m;
    while((m=tokens.exec(s))) {
      out+=escapeMd(s.slice(last,m.index));last=tokens.lastIndex;const v=m[0];let x;
      if(v[0]==='\\'){out+=escapeMd(v.slice(1));continue;}
      if(v[0]==='`'){out+='<code>'+escapeMd(v.slice(1,-1))+'</code>';continue;}
      if((x=v.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/))){out+=`<span class="wb-md-image" data-src="${escapeMdAttr(x[2])}" data-alt="${escapeMdAttr(x[1])}"></span>`;continue;}
      if((x=v.match(/^\[([^\]]+)\]\((https?:[^)]+)\)$/i))){out+=`<a href="${escapeMdAttr(x[2])}" target="_blank" rel="noreferrer noopener">${inline(x[1],depth+1)}</a>`;continue;}
      if((x=v.match(/^<span\s+style\s*=\s*(["'])color\s*:\s*([^"';<>]+);?\1\s*>([\s\S]*?)<\/span\s*>$/i))||(x=v.match(/^<font\s+color\s*=\s*(["'])([^"'<>]+)\1\s*>([\s\S]*?)<\/font\s*>$/i))){out+=colorSpan(x[2],x[3],depth)??escapeMd(v);continue;}
      const wraps=[['***','<strong><em>','</em></strong>'],['**','<strong>','</strong>'],['__','<strong>','</strong>'],['~~','<del>','</del>'],['==','<mark>','</mark>'],['*','<em>','</em>'],['_','<em>','</em>']];const w=wraps.find(([d])=>v.startsWith(d)&&v.endsWith(d));out+=w?w[1]+inline(v.slice(w[0].length,-w[0].length),depth+1)+w[2]:escapeMd(v);
    }
    return out+escapeMd(s.slice(last));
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

      if (/^>\s?/.test(t)) {
        closeList();const quoted=[];
        while(i<lines.length && /^>\s?/.test(lines[i].trim())) {quoted.push(lines[i].trim().replace(/^>\s?/,''));i++;}
        i--;out.push('<blockquote>'+renderProse(quoted.join('\n'))+'</blockquote>');continue;
      }
      if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(t)) {closeList();out.push('<hr>');continue;}
      const h = t.match(/^(#{1,6})\s+(.*)$/);
      if (h) { closeList(); const lv = h[1].length; out.push(`<h${lv}>${inline(h[2])}</h${lv}>`); continue; }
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
