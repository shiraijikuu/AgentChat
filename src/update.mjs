// 更新检查。只比对 version 和 build，不下载也不安装。
//
// 为什么不接 electron-updater：AgentChat 使用自己的轻量更新清单和下载校验流程。
// 检查时先比较语义版本，语义版本相同再比较 build；LumEdit 能双轨并行，
// 是因为它两条路都留着；这边只留真正起作用的那条。
//
// 清单地址有内置默认值，装上就能查，不用先配一个 json 文件。想覆盖按优先级：
//   1. 环境变量 AGENT_CHAT_UPDATE_URL，配套 AGENT_CHAT_UPDATE_PREFIX 限定下载域名
//   2. userData/update-source.json，形如 {"url": "...", "downloadPrefix": "..."}
//   3. 内置的 jsdelivr 镜像
// 彻底关掉用 AGENT_CHAT_NO_UPDATE=1。
//
// 清单格式跟 LumEdit 保持一致，以后要挪过来直接能用：
//   { "version": "1.0.0", "build": 2, "downloads": { "windows": "..." },
//     "notes": { "zh": "..." } }

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const TIMEOUT_MS = 8000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

// 取清单的退避间隔。国内连 jsdelivr 会间歇性被重置，实测同一条地址前一次
// ECONNRESET、几秒后再试就是 200，只试一次的话用户只会看到一句 fetch failed。
// 第一次立刻打，后面两次隔一小会儿。
const RETRY_DELAYS_MS = [0, 600, 1400];

// jsdelivr 的几个入口走的是不同线路，被重置的时间点常常错开。
// 主入口连着失败时换一个再试，比在同一台机器上死磕有用。
const JSDELIVR_MIRRORS = ['fastly.jsdelivr.net', 'gcore.jsdelivr.net'];

// 同一个清单的候选地址。只有 jsdelivr 会展开成多个，别的源原样返回。
export function candidateUrls(url) {
  const list = [url];
  let u;
  try {
    u = new URL(url);
  } catch {
    return list;
  }
  if (!/(^|\.)jsdelivr\.net$/i.test(u.hostname)) return list;
  for (const host of JSDELIVR_MIRRORS) {
    if (host === u.hostname) continue;
    const alt = new URL(url);
    alt.hostname = host;
    list.push(alt.toString());
  }
  return list;
}

// 网络层的错误只有 message（fetch failed），真正的原因在 cause.code 里。
function describeFetchError(e, url, triedHosts = 1) {
  if (e && e.status) return `清单请求失败 ${e.status}（${url}）`;
  const cause = e?.cause?.code || e?.cause?.message || '';
  const detail = [e?.message || String(e), cause].filter(Boolean).join('，');
  const tail = triedHosts > 1
    ? `${triedHosts} 个入口各试了 ${RETRY_DELAYS_MS.length} 次`
    : `试了 ${RETRY_DELAYS_MS.length} 次`;
  return `连不上更新源 ${url}（${detail}），${tail}`;
}

// 取清单，网络错误和 5xx 重试，4xx 直接报（地址写错了重试也一样）。
async function fetchManifestJson(url, doFetch) {
  let last = null;
  for (let i = 0; i < RETRY_DELAYS_MS.length; i += 1) {
    if (RETRY_DELAYS_MS[i]) await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[i]));

    let r;
    try {
      r = await doFetch(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'application/json' },
      });
    } catch (e) {
      last = e;
      continue;
    }

    if (r.status >= 400 && r.status < 500) {
      const err = new Error(`清单请求失败 ${r.status}`);
      err.status = r.status;
      throw err;
    }
    if (!r.ok) {
      const err = new Error(`服务端 ${r.status}`);
      err.status = r.status;
      last = err;
      continue;
    }
    try {
      return await r.json();
    } catch (e) {
      // 拿到的不是合法 JSON，可能是 CDN 抽风，重试一次也可能好
      last = e;
    }
  }
  throw last;
}

// 走 jsdelivr 镜像而不是 raw.githubusercontent：后者在国内经常连不上，
// 而自动检查更新失败是静默的，用户只会觉得「从来没提示过有新版本」。
// 代价是 jsdelivr 对分支有缓存，发版后最长可能等十二小时才刷到新清单，
// 实测一般几分钟。清单后面的 ?t= 只能绕开本地缓存，绕不开 CDN。
const DEFAULT_UPDATE_URL = 'https://cdn.jsdelivr.net/gh/shiraijikuu/AgentChat@main/update.json';
// 内置源只认自己仓库的 Release 附件。清单放在第三方 CDN 上没有签名，
// 万一被改，至少不能让下载地址指到别处。
const DEFAULT_DOWNLOAD_PREFIX = 'https://github.com/shiraijikuu/AgentChat/releases/';

// 清单来自第三方 CDN，没有签名。下载地址只认这些前缀，其余一律丢掉，
// 免得清单被改了指到别处让人下载安装包。
const DEFAULT_ALLOWED_PREFIXES = ['https://github.com/'];

export function compareSemver(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const x = Number.isFinite(pa[i]) ? pa[i] : 0;
    const y = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

// 对 URL 解析后检查同源及路径段边界，避免仅凭字符串前缀认错站点。
export function resolveDownloadUrl(raw, allowedPrefixes) {
  const list = allowedPrefixes?.length ? allowedPrefixes : DEFAULT_ALLOWED_PREFIXES;
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const trimmed = raw.trim();
  try {
    const u = new URL(trimmed);
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.hash) return '';
    if (list.some((prefix) => {
      try {
        const p = new URL(prefix);
        return u.origin === p.origin && !p.username && !p.password &&
          (u.pathname === p.pathname || u.pathname.startsWith(p.pathname.endsWith('/') ? p.pathname : p.pathname + '/')) &&
          (!p.search || u.search === p.search);
      } catch { return false; }
    })) return trimmed;
  } catch {}
  return '';
}

function shaField(raw, label) {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error(label + '缺少有效 SHA256，不能自动更新');
  return value;
}

function integerField(raw, label, minimum = 0) {
  const value = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw.trim())) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(label + '不合法');
  return value;
}

function pinnedAsset(raw, version, type, source) {
  const official = source.origin === 'default' || source.url === DEFAULT_UPDATE_URL ||
    source.downloadPrefix === DEFAULT_DOWNLOAD_PREFIX;
  if (raw == null || raw === '') {
    if (official) throw new Error('官方更新清单缺少 ' + type + ' 附件');
    return '';
  }
  const allowed = official ? [DEFAULT_DOWNLOAD_PREFIX] : source.downloadPrefix ? [source.downloadPrefix] : null;
  const url = resolveDownloadUrl(raw, allowed);
  if (!url) throw new Error('更新附件地址不可信');
  if (official) {
    const name = 'AgentChat-' + version + (type === 'setup' ? '-setup.exe' : '-win.zip');
    const matches = ['V', 'v'].map((prefix) => DEFAULT_DOWNLOAD_PREFIX + 'download/' + prefix + version + '/' + name);
    if (!matches.includes(url)) throw new Error('官方更新附件必须指向与版本一致的固定 Release tag');
  } else {
    const u = new URL(url);
    if (u.hostname === 'github.com') {
      // 自定义 GitHub 仓库仍固定 tag；允许其不同附件名。显式非 GitHub 镜像沿用用户配置域和路径。
      const parts = u.pathname.split('/');
      const ext = type === 'setup' ? '.exe' : '.zip';
      if (u.search || u.pathname !== url.slice(u.origin.length) || parts.length !== 7 ||
          parts[3] !== 'releases' || parts[4] !== 'download' ||
          !['V' + version, 'v' + version].includes(parts[5]) || !parts[6].toLowerCase().endsWith(ext)) {
        throw new Error('GitHub 更新附件必须指向与版本一致的固定 Release tag');
      }
    }
  }
  return url;
}

export function readUpdateSource(file) {
  const fromEnv = (process.env.AGENT_CHAT_UPDATE_URL || '').trim();
  if (fromEnv) {
    return {
      url: fromEnv,
      downloadPrefix: (process.env.AGENT_CHAT_UPDATE_PREFIX || '').trim(),
      origin: 'env',
    };
  }
  if (file) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const url = String(j.url || '').trim();
      if (url) {
        return { url, downloadPrefix: String(j.downloadPrefix || '').trim(), origin: file };
      }
    } catch {
      // 文件不存在或者写坏了都走默认，不当成错误。用户可能压根没建过这个文件。
    }
  }
  return { url: DEFAULT_UPDATE_URL, downloadPrefix: DEFAULT_DOWNLOAD_PREFIX, origin: 'default' };
}

/**
 * @returns {{kind:'newer'|'rebuilt'|'latest'|'disabled'|'error', version?:string,
 *            build?:number, notes?:string, downloadUrl?:string, message?:string}}
 */
export async function checkForUpdate({ localVersion, localBuild, source, fetchImpl }) {
  if (!source?.url) return { kind: 'disabled' };

  const doFetch = fetchImpl || globalThis.fetch;
  // CDN 会缓存，加个时间戳绕过去。清单很小，每次都取新的也无所谓。
  let u;
  try { u = new URL(source.url); }
  catch { return { kind: 'error', message: '更新源地址不合法' }; }
  u.searchParams.set('t', String(Date.now()));

  // 网络这一段单独兜。连不上和「清单内容不合法」是两回事，报错要分得开，
  // 不然界面上只会显示一句 fetch failed，看不出是网络还是清单坏了。
  let j = null;
  let lastErr = null;
  const candidates = candidateUrls(u.toString());
  for (const target of candidates) {
    try {
      j = await fetchManifestJson(target, doFetch);
      break;
    } catch (e) {
      // 4xx 是地址问题，换入口也一样，直接报，别再折腾别的镜像
      if (e && e.status && e.status < 500) {
        return { kind: 'error', message: describeFetchError(e, source.url) };
      }
      lastErr = e;
    }
  }
  if (!j) return { kind: 'error', message: describeFetchError(lastErr, source.url, candidates.length) };

  try {
    const remoteVersion = typeof j.version === 'string' ? j.version.trim() : '';
    if (!/^\d+\.\d+\.\d+$/.test(remoteVersion)) throw new Error('清单里的 version 不合法');
    const remoteBuild = integerField(j.build ?? 0, '清单里的 build');

    const cmp = compareSemver(remoteVersion, localVersion);
    const kind = cmp > 0 ? 'newer' : cmp === 0 && remoteBuild > localBuild ? 'rebuilt' : 'latest';
    if (kind === 'latest') return { kind, version: localVersion, build: localBuild };

    const notes = j.notes?.zh || j.notes?.en || '';
    const downloadUrl = pinnedAsset(j.downloads?.windows ?? j.download_url, remoteVersion, 'setup', source);
    const zipUrl = pinnedAsset(j.downloads?.windowsZip, remoteVersion, 'zip', source);
    if (!downloadUrl && !zipUrl) throw new Error('更新清单没有可信的下载附件');
    const sha256 = downloadUrl ? shaField(j.sha256, '安装包') : '';
    const size = downloadUrl ? integerField(j.size, '安装包大小', 1) : 0;
    const sha256Zip = zipUrl ? shaField(j.sha256Zip, '绿色包') : '';
    const sizeZip = zipUrl ? integerField(j.sizeZip, '绿色包大小', 1) : 0;
    return { kind, version: remoteVersion, build: remoteBuild, notes, downloadUrl, zipUrl, sha256, size, sha256Zip, sizeZip };
  } catch (e) {
    return { kind: 'error', message: e.message || String(e) };
  }
}

// 验证下载完成之后的确切普通文件；从文件描述符流式复算，不信任此前状态或文件名。
export function verifyUpdateFile({ file, expectedSha256, expectedSize, expectMagic = 'MZ' }) {
  const digest = shaField(expectedSha256, '更新附件');
  const size = integerField(expectedSize, '更新附件大小', 1);
  if (!['MZ', 'PK'].includes(expectMagic)) throw new Error('更新附件类型不合法');
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== size) throw new Error('更新附件路径或大小不符');
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size !== size) throw new Error('更新附件大小不符');
    const h = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytes = 0;
    let head = '';
    for (;;) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      if (!bytes) head = buffer.subarray(0, Math.min(2, n)).toString('ascii');
      h.update(buffer.subarray(0, n));
      bytes += n;
      if (bytes > size) throw new Error('更新附件大小不符');
    }
    if (bytes !== size || fs.fstatSync(fd).size !== size || h.digest('hex') !== digest) {
      throw new Error('安装包校验不通过，文件不完整或被换过');
    }
    if (head !== expectMagic) throw new Error('下载到的不是预期的文件类型');
    return { file, bytes, sha256: digest };
  } finally { fs.closeSync(fd); }
}

/** 只把大小、SHA256、类型均匹配的附件落盘；强制校验并不是数字签名。 */
export async function downloadUpdate({ url, dest, expectedSha256, expectedSize, expectMagic = 'MZ', onProgress, fetchImpl }) {
  const digest = shaField(expectedSha256, '更新附件');
  const size = integerField(expectedSize, '更新附件大小', 1);
  if (!['MZ', 'PK'].includes(expectMagic)) throw new Error('更新附件类型不合法');
  const doFetch = fetchImpl || globalThis.fetch;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part-${crypto.randomUUID()}`;
  let fd = null;
  let ownedPart = false;
  let reader = null;
  try {
    const r = await doFetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!r.ok) throw new Error(`下载失败 ${r.status}`);
    if (!r.body) throw new Error('下载失败，响应里没有内容');
    reader = r.body.getReader();
    fd = fs.openSync(part, 'wx');
    ownedPart = true;
    const hash = crypto.createHash('sha256');
    let received = 0;
    let head = Buffer.alloc(0);
    // 手动读 reader 及分块写盘，保持 Electron 主进程原有流式下载路线。
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > size) throw new Error('更新附件大小超过清单');
      if (head.length < 2) head = Buffer.concat([head, Buffer.from(value.subarray(0, 2 - head.length))]);
      hash.update(value);
      for (let offset = 0; offset < value.length;) {
        const n = fs.writeSync(fd, value, offset, value.length - offset);
        if (n <= 0) throw new Error('更新附件写入失败');
        offset += n;
      }
      onProgress?.(Math.min(99, Math.round(received / size * 100)), received, size);
    }
    fs.closeSync(fd);
    fd = null;
    if (received !== size || fs.statSync(part).size !== size) throw new Error('更新附件大小不符');
    if (hash.digest('hex') !== digest) throw new Error('安装包校验不通过，文件不完整或被换过');
    if (head.toString('ascii') !== expectMagic) throw new Error('下载到的不是预期的文件类型');
    // 最终路径由当前更新事务确定，拒绝覆盖非普通文件。
    let existing = null;
    try { existing = fs.lstatSync(dest); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('更新附件落盘路径不合法');
    fs.renameSync(part, dest);
    return { file: dest, bytes: received, sha256: digest };
  } catch (e) {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
    if (reader) try { await reader.cancel(); } catch {}
    if (ownedPart) try { fs.unlinkSync(part); } catch {}
    throw e;
  }
}
