// 项目空间：AGENTS 文档目录的只读发现、分类与阅读位置。
//
// 设计边界（统一工作台 R1/R2）：
// - 文档原文始终在文件系统，本模块只列元数据和按需读取，不把正文复制进数据库。
// - 项目身份不能只靠目录名：规范化绝对路径生成稳定 ID，并在数据目录保存路径映射；
//   目录迁移/多工作区同名由上层让用户重新关联，不自动把历史绑到另一个同名目录。
// - 阅读位置是 AC 自己的状态；与 ProjectQuickPanel 侧车的双向同步在后续阶段做，
//   这里先提供 QP 历史的只读导入，避免 R1 改动 QP 写入格式。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PROJECT_DOC_LIMIT = 2 * 1024 * 1024;
const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.json', '.csv', '.log', '.html', '.htm', '.css', '.js']);
const BROWSER_ARTIFACT_EXT = new Set(['.html', '.htm']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif']);
const IMAGE_LIMIT = 32 * 1024 * 1024;
const SKIP_DIRS = new Set([
  'chat', 'cache', 'node_modules', '.git', '.search', '_archive', '_deleted',
  'migration-backup', 'attachments', 'cursors',
]);

const CATEGORY_RULES = [
  { id: 'summary', label: '总结', dirs: ['总结', 'summary', 'summaries'] },
  { id: 'diary', label: '日记', dirs: ['日记', 'journal', 'diary', 'logs'] },
  { id: 'report', label: '报告', dirs: ['调研', '测试报告', '报告', 'reports', 'report'] },
];

function norm(p) {
  return path.resolve(String(p || '')).replace(/[\\/]+$/, '');
}

function dirMatchesCategory(dirName, rule) {
  const name = dirName.toLowerCase();
  return rule.dirs.some((candidate) => {
    const key = candidate.toLowerCase();
    if (name === key) return true;
    // 中文目录允许“技术报告/调研资料”这类带前后缀的习惯命名；英文目录保持精确，避免误收 blog、logs-backup 之外的词。
    return /[\u4e00-\u9fff]/.test(candidate) && name.includes(key);
  });
}

function categoryDirs(projectPath, rule) {
  const dirs = new Set(rule.dirs.map((name) => path.join(projectPath, name)));
  try {
    for (const ent of fs.readdirSync(projectPath, { withFileTypes: true })) {
      if (ent.isDirectory() && dirMatchesCategory(ent.name, rule)) {
        dirs.add(path.join(projectPath, ent.name));
      }
    }
  } catch { /* 项目目录不可读时由后续文件枚举返回空 */ }
  return [...dirs];
}

function sha1(s) {
  return crypto.createHash('sha1').update(s).digest('hex');
}

function isInside(child, root) {
  const c = norm(child).toLowerCase();
  const r = norm(root).toLowerCase();
  return c === r || c.startsWith(r + path.sep.toLowerCase());
}

function readJson(file, fallback) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function titleOf(fileName) {
  return fileName.replace(/\.(md|markdown|txt)$/i, '');
}

function statSafe(file) {
  try { return fs.statSync(file); } catch { return null; }
}

function listTextFiles(dir, { recursive = false, limit = 500 } = {}) {
  const out = [];
  const stack = [dir];
  while (stack.length && out.length < limit) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (out.length >= limit) break;
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        if (recursive) stack.push(full);
        continue;
      }
      const ext = path.extname(e.name).toLowerCase();
      if (!TEXT_EXT.has(ext)) continue;
      const st = statSafe(full);
      if (!st || !st.isFile()) continue;
      out.push({
        name: e.name,
        title: titleOf(e.name),
        ext,
        rel: path.relative(dir, full).split(path.sep).join('/'),
        path: full,
        size: st.size,
        mtime: st.mtime.toISOString(),
      });
    }
  }
  return out.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
}

export class ProjectWorkspace {
  constructor({
    dataDir,
    roots = [],
    quickPanelDir = null,
    quickPanelWorkspace = null,
    quickPanelAgentsRoot = null,
    assetRoots = [],
  } = {}) {
    if (!dataDir) throw new Error('ProjectWorkspace 需要 dataDir');
    this.dataDir = dataDir;
    this.roots = (Array.isArray(roots) ? roots : [roots]).filter(Boolean).map((r) => ({
      id: this.workspaceId(r),
      label: path.basename(norm(r)) || norm(r),
      root: norm(r),
    }));
    this.agentsRoot = quickPanelAgentsRoot
      ? norm(quickPanelAgentsRoot)
      : (this.roots[0]?.root || null);
    this.quickPanelDir = quickPanelDir ? norm(quickPanelDir) : null;
    this.quickPanelWorkspaceOverride = quickPanelWorkspace ? norm(quickPanelWorkspace) : null;
    this.assetRoots = [
      dataDir,
      this.agentsRoot,
      this.quickPanelWorkspace(),
      ...(Array.isArray(assetRoots) ? assetRoots : [assetRoots]),
    ].filter(Boolean).map((r) => norm(r));
    this.identityFile = path.join(dataDir, 'project-identities.json');
    this.readingFile = path.join(dataDir, 'project-read-state.json');
    this._identities = null;
    this._reading = null;
  }

  workspaceId(root) {
    return `ws_${sha1(`workspace:${norm(root).toLowerCase()}`).slice(0, 12)}`;
  }

  projectId(root, projectPath) {
    // 优先使用已持久化 ID；没有时用路径派生 ID。路径迁移后需要重新关联，
    // 不能通过猜测同名目录把旧阅读位置自动挂到另一个项目。
    const key = norm(projectPath).toLowerCase();
    const map = this.loadIdentities();
    if (map.paths[key]) return map.paths[key];
    const id = `prj_${sha1(`project:${norm(root).toLowerCase()}:${key}`).slice(0, 16)}`;
    map.paths[key] = id;
    try { this.saveIdentities(map); } catch { /* 数据目录只读时仍可在本次运行使用派生 ID */ }
    return id;
  }

  loadIdentities() {
    if (this._identities) return this._identities;
    this._identities = readJson(this.identityFile, { version: 1, paths: {} });
    if (!this._identities.paths || typeof this._identities.paths !== 'object') {
      this._identities = { version: 1, paths: {} };
    }
    return this._identities;
  }

  saveIdentities(v) {
    this._identities = v;
    writeJsonAtomic(this.identityFile, v);
  }

  setMemoryRoot(root) {
    const normalized = norm(root);
    this.agentsRoot = normalized;
    this.roots = [{
      id: this.workspaceId(normalized),
      label: path.basename(normalized) || normalized,
      root: normalized,
    }];
    if (!this.assetRoots.some((r) => isInside(normalized, r) || isInside(r, normalized))) {
      this.assetRoots.push(normalized);
    }
    return this.roots[0];
  }

  workspaces() {
    return this.roots.map((r) => ({ ...r, exists: fs.existsSync(r.root) }));
  }

  /**
   * 列出所有工作区下的项目目录。channelProjects 来自 Store.listProjects()，
   * 形如 [{name,dir,note,last,...}]；频道别名仍保留原名，只做关联展示。
   */
  listProjects(channelProjects = []) {
    const byDir = new Map();
    for (const c of channelProjects) {
      if (!c || !c.dir) continue;
      const arr = byDir.get(c.dir) || [];
      arr.push(c.name);
      byDir.set(c.dir, arr);
    }

    const qpHistory = this.readQuickPanelHistory();
    const projects = [];
    for (const ws of this.roots) {
      let names = [];
      try {
        names = fs.readdirSync(ws.root, { withFileTypes: true })
          .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !SKIP_DIRS.has(e.name))
          .map((e) => e.name)
          .sort((a, b) => a.localeCompare(b, 'zh-CN'));
      } catch { continue; }

      for (const name of names) {
        const recordsPath = path.join(ws.root, name);
        const id = this.projectId(ws.root, recordsPath);
        const summary = this.latestIn(recordsPath, CATEGORY_RULES[0]);
        const diary = this.latestIn(recordsPath, CATEGORY_RULES[1]);
        const report = this.latestIn(recordsPath, CATEGORY_RULES[2]);
        const last = [summary, diary, report].filter(Boolean)
          .sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)))[0] || null;
        const channels = byDir.get(name) || [];
        const qp = qpHistory.get(name) || null;
        projects.push({
          id,
          key: name,
          displayName: name,
          workspaceId: ws.id,
          workspaceLabel: ws.label,
          recordsPath,
          channelNames: channels,
          note: channelProjects.find((c) => channels.includes(c.name))?.note || '',
          lastRecord: last ? { category: last.category, categoryLabel: last.categoryLabel, title: last.title, rel: last.rel, mtime: last.mtime } : null,
          reading: this.readingFor(id, qp),
          quickPanel: qp ? { offset: qp.offset, docPath: qp.path } : null,
        });
      }
    }
    return projects;
  }

  // Work list grouping uses the same visible directory-name binding, without
  // listing history or allocating project IDs / reading-position state.
  visibleProjectKeyForChannelDir(dir) {
    if (typeof dir !== 'string' || !dir || dir.startsWith('_') || SKIP_DIRS.has(dir)) return null;
    const matches = new Set();
    for (const ws of this.roots) {
      try {
        if (fs.readdirSync(ws.root, { withFileTypes: true }).some(e => e.isDirectory() && e.name === dir))
          matches.add(norm(path.join(ws.root, dir)));
      } catch { /* an unavailable workspace has no visible binding */ }
    }
    if (matches.size > 1) throw Object.assign(new Error('Channel directory binding matches more than one project workspace'), { code: 'TASK_CONFLICT' });
    return matches.size === 1 ? dir : null;
  }

  latestIn(projectPath, rule) {
    for (const dir of categoryDirs(projectPath, rule)) {
      const files = listTextFiles(dir, { limit: 20 });
      if (files[0]) return { ...files[0], category: rule.id, categoryLabel: rule.label };
    }
    return null;
  }

  /** 项目详情：按总结/日记/报告/其他文档分组，不读正文。 */
  describeProject(idOrPath, channelProjects = []) {
    const project = this.findProject(idOrPath, channelProjects);
    if (!project) return null;
    const groups = [];
    const used = new Set();

    for (const rule of CATEGORY_RULES) {
      const files = [];
      for (const dir of categoryDirs(project.recordsPath, rule)) {
        for (const f of listTextFiles(dir, { recursive: true, limit: 500 })) {
          if (used.has(f.path.toLowerCase())) continue;
          used.add(f.path.toLowerCase());
          files.push({ ...f, category: rule.id, categoryLabel: rule.label });
        }
      }
      files.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
      groups.push({ id: rule.id, label: rule.label, files: files.slice(0, 500) });
    }

    // 根目录与未归类一级子目录中的 Markdown/TXT（如 README、经验总结）。
    const others = listTextFiles(project.recordsPath, { recursive: false, limit: 200 })
      .filter((f) => !used.has(f.path.toLowerCase()));
    groups.push({ id: 'files', label: '文件', files: others });

    return { ...project, groups };
  }

  findProject(idOrPath, channelProjects = []) {
    const key = String(idOrPath || '');
    const all = this.listProjects(channelProjects);
    return all.find((p) => p.id === key || p.key === key || norm(p.recordsPath).toLowerCase() === norm(key).toLowerCase()) || null;
  }

  resolveAllowedPath(targetPath) {
    const full = norm(targetPath);
    if (!path.isAbsolute(full)) {
      const err = new Error('路径必须是绝对路径');
      err.code = 'PATH_FORBIDDEN';
      throw err;
    }
    const allowedRoots = this.roots.map((r) => r.root);
    if (!allowedRoots.some((r) => isInside(full, r))) {
      const err = new Error('路径不在已配置的 AGENTS 工作区内');
      err.code = 'PATH_FORBIDDEN';
      throw err;
    }
    const st = statSafe(full);
    if (!st) {
      const err = new Error('文件或目录不存在');
      err.code = 'FILE_MISSING';
      throw err;
    }
    return { full, st };
  }

  resolveAllowedEntry(targetPath) {
    const { full, st } = this.resolveAllowedPath(targetPath);
    return { full, st, isFile: st.isFile(), isDirectory: st.isDirectory() };
  }

  resolveAllowedFile(filePath) {
    const { full, st } = this.resolveAllowedPath(filePath);
    if (!st.isFile()) {
      const err = new Error('文件不存在或不是文件');
      err.code = 'FILE_MISSING';
      throw err;
    }
    if (st.size > PROJECT_DOC_LIMIT) {
      const err = new Error(`文件超过 ${Math.round(PROJECT_DOC_LIMIT / 1024 / 1024)} MiB 读取上限`);
      err.code = 'FILE_TOO_LARGE';
      throw err;
    }
    if (!TEXT_EXT.has(path.extname(full).toLowerCase())) {
      const err = new Error('当前仅支持文本类文档预览');
      err.code = 'UNSUPPORTED_TYPE';
      throw err;
    }
    return { full, st };
  }

  isBrowserArtifact(filePath) {
    return BROWSER_ARTIFACT_EXT.has(path.extname(norm(filePath)).toLowerCase());
  }

  isImageFile(filePath) {
    return IMAGE_EXT.has(path.extname(norm(filePath)).toLowerCase());
  }

  // 消息中的历史截图可能位于聊天数据、代码工作区或 QP 数据目录，不一定在 AGENTS 文档根。
  // 图片接口只接受图片扩展名和有限大小；不提供目录列举，也不允许任意扩展名读取。
  resolveImage(filePath) {
    const full = norm(filePath);
    if (!path.isAbsolute(full)) {
      const err = new Error('图片路径必须是绝对路径');
      err.code = 'PATH_FORBIDDEN';
      throw err;
    }
    if (!this.isImageFile(full)) {
      const err = new Error('仅支持 PNG/JPG/GIF/WebP/BMP/AVIF 图片');
      err.code = 'UNSUPPORTED_TYPE';
      throw err;
    }
    const allowed = this.roots.map((r) => r.root).concat(this.assetRoots);
    if (!allowed.some((r) => isInside(full, r))) {
      const err = new Error('图片不在已授权的本地工作区内');
      err.code = 'PATH_FORBIDDEN';
      throw err;
    }
    const st = statSafe(full);
    if (!st || !st.isFile()) {
      const err = new Error('图片不存在');
      err.code = 'FILE_MISSING';
      throw err;
    }
    if (st.size > IMAGE_LIMIT) {
      const err = new Error('图片超过 32 MiB 展示上限');
      err.code = 'FILE_TOO_LARGE';
      throw err;
    }
    return { full, st };
  }

  readDoc(filePath) {
    const { full, st } = this.resolveAllowedFile(filePath);
    const content = fs.readFileSync(full, 'utf8');
    return {
      path: full,
      rel: this.relativeToRoot(full),
      name: path.basename(full),
      ext: path.extname(full).toLowerCase(),
      size: st.size,
      mtime: st.mtime.toISOString(),
      content,
    };
  }

  relativeToRoot(full) {
    for (const r of this.roots) {
      if (isInside(full, r.root)) return path.relative(r.root, full).split(path.sep).join('/');
    }
    return path.basename(full);
  }

  loadReading() {
    if (this._reading) return this._reading;
    this._reading = readJson(this.readingFile, { version: 1, items: {} });
    if (!this._reading.items || typeof this._reading.items !== 'object') {
      this._reading = { version: 1, items: {} };
    }
    return this._reading;
  }

  readingFor(projectId, qpFallback = null) {
    const items = this.loadReading().items;
    if (items[projectId]) return { ...items[projectId], source: 'agentchat' };
    if (qpFallback) {
      return { docPath: qpFallback.path, offset: qpFallback.offset || 0, source: 'quickpanel-import' };
    }
    return null;
  }

  saveReading(projectId, { docPath = null, offset = 0 } = {}) {
    if (!projectId) throw new Error('缺少 projectId');
    const v = this.loadReading();
    const prev = v.items[projectId] || {};
    v.items[projectId] = {
      docPath: docPath || prev.docPath || null,
      offset: Math.max(0, Number(offset) || 0),
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(this.readingFile, v);
    return v.items[projectId];
  }

  quickPanelWorkspace() {
    if (this.quickPanelWorkspaceOverride) return this.quickPanelWorkspaceOverride;
    return this.quickPanelDir ? path.dirname(this.quickPanelDir) : null;
  }

  quickPanelRecordsRoot() {
    if (this.agentsRoot) return this.agentsRoot;
    const ws = this.quickPanelWorkspace();
    return ws ? path.join(ws, 'AGENTS') : null;
  }

  quickPanelLaunchArgs() {
    const args = [];
    const ws = this.quickPanelWorkspace();
    const records = this.quickPanelRecordsRoot();
    if (ws) args.push('--workspace', ws);
    if (records) args.push('--agents-root', records);
    if (this.quickPanelDir) args.push('--data-dir', this.quickPanelDir);
    return args;
  }

  quickPanelAppearanceFile() {
    return this.quickPanelDir ? path.join(this.quickPanelDir, '.appearance') : null;
  }

  readQuickPanelAppearance() {
    const file = this.quickPanelAppearanceFile();
    if (!file || !fs.existsSync(file)) return { theme: null, accent: null };
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { return { theme: null, accent: null }; }
    const trimmed = text.trim();
    if (trimmed === 'night' || trimmed === 'light') return { theme: trimmed === 'night' ? 'dark' : 'light', accent: null };
    const themeLine = text.split(/\r?\n/).find((line) => /^mode\s*=/i.test(line));
    const accentLine = text.split(/\r?\n/).find((line) => /^accent\s*=/i.test(line));
    const rawTheme = themeLine?.split('=').slice(1).join('=').trim().toLowerCase();
    const theme = rawTheme === 'night' || rawTheme === 'dark' ? 'dark'
      : rawTheme === 'light' ? 'light' : null;
    const accent = accentLine?.split('=').slice(1).join('=').trim() || null;
    return { theme, accent: /^#[0-9a-f]{6}$/i.test(accent || '') ? accent : null };
  }

  writeQuickPanelAppearance(theme, accent = null) {
    const file = this.quickPanelAppearanceFile();
    if (!file) {
      const err = new Error('未配置项目面板数据目录');
      err.code = 'QP_NOT_CONFIGURED';
      throw err;
    }
    const mode = theme === 'dark' || theme === 'night' ? 'night' : 'light';
    const safeAccent = /^#[0-9a-f]{6}$/i.test(String(accent || '')) ? String(accent).toUpperCase() : '#2563EB';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const body = `mode=${mode}\naccent=${safeAccent}\n`;
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, body, 'utf8');
    fs.renameSync(tmp, file);
    return { file, theme: mode === 'night' ? 'dark' : 'light', accent: safeAccent };
  }

  // 生成 QP 外部打开请求。QP 是独立 WinForms 进程，运行中会自己保存阅读历史，
  // 因此 AC 不直接改它的 .reading-history，而是通过固定请求文件 + 命名事件交给 QP 消费。
  queueQuickPanelOpen(projectId, { docPath = null, offset = 0 } = {}) {
    if (!this.quickPanelDir) {
      const err = new Error('未配置 ProjectQuickPanel 目录');
      err.code = 'QP_NOT_CONFIGURED';
      throw err;
    }
    const project = this.findProject(projectId);
    if (!project) {
      const err = new Error('找不到要在 QP 中打开的项目');
      err.code = 'PROJECT_MISSING';
      throw err;
    }
    if (!docPath) {
      const err = new Error('缺少要打开的文档路径');
      err.code = 'FILE_MISSING';
      throw err;
    }

    const doc = this.resolveAllowedFile(docPath);
    const ext = path.extname(doc.full).toLowerCase();
    if (!['.md', '.markdown', '.txt'].includes(ext)) {
      const err = new Error('QP 阅读视图当前仅支持 Markdown/TXT 文档');
      err.code = 'QP_UNSUPPORTED_TYPE';
      throw err;
    }

    const qpRecordsRoot = this.quickPanelRecordsRoot();
    if (!qpRecordsRoot || !isInside(doc.full, qpRecordsRoot) || !isInside(project.recordsPath, qpRecordsRoot)) {
      const err = new Error('QP 只能打开其原生工作区 AGENTS 目录内的项目文档');
      err.code = 'QP_PATH_FORBIDDEN';
      throw err;
    }

    const key = path.basename(project.recordsPath);
    const position = Math.max(0, Math.round(Number(offset) || 0));
    const requestFile = path.join(this.quickPanelDir, '.agentchat-open.request');
    const tmp = `${requestFile}.tmp-${process.pid}-${Date.now()}`;
    const body = [
      `project=${key}`,
      `file=${doc.full}`,
      `position=${position}`,
      `createdAt=${new Date().toISOString()}`,
      '',
    ].join('\r\n');
    fs.writeFileSync(tmp, body, 'utf8');
    fs.renameSync(tmp, requestFile);

    return {
      requestFile,
      executable: path.join(this.quickPanelDir, 'ProjectQuickPanel.exe'),
      launchArgs: this.quickPanelLaunchArgs(),
      project: key,
      docPath: doc.full,
      offset: position,
    };
  }

  // QP .reading-history：<projectKey>\t<charOffset>\t<absolutePath>
  // 只做只读导入；格式异常的行跳过，不影响 AC 自己的状态。
  readQuickPanelHistory() {
    const out = new Map();
    if (!this.quickPanelDir) return out;
    const file = path.join(this.quickPanelDir, '.reading-history');
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const cols = line.split('\t');
      if (cols.length < 3) continue;
      const [key, offsetRaw, docPath] = cols;
      if (!key || !docPath) continue;
      out.set(key, { offset: Number(offsetRaw) || 0, path: docPath });
    }
    return out;
  }
}
