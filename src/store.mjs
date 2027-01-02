// 存储层。所有落盘动作只在这里发生，别的地方不许直接写 jsonl。
//
// 这里要防的事，按发生概率排：
// 1. 两个进程同时写同一个文件，行交错，JSON 解析崩
// 2. 写到一半断电或被杀，留下半行，后面整个文件读不动
// 3. 消息 id 撞车，前端按 id 去重时丢消息
// 4. agent 网络重试把同一条消息写两遍
// 5. 游标被两个进程同时改，读到一半丢一半
// 6. 某个 agent 死循环刷屏，把文件写爆
// 7. 端口被别的程序占了，客户端连不上

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const NAME_RE = /^[A-Za-z0-9_-]+$/;
const PROJECT_DIR_MAX = 120;
const MAX_BODY = 20000;
const MAX_MENTIONS = 200;
const MAX_FILES = 20;
const TYPES = new Set(['post', 'ask', 'answer', 'notice', 'handoff']);
const DEDUPE_CAP = 800;
const TAIL_SCAN = 300;

// 主频道。所有 agent 天然是它的成员，不用拉，也移不出去。
export const MAIN_PROJECT = 'general';

// @全体 的几种写法。all / everyone / here 跟名字一样是纯 ASCII，所以要有保留字，
// 不然真有人叫 all，@all 就不知道该喊一个人还是喊所有人。这里定死：喊所有人。
//
// 中文只认「全体成员」，不认「全体」：后者是前者的前缀，两种都收的话
// @全体成员 会被当成 @全体 + 「成员」，谁看都别扭。要喊人就写全。
const ALL_TOKENS = new Set(['all', 'everyone', 'here']);
const ALL_WORDS = ['全体成员'];
export const RESERVED_NAMES = new Set([...ALL_TOKENS, ...ALL_WORDS]);

const pad = (n) => String(n).padStart(2, '0');

export function nowIso() {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

export function isValidName(n) {
  return typeof n === 'string' && n.length > 0 && n.length <= 64 && NAME_RE.test(n);
}

// 频道名受消息文件、CLI 和旧协议约束，只能用 ASCII 标识；但频道绑定的是文件系统
// 项目目录，不能套用同一规则，否则中文项目目录无法关联。这里只要求它是单个合法段。
export function isValidProjectDirName(n) {
  if (typeof n !== 'string') return false;
  const d = n.trim();
  if (!d || d.length > PROJECT_DIR_MAX || d === '.' || d === '..' || d.startsWith('.')) return false;
  if (d.includes('/') || d.includes('\\') || path.basename(d) !== d) return false;
  if (/[<>:"|?*\0-\u001f]/.test(d)) return false;
  if (/[ .]$/.test(d)) return false;
  return true;
}

// 消息 ts（带偏移的 ISO）-> 运行机器本地日期 YYYY-MM-DD。
// 日期分隔线、按日定位都按浏览者本地日历，而不是写入时的字符串日期。
export function localDateOf(ts) {
  const t = Date.parse(ts);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 正文里有没有 @全体
export function mentionsAllIn(body) {
  const s = String(body ?? '');
  if (ALL_WORDS.some((w) => s.includes('@' + w))) return true;
  return /@(all|everyone|here)(?![A-Za-z0-9_-])/i.test(s);
}

// ---------- 文件路径引用 ----------
//
// 契约（2026-10-26 与 codex / workbuddy 在 web 频道定稿，改这个函数之前先把这段读完）：
//
// 1. 两类结果分开：`files` 只放已确认的引用，`fileCandidates` 放解析不确定的。
//    候选不进 msg.files、不进 hooks 的 AGENT_CHAT_FILES、不渲染成可点链接 ——
//    只标「待确认」。把不确定性藏起来比漏收更坏。
// 2. 显式分隔优先：反引号、双引号、单引号、尖括号里的内容全量取，不再套启发式。
//    正文其余部分走裸式。路径里有空格或 ASCII/CJK 交界，自己加引号，机器不猜。
// 3. CJK 边界不可词法判定。E:\docs\report最终版.txt 和 E:\codex\webapi我建立了文件夹
//    在字符层面同形：前者截断得到不存在的路径，后者全量取得到真污染。
//    所以不猜 —— 出候选 + alternatives，交给展示层标待确认。
//    唯一确定的规则：CJK 紧跟 \ 或 / 才并入路径（E:\图片\raw 保住），
//    紧跟 ASCII 字母数字就截断并标 ambiguous。
// 4. 行号 :123 / :123-456 在去引号之后解析。
// 5. 去重按 path|line|lineEnd 三元组；同一引用多次出现，occurrences 全部保留，
//    区间用 JS UTF-16 下标、start 含 end 不含。
// 6. 大小写折叠只用于归组，且只声明支持「大小写不敏感」的路径语义。
//    大小写敏感卷是已知限制，不声称已兜底 —— existsSync 只能证明两个拼写都存在，
//    证明不了是同一个文件。打开文件按 occurrence.raw 的字面拼写走，不按归组后的 path。
//
// 盘符前面不能紧跟英文字母。不加这个约束，正文里贴的 https://302ai.cn/x
// 会从 s:// 开始匹配上，被当成盘符路径收进 msg.files。
// 前面是中文或者空白都照旧认，所以「文件在E:\codex\a.mjs」不受影响。

// 显式分隔区。前两种的字符在 Windows 文件名里非法，所以第一个闭合符就是终点。
// 后两种（' 和 `）是合法文件名字符，闭合符后面必须跟分隔符才算闭合，
// 否则 'E:\it's\c.txt' 会在 it 后面那个撇号处提前截断。
const QUOTES = [
  { open: '"', close: '"', strict: true },
  { open: '<', close: '>', strict: true },
  { open: "'", close: "'", strict: false },
  { open: '`', close: '`', strict: false },
];
const SEP_AFTER_QUOTE = /[\s，。；：！？、（）【】「」『』《》…,;:!?)\]}>|]/;
const BARE_STOP = /[\s"'`<>|*?\n，。；：！？、（）【】「」『』《》…]/;
// 尾冒号也算标点：`E:\a.txt:` 是打字带出来的，不是行号。:123 这种带数字的不会被剥。
const TRAIL_PUNCT = '.,;!?:)]}>、。，；：！？」』】…';

// 裸路径起点：盘符，或 UNC（\\?\、\\.\、\\server\share）。
// 前面不能紧跟字母数字（否则 https:// 里的 s:// 会被当成盘符），
// 也不能紧跟斜杠或反斜杠（否则 UNC 的第二段会被再收一次）。
const PATH_START_RE = /(?<![A-Za-z0-9\\/])(?:[A-Za-z]:[\\/]|\\\\[?.]\\|\\\\[A-Za-z0-9._$-]+\\)/g;

function isCJK(ch) {
  const c = ch.codePointAt(0);
  return (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff)
    || (c >= 0x20000 && c <= 0x3ffff);
}

// 折叠重复反斜杠，但 UNC 前缀区（\\?\ / \\.\ / \\server\share）里的双反斜杠要保住。
// 不保的话 \\server\share 会被折成 \server\share，直接打不开。
function normalizePath(p) {
  const u = /^(\\\\[?.]\\)/.exec(p) || /^(\\\\[^\\]+\\[^\\]+)/.exec(p);
  const prefix = u ? u[0] : '';
  const rest = u ? p.slice(prefix.length) : p;
  return prefix + rest.replace(/\\\\/g, '\\');
}

// 归组键专用。盘符大写、其余小写、斜杠统一成反斜杠。只用于去重，不进输出。
function foldKey(p) {
  const s = String(p).replace(/\//g, '\\');
  return /^[A-Za-z]:/.test(s) ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s.toLowerCase();
}

// 从裸式起点往后吃到不能吃为止，同时记下 CJK 紧跟 ASCII 的截断点。
function readPathAt(text, start) {
  let i = start;
  let cutAt = -1;
  while (i < text.length) {
    const ch = text[i];
    if (BARE_STOP.test(ch)) break;
    if (isCJK(ch)) {
      const prev = i > start ? text[i - 1] : '';
      if (prev === '\\' || prev === '/') { i += 1; continue; }
      if (cutAt < 0 && /[A-Za-z0-9_]/.test(prev)) cutAt = i;
      i += 1;
      continue;
    }
    i += 1;
  }
  return { end: i, cutAt };
}

// 把一段候选文本解析成 {path, line, lineEnd, raw}。不是绝对路径就返回 null。
function parseOne(token) {
  let raw = String(token).trim();
  while (raw.length > 3) {
    const c = raw[raw.length - 1];
    if (TRAIL_PUNCT.includes(c)) { raw = raw.slice(0, -1); continue; }
    break;
  }
  if (raw.length < 4) return null;

  let file = raw;
  let line = null;
  let lineEnd = null;
  const lm = raw.match(/^(.*?):(\d+)(?:-(\d+))?$/);
  if (lm && lm[1].length > 3) {
    file = lm[1];
    line = Number(lm[2]);
    lineEnd = lm[3] ? Number(lm[3]) : null;
  }
  if (!/^(?:[A-Za-z]:[\\/]|\\\\)/.test(file)) return null;
  return { path: normalizePath(file), line, lineEnd, raw };
}

// 返回 { files, candidates }。files 是已确认的，candidates 是要展示层标待确认的。
export function parseFileRefs(body) {
  const text = String(body ?? '');
  const files = [];
  const candidates = [];
  const byKey = new Map();
  const candByKey = new Map();
  const masked = text.split('');

  const pushFile = (parsed, quoted, start, end) => {
    const key = `${foldKey(parsed.path)}|${parsed.line ?? ''}|${parsed.lineEnd ?? ''}`;
    let e = byKey.get(key);
    if (!e) {
      e = { path: parsed.path, line: parsed.line, lineEnd: parsed.lineEnd, raw: parsed.raw, quoted, occurrences: [] };
      byKey.set(key, e);
      files.push(e);
    }
    e.occurrences.push({ start, end, line: parsed.line, lineEnd: parsed.lineEnd, raw: parsed.raw, quoted });
  };

  const pushCand = (alts, parsed, raw, reason, start, end) => {
    const uniq = [...new Set(alts.filter(Boolean))];
    if (!uniq.length) return;
    // candidatePath 可能是空串，不能当去重键，用 alternatives 拼。
    const key = `${uniq.map(foldKey).join('\u0001')}|${parsed?.line ?? ''}|${parsed?.lineEnd ?? ''}`;
    let e = candByKey.get(key);
    if (!e) {
      e = {
        candidatePath: uniq[0] || null,
        alternatives: uniq,
        reason,
        raw,
        line: parsed?.line ?? null,
        lineEnd: parsed?.lineEnd ?? null,
        occurrences: [],
      };
      candByKey.set(key, e);
      candidates.push(e);
    }
    e.occurrences.push({ start, end, raw, line: parsed?.line ?? null, lineEnd: parsed?.lineEnd ?? null });
  };

  // 第一遍：显式分隔区。
  const ranges = [];
  for (const q of QUOTES) {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf(q.open, i);
      if (open < 0) break;
      let close = -1;
      for (let j = open + 1; j < text.length; j++) {
        if (text[j] !== q.close) continue;
        if (q.strict) { close = j; break; }
        const nxt = text[j + 1];
        if (nxt === undefined || SEP_AFTER_QUOTE.test(nxt)) { close = j; break; }
      }
      if (close < 0) {
        ranges.push({ start: open, end: text.length, terminated: false, inner: text.slice(open + 1) });
        break;
      }
      ranges.push({ start: open, end: close + 1, terminated: true, inner: text.slice(open + 1, close) });
      i = close + 1;
    }
  }
  // 嵌套（比如 `"E:\a.txt"`）只认最外层，内层的引号字符在处理时剥掉。
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const r of ranges) {
    if (kept.length && r.start < kept[kept.length - 1].end) continue;
    kept.push(r);
  }

  for (const r of kept) {
    for (let k = r.start; k < r.end; k++) masked[k] = ' ';
    let inner = r.inner;
    const QCH = '"\'<>`';
    while (inner.length && QCH.includes(inner[0])) inner = inner.slice(1);
    while (inner.length && QCH.includes(inner[inner.length - 1])) inner = inner.slice(0, -1);
    inner = inner.trim();
    const rawSpan = text.slice(r.start, r.end);
    if (!r.terminated) {
      // 缺闭合：区间内不做裸式回退，只出候选，让人自己补引号。
      const p = parseOne(inner);
      pushCand(p ? [p.path] : [inner], p, rawSpan, 'unterminated-quote', r.start, r.end);
      continue;
    }
    const parsed = parseOne(inner);
    if (parsed) pushFile(parsed, true, r.start, r.end);
  }

  // 第二遍：裸式。引号区已经抹成空格，不会重复收。
  const bare = masked.join('');
  for (const m of bare.matchAll(PATH_START_RE)) {
    const start = m.index;
    // \\?\ 前缀里的 ? 是 BARE_STOP 里的字符，直接扫会当场截断，
    // 所以跳过前缀从设备路径本体开始吃。\\.\ 不受影响（. 不是停止符）。
    const afterPrefix = /^\\\\\?\\/.test(m[0]) ? start + 4 : start;
    const { end, cutAt } = readPathAt(bare, afterPrefix);
    if (end <= start) continue;
    const full = bare.slice(start, end);
    const fullParsed = parseOne(full);
    const cut = cutAt > start ? bare.slice(start, cutAt) : null;
    const cutParsed = cut ? parseOne(cut) : null;
    if (cutParsed) {
      // 两种形态都像真路径，词法上分不出来 —— 出候选，不往 files 里塞。
      const alts = [cutParsed.path, fullParsed ? fullParsed.path : null];
      pushCand(alts, cutParsed, full, 'cjk-ascii-boundary', start, start + cutParsed.raw.length);
      continue;
    }
    if (fullParsed) {
      pushFile(fullParsed, false, start, start + fullParsed.raw.length);
    }
  }

  // 候选的 alternatives 里出现某条已确认的 path，就丢掉这个候选（与正文先后无关）。
  const confirmed = new Set(files.map((f) => foldKey(f.path)));
  const keptCands = candidates.filter((c) => !c.alternatives.some((a) => confirmed.has(foldKey(a))));

  return {
    files: files.slice(0, MAX_FILES),
    candidates: keptCands.slice(0, MAX_FILES),
  };
}

// 读接口的 files 装饰。纯函数，绝不写盘 —— 派生只用于展示，
// 不回放 hooks、不参与 inbox 命中、不改变游标。
//
// 四条不变量：
// 1. source === null ⟺ files === null，不是 []。[] 表示「校验过，确实没有文件」，
//    null 表示「无法校验，不要消费」。用 [] 冒充会让调用方以为读过。
// 2. source === 'stored' → degraded === false。
// 3. degraded === true → source === 'derived'。
// 4. source === null → degraded === false（unsupported 不是降级）。
//
// 版本判定只看字段是否存在，禁用 ?? 1 / || 1 / if (v) / Number.isInteger(v || 0) 这四种写法：
// 它们会把 null / false / 0 判成 1，而这三个值都该落到 unsupported。
export function decorateFiles(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  const body = String(rec.body ?? '');

  if (!Object.prototype.hasOwnProperty.call(rec, 'filesVersion')) {
    // v1：老记录。files 是旧结构，读时按新契约重新解析并标 derived。
    const d = parseFileRefs(body);
    rec.files = d.files;
    rec.fileCandidates = d.candidates;
    rec.filesMeta = { version: 1, source: 'derived', degraded: false, reasons: [] };
    return rec;
  }

  const v = rec.filesVersion;
  if (v === 2) {
    const okShape = rec.files === null || (Array.isArray(rec.files) && rec.files.every((f) => (
      f && typeof f.path === 'string' && Array.isArray(f.occurrences)
      && f.occurrences.every((o) => o && Number.isInteger(o.start) && Number.isInteger(o.end)
        && o.start >= 0 && o.end <= body.length && o.start <= o.end
        && typeof o.raw === 'string' && body.slice(o.start, o.end).includes(o.raw.replace(/:\d+(?:-\d+)?$/, '')))
    )));
    if (okShape) {
      rec.filesMeta = { version: 2, source: 'stored', degraded: false, reasons: [] };
      return rec;
    }
    // v2 但区间对不上原文：降级为派生，明确标 degraded，不冒充原样 v2。
    const d = parseFileRefs(body);
    rec.files = d.files;
    rec.fileCandidates = d.candidates;
    rec.filesMeta = { version: 2, source: 'derived', degraded: true, reasons: ['occurrence-range-mismatch'] };
    return rec;
  }

  // 显式未知或非法：不回落 v1、不派生、不写回。
  rec.files = null;
  rec.fileCandidates = null;
  rec.filesMeta = {
    version: null,
    source: null,
    degraded: false,
    reasons: [`unsupported-version:${v === null ? 'null' : typeof v}:${JSON.stringify(v)}`],
  };
  return rec;
}

// 解析 @。allNames 是当前所有 agent 的名字，@全体 的时候要展开成具体的人，
// 这样收件箱、hooks 都不用为「全体」再写一套逻辑。
export function parseMentions(body, allNames = []) {
  const s = String(body ?? '');
  const out = [];
  const seen = new Set();
  const push = (n) => {
    if (!n || seen.has(n) || RESERVED_NAMES.has(n)) return;
    seen.add(n);
    out.push(n);
  };

  if (mentionsAllIn(s)) for (const n of allNames) push(n);

  for (const m of s.matchAll(/@([A-Za-z0-9_-]{1,64})/g)) {
    if (ALL_TOKENS.has(m[1].toLowerCase())) continue;
    push(m[1]);
    if (out.length >= MAX_MENTIONS) break;
  }
  return out;
}

// 原子写 JSON：先写临时文件再改名。改名在 Windows 上是替换语义，不会留半个文件。
export function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

// Passive consumers read only complete UTF-8 JSONL records. A partial external append
// may become a valid message later; observing it must not truncate or mark it repaired.
export function* completeJsonlRows(bytes) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let start = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(0x0a, start);
    if (end < 0) return;
    const line = bytes.subarray(start, end);
    start = end + 1;
    if (!line.length) continue;
    try {
      const m = JSON.parse(decoder.decode(line));
      if (m && typeof m === 'object' && !Array.isArray(m)) yield m;
    } catch { /* Skip this malformed line without altering the source. */ }
  }
}

export function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number') return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.instanceId = crypto.randomBytes(4).toString('hex');
    this.runtimeFile = path.join(dir, '_runtime.json');
    this.registryFile = path.join(dir, 'agents.json');
    // 频道元数据：这个频道绑了哪个项目目录、一句话说明。
    // 跟 agents.json 分开存，各管各的，坏一个不影响另一个。
    this.channelsFile = path.join(dir, 'channels.json');
    this.cursorsDir = path.join(dir, 'cursors');
    this.corruptLog = path.join(dir, '_corrupt.log');
    this._repaired = new Set();
    this._seq = 0;
    this._dedupe = new Map();
    this._rate = new Map();
    this._reg = null;
    this._channels = null;
    this._projectNameIndex = null;
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(this.cursorsDir, { recursive: true });
    this._warmDedupe();
  }

  // ---------- 路径 ----------

  projectPath(project) {
    if (!isValidName(project)) throw new Error('project 只能用字母、数字、下划线、连字符，最长 64');
    return path.join(this.dir, `${project}.jsonl`);
  }

  // 频道标识对外仍保留创建时的大小写显示拼写（例如 LifeLink），但协议匹配统一
  // 按 ASCII 大小写不敏感处理。外部 Agent 常把频道名折叠成小写后再调加入/消息接口，
  // 因此所有入口都应先解析回本机已有频道的规范拼写，而不是把 lifelink 当成新频道。
  static sameProjectName(a, b) {
    return typeof a === 'string' && typeof b === 'string'
      && a.toLowerCase() === b.toLowerCase();
  }

  _projectRefMatches(value, project) {
    return Store.sameProjectName(value, project);
  }

  _hasProjectRef(list, project) {
    return Array.isArray(list)
      && list.some((x) => this._projectRefMatches(x, project));
  }

  _addProjectRef(list, project, { cap = 100 } = {}) {
    if (!Array.isArray(list) || !isValidName(project)) return false;
    const lower = project.toLowerCase();
    const index = list.findIndex((x) => String(x).toLowerCase() === lower);
    if (index >= 0) {
      if (list[index] !== project) {
        list[index] = project;
        return true;
      }
      return false;
    }
    list.push(project);
    if (cap && list.length > cap) list.splice(0, list.length - cap);
    return true;
  }

  _dropProjectRef(list, project) {
    if (!Array.isArray(list)) return false;
    const lower = project.toLowerCase();
    const next = list.filter((x) => String(x).toLowerCase() !== lower);
    const changed = next.length !== list.length;
    if (changed) list.length = 0, list.push(...next);
    return changed;
  }

  _invalidateProjectNameIndex() {
    this._projectNameIndex = null;
  }

  _buildProjectNameIndex() {
    const entries = new Map();
    const add = (name) => {
      if (!isValidName(name)) return;
      const lower = name.toLowerCase();
      if (!entries.has(lower)) entries.set(lower, []);
      const bucket = entries.get(lower);
      if (!bucket.includes(name)) bucket.push(name);
    };

    for (const name of Object.keys(this.channels())) add(name);
    try {
      for (const file of fs.readdirSync(this.dir)) {
        if (file.endsWith('.jsonl')) add(file.slice(0, -6));
      }
    } catch { /* 目录暂时不可读时按未命中处理，调用方仍有原校验/报错 */ }

    this._projectNameIndex = entries;
    return entries;
  }

  resolveProjectName(name) {
    if (!isValidName(name)) throw new Error('project 只能用字母、数字、下划线、连字符，最长 64');

    const lower = name.toLowerCase();
    const exactChannel = Object.keys(this.channels()).find((x) => x === name);
    if (exactChannel) return exactChannel;

    const index = this._projectNameIndex || this._buildProjectNameIndex();
    const candidates = index.get(lower);
    if (candidates && candidates.length) {
      if (candidates.includes(name)) return name;
      if (candidates.length === 1) return candidates[0];
      const err = new Error(`频道名 ${name} 存在大小写冲突，无法唯一解析`);
      err.code = 'PROJECT_CASE_AMBIGUOUS';
      throw err;
    }
    return name;
  }

  // ---------- 自愈 ----------

  // 文件尾部如果残留半行（写一半被杀），截到最后一个换行符。
  // 只做一次，结果缓存在内存里，别每次都读全文件。
  repairFile(file) {
    if (this._repaired.has(file)) return;
    this._repaired.add(file);
    if (!fs.existsSync(file)) return;
    const size = fs.statSync(file).size;
    if (size === 0) return;
    const buf = fs.readFileSync(file);
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl === buf.length - 1) return;
    const cut = lastNl < 0 ? 0 : lastNl + 1;
    const lost = buf.subarray(cut).toString('utf8');
    try {
      fs.appendFileSync(this.corruptLog,
        `[${nowIso()}] ${path.basename(file)} 尾部残缺 ${buf.length - cut} 字节，已截断。内容：${JSON.stringify(lost.slice(0, 300))}\n`,
        'utf8');
    } catch {}
    fs.truncateSync(file, cut);
  }

  // ---------- 读 ----------

  readAll(project, { passive = false } = {}) {
    const canonical = this.resolveProjectName(project);
    const file = this.projectPath(canonical);
    if (!fs.existsSync(file)) return [];
    if (!passive) this.repairFile(file);
    const out = passive ? [...completeJsonlRows(fs.readFileSync(file))] : [];
    let bad = 0;
    if (!passive) for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch { bad += 1; }
    }
    if (bad) {
      try {
        fs.appendFileSync(this.corruptLog, `[${nowIso()}] ${canonical}.jsonl 有 ${bad} 行解析失败，已跳过（文件未改动）\n`, 'utf8');
      } catch {}
    }
    // 老消息写的时候还没 fromId 字段。读的时候按 from 去注册表补，不动磁盘上的行。
    // id 跟名字绑，reset 也不换 id，所以这样补是准的。
    const rawRegistry = passive ? this._reg || readJsonSafe(this.registryFile, {}) : this.registry();
    const reg = rawRegistry && typeof rawRegistry === 'object' ? rawRegistry : {};
    for (const m of out) {
      if (!m.fromId && m.from && reg[m.from]) m.fromId = reg[m.from].id;
      // 读时装饰 files：v2 原样用、v1 重新解析标 derived、未知版本标 unsupported。
      // 纯内存派生，不写盘 —— 派生只用于展示，不回放 hooks、不参与 inbox 命中。
      decorateFiles(m);
    }
    return out;
  }

  readMessages(project, { since, limit } = {}) {
    const all = this.readAll(project);
    let start = 0;
    if (since) {
      const idx = all.findIndex((m) => m.id === since);
      start = idx >= 0 ? idx + 1 : 0;
    }
    const n = Math.min(Math.max(Number(limit) || 500, 1), 2000);
    // 带 since 是往前翻新消息，从头切；不带 since 是「看这个频道最近的样子」，
    // 要切尾巴。以前一律从头切，频道超过 limit 条之后，界面拿到的永远是最旧的那批，
    // 最新的消息反而看不见，未读也算不清（总数减加载条数，差额永远清不掉）。
    if (!since) return all.slice(Math.max(0, all.length - n));
    return all.slice(start, start + n);
  }

  // 定位到某条消息（或某个本地日期的第一条），返回它前后各若干条。
  // 搜索结果点击跳转用：目标可能不在最近 500 条里，不能只靠 readMessages 的尾巴。
  readAround(project, { id = null, date = null, before = 15, after = 15 } = {}) {
    const all = this.readAll(project);
    const clampN = (v, d) => {
      const n = Number(v);
      return Math.min(Math.max(Number.isFinite(n) ? n : d, 0), 200);
    };
    const b = clampN(before, 15);
    const a = clampN(after, 15);

    let idx = -1;
    if (id) {
      idx = all.findIndex((m) => m.id === id);
    } else if (date) {
      // 按本地日期匹配（与搜索索引 date 列同一口径：先转绝对毫秒再取本地年月日）。
      idx = all.findIndex((m) => localDateOf(m.ts) === date);
    }

    if (idx < 0) {
      return {
        messages: [], index: -1, total: all.length, targetId: id || null,
        hasEarlier: false, hasLater: false, oldestId: null, newestId: null,
      };
    }

    const start = Math.max(0, idx - b);
    const end = Math.min(all.length, idx + a + 1);
    const messages = all.slice(start, end);
    return {
      messages,
      index: idx - start, // 目标在返回窗口内的下标
      total: all.length,
      targetId: all[idx].id,
      hasEarlier: start > 0,
      hasLater: end < all.length,
      oldestId: messages[0] ? messages[0].id : null,
      newestId: messages[messages.length - 1] ? messages[messages.length - 1].id : null,
    };
  }

  // 向上翻历史：取 beforeId 之前（不含它）的 limit 条，按时间正序返回。
  // 前端把这些消息前插到当前列表，并以 oldestId 作为下一次的 before 游标。
  readHistory(project, { beforeId = null, limit = 50 } = {}) {
    const all = this.readAll(project);
    const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
    let end = all.length;
    if (beforeId) {
      const idx = all.findIndex((m) => m.id === beforeId);
      if (idx >= 0) end = idx;
    }
    const start = Math.max(0, end - n);
    const messages = all.slice(start, end);
    return {
      messages,
      hasEarlier: start > 0,
      oldestId: messages[0] ? messages[0].id : null,
    };
  }

  // ---------- 频道元数据 ----------
  //
  // 光有频道名看不出这个频道是干什么的，所以允许给频道绑一个项目目录，
  // 再写一句说明。存在 channels.json，跟消息文件分开。
  //
  // 老频道没有这一项，读出来是空对象，界面就不显示描述，不影响使用。

  channels() {
    if (this._channels) return this._channels;
    const raw = readJsonSafe(this.channelsFile, {});
    const out = {};
    for (const [name, v] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      if (!isValidName(name) || !v || typeof v !== 'object') continue;
      out[name] = {
        dir: typeof v.dir === 'string' && isValidProjectDirName(v.dir) ? v.dir.trim() : null,
        title: typeof v.title === 'string' ? v.title.slice(0, 120) : '',
        note: typeof v.note === 'string' ? v.note.slice(0, 300) : '',
        boundAt: typeof v.boundAt === 'string' ? v.boundAt : null,
        boundBy: typeof v.boundBy === 'string' ? v.boundBy : null,
      };
    }
    this._channels = out;
    return out;
  }

  channelOf(name) {
    const canonical = this.resolveProjectName(name);
    return this.channels()[canonical] || { dir: null, title: '', note: '', boundAt: null, boundBy: null };
  }

  setChannelMeta(name, patch = {}, { by = null } = {}) {
    if (!isValidName(name)) throw new Error('频道名只能用字母、数字、下划线、连字符');
    const canonical = this.resolveProjectName(name);
    const all = { ...this.channels() };
    const cur = all[canonical] || { dir: null, title: '', note: '', boundAt: null, boundBy: null };
    const next = { ...cur };

    if ('dir' in patch) {
      const d = patch.dir;
      if (d === null || d === '') {
        next.dir = null;
      } else if (isValidProjectDirName(String(d))) {
        next.dir = String(d).trim();
        next.boundAt = nowIso();
        next.boundBy = by || null;
      } else {
        throw new Error('要绑的项目目录必须是合法的单个文件夹名，不能包含路径分隔符或 ..');
      }
    }
    if ('title' in patch) next.title = String(patch.title ?? '').slice(0, 120);
    if ('note' in patch) next.note = String(patch.note ?? '').slice(0, 300);

    all[canonical] = next;
    this._channels = all;
    this._invalidateProjectNameIndex();
    writeJsonAtomic(this.channelsFile, all);
    return next;
  }

  listProjects() {
    let names = [];
    try {
      names = fs.readdirSync(this.dir)
        .filter((n) => n.endsWith('.jsonl'))
        .map((n) => n.slice(0, -6))
        .filter((n) => isValidName(n));
    } catch {
      return [];
    }
    // Channel metadata/refresh must never repair external partial appends.
    return names.map((name) => {
      const all = this.readAll(name, { passive: true });
      const last = all[all.length - 1] || null;
      const meta = this.channelOf(name);
      return {
        name,
        count: all.length,
        // 绑了项目的频道把元数据一起带上，界面靠它显示「这个频道是干什么的」
        dir: meta.dir,
        title: meta.title,
        note: meta.note,
        last: last ? { id: last.id, ts: last.ts, from: last.from, body: String(last.body).slice(0, 120) } : null,
      };
    }).sort((a, b) => String(b.last?.ts || '').localeCompare(String(a.last?.ts || '')));
  }

  inbox(agent, limit = 100, { unreadOnly = false } = {}) {
    if (!isValidName(agent)) throw new Error('agent 只能用字母、数字、下划线、连字符');
    const hits = [];
    for (const p of this.listProjects()) {
      // 老消息没有 mentions 字段，读的时候补解析一次。
      // @全体成员 按这条消息所在频道的成员展开，跟写消息时的口径一致。
      const channelMembers = this.membersOf(p.name).map((m) => m.name);
      for (const m of this.readAll(p.name)) {
        if (m.from === agent) continue;
        const ms = Array.isArray(m.mentions) ? m.mentions : parseMentions(m.body, channelMembers);
        if (ms.includes(agent)) hits.push({ project: p.name, ...m });
      }
    }
    // 只按时间排，同秒的保持读进来的顺序（Array.sort 是稳定的）。
    // 不能拿 id 当二级排序：id 里带发送者名字，跨 agent 同秒时字典序跟写入顺序不一致。
    hits.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));

    // 只看没读过的。收件箱游标是独立的一套，跟频道游标互不影响：
    // read 管某个频道读到哪，inbox 管 @ 我的读到哪。
    //
    // 切分点用「游标那条在 hits 里的位置」，而不是比 ts 大小。
    // 同一秒里可能有好几个人发言，ts 只精确到秒，比大小会把后发的判成已读。
    let list = hits;
    if (unreadOnly) {
      const cur = this.getInboxCursor(agent);
      if (cur && cur.lastId) {
        const at = hits.findIndex((m) => String(m.id) === String(cur.lastId));
        if (at >= 0) {
          list = hits.slice(at + 1);
        } else if (cur.lastTs) {
          // 游标那条已经被归档或者文件被清过，退回按时间比
          list = hits.filter((m) => String(m.ts) > String(cur.lastTs));
        }
      }
    }
    // 从头取，不取尾。以前是 slice(-N)，未读超过 N 条时窗口外的那些会被
    // 下一次 ack 直接跨过去，等于静默丢掉。从头取配上 ack 游标，多跑一次
    // 就能把剩下的接着处理完，一条都不会漏。
    const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
    return { messages: list.slice(0, n), total: list.length };
  }

  // ---------- 收件箱游标 ----------
  //
  // 存在 cursors/<名字>.json 里一个特殊键 __inbox 下，和频道游标放一起，
  // 但语义分开。频道游标记的是「这个频道我读到第几条」，收件箱游标记的是
  // 「@我的消息我处理到哪一条」。

  getInboxCursor(agent) {
    if (!isValidName(agent)) throw new Error('agent 只能用字母、数字、下划线、连字符');
    const cur = this.getCursor(agent);
    return cur && cur.__inbox ? cur.__inbox : null;
  }

  ackInbox(agent, msg) {
    if (!isValidName(agent)) throw new Error('agent 只能用字母、数字、下划线、连字符');
    if (!msg || !msg.id || !msg.ts) throw new Error('要传最后一条消息的 id 和 ts');
    const cur = this.getCursor(agent);
    const prev = cur.__inbox;
    // 只往前走，别被旧消息拉回去
    if (prev && String(prev.lastTs) > String(msg.ts)) return prev;
    if (prev && String(prev.lastTs) === String(msg.ts) && String(prev.lastId) > String(msg.id)) return prev;
    cur.__inbox = { lastId: String(msg.id), lastTs: String(msg.ts), at: nowIso() };
    writeJsonAtomic(this.cursorFile(agent), cur);
    return cur.__inbox;
  }

  // ---------- 写 ----------

  nextId(from) {
    this._seq = (this._seq + 1) % 1000000;
    const d = new Date();
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
      `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const tag = String(from).replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toLowerCase() || 'anon';
    return `${stamp}-${tag}-${this.instanceId.slice(0, 4)}${String(this._seq).padStart(3, '0')}`;
  }

  _warmDedupe() {
    for (const p of this.listProjects()) {
      const all = this.readAll(p.name);
      for (const m of all.slice(-TAIL_SCAN)) {
        if (m.ck) this._remember(m.ck, m);
      }
    }
  }

  _remember(ck, msg) {
    if (this._dedupe.has(ck)) this._dedupe.delete(ck);
    this._dedupe.set(ck, msg);
    while (this._dedupe.size > DEDUPE_CAP) {
      const oldest = this._dedupe.keys().next().value;
      this._dedupe.delete(oldest);
    }
  }

  _checkRate(from) {
    const now = Date.now();
    const win = (this._rate.get(from) || []).filter((t) => now - t < 60000);
    if (win.length >= 40) {
      const wait = Math.ceil((60000 - (now - win[0])) / 1000);
      const err = new Error(`发太快了，${from} 一分钟最多 40 条，${wait} 秒后再试`);
      err.code = 'RATE_LIMIT';
      err.retryAfter = wait;
      throw err;
    }
    win.push(now);
    this._rate.set(from, win);
  }

  post({ project, from, body, type = 'post', replyTo = null, clientKey = null, agentKey = null }) {
    if (!isValidName(project)) throw new Error('project 只能用字母、数字、下划线、连字符');
    project = this.resolveProjectName(project);
    if (!isValidName(from)) throw new Error('from 只能用字母、数字、下划线、连字符，别用中文名');
    let text = String(body ?? '').trim();
    if (!text) throw new Error('body 不能为空');
    if (text.length > MAX_BODY) throw new Error(`body 太长，最多 ${MAX_BODY} 字`);
    const t = TYPES.has(type) ? type : 'post';

    // 名字被锁了就得带对的 key，否则等于谁都能冒充
    const check = this.verifyAgent(from, agentKey);
    if (!check.ok) {
      const err = new Error(
        `名字 ${from} 已经被占用了（id ${check.agent.id}，首次接入 ${String(check.agent.createdAt).slice(0, 16)}）。` +
        `换个名字，或者把当初注册拿到的 key 带上。`,
      );
      err.code = 'NAME_TAKEN';
      err.agentId = check.agent.id;
      throw err;
    }

    // 同一个 clientKey 重复提交，返回上一次的结果，不重复落盘。
    // agent 超时重试的时候靠这个。
    const ck = clientKey ? `${from}:${String(clientKey).slice(0, 120)}` : null;
    if (ck && this._dedupe.has(ck)) {
      const prev = this._dedupe.get(ck);
      return { msg: prev, deduped: true, agent: null, agentKey: null };
    }

    this._checkRate(from);

    const ts = nowIso();
    // 先确定身份拿到 id（第一次接入会顺手锁定并签发 key），消息里要记 fromId
    const { agent, issuedKey } = this.touchAgent(from, project, ts, agentKey);

    // @全体成员 展开的是这个频道的成员，不是整个注册表。
    // 用全量注册表的话，在 lumedit 里喊一声会把 general 和别的频道的人一起喊进来，
    // 那不是「全体成员」，那是「全站广播」，还顺带把人拽进本频道的收件箱。
    // general 是主频道，它的成员本来就是全部人，所以在 general 里 @全体成员 仍然是全员。
    const channelMembers = this.membersOf(project).map((m) => m.name);
    const recipients = () => parseMentions(text, channelMembers.filter((n) => n !== from));

    // 回复必须让原发送者真正收到。replyTo 只在当前频道内解析，不能拿另一频道的
    // 消息 id 把陌生人带进来；回复自己也不把自己塞进收件人。
    let autoReplyMention = false;
    if (replyTo) {
      const original = this.readAll(project).find((m) => m.id === replyTo);
      if (original?.from && original.from !== from && !recipients().includes(original.from)) {
        text = `@${original.from} ${text}`;
        autoReplyMention = true;
      }
    }

    // 没有显式收件人时，消息仍是普通频道消息：不改写正文、不补 @全体、不制造收件箱提及。
    // 频道历史对所有成员可见；“被 @”与“能读到频道”是两件事。需要派工时发送者显式 @，
    // 或由回复关系补 @。历史 autoAll=true 消息保持原样，不批量迁移。

    // 解析放在这里，因为上面可能改写 text（回复补 @收件人），
    // 用改写前的正文解析，files 的 occurrence 区间就跟落盘的 body 对不上。
    const refs = parseFileRefs(text);

    const msg = {
      id: this.nextId(from),
      ts,
      project,
      from,
      fromId: agent.id,
      type: t,
      body: text,
      mentions: parseMentions(text, channelMembers.filter((n) => n !== from)),
      mentionsAll: mentionsAllIn(text),
      // files 只放已确认的引用，fileCandidates 放解析不确定的。
      // filesVersion 落盘，读的时候才知道这条消息是按哪版契约写的。
      // 老消息没有这个字段，读接口会重新解析并标 source: 'derived'。
      filesVersion: 2,
      files: refs.files,
      fileCandidates: refs.candidates,
      replyTo: replyTo || null,
      // autoAll 仅为兼容旧字段保留；R7 起系统不再把无收件人消息标记为自动全体。
      // 显式 @全体仍由 mentionsAll/mentions 表达，回复补 @ 用 autoReply 标记。
      autoReply: autoReplyMention,
      autoAll: false,
      ck,
    };

    const file = this.projectPath(project);
    this.repairFile(file);
    // appendFileSync 以 O_APPEND 打开，一次 write 一行。Node 单线程 + 同步写，
    // 同进程内天然串行。跨进程靠 _runtime.json 的独占锁挡住，见 lock.mjs。
    fs.appendFileSync(file, JSON.stringify(msg) + '\n', 'utf8');

    // 落盘之后才装饰。顺序不能反：decorateFiles 会往 msg 上挂 filesMeta，
    // 而 filesMeta 是派生数据，不该进 jsonl —— 先写盘再装饰，磁盘上就只有
    // filesVersion / files / fileCandidates 三个原始字段。
    //
    // 为什么写侧也要装饰：hooks.fire 拿的是这里返回的 msg 对象，
    // 它要按 filesMeta.source 判断「这份清单能不能信」。不装饰的话
    // 载荷里的 filesMeta 永远是 null，hooks 里那条
    // 「source === null 就标 unverified」的判断就永远不生效。
    decorateFiles(msg);

    if (ck) this._remember(ck, msg);

    // 第一次接入会把新签发的 key 带出来，调用方存下来之后就不再有明文了
    return { msg, deduped: false, agent, agentKey: issuedKey };
  }

  // R5: explicit reports are small, silent channel events, not ordinary replies.
  // Strict parse avoids releasing a claim because a damaged history was silently skipped.
  _taskStatusRows(project, taskId) {
    const fail = (code, text) => { const e = new Error(text); e.code = code; throw e; };
    if (!isValidName(project) || typeof taskId !== 'string' || taskId.length > 128 || !taskId) fail('TASK_INPUT', 'Invalid channel or task reference');
    let canonical = this.resolveProjectName(project);
    let file = this.projectPath(canonical);
    // Legacy implicit post may create a file after the name index was cached.
    if (!fs.existsSync(file)) { this._invalidateProjectNameIndex(); canonical=this.resolveProjectName(project);file=this.projectPath(canonical); }
    if (!fs.existsSync(file)) fail('PROJECT_MISSING', 'Channel missing');
    if (fs.statSync(file).size > 16 * 1024 * 1024) fail('TASK_HISTORY_UNAVAILABLE', 'Channel exceeds status scan limit');
    const raw = fs.readFileSync(file, 'utf8');
    if (raw && !raw.endsWith('\n')) fail('TASK_HISTORY_UNAVAILABLE', 'Incomplete channel history');
    let rows;
    try { rows = raw.split('\n').filter(Boolean).map(JSON.parse); } catch { fail('TASK_HISTORY_UNAVAILABLE', 'Invalid channel history'); }
    if (!rows.every(m => m && typeof m === 'object' && typeof m.id === 'string')) fail('TASK_HISTORY_UNAVAILABLE', 'Invalid channel message');
    const task = rows.find(m => m.id === taskId && !m.taskStatus);
    if (!task) fail('TASK_MISSING', 'Task reference is not an existing ordinary message in this channel');
    return {canonical, file, rows, task};
  }

  taskStatus({project, taskId, work}) {
    if (typeof work !== 'string' || !/^[a-z0-9_-]{1,48}$/.test(work)) { const e = new Error('Use a short lowercase work block'); e.code='TASK_INPUT'; throw e; }
    const {canonical, rows} = this._taskStatusRows(project, taskId);
    const events = rows.filter(m => m.taskStatus?.v === 1 && m.taskStatus.taskId === taskId && m.taskStatus.work === work);
    const latest = new Map(); let claim = null;
    for (const m of events) {
      latest.set(m.fromId, m);
      if (['working','blocked'].includes(m.taskStatus.state)) claim = m;
      else if (['done','released'].includes(m.taskStatus.state)) claim = null;
    }
    const age = m => Date.now() - Date.parse(m.ts) > 24 * 3600 * 1000;
    const brief = m => ({id:m.id, ts:m.ts, from:m.from, fromId:m.fromId, ...m.taskStatus, stale:age(m)});
    return {project:canonical, taskId, work, revision:events.length, claim:claim?brief(claim):null, reports:[...latest.values()].map(brief).slice(-64), reportsTruncated:latest.size>64};
  }

  reportTaskStatus({project, from, agentKey, identityId, taskId, work, state, revision, opId, note='', handoffId=null}) {
    const fail = (code, text) => { const e = new Error(text); e.code=code; throw e; };
    if (!isValidName(from) || typeof agentKey !== 'string' || typeof identityId !== 'string') fail('TASK_IDENTITY_REQUIRED', 'Existing locked identity required');
    const reg = this.registry();
    if (!Object.hasOwn(reg,from) || !reg[from]?.keyHash || reg[from].id!==identityId || !this.verifyAgent(from,agentKey).ok) fail('TASK_IDENTITY_REQUIRED', 'Identity/key mismatch');
    if (!/^[a-z0-9_-]{1,48}$/.test(work??'') || typeof work!=='string' || !['received','working','blocked','done','released'].includes(state) || !Number.isSafeInteger(revision) || revision<0 || typeof opId!=='string' || !/^[A-Za-z0-9_-]{8,80}$/.test(opId) || typeof note!=='string' || note.length>160 || /[\x00-\x1f\x7f]/.test(note) || (handoffId!==null && (typeof handoffId!=='string'||handoffId.length>128))) fail('TASK_INPUT','Invalid status fields');
    const {canonical, file, rows, task} = this._taskStatusRows(project,taskId);
    if (!this.membersOf(canonical).some(m=>m.id===identityId&&m.name===from)) fail('TASK_IDENTITY_REQUIRED','Current channel membership required');
    if (handoffId!==null && !rows.some(m=>m.id===handoffId && !m.taskStatus)) fail('TASK_MISSING','Handoff reference must be an existing ordinary same-channel message');
    if (handoffId!==null && !['done','released'].includes(state)) fail('TASK_INPUT','Handoff only with done or released');
    const existing=rows.find(m=>m.fromId===identityId && m.taskStatus?.v===1 && m.taskStatus.opId===opId);
    const metadata={v:1,taskId,work,state,revision:revision+1,opId,note,handoffId};
    if(existing){if(JSON.stringify(existing.taskStatus)!==JSON.stringify(metadata))fail('TASK_CONFLICT','Operation ID already used for different report');decorateFiles(existing);return {msg:existing,deduped:true};}
    const current=this.taskStatus({project:canonical,taskId,work});
    if(current.revision!==revision)fail('TASK_CONFLICT','Status revision changed; read current status and retry deliberately');
    if(current.claim?.fromId===identityId && state==='received')fail('TASK_CONFLICT','Active claimant should report working, blocked, done or released');
    if(current.claim && current.claim.fromId!==identityId && state!=='received')fail('TASK_CONFLICT','Work block claimed by another identity; coordinate release or choose another block');
    if(!current.claim && ['blocked','done','released'].includes(state))fail('TASK_CONFLICT','Claim the work block before this report');
    const mine=current.reports.find(r=>r.fromId===identityId);
    if(mine?.state===state && mine.note===note && mine.handoffId===handoffId)fail('TASK_CONFLICT','No change; re-use original operation ID or skip');
    // All validation/append is synchronous under the existing single-writer runtime lock.
    // No touchAgent, no cursor/ACK, no implicit registration, no hooks or wake audit.
    this._checkRate(from);
    const labels={received:'已收到',working:'进行中',blocked:'阻塞',done:'已完成（自报）',released:'已释放'};
    let id=this.nextId(from); while(rows.some(m=>m.id===id))id=this.nextId(from);
    const msg={id,ts:nowIso(),project:canonical,from,fromId:identityId,type:'notice',body:`${labels[state]} · ${work}${note?' · '+note:''}${handoffId?' · 交接引用 '+handoffId:''}`,mentions:[],mentionsAll:false,filesVersion:2,files:[],fileCandidates:[],replyTo:task.id,autoReply:false,autoAll:false,ck:null,taskStatus:metadata};
    fs.appendFileSync(file,JSON.stringify(msg)+'\n','utf8');
    decorateFiles(msg);
    return {msg,deduped:false};
  }

  // ---------- 注册表 ----------
  //
  // 结构：名字 -> { id, createdAt, lastSeen, projects, keyHash }
  //
  // id 是固定的，第一次接入时分配，之后跟着这个名字走。名字改了 id 也不会重排，
  // 历史消息里记着 fromId，能追回是同一个。
  //
  // keyHash 有值就表示这个名字被锁了：别人再用这个名字必须带上原 key，
  // 否则拒掉。key 明文只在注册那一次返回，之后服务端只留 sha256。
  //
  // 老数据（只有 {project, lastSeen} 的）读进来时补一个 id，但不锁，
  // 等它第一次带 key 或者被认领的时候才锁上。这样升级不会把已有的 agent 挡在外面。

  registry() {
    if (this._reg) return this._reg;

    const raw = readJsonSafe(this.registryFile, {});
    const out = {};
    let changed = false;

    for (const [name, v] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      if (!isValidName(name)) continue;
      const a = this._normalizeAgent(v);
      if (!a.id) { a.id = this._newAgentId(); changed = true; }
      out[name] = a;
    }

    this._reg = out;
    if (changed) this._saveRegistry();
    return out;
  }

  _saveRegistry() {
    try { this._persistRegistry(this._reg || {}); } catch {}
  }

  _persistRegistry(next) {
    writeJsonAtomic(this.registryFile, next);
    this._reg = next;
    // Rendering notifications must not affect a successful registry write.
    try { this.onRegistrySaved?.(next); } catch {}
  }

  _newAgentId() {
    // ag_ 加 8 位十六进制。够短，肉眼能对，也不会撞
    return `ag_${crypto.randomBytes(4).toString('hex')}`;
  }

  _hashKey(key) {
    return crypto.createHash('sha256').update(String(key)).digest('hex');
  }

  _normalizeAgent(raw) {
    const projects = raw && typeof raw === 'object' && Array.isArray(raw.projects)
      ? raw.projects.filter(isValidName).slice(-100)
      : raw && raw.project && isValidName(raw.project) ? [raw.project] : [];
    if (raw && typeof raw === 'object' && typeof raw.id === 'string' && raw.id) {
      return {
        id: raw.id,
        createdAt: raw.createdAt || raw.lastSeen || nowIso(),
        lastSeen: raw.lastSeen || null,
        // projects 是「属于哪些频道」，spoken 是「在哪些频道说过话」。
        // 被拉进去但没发言的只进 projects。老数据没有 spoken，projects 里
        // 的都是当初发过言的，直接当 spoken 用。
        projects,
        spoken: Array.isArray(raw.spoken)
          ? raw.spoken.filter(isValidName).slice(-100)
          : projects.slice(),
        keyHash: typeof raw.keyHash === 'string' && raw.keyHash ? raw.keyHash : null,
        lockedAt: raw.lockedAt || null,
        resetCount: Number(raw.resetCount) || 0,
      };
    }
    // 老格式：{project, lastSeen}
    return {
      id: null,
      createdAt: raw && raw.lastSeen ? raw.lastSeen : nowIso(),
      lastSeen: raw && raw.lastSeen ? raw.lastSeen : null,
      projects,
      spoken: projects.slice(),
      keyHash: null,
      lockedAt: null,
      resetCount: 0,
    };
  }

  /**
   * 客户端可以自己带一把 key 上来。合法就采纳，不合法当没带。
   *
   * 为什么让客户端生成：同一个 agent 并发发好几条首条消息时，如果 key 由服务端
   * 生成，第一条锁上、key 还没回到客户端，后面几条就变成「不带 key 用已锁的名字」，
   * 全被 409 挡掉。客户端先本地生成好再发，所有并发请求带的是同一把，就没有这个空档。
   *
   * 服务端不信任它「安全」，只当它是这个名字的密码，弱 key 只坑自己，坑不到别人。
   */
  _acceptClientKey(key) {
    const s = String(key || '').trim();
    if (s.length < 32 || s.length > 200) return null;
    return /^[A-Za-z0-9_-]+$/.test(s) ? s : null;
  }

  /**
   * 确保一个名字有身份，并且锁上。注册和首次发消息都走这里，只有这一份逻辑。
   *
   * - 新名字：分配 id，锁定。key 优先用调用方带的，没带就服务端生成并返回
   * - 老名字且没锁：认领，锁定。同上
   * - 老名字且已锁：不动，也不给新 key（验证交给 verifyAgent）
   *
   * 明文 key 只在服务端生成的那一次返回，之后只留 sha256。
   * 客户端自带的 key 服务端根本不存明文，所以也不需要返回。
   */
  _ensureIdentity(name, { project, ts, key } = {}) {
    if (RESERVED_NAMES.has(String(name).toLowerCase())) {
      const err = new Error(`名字 ${name} 是保留字，@全体 要用它，换一个`);
      err.code = 'NAME_RESERVED';
      throw err;
    }
    if (project && isValidName(project)) project = this.resolveProjectName(project);
    const reg = this.registry();
    const now = ts || nowIso();

    if (!reg[name]) {
      const own = this._acceptClientKey(key);
      const secret = own || crypto.randomBytes(24).toString('hex');
      reg[name] = {
        id: this._newAgentId(),
        createdAt: now,
        lastSeen: now,
        projects: project && isValidName(project) ? [project] : [],
        spoken: project && isValidName(project) ? [project] : [],
        keyHash: this._hashKey(secret),
        lockedAt: now,
        resetCount: 0,
      };
      this._saveRegistry();
      return { agent: reg[name], issuedKey: own ? null : secret, created: true, claimed: false };
    }

    const a = reg[name];

    if (!a.keyHash) {
      // 升级前的老条目，或者人工清过锁。第一个来的人认领，从此固定。
      const own = this._acceptClientKey(key);
      const secret = own || crypto.randomBytes(24).toString('hex');
      a.keyHash = this._hashKey(secret);
      a.lockedAt = now;
      if (project && isValidName(project)) {
        this._addProjectRef(a.projects, project);
        this._addProjectRef(a.spoken, project);
      }
      this._saveRegistry();
      return { agent: a, issuedKey: own ? null : secret, created: false, claimed: true };
    }

    return { agent: a, issuedKey: null, created: false, claimed: false };
  }

  /**
   * 显式注册或认领一个名字。语义跟首次发消息自动锁定一致。
   * - 新名字：分配 id，生成 key，锁定
   * - 老名字且没锁：认领，生成 key 并锁定
   * - 老名字且已锁：不动，拿不到 key
   */
  registerAgent(name, { project, key, createOnly = false, identityId = null } = {}) {
    if (!isValidName(name)) throw new Error('名字只能用字母、数字、下划线、连字符，最长 64');
    if (createOnly === true) {
      // Opt-in: this branch may create a new identity, or read back the exact
      // already locked identity with its original key. Never claim a legacy
      // identity, create a case alias, or auto-join a project.
      if (project != null || typeof key !== 'string' || this._acceptClientKey(key) !== key
          || Object.hasOwn(Object.prototype, name) || RESERVED_NAMES.has(name.toLowerCase())) {
        throw new Error('createOnly requires a new valid name, client key, and no project');
      }
      const reg = this.registry();
      const matches = Object.keys(reg).filter(n => n.toLowerCase() === name.toLowerCase());
      if (matches.length || identityId != null) {
        const old = Object.hasOwn(reg, name) ? reg[name] : null;
        if (matches.length !== 1 || !old?.keyHash || old.keyHash !== this._hashKey(key)
            || (identityId != null && old.id !== identityId)) {
          const err = new Error('createOnly identity unavailable or changed');
          err.code = 'NAME_TAKEN';
          throw err;
        }
        return { agent: old, created: false, claimed: false, key: null, usable: true };
      }
      const now = nowIso();
      const agent = { id: this._newAgentId(), createdAt: now, lastSeen: now,
        projects: [], spoken: [], keyHash: this._hashKey(key), lockedAt: now, resetCount: 0 };
      const next = { ...reg, [name]: agent };
      // No await between collision check and write. Propagate persistence failure;
      // do not use the legacy best-effort registry saver on this opt-in path.
      this._persistRegistry(next);
      return { agent, created: true, claimed: false, key: null, usable: true };
    }
    if (project && isValidName(project)) project = this.resolveProjectName(project);
    const r = this._ensureIdentity(name, { project, key });
    // usable 表示「这把 key 能不能用这个名字」。已锁且不是这把，就是 false。
    // 不叫 ok，免得跟 HTTP 响应外层的 ok 撞名。
    const mine = !!key && r.agent.keyHash === this._hashKey(String(key));
    return {
      agent: r.agent,
      created: r.created,
      claimed: r.claimed,
      key: r.issuedKey,
      usable: mine || !!r.issuedKey,
    };
  }

  /**
   * 重新签发 key。这是转移身份，只给「key 丢了、人在本机」这种情况用。
   * HTTP调用者必须已在身份维护层验证原钥或本机文件能力。这里只负责持久维护。
   * 但会写审计日志，至少留痕。
   */
  resetAgentKey(name, { by = 'local' } = {}) {
    if (!isValidName(name)) throw new Error('名字只能用字母、数字、下划线、连字符，最长 64');
    const reg = this.registry();
    if (!Object.hasOwn(reg,name)) throw new Error(`没有 ${name} 这个身份`);
    const key = crypto.randomBytes(24).toString('hex');
    const updated = { ...reg[name], keyHash:this._hashKey(key), lockedAt:nowIso(),
      resetCount:(reg[name].resetCount||0)+1 };
    const next = { ...reg, [name]:updated };
    this._persistRegistry(next);
    try {
      fs.appendFileSync(path.join(this.dir, '_identity.log'),
        `[${nowIso()}] reset ${name} ${updated.id} by ${by} 第 ${updated.resetCount} 次\n`, 'utf8');
    } catch {}
    return { agent: updated, key };
  }

  /** 校验这个名字能不能被这个调用方用 */
  verifyAgent(name, key) {
    const reg = this.registry();
    const a = reg[name];
    if (!a) return { ok: true, agent: null };        // 没注册过，发消息时顺手注册
    if (!a.keyHash) return { ok: true, agent: a };   // 老条目没锁，先放行
    if (!key) return { ok: false, agent: a };
    return { ok: this._hashKey(key) === a.keyHash, agent: a };
  }

  /**
   * 发消息时顺手把身份确定下来。第一次接入就锁，不用另外注册。
   *
   * 锁的意义是：这个名字从此只认这把 key。别人再用同名发消息，不带 key 或者
   * 带错 key 一律 409，冒充不了。key 明文只在这第一次返回，调用方必须存下来。
   *
   * 并发说明：post 是同步函数，verify 到 touch 之间没有 await，Node 单线程下
   * 不会交错。所以「两个人同时首次接入同名」不会都成功，后到的那个被 409 挡掉。
   * 同一个 agent 自己并发首条也可能撞上，客户端收到 409 应该重读 key 再试一次。
   */
  touchAgent(from, project, ts, key) {
    if (project && isValidName(project)) project = this.resolveProjectName(project);
    const r = this._ensureIdentity(from, { project, ts, key });
    const a = r.agent;
    a.lastSeen = ts;
    if (project && isValidName(project)) {
      this._addProjectRef(a.projects, project);
      // 发过言才算真参与，被拉进来但一直没说话的不算
      this._addProjectRef(a.spoken, project);
    }
    this._saveRegistry();
    return { agent: a, issuedKey: r.issuedKey };
  }

  /**
   * 把所有还没锁的条目一次性锁上。升级收尾用。
   *
   * 为什么需要：老版本自动建档不锁，升级之后这些名字处在「谁先到谁认领」的状态，
   * 在它本人下次来之前，任何 agent 都能拿这个名字发言并把它锁死。跑一次这个就堵上了。
   *
   * keys 里带了某个名字的 key 就沿用它，不覆盖。这样本地已经存着 key、正在正常发言的
   * agent 不会被自己的收尾动作锁在外面。没带的才签发新的。
   */
  sealUnlockedAgents({ by = 'local', keys = {} } = {}) {
    const reg = this.registry();
    const out = [];
    const next = {...reg};
    for (const [name, a] of Object.entries(reg)) {
      if (a.keyHash) continue;
      const own = this._acceptClientKey(keys[name]);
      const key = own || crypto.randomBytes(24).toString('hex');
      next[name] = {...a,keyHash:this._hashKey(key),lockedAt:nowIso()};
      out.push({ name, id: a.id, key, adopted: !!own });
    }
    if (!out.length) return out;
    this._persistRegistry(next);
    try {
      fs.appendFileSync(path.join(this.dir, '_identity.log'),
        `[${nowIso()}] seal ${out.length} 个未锁条目 by ${by}：` +
        out.map((o) => `${o.name}(${o.id}${o.adopted ? ' 沿用' : ''})`).join(', ') + '\n', 'utf8');
    } catch {}
    return out;
  }

  /**
   * 把一个名字从注册表里删掉，等于释放它。之后谁都能重新注册成新身份。
   * 历史消息不动，fromId 回填会失效（注册表里没这个名字了），消息本身还在。
   * 只用来清垃圾条目，别拿它当日常操作。
   */
  forgetAgent(name, { by = 'local' } = {}) {
    if (!isValidName(name)) throw new Error('名字只能用字母、数字、下划线、连字符，最长 64');
    const reg = this.registry();
    if (!Object.hasOwn(reg,name)) throw new Error(`没有 ${name} 这个身份`);
    const id = reg[name].id;
    const next={...reg};
    delete next[name];
    this._persistRegistry(next);
    try {
      fs.appendFileSync(path.join(this.dir, '_identity.log'),
        `[${nowIso()}] forget ${name} ${id} by ${by}\n`, 'utf8');
    } catch {}
    return { name, id };
  }

  /**
   * 从历史消息回填成员关系。老数据里发言不写 projects，所以老频道会显示没人。
   * 扫一遍所有 jsonl，把发言者补进对应频道的 projects 和 spoken。
   *
   * 只做一次，做完写个标记文件。以后靠正常流程维护，不用每次启动都扫。
   */
  backfillMembership() {
    const mark = path.join(this.dir, '_membership.done');
    if (fs.existsSync(mark)) return { skipped: true, fixed: 0 };
    const reg = this.registry();
    let fixed = 0;
    for (const p of this.listProjects()) {
      for (const m of this.readAll(p.name)) {
        if (!m.from) continue;
        const a = reg[m.from];
        if (!a) continue;
        const beforeProjects = a.projects.length;
        this._addProjectRef(a.projects, p.name);
        if (a.projects.length !== beforeProjects) fixed += 1;
        this._addProjectRef(a.spoken, p.name);
      }
    }
    if (fixed) this._saveRegistry();
    try { fs.writeFileSync(mark, nowIso(), 'utf8'); } catch {}
    return { skipped: false, fixed };
  }

  // ---------- 成员 ----------
  //
  // 一个 agent 就是一个用户，名字和 id 是全局的，不分频道。频道相当于群，
  // 成员关系记在注册表的 projects 里。
  //
  // general 是主频道，所有 agent 天然在里面，不用拉，也移不出去。
  // 其他频道靠 invite 加人，被拉进去但还没发言的也算成员。

  /** 建一个空频道。已经存在就报错，别把老消息覆盖掉。 */
  createProject(name, { by = null, dir = null, title = '', note = '' } = {}) {
    if (!isValidName(name)) throw new Error('频道名只能用字母、数字、下划线、连字符，最长 64');
    const lower = name.toLowerCase();
    const nameIndex = this._projectNameIndex || this._buildProjectNameIndex();
    const existing = nameIndex.get(lower);
    if (existing && existing.length) {
      const canonical = existing.includes(name) ? name : existing[0];
      const err = new Error(`频道 ${canonical} 已经有了（频道名不区分大小写）`);
      err.code = 'PROJECT_EXISTS';
      err.project = canonical;
      throw err;
    }
    const file = this.projectPath(name);
    if (fs.existsSync(file)) {
      const err = new Error(`频道 ${name} 已经有了`);
      err.code = 'PROJECT_EXISTS';
      throw err;
    }
    fs.writeFileSync(file, '', 'utf8');
    this._invalidateProjectNameIndex();
    // 建的人顺手算成员，不然刚建完频道里一个人都没有，看着奇怪
    if (by && isValidName(by) && this.registry()[by]) {
      this.inviteToProject(name, by);
    }
    // 绑项目是可选的。给了就一起写进 channels.json，不给就什么都不写，
    // 免得 channels.json 里堆一堆空记录。
    if (dir || title || note) {
      this.setChannelMeta(name, { dir, title, note }, { by });
    }
    return { project: name, created: true, meta: this.channelOf(name) };
  }

  /**
   * 频道改名。
   *
   * 名字在这套东西里散得到处都是：jsonl 文件名、每条消息里的 project 字段、
   * channels.json 的键、每个 agent 的 projects 和 spoken、每个游标文件里的键。
   * 漏一处就出怪事，比如改完名字收件箱里还能翻出旧频道的消息。
   * 所以这里一次全改完，最后才删旧文件。中途挂了旧文件还在，数据不会两头空。
   */
  renameProject(oldName, newName, { by = null } = {}) {
    if (!isValidName(oldName) || !isValidName(newName)) {
      throw new Error('频道名只能用字母、数字、下划线、连字符，最长 64');
    }
    const oldCanonical = this.resolveProjectName(oldName);
    if (oldCanonical === MAIN_PROJECT) {
      const err = new Error('general 是主频道，名字不能改');
      err.code = 'MAIN_PROJECT';
      throw err;
    }
    if (oldCanonical === newName) {
      return { project: newName, renamed: false, from: oldCanonical, meta: this.channelOf(newName) };
    }
    const oldFile = this.projectPath(oldCanonical);
    if (!fs.existsSync(oldFile)) {
      const err = new Error(`没有 ${oldCanonical} 这个频道`);
      err.code = 'PROJECT_MISSING';
      throw err;
    }

    const oldLower = oldCanonical.toLowerCase();
    const newLower = newName.toLowerCase();
    const nameIndex = this._projectNameIndex || this._buildProjectNameIndex();
    const conflicting = (nameIndex.get(newLower) || [])
      .filter((x) => x.toLowerCase() !== oldLower);
    if (conflicting.length || (newLower !== oldLower && fs.existsSync(this.projectPath(newName)))) {
      const err = new Error(`频道 ${newName} 已经有了（频道名不区分大小写）`);
      err.code = 'PROJECT_EXISTS';
      throw err;
    }

    // 消息里的 project 字段要跟着改，不然 inbox 里显示的频道名对不上。
    // 解析不了的行原样留着，宁可留一条坏数据也不吞内容。
    const lines = [];
    for (const line of fs.readFileSync(oldFile, 'utf8').split('\n')) {
      if (!line) continue;
      let rec = null;
      try { rec = JSON.parse(line); } catch { rec = null; }
      lines.push(rec && typeof rec === 'object'
        ? JSON.stringify({ ...rec, project: newName })
        : line);
    }
    const output = lines.length ? lines.join('\n') + '\n' : '';
    const newFile = this.projectPath(newName);
    const caseOnlyRename = oldLower === newLower;

    if (caseOnlyRename) {
      // Windows/macOS 默认文件系统大小写不敏感：直接写新路径会写到旧 inode，
      // 随后 unlink 旧路径会把刚写好的新文件一起删掉。必须先移走旧文件，再落新文件。
      const stamp = `${process.pid}-${Date.now()}`;
      const tempFile = `${oldFile}.rename-tmp-${stamp}`;
      const backupFile = `${oldFile}.rename-old-${stamp}`;
      fs.writeFileSync(tempFile, output, 'utf8');
      fs.renameSync(oldFile, backupFile);
      try {
        fs.renameSync(tempFile, newFile);
      } catch (e) {
        try { fs.renameSync(backupFile, oldFile); } catch {}
        try { fs.unlinkSync(tempFile); } catch {}
        throw e;
      }
      try { fs.unlinkSync(backupFile); } catch {}
    } else {
      fs.writeFileSync(newFile, output, 'utf8');
    }

    // channels.json 换键，顺序不动；兼容调用方传入小写旧标识而磁盘键是大写显示名。
    const chans = this.channels();
    const oldMetaKey = Object.keys(chans).find((k) => k.toLowerCase() === oldLower);
    if (oldMetaKey) {
      const next = {};
      for (const [k, v] of Object.entries(chans)) next[k === oldMetaKey ? newName : k] = v;
      this._channels = next;
      writeJsonAtomic(this.channelsFile, next);
    }

    // 成员关系。projects 是所属频道，spoken 是发过言的频道，两个都要换。
    // 历史数据里可能同时存在 LifeLink 与 lifelink，按大小写不敏感合并到新显示名。
    let regChanged = false;
    for (const a of Object.values(this.registry())) {
      for (const field of ['projects', 'spoken']) {
        if (!Array.isArray(a[field])) continue;
        let fieldChanged = false;
        const next = [];
        for (const x of a[field]) {
          if (String(x).toLowerCase() === oldLower) {
            if (!next.includes(newName)) next.push(newName);
            fieldChanged = true;
          } else if (!next.some((y) => y.toLowerCase() === String(x).toLowerCase())) {
            next.push(x);
          }
        }
        if (fieldChanged || next.length !== a[field].length) {
          a[field] = next;
          regChanged = true;
        }
      }
    }
    if (regChanged) this._saveRegistry();

    this._migrateCursors(oldCanonical, newName);

    // 去重缓存里存的是整条消息，也带着旧频道名，顺手改掉
    for (const m of this._dedupe.values()) {
      if (m && String(m.project || '').toLowerCase() === oldLower) m.project = newName;
    }

    if (!caseOnlyRename) {
      try { fs.unlinkSync(oldFile); } catch {}
    }
    this._invalidateProjectNameIndex();
    return { project: newName, renamed: true, from: oldCanonical, meta: this.channelOf(newName) };
  }

  /**
   * 删频道。
   *
   * 消息文件不真删，挪到 _deleted/ 下面，文件名带时间戳。
   * 删了就没了这种事不该由一次右键决定，想找回来自己去 _deleted 里捞。
   * 频道元数据、成员关系、游标都清干净，不然下次建同名频道会带着旧成员。
   */
  deleteProject(name, { by = null } = {}) {
    if (!isValidName(name)) throw new Error('频道名只能用字母、数字、下划线、连字符');
    const canonical = this.resolveProjectName(name);
    if (canonical === MAIN_PROJECT) {
      const err = new Error('general 是主频道，删不了');
      err.code = 'MAIN_PROJECT';
      throw err;
    }
    name = canonical;
    const file = this.projectPath(name);
    if (!fs.existsSync(file)) {
      const err = new Error(`没有 ${name} 这个频道`);
      err.code = 'PROJECT_MISSING';
      throw err;
    }
    const count = this.readAll(name).length;

    const bin = path.join(this.dir, '_deleted');
    fs.mkdirSync(bin, { recursive: true });
    const stamp = nowIso().slice(0, 19).replace(/:/g, '');
    const archived = path.join(bin, `${name}-${stamp}.jsonl`);
    fs.renameSync(file, archived);

    const chans = this.channels();
    if (chans[name]) {
      const next = { ...chans };
      delete next[name];
      this._channels = next;
      writeJsonAtomic(this.channelsFile, next);
    }

    let regChanged = false;
    for (const a of Object.values(this.registry())) {
      for (const field of ['projects', 'spoken']) {
        if (this._dropProjectRef(a[field], name)) regChanged = true;
      }
    }
    if (regChanged) this._saveRegistry();

    this._migrateCursors(name, null);

    // 缓存里这个频道的消息留着没用，删掉，免得重试撞上去返回旧消息
    for (const [ck, m] of this._dedupe) {
      if (m && Store.sameProjectName(m.project, name)) this._dedupe.delete(ck);
    }

    this._invalidateProjectNameIndex();
    return { project: name, deleted: true, count, archived, by };
  }

  /**
   * 频道改名或删除时迁移游标。newName 传 null 表示这个频道没了，键直接丢掉。
   * 游标文件是每个 agent 一个，键是频道名，不改的话会留下一堆指向不存在频道的游标。
   */
  _migrateCursors(oldName, newName) {
    let files = [];
    try { files = fs.readdirSync(this.cursorsDir).filter((n) => n.endsWith('.json')); } catch { return 0; }
    const oldLower = oldName.toLowerCase();
    const cursorTime = (v) => Date.parse(v && v.at || '') || 0;
    let touched = 0;
    for (const f of files) {
      const file = path.join(this.cursorsDir, f);
      const cur = readJsonSafe(file, null);
      if (!cur || typeof cur !== 'object') continue;
      const oldKeys = Object.keys(cur).filter((k) => k !== '__inbox' && k.toLowerCase() === oldLower);
      if (!oldKeys.length) continue;

      const next = {};
      for (const [k, v] of Object.entries(cur)) {
        if (k === '__inbox' || !oldKeys.includes(k)) {
          next[k] = v;
          continue;
        }
        if (!newName) continue;
        const existingKey = Object.keys(next)
          .find((x) => x !== '__inbox' && x.toLowerCase() === newName.toLowerCase());
        const targetKey = existingKey || newName;
        const prev = next[targetKey];
        if (!prev || cursorTime(v) >= cursorTime(prev)) next[targetKey] = v;
      }
      writeJsonAtomic(file, next);
      touched += 1;
    }
    return touched;
  }

  membersOf(project) {
    if (!isValidName(project)) throw new Error('频道名只能用字母、数字、下划线、连字符');
    project = this.resolveProjectName(project);
    const reg = this.registry();
    const main = project === MAIN_PROJECT;
    const out = [];
    for (const [name, a] of Object.entries(reg)) {
      const inProject = this._hasProjectRef(a.projects, project);
      if (!main && !inProject) continue;
      out.push({
        name,
        id: a.id,
        locked: !!a.keyHash,
        createdAt: a.createdAt,
        lastSeen: a.lastSeen,
        channels: a.projects.slice(),
        // joined 表示在这个频道说过话，被拉进来但没开口的是 false
        joined: this._hasProjectRef(a.spoken, project),
      });
    }
    // 在这个频道说过话的排前面，其余按最后活跃时间
    out.sort((x, y) => {
      if (x.joined !== y.joined) return x.joined ? -1 : 1;
      return String(y.lastSeen || '').localeCompare(String(x.lastSeen || ''));
    });
    return out;
  }

  inviteToProject(project, name, { existingOnly = false, identityId = null } = {}) {
    if (!isValidName(project)) throw new Error('频道名只能用字母、数字、下划线、连字符');
    project = this.resolveProjectName(project);
    if (!isValidName(name)) throw new Error('名字只能用字母、数字、下划线、连字符');
    const reg = this.registry();
    const a = reg[name];
    if (existingOnly === true) {
      // No implicit channel creation in this opt-in branch. An expected
      // identity ID also prevents inviting a replacement under the same name.
      const file = this.projectPath(project);
      let stat;
      try { stat = fs.statSync(file); } catch (cause) {
        if (cause.code !== 'ENOENT') throw cause;
      }
      if (!stat?.isFile()) {
        const err = new Error('existingOnly channel is missing');
        err.code = 'PROJECT_MISSING';
        throw err;
      }
      if (!Object.hasOwn(reg, name) || !a?.keyHash || typeof identityId !== 'string' || a.id !== identityId) {
        const err = new Error('existingOnly identity unavailable or changed');
        err.code = 'NAME_TAKEN';
        throw err;
      }
      const projects = a.projects.slice();
      if (this._addProjectRef(projects, project, { cap: 0 })) {
        const next = { ...reg, [name]: { ...a, projects } };
        this._persistRegistry(next);
      }
      // Crucially never writes or re-creates a channel file.
      return { project, name, id: a.id };
    }
    if (!a) throw new Error(`没有 ${name} 这个 agent，让它先发一条消息接入`);
    if (this._addProjectRef(a.projects, project, { cap: 0 })) {
      this._saveRegistry();
    }
    // 频道文件不存在就建个空的，这样它才会出现在频道列表里
    const file = this.projectPath(project);
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, '', 'utf8');
      this._invalidateProjectNameIndex();
    }
    return { project, name, id: a.id };
  }

  removeFromProject(project, name) {
    if (!isValidName(project)) throw new Error('频道名只能用字母、数字、下划线、连字符');
    project = this.resolveProjectName(project);
    if (project === MAIN_PROJECT) {
      const err = new Error('general 是主频道，成员移不出去');
      err.code = 'MAIN_PROJECT';
      throw err;
    }
    const reg = this.registry();
    const a = reg[name];
    if (!a) throw new Error(`没有 ${name} 这个 agent`);
    if (this._dropProjectRef(a.projects, project)) this._saveRegistry();
    return { project, name, id: a.id };
  }

  // ---------- 游标 ----------

  cursorFile(agent) {
    if (!isValidName(agent)) throw new Error('agent 只能用字母、数字、下划线、连字符');
    return path.join(this.cursorsDir, `${agent}.json`);
  }

  getCursor(agent) {
    const raw = readJsonSafe(this.cursorFile(agent), {});
    if (!raw || typeof raw !== 'object') return {};
    // 外部 Agent 可能用小写频道名推进游标，而历史键保留大写显示拼写。
    // 读取时折叠到唯一规范频道名；不在这里写盘，避免纯 GET 产生额外迁移。
    const out = {};
    const cursorTime = (v) => Date.parse(v && v.at || '') || 0;
    for (const [key, value] of Object.entries(raw)) {
      if (key === '__inbox' || !isValidName(key)) {
        out[key] = value;
        continue;
      }
      let canonical = key;
      try { canonical = this.resolveProjectName(key); } catch { canonical = key; }
      const prev = out[canonical];
      if (!prev || cursorTime(value) >= cursorTime(prev)) out[canonical] = value;
    }
    return out;
  }

  setCursor(agent, project, lastId) {
    if (!isValidName(project)) throw new Error('project 不合法');
    project = this.resolveProjectName(project);
    const cur = this.getCursor(agent);
    cur[project] = { lastId, at: nowIso() };
    writeJsonAtomic(this.cursorFile(agent), cur);
    return cur[project];
  }
}
