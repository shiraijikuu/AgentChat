// HTTP 服务。只有一个实例能跑起来，见 lock.mjs。
// 所有写操作都经过这里，agent 不许直接改 jsonl。

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Store, nowIso, MAIN_PROJECT, isValidName, localDateOf, parseMentions } from './store.mjs';
import { Hooks } from './hooks.mjs';
import { listAgentProjects, agentsRoot } from './agentsDirs.mjs';
import { ProjectWorkspace } from './project-workspace.mjs';
import { WorkStatusList } from './work-status-list.mjs';
import {
  inspectMemoryRoot,
  initializeMemoryRoot,
  initializeProjectMemory,
  buildGlobalPrompt,
  readGuideFile,
  writeGuideFile,
  bindGuideFile,
  unbindGuideFile,
  GLOBAL_PROMPT_FILE,
} from './memory-bootstrap.mjs';
import { createIdentityAuthority, managementRequired } from './identity-authority.mjs';
import { tryAcquireLock, writeRuntime, clearRuntime, releaseLock, discover } from './lock.mjs';
import { DEFAULT_APP_SETTINGS } from '../electron/app-settings.mjs';
import { resolveDefaultName, readLocalConfig, updateUserConfig } from './paths.mjs';
import { SearchIndex, dayStartMs, nextDayStartMs } from './search-index.mjs';
import { ReadStateStore } from './read-state.mjs';
import { apiBoundary } from './http-boundary.mjs';
import { exportChannelMarkdown } from './channel-export.mjs';
import { agentCard } from './agent-card.mjs';
import { readInstalledMaintenanceCapability } from '../electron/maintenance-args.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(HERE, '..', 'ui');
const APP = 'agent-chat';

// 版本号从包里的 package.json 读。打包时 dist.mjs 用 -c.extraMetadata 把 buildNumber
// 写进产物里那份 package.json，所以开发态（没有 buildNumber）显示 build 0，
// 装好的包显示真实 build 号。反过来说，界面上看到 build 0 就是没走打包直接跑的。
let pkg = {};
try { pkg = createRequire(import.meta.url)('../package.json'); } catch { pkg = {}; }
const APP_VERSION = typeof pkg.version === 'string' ? pkg.version : '0.0.0';
const APP_BUILD = Number.isFinite(pkg.buildNumber) ? pkg.buildNumber : 0;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
};

function sendJson(res, code, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(extraHeaders || {}),
  });
  res.end(body);
}

function readBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body 太大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        const body = JSON.parse(raw);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('object required');
        resolve(body);
      } catch { reject(new Error('JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}

// 身份既可以从 body 带，也可以从 header 带。
//
// 很多人直觉是把 key 放 Authorization，写脚本的时候手一滑就放 header 了，
// 服务端只认 body 的话会被静默忽略，然后报「名字被占用」，排查起来很费劲。
// 这里三种都收：body 的 agentKey、Authorization: Bearer、x-agent-key。
// body 优先，因为那是显式写的。
function headerKey(req) {
  const auth = String(req.headers.authorization || '');
  if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim() || null;
  const xk = String(req.headers['x-agent-key'] || '').trim();
  return xk || null;
}

function headerName(req) {
  const n = String(req.headers['x-agent-name'] || '').trim();
  return n || null;
}

// 把 body 和 header 合成一份身份参数。body 里显式给了就用 body。
function identityOf(req, body) {
  return {
    name: body.name || body.from || headerName(req) || null,
    key: body.agentKey || body.key || headerKey(req) || null,
  };
}

function serveStatic(res, urlPath) {
  let rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.slice(1));
  if (rel.includes('..')) { res.writeHead(403); return res.end('forbidden'); }
  const full = path.join(UI_DIR, rel);
  if (!full.startsWith(UI_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, {
    'content-type': MIME[path.extname(full)] || 'application/octet-stream',
    'cache-control': 'no-store',
    ...(path.extname(full).toLowerCase()==='.html'?{
      'x-frame-options':'DENY',
      'content-security-policy':"frame-ancestors 'none'; frame-src 'none'; object-src 'none'",
    }:{}),
  });
  fs.createReadStream(full).pipe(res);
}

function listenOnce(port, host) {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', (e) => { try { server.close(); } catch {} reject(e); });
    server.listen(port, host, () => {
      server.removeAllListeners('error');
      resolve(server);
    });
  });
}

// Track only observable roster changes, not activity, credentials or read state.
function rosterSnapshot(store, registry) {
  const rows = new Map();
  for (const name of Object.keys(registry).sort()) {
    const member = registry[name];
    const projects = new Set([MAIN_PROJECT, ...member.projects.map((p) => store.resolveProjectName(p))]);
    for (const project of projects) {
      const items = rows.get(project) || [];
      items.push([name, member.id, !!member.keyHash]);
      rows.set(project, items);
    }
  }
  return new Map([...rows].map(([project, members]) => [project, JSON.stringify(members)]));
}

export async function startServer({ dir, port = 7788, host = '127.0.0.1', portSpan = 12, onLog = () => {}, reuse = true, updater = null, appSettings = null, onAppSettings = null } = {}) {
  // 已经有一个活着的服务就复用它，不再起第二个
  if (reuse) {
    const live = await discover(dir, host);
    if (live) {
      onLog(`已有实例在跑，直接复用 ${host}:${live.port}（pid ${live.pid}）`);
      // 复用别人起的服务，本进程准备好的 updater、appSettings 一个都用不上，
      // 能力以那个实例为准。最常见的踩法是源码态服务占着端口，桌面版贴上去，
      // 界面上就显示「这个模式下没有更新能力」。这里至少要在日志里说清楚。
      const liveBuild = Number(live.health?.build);
      if (liveBuild !== Number(APP_BUILD)) {
        onLog(`注意：复用实例是 build ${liveBuild}，本进程是 build ${APP_BUILD}，更新和桌面设置能力以那个实例为准`);
      }
      if (live.electron === false) {
        onLog('注意：复用实例是源码态服务（不是桌面版），没有更新能力');
      }
      return { port: live.port, host, instanceId: live.instanceId, reused: true, close: async () => {}, store: new Store(dir) };
    }
  }

  const store = new Store(dir);
  const hooks = new Hooks(dir);
  // 每频道阅读位点 / 未读 @ 计数，独立 JSON，不进消息文件与搜索索引。
  const readState = new ReadStateStore(dir);

  // 派生搜索索引（SQLite FTS5）。放在数据目录下，跟着实际聊天数据走；
  // 任何异常都不影响消息读写，搜索降级为空结果。后台同步，不阻塞服务监听。
  const search = new SearchIndex(dir, {
    store,
    onError: (where, e) => {
      try { onLog(`搜索索引${where}异常（不影响聊天）：${(e && e.message) || e}`); } catch {}
    },
  });
  setImmediate(() => { search.syncAll().catch(() => {}); });

  // 项目文档空间：直接读 AGENTS 文件，不复制正文、不触发 hooks/Agent。
  const localConfig = readLocalConfig();
  const memoryAgentsRoot = agentsRoot(dir);
  const workspace = new ProjectWorkspace({
    dataDir: dir,
    roots: [memoryAgentsRoot],
    agentsRoot: memoryAgentsRoot,
    quickPanelDir: process.env.PROJECT_QUICK_PANEL_DIR || localConfig.quickPanelDir || null,
    quickPanelWorkspace: process.env.PROJECT_QUICK_PANEL_WORKSPACE || localConfig.quickPanelWorkspace || null,
    quickPanelAgentsRoot: process.env.PROJECT_QUICK_PANEL_AGENTS_DIR || memoryAgentsRoot,
    assetRoots: [
      process.env.AGENT_CHAT_AGENTS_DIR || localConfig.agentsDir || null,
      localConfig.codeRoot || null,
    ],
  });

  // ProjectQuickPanel is an optional local companion, not a bundled dependency.
  function quickPanelExecutable() {
    return process.env.PROJECT_QUICK_PANEL_EXE || localConfig.quickPanelExe
      || (workspace.quickPanelDir ? path.join(workspace.quickPanelDir,'ProjectQuickPanel.exe') : null);
  }
  function quickPanelAvailable() {
    if (!workspace.quickPanelDir) return false;
    const exe = quickPanelExecutable();
    if (!exe) return false;
    try { return fs.statSync(workspace.quickPanelDir).isDirectory() && fs.statSync(exe).isFile(); }
    catch { return false; }
  }

  // 老数据没把发言记进成员表，启动时补一次，补完写标记，以后不再扫
  try {
    const bf = store.backfillMembership();
    if (!bf.skipped && bf.fixed) onLog(`成员回填：从历史消息补了 ${bf.fixed} 条频道归属`);
  } catch {}
  const got = tryAcquireLock(dir, { pid: process.pid, port, instanceId: store.instanceId });
  if (!got) {
    const live = await discover(dir, host);
    if (live && reuse) {
      onLog(`锁被 pid ${live.pid} 持有，复用 ${host}:${live.port}`);
      return { port: live.port, host, instanceId: live.instanceId, reused: true, close: async () => {}, store };
    }
    throw new Error('另一个实例正在启动，稍后再试');
  }

  const workStatusList = new WorkStatusList(store, workspace);
  const identityAdmin = createIdentityAuthority({ dir, store });
  const sendIdentity = (res, result) => {
    const { status, ...body } = result;
    return sendJson(res, status || 200, body);
  };
  const clients = new Set();
  const broadcast = (payload) => {
    const data = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) {
      try { res.write(data); } catch { clients.delete(res); }
    }
  };

  let roster = rosterSnapshot(store, store.registry());
  store.onRegistrySaved = (registry) => {
    const next = rosterSnapshot(store, registry);
    const projects = [...new Set([...roster.keys(), ...next.keys()])]
      .filter((project) => roster.get(project) !== next.get(project));
    roster = next;
    if (projects.length) broadcast({ kind: 'members', projects });
  };

  const handler = async (req, res) => {
    try {
      // Never let an untrusted Host or absolute request-target choose the URL base.
      if (!req.url?.startsWith('/') || req.url.startsWith('//') || /[\\#]/.test(req.url))
        return sendJson(res, 400, { error: 'Invalid request target', code: 'TARGET_INVALID' });
      const url = new URL(req.url, 'http://localhost');
      const p = url.pathname;
      if (p === '/api' || p.startsWith('/api/')) {
        const blocked = apiBoundary(req, host, actualPort);
        if (blocked) return sendJson(res, blocked.status, { error: 'Local API request rejected', code: blocked.code });
      }
      if (p === '/api/agent-card') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Read-only capability card', code: 'METHOD_FORBIDDEN' }, { allow: 'GET, HEAD' });
        return sendJson(res, 200, agentCard(APP_VERSION));
      }

      if (p === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          app: APP,
          version: APP_VERSION,
          build: APP_BUILD,
          // Strict createOnly/identityId/existingOnly onboarding contract (Phase B).
          capabilities: { strictOnboarding: 1, taskStatus: 1, ...(readInstalledMaintenanceCapability()?{installedWakeMaintenance: 1}:{}) },
          instanceId: store.instanceId,
          pid: process.pid,
          port: actualPort,
          host,
          dir,
          startedAt,
          uptime: Math.round(process.uptime()),
          // 界面第一次打开时用它当自己的名字。以前这个名字写死在界面里，
          // 谁下载下来都叫作者那个名字，还改不掉，因为名字发第一条消息就锁死。
          defaultName: resolveDefaultName(),
        });
      }

      if (p === '/api/projects' && req.method === 'GET') {
        // agents 只给界面用的字段，keyHash 不外发
        const agents = {};
        for (const [name, a] of Object.entries(store.registry())) {
          agents[name] = { id: a.id, projects: a.projects, locked: !!a.keyHash, lastSeen: a.lastSeen };
        }
        return sendJson(res, 200, { projects: store.listProjects(), agents });
      }

      if (p === '/api/projects' && req.method === 'POST') {
        const b = await readBody(req);
        const id = identityOf(req, b);
        const r = store.createProject(b.name, {
          by: b.by || id.name || null,
          dir: b.dir || null,
          title: b.title || '',
          note: b.note || '',
        });
        return sendJson(res, 200, { ok: true, ...r });
      }

      // 建频道时能选的那些项目。来自 AGENTS 目录 + INDEX.md 的表格。
      if (p === '/api/agents-projects') {
        return sendJson(res, 200, listAgentProjects(dir));
      }

      // 统一工作台：工作区与项目文档空间。全部为本地只读/阅读位点写入，
      // 不经过 post/hooks，不会唤醒 Agent。
      if (p === '/vendor/card-protocol.mjs' && req.method === 'GET') {
        const file = path.join(HERE, 'card-protocol.mjs');
        res.writeHead(200, { 'content-type': MIME['.mjs'], 'cache-control': 'no-store' });
        return fs.createReadStream(file).pipe(res);
      }

      if (p === '/api/workspaces' && req.method === 'GET') {
        return sendJson(res, 200, { workspaces: workspace.workspaces() });
      }

      if (p === '/api/project-space/projects' && req.method === 'GET') {
        const channelProjects = store.listProjects();
        return sendJson(res, 200, { projects: workspace.listProjects(channelProjects) });
      }

      if (p === '/api/project-space/project' && req.method === 'GET') {
        const id = url.searchParams.get('id') || '';
        const detail = workspace.describeProject(id, store.listProjects());
        if (!detail) return sendJson(res, 404, { error: '项目不存在或尚未发现', code: 'PROJECT_MISSING' });
        return sendJson(res, 200, { project: detail, quickPanelAvailable: quickPanelAvailable() });
      }

      if (p === '/api/project-space/file' && req.method === 'GET') {
        const file = url.searchParams.get('path') || '';
        if (!file) return sendJson(res, 400, { error: '要传 path' });
        try {
          return sendJson(res, 200, { file: workspace.readDoc(file) });
        } catch (e) {
          const code = e.code === 'PATH_FORBIDDEN' ? 403
            : e.code === 'FILE_MISSING' ? 404
            : e.code === 'FILE_TOO_LARGE' || e.code === 'UNSUPPORTED_TYPE' ? 415 : 400;
          return sendJson(res, code, { error: e.message, code: e.code || null });
        }
      }

      if (p === '/api/local-image' && req.method === 'GET') {
        const file = url.searchParams.get('path') || '';
        if (!file) return sendJson(res, 400, { error: '要传 path' });
        try {
          const img = workspace.resolveImage(file);
          const type = MIME[path.extname(img.full).toLowerCase()] || 'application/octet-stream';
          const etag = `"${img.st.size.toString(16)}-${Math.floor(img.st.mtimeMs).toString(16)}"`;
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, { etag, 'cache-control': 'private, max-age=300' });
            return res.end();
          }
          res.writeHead(200, {
            'content-type': type,
            'content-length': img.st.size,
            'cache-control': 'private, max-age=300',
            etag,
          });
          return fs.createReadStream(img.full).pipe(res);
        } catch (e) {
          const code = e.code === 'PATH_FORBIDDEN' ? 403
            : e.code === 'FILE_MISSING' ? 404
            : e.code === 'FILE_TOO_LARGE' || e.code === 'UNSUPPORTED_TYPE' ? 415 : 400;
          return sendJson(res, code, { error: e.message, code: e.code || null });
        }
      }

      if (p === '/api/project-space/reading-state' && req.method === 'GET') {
        const projects = workspace.listProjects(store.listProjects());
        const items = {};
        for (const project of projects) {
          if (project.reading) items[project.id] = project.reading;
        }
        return sendJson(res, 200, { items });
      }

      if (p === '/api/project-space/reading-state' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.projectId) return sendJson(res, 400, { error: '要传 projectId' });
        const state = workspace.saveReading(b.projectId, { docPath: b.docPath, offset: b.offset });
        return sendJson(res, 200, { ok: true, state });
      }

      // 只做两类本机打开：资源管理器定位目录/文件，或用默认浏览器打开 HTML 成果。
      // 不执行 exe/脚本，不自动启动 Agent 生成的本地服务；路径仍必须在工作区 roots 内。
      if (p === '/api/project-space/open' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.path) return sendJson(res, 400, { error: '要传 path' });
        if (b.action !== 'reveal' && b.action !== 'browser') {
          return sendJson(res, 400, { error: 'action 只支持 reveal 或 browser', code: 'INVALID_ACTION' });
        }
        const action = b.action;
        try {
          const entry = workspace.resolveAllowedEntry(b.path);
          const nativeShell = globalThis.__AGENTCHAT_NATIVE_SHELL__;
          if (action === 'browser') {
            if (!entry.isFile || !workspace.isBrowserArtifact(entry.full)) {
              return sendJson(res, 400, { error: '仅支持用浏览器打开 .html/.htm 成果文件', code: 'UNSUPPORTED_TYPE' });
            }
            if (nativeShell?.openPath) {
              await nativeShell.openPath(entry.full);
            } else {
              await new Promise((resolve, reject) => {
                const child = spawn('cmd.exe', ['/c', 'start', '""', entry.full], {
                  detached: true, stdio: 'ignore', windowsHide: false,
                });
                child.once('spawn', resolve);
                child.once('error', reject);
                child.unref();
              });
            }
          } else if (nativeShell?.revealPath) {
            await nativeShell.revealPath(entry.full, entry.isFile);
          } else {
            // 独立 Node/CLI 模式的兜底。explorer 即使成功也常返回退出码 1，
            // 因此只等待进程成功拉起和 spawn 错误，不把 exit code 当失败。
            await new Promise((resolve, reject) => {
              const args = entry.isFile ? ['/select,', entry.full] : [entry.full];
              const child = spawn('explorer.exe', args, {
                detached: true, stdio: 'ignore', windowsHide: false,
              });
              child.once('spawn', resolve);
              child.once('error', reject);
              child.unref();
            });
          }
          return sendJson(res, 200, {
            ok: true,
            action,
            path: entry.full,
            via: nativeShell ? 'electron-shell' : 'system',
            message: action === 'browser' ? '已用系统默认程序打开' : '已打开资源管理器',
          });
        } catch (e) {
          const code = e.code === 'PATH_FORBIDDEN' ? 403 : e.code === 'FILE_MISSING' ? 404 : 400;
          return sendJson(res, code, { error: e.message, code: e.code || 'OPEN_FAILED' });
        }
      }

      if (p === '/api/project-space/qp-appearance' && req.method === 'GET') {
        try {
          return sendJson(res, 200, { ok: true, appearance: workspace.readQuickPanelAppearance() });
        } catch (e) {
          return sendJson(res, 400, { error: e.message, code: e.code || 'QP_APPEARANCE_READ_FAILED' });
        }
      }

      if (p === '/api/project-space/qp-appearance' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const appearance = workspace.writeQuickPanelAppearance(b.theme, b.accent);
          return sendJson(res, 200, { ok: true, appearance });
        } catch (e) {
          return sendJson(res, e.code === 'QP_NOT_CONFIGURED' ? 400 : 500, {
            error: e.message, code: e.code || 'QP_APPEARANCE_WRITE_FAILED',
          });
        }
      }

      // 唤起独立 QP 进程打开指定文档。只启动 QP 自己的 exe，不执行请求中的文件。
      if (p === '/api/project-space/open-quick-panel' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          if (b.launch !== false && !quickPanelAvailable()) {
            return sendJson(res, 404, { error: '项目面板不可用', code: 'QP_UNAVAILABLE' });
          }
          const queued = workspace.queueQuickPanelOpen(b.projectId, {
            docPath: b.docPath,
            offset: b.offset,
          });
          const executable = quickPanelExecutable() || queued.executable;
          if (b.launch !== false) {
            if (!fs.existsSync(executable)) {
              return sendJson(res, 404, {
                error: '找不到 ProjectQuickPanel.exe；打开请求已写入，可启动 QP 后由其读取。',
                code: 'QP_EXE_MISSING',
                requestFile: queued.requestFile,
              });
            }
            try {
              const appearance = appSettings?.snapshot?.().appearance;
              let qpTheme = 'light';
              if (appearance?.mode === 'dark') qpTheme = 'dark';
              else if (appearance?.mode === 'system') qpTheme = globalThis.__AGENTCHAT_NATIVE_SHELL__?.isDark?.() ? 'dark' : 'light';
              else if (appearance?.mode === 'custom') {
                const bg = String(appearance.background || '#FFFFFF');
                const r = parseInt(bg.slice(1, 3), 16) / 255;
                const g = parseInt(bg.slice(3, 5), 16) / 255;
                const b = parseInt(bg.slice(5, 7), 16) / 255;
                qpTheme = (0.2126 * r + 0.7152 * g + 0.0722 * b) < 0.5 ? 'dark' : 'light';
              }
              workspace.writeQuickPanelAppearance(qpTheme, appearance?.accent);
            } catch { /* QP 外观文件不可写不应阻断打开文档。 */ }
            const launchArgs = Array.isArray(queued.launchArgs) ? queued.launchArgs : [];
            const child = spawn(executable, launchArgs, {
              cwd: path.dirname(executable),
              detached: true,
              stdio: 'ignore',
              windowsHide: false,
            });
            child.unref();
          }
          return sendJson(res, 200, { ok: true, launched: b.launch !== false, ...queued, executable });
        } catch (e) {
          const code = e.code === 'PATH_FORBIDDEN' || e.code === 'QP_PATH_FORBIDDEN' ? 403
            : e.code === 'FILE_MISSING' || e.code === 'PROJECT_MISSING' ? 404
            : e.code === 'QP_NOT_CONFIGURED' ? 400
            : 400;
          return sendJson(res, code, { error: e.message, code: e.code || 'QP_OPEN_FAILED' });
        }
      }

      // AGENTS 项目记忆通用化：状态、配置、无损初始化和全局提示词。
      if (p === '/api/memory-bootstrap/status' && req.method === 'GET') {
        const requested = url.searchParams.get('dir') || '';
        const memoryDir = requested || workspace.roots[0]?.root || agentsRoot(dir);
        const cfg = readLocalConfig();
        return sendJson(res, 200, {
          memoryDir,
          inspection: inspectMemoryRoot(memoryDir),
          config: {
            agentsDir: typeof cfg.agentsDir === 'string' ? cfg.agentsDir : '',
            codeRoot: typeof cfg.codeRoot === 'string' ? cfg.codeRoot : '',
          },
          projects: workspace.listProjects(store.listProjects()).map((x) => ({
            id: x.id, key: x.key, displayName: x.displayName, recordsPath: x.recordsPath, channelNames: x.channelNames,
          })),
        });
      }

      if (p === '/api/memory-bootstrap/prompt' && req.method === 'GET') {
        const cfg = readLocalConfig();
        const memoryDir = url.searchParams.get('memoryDir')
          || (typeof cfg.agentsDir === 'string' ? cfg.agentsDir : '')
          || workspace.roots[0]?.root
          || agentsRoot(dir);
        const codeRoot = url.searchParams.get('codeRoot')
          || (typeof cfg.codeRoot === 'string' ? cfg.codeRoot : '');
        const identity = url.searchParams.get('identity') || '';
        const regenerate = url.searchParams.get('regenerate') === '1';
        const locale = url.searchParams.get('locale') ?? undefined;
        if (!regenerate) try {
          const saved = readGuideFile(memoryDir, GLOBAL_PROMPT_FILE);
          return sendJson(res, 200, { prompt: saved.content, source: 'file', path: saved.path });
        } catch (e) {
          if (e.code !== 'GUIDE_MISSING') {
            return sendJson(res, 400, { error: e.message, code: e.code || 'PROMPT_READ_FAILED' });
          }
        }
        const baseUrl = `http://${req.headers.host || `${host}:${actualPort}`}`;
        return sendJson(res, 200, {
          prompt: buildGlobalPrompt({ memoryRoot: memoryDir, workspaceRoot: codeRoot, baseUrl, identity, locale }),
          source: 'generated',
        });
      }

      if (p === '/api/memory-bootstrap/guide' && req.method === 'GET') {
        const memoryDir = url.searchParams.get('memoryDir') || workspace.roots[0]?.root || agentsRoot(dir);
        const name = url.searchParams.get('name') || url.searchParams.get('key') || '';
        try {
          return sendJson(res, 200, readGuideFile(memoryDir, name));
        } catch (e) {
          const code = e.code === 'PATH_FORBIDDEN' || e.code === 'INVALID_GUIDE_NAME' ? 403
            : e.code === 'GUIDE_MISSING' ? 404 : 400;
          return sendJson(res, code, { error: e.message, code: e.code || 'GUIDE_READ_FAILED' });
        }
      }

      if (p === '/api/memory-bootstrap/guide' && req.method === 'POST') {
        const b = await readBody(req, 2 * 1024 * 1024);
        const memoryDir = b.memoryDir || workspace.roots[0]?.root || agentsRoot(dir);
        try {
          const saved = writeGuideFile(memoryDir, b.name || b.key, b.content);
          return sendJson(res, 200, saved);
        } catch (e) {
          const code = e.code === 'PATH_FORBIDDEN' || e.code === 'INVALID_GUIDE_NAME' ? 403
            : e.code === 'GUIDE_TOO_LARGE' ? 413
            : e.code === 'GUIDE_MISSING' ? 404
            : e.code === 'BINDINGS_INVALID' ? 409 : 400;
          return sendJson(res, code, { error: e.message, code: e.code || 'GUIDE_WRITE_FAILED' });
        }
      }

      if (p === '/api/memory-bootstrap/pick-markdown' && req.method === 'POST') {
        await readBody(req);
        if (process.platform !== 'win32') {
          return sendJson(res, 501, { error: '当前平台暂不支持系统文件选择器，请手动填写绝对路径。', code: 'PICKER_UNSUPPORTED' });
        }
        const script = [
          'Add-Type -AssemblyName System.Windows.Forms',
          '$d = New-Object System.Windows.Forms.OpenFileDialog',
          "$d.Title = '选择准则 Markdown 文件'",
          "$d.Filter = 'Markdown (*.md;*.markdown)|*.md;*.markdown|All files (*.*)|*.*'",
          'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
          '  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
          '  Write-Output $d.FileName',
          '}',
        ].join('\r\n');
        try {
          const selected = await new Promise((resolve, reject) => {
            const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script], {
              windowsHide: false,
              stdio: ['ignore', 'pipe', 'pipe'],
            });
            let out = '';
            let err = '';
            const timer = setTimeout(() => {
              child.kill();
              reject(new Error('文件选择已超时'));
            }, 10 * 60 * 1000);
            child.stdout.on('data', (chunk) => { out += chunk.toString('utf8'); });
            child.stderr.on('data', (chunk) => { err += chunk.toString('utf8'); });
            child.on('error', (e) => { clearTimeout(timer); reject(e); });
            child.on('close', () => {
              clearTimeout(timer);
              if (err.trim()) reject(new Error(err.trim().slice(-500)));
              else resolve(out.trim());
            });
          });
          return sendJson(res, 200, { ok: true, path: selected || '', cancelled: !selected });
        } catch (e) {
          return sendJson(res, 500, { error: e.message, code: 'PICKER_FAILED' });
        }
      }

      if (p === '/api/memory-bootstrap/guide-bind' && req.method === 'POST') {
        const b = await readBody(req);
        const memoryDir = b.memoryDir || workspace.roots[0]?.root || agentsRoot(dir);
        try {
          const result = bindGuideFile(memoryDir, b.key, b.path);
          return sendJson(res, 200, {
            ...result,
            inspection: inspectMemoryRoot(memoryDir),
          });
        } catch (e) {
          const code = e.code === 'INVALID_GUIDE_KEY' ? 400
            : e.code === 'INVALID_GUIDE_PATH' ? 400
            : e.code === 'GUIDE_MISSING' ? 404
            : e.code === 'GUIDE_TOO_LARGE' ? 413
            : e.code === 'BINDINGS_INVALID' ? 409 : 400;
          return sendJson(res, code, { error: e.message, code: e.code || 'GUIDE_BIND_FAILED' });
        }
      }

      if (p === '/api/memory-bootstrap/guide-unbind' && req.method === 'POST') {
        const b = await readBody(req);
        const memoryDir = b.memoryDir || workspace.roots[0]?.root || agentsRoot(dir);
        try {
          const result = unbindGuideFile(memoryDir, b.key);
          return sendJson(res, 200, {
            ...result,
            inspection: inspectMemoryRoot(memoryDir),
          });
        } catch (e) {
          return sendJson(res, 400, { error: e.message, code: e.code || 'GUIDE_UNBIND_FAILED' });
        }
      }

      if (p === '/api/memory-bootstrap/config' && req.method === 'POST') {
        const b = await readBody(req);
        const patch = {};
        if ('agentsDir' in b) {
          if (!b.agentsDir || !path.isAbsolute(String(b.agentsDir))) {
            return sendJson(res, 400, { error: 'AGENTS 记忆根目录需要是绝对路径' });
          }
          patch.agentsDir = path.resolve(String(b.agentsDir));
        }
        if ('codeRoot' in b) {
          if (b.codeRoot && !path.isAbsolute(String(b.codeRoot))) {
            return sendJson(res, 400, { error: '默认代码工作区需要是绝对路径，或留空' });
          }
          patch.codeRoot = b.codeRoot ? path.resolve(String(b.codeRoot)) : '';
        }
        const saved = updateUserConfig(patch);
        if (!saved.written) {
          return sendJson(res, 409, { error: '用户配置已损坏或不可写，未覆盖原文件', code: saved.reason });
        }
        let initialization = null;
        let initializationError = '';
        if (patch.agentsDir) {
          workspace.setMemoryRoot(patch.agentsDir);
          try {
            const codeRoot = patch.codeRoot ?? (typeof saved.config.codeRoot === 'string' ? saved.config.codeRoot : '');
            initialization = initializeMemoryRoot(patch.agentsDir, { workspaceRoot: codeRoot, locale: b.locale });
            const promptPath = path.join(patch.agentsDir, '_agentchat', GLOBAL_PROMPT_FILE);
            if (!fs.existsSync(promptPath)) {
              const baseUrl = `http://${req.headers.host || `${host}:${actualPort}`}`;
              const promptText = buildGlobalPrompt({
                memoryRoot: patch.agentsDir,
                workspaceRoot: codeRoot,
                baseUrl,
                identity: saved.config.defaultName || '',
                locale: b.locale,
              });
              fs.writeFileSync(promptPath, promptText, 'utf8');
              initialization.created.push(promptPath);
            }
          } catch (e) {
            initializationError = e.message;
          }
        }
        return sendJson(res, 200, {
          ok: !initializationError,
          config: saved.config,
          workspaces: workspace.workspaces(),
          initialization,
          initializationError,
        });
      }

      if (p === '/api/memory-bootstrap/init' && req.method === 'POST') {
        const b = await readBody(req);
        const memoryDir = b.memoryDir
          ? path.resolve(String(b.memoryDir))
          : (workspace.roots[0]?.root || agentsRoot(dir));
        if (!path.isAbsolute(memoryDir) || memoryDir === path.parse(memoryDir).root) {
          return sendJson(res, 400, { error: '请选择具体的 AGENTS 记忆目录，而不是磁盘根目录' });
        }
        const codeRoot = b.codeRoot ? path.resolve(String(b.codeRoot)) : '';
        const rootResult = initializeMemoryRoot(memoryDir, {
          workspaceRoot: codeRoot,
          mergeRootEntry: b.mergeRootEntry === true,
          locale: b.locale,
        });

        // 全局提示词同样是明文文件：首次初始化时落盘，之后以用户编辑过的文件为准，
        // 不覆盖、不追加隐藏指令。
        const promptPath = path.join(memoryDir, '_agentchat', GLOBAL_PROMPT_FILE);
        if (!fs.existsSync(promptPath)) {
          const initConfig = readLocalConfig();
          const baseUrl = `http://${req.headers.host || `${host}:${actualPort}`}`;
          const promptText = buildGlobalPrompt({
            memoryRoot: memoryDir,
            workspaceRoot: codeRoot,
            baseUrl,
            identity: initConfig.defaultName || '',
            locale: b.locale,
          });
          fs.writeFileSync(promptPath, promptText, 'utf8');
          rootResult.created.push(promptPath);
        }

        const projects = [];
        const projectNames = new Set();
        if (b.allProjects === true) {
          for (const p of workspace.listProjects(store.listProjects())) {
            if (p.recordsPath) projectNames.add(path.basename(p.recordsPath));
          }
        } else if (b.projectName) {
          projectNames.add(String(b.projectName));
        } else if (b.projectId) {
          const p = workspace.findProject(String(b.projectId), store.listProjects());
          if (!p) return sendJson(res, 404, { error: '项目不存在或尚未发现', code: 'PROJECT_MISSING' });
          projectNames.add(path.basename(p.recordsPath));
        }

        for (const name of projectNames) {
          try {
            projects.push(initializeProjectMemory(memoryDir, name, { workspaceRoot: codeRoot, locale: b.locale }));
          } catch (e) {
            projects.push({ ok: false, projectName: name, error: e.message });
          }
        }
        return sendJson(res, 200, { ok: true, root: rootResult, projects });
      }

      // 给已经存在的频道补绑项目，或者改说明
      if (p === '/api/channel-meta' && req.method === 'POST') {
        const b = await readBody(req);
        const id = identityOf(req, b);
        if (!b.project) return sendJson(res, 400, { error: '要传 project' });
        const canonicalProject = store.resolveProjectName(b.project);
        const meta = store.setChannelMeta(canonicalProject, {
          ...('dir' in b ? { dir: b.dir } : {}),
          ...('title' in b ? { title: b.title } : {}),
          ...('note' in b ? { note: b.note } : {}),
        }, { by: b.by || id.name || null });
        return sendJson(res, 200, { ok: true, project: canonicalProject, meta });
      }

      // 频道改名。消息里的 project 字段、成员关系、游标一起迁，别留半截旧名字。
      if (p === '/api/rename-project' && req.method === 'POST') {
        const b = await readBody(req);
        const id = identityOf(req, b);
        const fromName = b.project || b.from;
        const r = store.renameProject(fromName, b.name || b.to, {
          by: b.by || id.name || null,
        });
        // 阅读位点按频道名存键，改名后跟着迁，未读分隔与 @ 基线不丢。
        if (r.renamed) {
          try { readState.renameKey(r.from || fromName, r.project); } catch {}
        }
        broadcast({ kind: 'refresh' });
        // 频道改名/删除会改变文件名与 project 字段，防抖全量对账该数据目录。
        try { search.scheduleSync(120); } catch {}
        return sendJson(res, 200, { ok: true, ...r });
      }

      // 删频道。消息文件挪到 _deleted/ 留底，真删不掉数据。
      if (p === '/api/delete-project' && req.method === 'POST') {
        const b = await readBody(req);
        const id = identityOf(req, b);
        if (!b.project) return sendJson(res, 400, { error: '要传 project' });
        const r = store.deleteProject(b.project, { by: b.by || id.name || null });
        try { readState.remove(r.project); } catch {}
        broadcast({ kind: 'refresh' });
        // 频道改名/删除会改变文件名与 project 字段，防抖全量对账该数据目录。
        try { search.scheduleSync(120); } catch {}
        return sendJson(res, 200, { ok: true, ...r });
      }

      // Never export an existing plaintext identity key via arbitrary HTTP.
      // Desktop restoration uses the trusted main-process identity bridge.
      if (p === '/api/key' && req.method === 'GET') {
        const name = url.searchParams.get('name');
        if (!isValidName(name)) return sendJson(res, 400, { error: '名字只能用字母、数字、下划线、连字符' });
        return sendJson(res, 200, identityAdmin.keyInfo(name));
      }
      if (p === '/api/key' && req.method === 'POST') {
        const b = await readBody(req);
        return sendIdentity(res, identityAdmin.save(b.name,b.key));
      }
      if (p === '/api/ui-identity' && req.method === 'GET') {
        return sendJson(res, 200, identityAdmin.metadata());
      }
      if (p === '/api/ui-identity' && req.method === 'POST') {
        if (!identityAdmin.owner(req)) return sendIdentity(res, managementRequired());
        const b = await readBody(req);
        return sendIdentity(res, identityAdmin.bind(b.name,b.key));
      }

      // Only explicit local owner/native launch can create an ephemeral
      // browser grant. Exchange is once, same running service and bound ID.
      if (p === '/api/ui-recovery-grant' && req.method === 'POST') {
        if (!identityAdmin.owner(req)) return sendIdentity(res,managementRequired());
        const b=await readBody(req);
        if (Object.hasOwn(b,'name')) {
          const bound=identityAdmin.bind(b.name,b.key);
          if (!bound.ok) return sendIdentity(res,bound);
        }
        return sendIdentity(res,identityAdmin.grantBrowser());
      }
      if (p === '/api/ui-recovery' && req.method === 'POST') {
        const b=await readBody(req);
        return sendIdentity(res,identityAdmin.exchangeBrowser(req,b.grant));
      }

      if (p === '/api/who') {
        // keyHash 不外发。对外只说锁没锁，够用了。
        const reg = store.registry();
        const agents = {};
        for (const [name, a] of Object.entries(reg)) {
          agents[name] = {
            id: a.id,
            createdAt: a.createdAt,
            lastSeen: a.lastSeen,
            projects: a.projects,
            locked: !!a.keyHash,
            lockedAt: a.lockedAt || null,
            resetCount: a.resetCount || 0,
          };
        }
        return sendJson(res, 200, { agents });
      }

      if (p === '/api/channel/export') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: '请通过频道导出按钮请求' });
        const b = await readBody(req);
        let archive;
        try { archive = exportChannelMarkdown(dir, b.project, b.includeAudit === true ? hooks.audit : null); }
        catch (e) {
          if (e.channelExportStatus) return sendJson(res, e.channelExportStatus, { error: e.message, code: e.code });
          // Do not disclose local filesystem paths on an export error.
          return sendJson(res, 500, { error: '无法读取频道记录，请稍后重试', code: 'EXPORT_READ_FAILED' });
        }
        res.writeHead(200, {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': 'attachment; filename="' + archive.name + (b.includeAudit === true ? '-audit.md"' : '-timeline.md"'),
          'content-length': archive.bytes.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        return res.end(archive.bytes);
      }
      if (p === '/api/messages') {
        const project = store.resolveProjectName(url.searchParams.get('project') || MAIN_PROJECT);
        const messages = store.readMessages(project, {
          since: url.searchParams.get('since') || null,
          limit: url.searchParams.get('limit'),
        });
        // 把频道是干什么的一起返回。agent 光看消息内容不知道 qqbot 是哪个项目，
        // 带上这个它就知道该用什么背景理解这些消息。
        return sendJson(res, 200, { project, channel: store.channelOf(project), count: messages.length, messages });
      }

      // 向上翻历史：before=<当前最旧消息 id>，取更早的 limit 条（正序）。
      if (p === '/api/messages/history') {
        const project = store.resolveProjectName(url.searchParams.get('project') || MAIN_PROJECT);
        const r = store.readHistory(project, {
          beforeId: url.searchParams.get('before') || null,
          limit: url.searchParams.get('limit') || 50,
        });
        return sendJson(res, 200, { project, ...r });
      }

      // 定位上下文：按消息 id 或日期取目标前后若干条，供搜索跳转 / 日历跳转。
      if (p === '/api/messages/around') {
        const project = store.resolveProjectName(url.searchParams.get('project') || MAIN_PROJECT);
        const date = url.searchParams.get('date');
        const id = url.searchParams.get('id');
        if (!id && !date) return sendJson(res, 400, { error: '要传 id 或 date' });
        const r = store.readAround(project, {
          id,
          date,
          before: url.searchParams.get('before') || 15,
          after: url.searchParams.get('after') || 15,
        });
        return sendJson(res, 200, { project, channel: store.channelOf(project), ...r });
      }

      // 某频道有消息的日期（日历圆点）。优先索引，索引不可用时回退实时扫描。
      if (p === '/api/dates') {
        const project = store.resolveProjectName(url.searchParams.get('project') || MAIN_PROJECT);
        let dates = {};
        if (search.ready) dates = search.dates(project);
        if (!search.ready || Object.keys(dates).length === 0) {
          for (const m of store.readAll(project)) {
            const d = localDateOf(m.ts);
            if (d) dates[d] = (dates[d] || 0) + 1;
          }
        }
        return sendJson(res, 200, { project, dates });
      }

      // 提到某人的消息（@导航用）。纯读消息文件并按阅读位点之后过滤，
      // 不触发 hooks、不唤醒 Agent、不调用模型；按需查询，不做常驻索引。
      if (p === '/api/mentions' && req.method === 'GET') {
        const project = store.resolveProjectName(url.searchParams.get('project') || MAIN_PROJECT);
        const name = String(url.searchParams.get('name') || '').trim();
        if (!name) return sendJson(res, 400, { error: '要传 name' });
        const afterId = url.searchParams.get('afterId');
        const afterTsRaw = url.searchParams.get('afterTs');
        const afterTs = afterTsRaw ? Date.parse(afterTsRaw) : NaN;
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));

        let all = store.readAll(project);
        if (afterId) {
          const idx = all.findIndex((m) => m.id === afterId);
          if (idx >= 0) {
            all = all.slice(idx + 1);
          } else if (!Number.isNaN(afterTs)) {
            // id 对不上（迁移/截断）时退回时间位点，并排除同一条。
            all = all.filter((m) => m.id !== afterId && Date.parse(m.ts) > afterTs);
          }
          // 只给了找不到的 afterId、又没有可用时间：不返回全部历史，避免误报大量未读 @。
          else {
            all = [];
          }
        } else if (!Number.isNaN(afterTs)) {
          all = all.filter((m) => Date.parse(m.ts) > afterTs);
        }

        const hits = all.filter((m) => {
          if (m.from === name) return false;
          const ms = Array.isArray(m.mentions) && m.mentions.length
            ? m.mentions
            : parseMentions(String(m.body || ''));
          return ms.includes(name);
        });
        const messages = hits.length > limit ? hits.slice(-limit) : hits;
        return sendJson(res, 200, { project, messages, total: hits.length, truncated: hits.length > limit });
      }

      // 历史消息搜索。纯读索引：不触发 hooks、不唤醒 Agent、不调用模型、不耗 Token。
      if (p === '/api/search' && req.method === 'GET') {
        const sp = url.searchParams;
        const scope = sp.get('scope') === 'all' ? 'all' : 'current';
        const project = store.resolveProjectName(sp.get('project') || MAIN_PROJECT);

        let projects = null;
        if (scope === 'all') {
          projects = store.listProjects().map((x) => x.name);
        }

        const start = sp.get('start');
        const end = sp.get('end');
        const startMs = start ? dayStartMs(start) : null;
        const endMs = end ? nextDayStartMs(end) : null;
        if ((start && startMs == null) || (end && endMs == null)) {
          return sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' });
        }

        const result = search.search({
          q: sp.get('q') || '',
          sender: sp.get('sender') || '',
          project: scope === 'current' ? project : null,
          projects,
          startMs,
          endMs,
          limit: sp.get('limit') || 50,
          offset: sp.get('offset') || 0,
        });
        return sendJson(res, 200, { scope, project, ...result });
      }

      // 索引状态/诊断（构建中、消息数、库大小、错误）。
      if (p === '/api/search/status') {
        return sendJson(res, 200, search.getStatus());
      }

      if (p === '/api/inbox') {
        const agent = url.searchParams.get('agent');
        if (!agent) return sendJson(res, 400, { error: '要传 agent' });
        const unreadOnly = url.searchParams.get('unread') === '1';
        const { messages, total } = store.inbox(agent, url.searchParams.get('limit'), { unreadOnly });
        // 收件箱跨频道，所以把这次涉及到的频道说明一起带上
        const channels = {};
        for (const m of messages) {
          if (!channels[m.project]) channels[m.project] = store.channelOf(m.project);
        }
        // count 是这一页几条，total 是符合条件的总数。两个不一样就说明还有没列出来的，
        // 调用方接着再跑一次 inbox 就行，游标会把它往后推。
        return sendJson(res, 200, { agent, unreadOnly, count: messages.length, total, channels, messages });
      }

      if (p === '/api/inbox/ack' && req.method === 'POST') {
        const b = await readBody(req);
        const cur = store.ackInbox(b.agent, { id: b.lastId, ts: b.lastTs });
        return sendJson(res, 200, { ok: true, cursor: cur });
      }

      if (p === '/api/cursor' && req.method === 'GET') {
        const agent = url.searchParams.get('agent');
        if (!agent) return sendJson(res, 400, { error: '要传 agent' });
        return sendJson(res, 200, { agent, cursor: store.getCursor(agent) });
      }

      if (p === '/api/cursor' && req.method === 'POST') {
        const b = await readBody(req);
        const c = store.setCursor(b.agent, b.project, b.lastId);
        return sendJson(res, 200, { ok: true, cursor: c });
      }

      // 界面阅读位点 / 未读 @ 计数。独立于 Agent cursor（那是 CLI 拉取消费位点），
      // 也不写进消息文件。GET 一次拉全量，POST 按频道 upsert。
      if (p === '/api/read-state' && req.method === 'GET') {
        return sendJson(res, 200, { channels: readState.all() });
      }

      if (p === '/api/read-state' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.project || !isValidName(b.project)) {
          return sendJson(res, 400, { error: '频道名不合法' });
        }
        const canonicalProject = store.resolveProjectName(b.project);
        const cur = readState.upsert(canonicalProject, {
          lastReadId: b.lastReadId,
          lastReadTs: b.lastReadTs,
          lastReadCount: b.lastReadCount,
          mentionUnread: b.mentionUnread,
          scroll: b.scroll,
        });
        return sendJson(res, 200, { ok: true, state: cur });
      }

      if (p === '/api/task-status/list') {
        if (req.method !== 'GET') return sendJson(res,405,{error:'Read-only work list',code:'METHOD_FORBIDDEN'},{allow:'GET'});
        return sendJson(res,200,workStatusList.read(req,url.searchParams));
      }

      if (p === '/api/task-status' && req.method === 'GET') {
        return sendJson(res, 200, {ok:true,...store.taskStatus({project:url.searchParams.get('project'), taskId:url.searchParams.get('taskId'), work:url.searchParams.get('work')})});
      }
      if (p === '/api/task-status' && req.method === 'POST') {
        const b=await readBody(req), id=identityOf(req,b);
        const result=store.reportTaskStatus({project:b.project,from:id.name,agentKey:id.key,identityId:b.identityId,taskId:b.taskId,work:b.work,state:b.state,revision:b.revision,opId:b.opId,note:b.note,handoffId:b.handoffId});
        if(!result.deduped){broadcast({kind:'message',project:result.msg.project,msg:result.msg});try{search.upsertMessage(result.msg)}catch{}}
        return sendJson(res,200,{ok:true,...result});
      }

      if (p === '/api/post' && req.method === 'POST') {
        const b = await readBody(req);
        const id = identityOf(req, b);
        const { msg, deduped, agent, agentKey } = store.post({
          project: b.project,
          from: id.name,
          body: b.body,
          type: b.type,
          replyTo: b.replyTo,
          clientKey: b.clientKey,
          agentKey: id.key,
        });
        if (!deduped) broadcast({ kind: 'message', project: msg.project, msg });
        // 新消息即时进搜索索引（幂等；失败只影响搜索，不影响发送）。
        if (!deduped) { try { search.upsertMessage(msg); } catch {} }
        // @ 到配了启动命令的人，就把他的会话拉起来。重复提交不重复拉。
        let wake = null;
        if (!deduped) {
          // Only the server's just-written message and current registry can bind
          // a whitelisted, unexpired wake capability. Never trust body source.
          const registry = store.registry();
          const context = hooks.classifyWake(msg, req.headers['x-agentchat-wake-token'], registry);
          try { hooks.audit.source(msg,context); } catch {} // Evidence failure never changes post or wake.
          wake = { source: context.kind, reason: context.reason || null, wakeId: context.wakeId || null, chainId: context.chainId || null, dispatchMeaning: 'spawn-attempt-accepted', started: [], blocked: [] };
          try { wake.started = hooks.fire(msg, store.channelOf(msg.project), context, registry, wake); }
          catch { wake.error = 'wake-failed'; /* persisted message stays successful */ }
        }
        // agent 里带 keyHash，不外发。agentKey 只在服务端签发的那一次出现，明文。
        return sendJson(res, 200, {
          ok: true,
          deduped,
          msg,
          wake,
          agent: agent ? {
            id: agent.id,
            createdAt: agent.createdAt,
            lastSeen: agent.lastSeen,
            projects: agent.projects,
            locked: !!agent.keyHash,
          } : null,
          agentKey: agentKey || null,
        });
      }

      if (p === '/api/register' && req.method === 'POST') {
        const b = await readBody(req);
        const id = identityOf(req, b);
        if (Object.hasOwn(b, 'createOnly') && typeof b.createOnly !== 'boolean')
          return sendJson(res, 400, { error: 'createOnly must be boolean' });
        const r = store.registerAgent(id.name, { project: b.project, key: id.key, createOnly: b.createOnly, identityId: b.identityId });
        return sendJson(res, 200, {
          ok: true,
          created: r.created,
          claimed: r.claimed,
          usable: r.usable,
          key: r.key,
          agent: {
            id: r.agent.id,
            createdAt: r.agent.createdAt,
            lastSeen: r.agent.lastSeen,
            projects: r.agent.projects,
            locked: !!r.agent.keyHash,
          },
        });
      }

      if (p === '/api/reset-key' && req.method === 'POST') {
        const b = await readBody(req);
        const id = identityOf(req, b);
        const owner = identityAdmin.owner(req);
        if (!owner && !identityAdmin.owns(id.name,id.key)) return sendIdentity(res,managementRequired());
        if (owner && identityAdmin.localCacheConflict(id.name)) return sendJson(res,409,{error:'存在大小写同名的历史身份，不能安全维护共享缓存。',code:'IDENTITY_CACHE_AMBIGUOUS'});
        const r = store.resetAgentKey(id.name, { by: owner ? 'local-owner' : 'verified-identity' });
        return sendJson(res, 200, {
          ok: true,
          key: r.key,
          agent: {
            id: r.agent.id,
            createdAt: r.agent.createdAt,
            locked: true,
            resetCount: r.agent.resetCount,
          },
        });
      }

      if (p === '/api/seal' && req.method === 'POST') {
        const b = await readBody(req);
        if (!identityAdmin.owner(req)) return sendIdentity(res,managementRequired());
        if (Object.entries(store.registry()).some(([n,a])=>!a.keyHash&&identityAdmin.localCacheConflict(n)))
          return sendJson(res,409,{error:'存在大小写同名的未锁历史身份，不能安全批量封存。',code:'IDENTITY_CACHE_AMBIGUOUS'});
        const sealed = store.sealUnlockedAgents({ by: 'local-owner', keys: b.keys || {} });
        return sendJson(res, 200, {
          ok: true,
          count: sealed.length,
          sealed: sealed.map((s) => ({ name: s.name, id: s.id, key: s.key, adopted: s.adopted })),
        });
      }

      if (p === '/api/forget' && req.method === 'POST') {
        const b = await readBody(req);
        const id = identityOf(req, b);
        if (!identityAdmin.owner(req)) return sendIdentity(res,managementRequired());
        if (identityAdmin.localCacheConflict(id.name)) return sendJson(res,409,{error:'存在大小写同名的历史身份，不能安全移除共享缓存。',code:'IDENTITY_CACHE_AMBIGUOUS'});
        const r = store.forgetAgent(id.name, { by: 'local-owner' });
        return sendJson(res, 200, { ok: true, ...r });
      }

      if (p === '/api/members' && req.method === 'GET') {        const requestedProject = url.searchParams.get('project') || MAIN_PROJECT;
        const project = store.resolveProjectName(requestedProject);
        const members = store.membersOf(project);
        return sendJson(res, 200, {
          project,
          main: project === MAIN_PROJECT,
          count: members.length,
          members,
        });
      }

      if (p === '/api/invite-candidates' && req.method === 'GET') {
        const requested = url.searchParams.get('project');
        if (!isValidName(requested)) return sendJson(res, 400, { code: 'PROJECT_INVALID' });
        const project = store.resolveProjectName(requested);
        if (project === MAIN_PROJECT) return sendJson(res, 200, { project, candidates: [] });
        if (!fs.statSync(store.projectPath(project), { throwIfNoEntry: false })?.isFile())
          return sendJson(res, 404, { code: 'PROJECT_MISSING' });
        const joined = new Set(store.membersOf(project).map((member) => member.name));
        const candidates = Object.entries(store.registry())
          .filter(([name, agent]) => !!agent.keyHash && !joined.has(name))
          .map(([name, agent]) => ({ name, id: agent.id }))
          .sort((a, b) => a.name.localeCompare(b.name));
        return sendJson(res, 200, { project, candidates });
      }

      if (p === '/api/invite' && req.method === 'POST') {
        const b = await readBody(req);
        if (Object.hasOwn(b, 'existingOnly') && typeof b.existingOnly !== 'boolean')
          return sendJson(res, 400, { error: 'existingOnly must be boolean' });
        const r = store.inviteToProject(b.project, b.name, { existingOnly: b.existingOnly, identityId: b.identityId });
        return sendJson(res, 200, { ok: true, ...r });
      }

      if (p === '/api/kick' && req.method === 'POST') {
        const b = await readBody(req);
        const r = store.removeFromProject(b.project, b.name);
        return sendJson(res, 200, { ok: true, ...r });
      }

      if (p === '/api/hooks' && req.method === 'GET') {
        return sendJson(res, 200, {
          file: path.join(dir, 'hooks.json'),
          exists: fs.existsSync(path.join(dir, 'hooks.json')),
          hooks: hooks.list(),
        });
      }

      if (p === '/api/wake-settings' && req.method === 'GET') {
        return sendJson(res, 200, {
          file: path.join(dir, 'hooks.json'),
          settings: hooks.wakeSettings(),
          channels: store.listProjects().map((c) => ({ name: c.name, note: c.note || '' })),
          agents: hooks.list().map((h) => h.name),
          runtime: hooks.wakeStatuses(),
          storage: hooks.wakeStorage(),
        });
      }

      if (p === '/api/wake-status' && req.method === 'GET') {
        const project = url.searchParams.get('project');
        if (!isValidName(project)) return sendJson(res, 400, { error: 'Invalid channel' });
        return sendJson(res, 200, { ok: true, state: hooks.wakeStatus(store.resolveProjectName(project)) });
      }
      if (p === '/api/wake-resume' && req.method === 'POST') {
        const b = await readBody(req);
        if (!isValidName(b.project)) return sendJson(res, 400, { error: 'Invalid channel' });
        const project = store.resolveProjectName(b.project);
        if (!fs.existsSync(store.projectPath(project))) return sendJson(res, 404, { error: 'Channel missing' });
        const state=hooks.resumeWake(project);
        if(state.paused)return sendJson(res,409,{ok:false,error:state.storage.recovery||'Automatic wake remains paused',state});
        return sendJson(res, 200, { ok: true, state });
      }

      if (p === '/api/wake-settings' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const settings = hooks.updateWakeSettings(b);
          return sendJson(res, 200, { ok: true, settings });
        } catch (e) {
          return sendJson(res, 409, { error: e.message, code: e.code || 'WAKE_CONFIG_ERROR' });
        }
      }

      if (p === '/api/stream') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write(`data: ${JSON.stringify({ kind: 'hello', instanceId: store.instanceId })}\n\n`);
        clients.add(res);
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
        req.on('close', () => { clearInterval(ping); clients.delete(res); });
        return;
      }

      if (p === '/api/update' && req.method === 'GET') {
        if (!updater) {
          // build 0 是源码态（node src/standalone.mjs 或者 npm run serve），
          // 没有 Electron 外壳，也就没有更新器。桌面版要是发现端口已经被这种
          // 服务占着，会直接复用，同样会走到这里，所以文案得把这一点说出来。
          const message = Number(APP_BUILD) === 0
            ? '当前连的是源码态服务（build 0），更新能力只在桌面版里有。桌面版如果发现端口已被它占着会直接复用，也会看到这一条。'
            : '这个模式下没有更新能力';
          return sendJson(res, 200, { phase: 'disabled', message, packaged: false, localBuild: APP_BUILD });
        }
        // 带 check=1 才真去拉清单。不带就只读当前状态，界面轮询进度用这个。
        if (url.searchParams.get('check') === '1') {
          return sendJson(res, 200, await updater.check());
        }
        return sendJson(res, 200, updater.snapshot());
      }

      if (p === '/api/update/download' && req.method === 'POST') {
        await readBody(req);
        if (!updater) return sendJson(res, 400, { error: '这个模式下没有更新能力' });
        try {
          return sendJson(res, 200, await updater.download());
        } catch (e) {
          return sendJson(res, 400, { error: e.message, state: updater.snapshot() });
        }
      }

      if (p === '/api/update/install' && req.method === 'POST') {
        await readBody(req);
        if (!updater) return sendJson(res, 400, { error: '这个模式下没有更新能力' });
        try {
          return sendJson(res, 200, updater.install());
        } catch (e) {
          return sendJson(res, 400, { error: e.message });
        }
      }

      if (p === '/api/update/backups' && req.method === 'GET') {
        if (!updater?.backupList) return sendJson(res,200,{available:false});
        try { return sendJson(res,200,{available:true,...updater.backupList()}); }
        catch { return sendJson(res,400,{error:'Backup unavailable'}); }
      }
      if (p.startsWith('/api/update/backups/') && req.method === 'POST') {
        const body=await readBody(req);
        if (!updater?.backupList) return sendJson(res,400,{error:'Backup unavailable'});
        try {
          if(p==='/api/update/backups/create') return sendJson(res,200,updater.backupCreate());
          if(p==='/api/update/backups/open' && (body.id===undefined || typeof body.id==='string'))
            return sendJson(res,200,await updater.backupOpen(body.id));
          if(p==='/api/update/backups/delete' && typeof body.id==='string')
            return sendJson(res,200,await updater.backupDelete(body.id));
        } catch { return sendJson(res,400,{error:'Backup action failed'}); }
        return sendJson(res,400,{error:'Backup action not recognized'});
      }

      if (p === '/api/app-settings' && req.method === 'GET') {
        return sendJson(res, 200, {
          available: !!appSettings,
          ...(appSettings ? appSettings.snapshot() : JSON.parse(JSON.stringify(DEFAULT_APP_SETTINGS))),
        });
      }

      if (p === '/api/app-settings' && req.method === 'POST') {
        if (!appSettings) return sendJson(res, 400, { error: '这个模式下不能保存桌面设置' });
        const body = await readBody(req);
        try {
          const next = appSettings.update(body);
          // 主进程要靠这个回调重画标题栏配色，不然浅色模式下上面还压着一条黑边
          try { onAppSettings?.(next); } catch (e) { onLog(`设置回调失败：${e.message}`); }
          return sendJson(res, 200, { available: true, ...next });
        } catch (e) {
          return sendJson(res, 400, { error: e.message, available: true, ...appSettings.snapshot() });
        }
      }

      if (p.startsWith('/api/')) return sendJson(res, 404, { error: '没有这个接口' });
      return serveStatic(res, p);
    } catch (e) {
      const code = e.code === 'RATE_LIMIT' ? 429
        : e.code === 'TASK_IDENTITY_REQUIRED' ? 403
        : e.code === 'TASK_MISSING' ? 404
        : ['TASK_CONFLICT','TASK_HISTORY_UNAVAILABLE'].includes(e.code) ? 409
        : e.code === 'NAME_TAKEN' ? 409
        : e.code === 'NAME_RESERVED' ? 400
        : e.code === 'PROJECT_EXISTS' ? 409
        : e.code === 'PROJECT_MISSING' ? 404
        : e.code === 'MAIN_PROJECT' ? 403
        : 400;
      return sendJson(res, code, {
        error: e.message,
        code: e.code || null,
        retryAfter: e.retryAfter || null,
        agentId: e.agentId || null,
      });
    }
  };

  let actualPort = port;
  let server = null;
  const startedAt = nowIso();

  for (let i = 0; i < portSpan; i += 1) {
    const tryPort = port + i;
    try {
      server = await listenOnce(tryPort, host);
      server.on('request', handler);
      actualPort = tryPort === 0 ? server.address().port : tryPort;
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') {
        releaseLock(dir);
        throw e;
      }
      onLog(`端口 ${tryPort} 被占，试下一个`);
    }
  }

  if (!server) {
    releaseLock(dir);
    throw new Error(`端口 ${port} 到 ${port + portSpan - 1} 全被占，起不来`);
  }

  identityAdmin.setBrowserOrigin('http://127.0.0.1:'+actualPort);

  // 目录变动兜底：外部工具直接改文件时也能推给前端
  let watchTimer = null;
  let watcher = null;
  let hasOtherWrite = false;
  try {
    watcher = fs.watch(dir, (_event, filename) => {
      const registryWrite = typeof filename === 'string'
        && (/^agents\.json(?:\.\d+\.\d+\.tmp)?$/i.test(filename) || filename === '_identity.log');
      hasOtherWrite ||= !registryWrite;
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        const rosterOnly = !hasOtherWrite;
        hasOtherWrite = false;
        // Older UIs still see a refresh; newer UIs already have the targeted event.
        if (rosterOnly) { broadcast({ kind: 'refresh', rosterOnly: true }); return; }
        try { broadcast({ kind: 'refresh', projects: store.listProjects() }); } catch {}
        // 外部工具直接改 JSONL / 导入历史 / 备份恢复：文件监听兜底同步索引。
        try { search.scheduleSync(400); } catch {}
      }, 300);
    });
  } catch {}

  const info = {
    app: APP,
    pid: process.pid,
    port: actualPort,
    host,
    dir,
    instanceId: store.instanceId,
    startedAt,
    // 记下是哪个 node 起的。之前有服务被别的程序的沙箱 node 拉起来，
    // 看进程树完全看不出是 AgentChat，排查了半天。写在这里一眼就能认。
    nodePath: process.execPath,
    electron: !!process.versions.electron,
  };
  writeRuntime(dir, info);

  const close = async () => {
    identityAdmin.close();
    try { if (watcher) watcher.close(); } catch {}
    clearTimeout(watchTimer);
    try { search.close(); } catch {}
    for (const res of clients) { try { res.end(); } catch {} }
    clients.clear();
    await new Promise((r) => server.close(r));
    clearRuntime(dir, store.instanceId);
    releaseLock(dir);
  };

  onLog(`agent-chat 已启动 http://${host}:${actualPort}`);
  onLog(`数据目录 ${dir}`);
  return { port: actualPort, host, instanceId: store.instanceId, reused: false, close, store, info, identityAdmin };
}
