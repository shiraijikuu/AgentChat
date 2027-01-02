// Read-only discovery: the selected AGENT_CHAT_DIR is supplied out of band by the local host.
// Do not import the CLI, Store, or ensureServer; discovery never starts or repairs an instance.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const LOOPBACK = '127.0.0.1';
const RUNTIME_FILE = '_runtime.json';
const MAX_RUNTIME_BYTES = 16 * 1024;
const MAX_HEALTH_BYTES = 32 * 1024;
const HEALTH_TIMEOUT = 1200;
const report = (connected, code, message) => ({ connected, code, message });
const unavailable = () => report(false, 'NOT_RUNNING', 'Open AgentChat for the selected local data directory, then retry.');
const invalid = () => report(false, 'RUNTIME_INVALID', 'The selected local instance record is invalid; open the intended AgentChat, then retry.');
const comparable = p => process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p);
const equivalent = (value, dir) => typeof value === 'string' && path.isAbsolute(value) && comparable(value) === comparable(dir);
const validPid = pid => Number.isInteger(pid) && pid > 0 && pid <= 2147483647;
const validPort = port => Number.isInteger(port) && port > 0 && port <= 65535;
const validId = id => typeof id === 'string' && id.trim() === id && id.length > 0 && id.length <= 128;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Only the existing record in this explicitly selected directory is read. Do not follow a symlink
// to a different file, and cap bytes even if the file grows during the read.
function runtime(dir) {
  const file = path.join(dir, RUNTIME_FILE);
  let fd;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size < 2 || st.size > MAX_RUNTIME_BYTES) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.size < 2 || opened.size > MAX_RUNTIME_BYTES ||
        opened.dev !== st.dev || opened.ino !== st.ino) return null;
    const bytes = Buffer.alloc(MAX_RUNTIME_BYTES + 1);
    let n = 0;
    while (n < bytes.length) {
      const got = fs.readSync(fd, bytes, n, bytes.length - n, null);
      if (!got) break;
      n += got;
    }
    if (n > MAX_RUNTIME_BYTES || n !== opened.size) return null;
    const final = fs.lstatSync(file);
    if (final.dev !== st.dev || final.ino !== st.ino || final.size !== n || final.mtimeMs !== opened.mtimeMs) return null;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, n));
    return { text, info: JSON.parse(text), fileIdentity: String(st.dev)+':'+String(st.ino) };
  } catch (e) {
    if (e.code === 'ENOENT') return undefined;
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function getHealth(port, route = '/api/health') {
  return new Promise(resolve => {
    let finished = false, timer;
    const complete = value => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(value);
    };
    const req = http.request({
      hostname: LOOPBACK, port, path: route, method: 'GET', agent: false,
      headers: { Accept: 'application/json' },
    }, res => {
      // Never follow redirects, including redirects back to loopback.
      if (res.statusCode !== 200 || !/^application\/json(?:\s*;|\s*$)/i.test(res.headers['content-type'] ?? '')) {
        res.destroy(); complete(null); return;
      }
      let total = 0;
      const chunks = [];
      res.on('data', chunk => {
        total += chunk.length;
        if (total > MAX_HEALTH_BYTES) { res.destroy(); complete(null); }
        else chunks.push(chunk);
      });
      res.on('aborted', () => complete(null));
      res.on('error', () => complete(null));
      res.on('end', () => {
        try {
          const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
          complete(JSON.parse(body));
        } catch { complete(null); }
      });
    });
    req.on('error', () => complete(null));
    timer = setTimeout(() => { req.destroy(); complete(null); }, HEALTH_TIMEOUT);
    req.end();
  });
}

export async function inspectConnection(selectedDir = process.env.AGENT_CHAT_DIR) {
  const out = status => ({ status, lease: null });
  if (selectedDir === undefined || selectedDir === '') {
    return out(report(false, 'NOT_CONFIGURED', 'Select the existing local data directory in the MCP host configuration (AGENT_CHAT_DIR).'));
  }
  if (typeof selectedDir !== 'string' || !path.isAbsolute(selectedDir)) return out(invalid());
  // The operator-supplied directory is the only filesystem trust root. Never resolve a path supplied by HTTP.
  // A local path is required; Windows UNC/network paths cannot become discovery roots by accident.
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(selectedDir)) return out(invalid());
  let dir, rootIdentity;
  try { dir = fs.realpathSync(selectedDir); const st = fs.statSync(dir,{bigint:true}); if (!st.isDirectory()) return out(invalid()); rootIdentity=String(st.dev)+':'+String(st.ino); }
  catch (e) { return out(e.code === 'ENOENT' ? unavailable() : invalid()); }
  const matchesDir = value => equivalent(value, dir) || equivalent(value, selectedDir);
  const rec = runtime(dir);
  if (rec === undefined) return out(unavailable());
  const rt = rec?.info;
  if (!rt || rt.app !== 'agent-chat' || !validPort(rt.port) || !validPid(rt.pid) ||
      !validId(rt.instanceId) || !matchesDir(rt.dir) || rt.host !== LOOPBACK) return out(invalid());
  if (!alive(rt.pid)) return out(unavailable());

  const h = await getHealth(rt.port);
  if (!h) return out(report(false, 'HEALTH_UNAVAILABLE', 'AgentChat did not answer its local health endpoint; retry.'));
  if (h.ok !== true || h.app !== rt.app || h.pid !== rt.pid || h.port !== rt.port ||
      h.instanceId !== rt.instanceId || !matchesDir(h.dir) || h.host !== LOOPBACK ||
      h.capabilities?.strictOnboarding !== 1)
    return out(report(false, 'INSTANCE_MISMATCH', 'The running service does not match the selected AgentChat instance or supported contract.'));
  const again = runtime(dir);
  if (again?.text !== rec.text || again?.fileIdentity !== rec.fileIdentity || !alive(rt.pid))
    return out(report(false, 'INSTANCE_CHANGED', 'AgentChat changed during discovery; retry.'));
  try { const st=fs.statSync(dir,{bigint:true}); if (rootIdentity!==String(st.dev)+':'+String(st.ino)||fs.realpathSync(selectedDir)!==dir) return out(report(false,'INSTANCE_CHANGED','AgentChat changed during discovery; retry.')); } catch { return out(report(false,'INSTANCE_CHANGED','AgentChat changed during discovery; retry.')); }
  // No port, path, PID, raw health fields, account or instance identifier leaves this diagnostic.
  return { status: report(true, 'CONNECTED', 'The selected local AgentChat instance is available.'), lease: { dir, rootIdentity, runtimeIdentity: rec.fileIdentity, runtimeText: rec.text } };
}


// Internal read-only workspace contract, only for an already verified local lease.
export async function readWorkspaceRoot(lease) {
  let port;
  try { port=JSON.parse(lease.runtimeText).port; } catch { return null; }
  if(!validPort(port))return null;
  const r=await getHealth(port,'/api/workspaces');
  if(!r||!Array.isArray(r.workspaces)||r.workspaces.length!==1)return null;
  const ws=r.workspaces[0];
  return ws?.exists===true&&typeof ws.root==='string'&&path.isAbsolute(ws.root)?ws.root:null;
}

// Public diagnostic remains exactly the three-field projected status from R2a1.
export async function readConnectionStatus(selectedDir = process.env.AGENT_CHAT_DIR) {
  return (await inspectConnection(selectedDir)).status;
}
