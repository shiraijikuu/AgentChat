// 本地消息搜索索引（SQLite + FTS5）。
//
// 定位：JSONL 永远是原始数据来源，本模块只是一个“可以随时删掉重建”的派生索引。
//   - 索引放在「实际聊天数据目录」下的 .search/index.sqlite，跟着 AGENT_CHAT_DIR /
//     本机 config / 程序旁 data 目录走，不同数据目录天然隔离，不会串库。
//   - 打开失败、文件损坏、schema 版本不匹配：删库重建，绝不影响 JSONL 读写。
//   - 索引的任何异常都被收在本模块内，搜索降级为空结果，聊天照常收发。
//
// 中文与短词：
//   - FTS5 trigram 分词适合 >=3 个字符的中文子串、英文、数字、代码与 Windows 路径；
//     MATCH 输入统一包成短语并转义双引号，点号/反斜杠/空格不会被当成查询语法。
//   - 一两个字的短关键词、以及 FTS 偶尔无法接受的输入，回退到 LIKE 子串匹配。
//
// 时间：消息存绝对毫秒 ts_ms，另按“运行机器本地时区”算 date（YYYY-MM-DD）。
//   日期范围过滤用毫秒区间，跨天、跨年、换时区都不依赖写入时的字符串偏移。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { messageSearchText } from './card-protocol.mjs';
import { completeJsonlRows } from './store.mjs';

// node:sqlite 是 Electron 44 / Node 22+ 内置模块，无需原生依赖、无需额外打包。
// 用动态 import 是为了在不支持的运行时里也能让服务主流程正常启动（搜索降级）。
let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch (e) {
  DatabaseSync = null;
}

export const SCHEMA_VERSION = 1;
const TRIGRAM_MIN_CHARS = 3;
const BATCH = 2000;

const pad2 = (n) => String(n).padStart(2, '0');

// 绝对毫秒 -> 本地 YYYY-MM-DD。
export function localYmd(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 本地某日期 00:00 的毫秒；end 日期请用 nextDayStart。
export function dayStartMs(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  const t = d.getTime();
  return Number.isNaN(t) ? null : t;
}

export function nextDayStartMs(ymd) {
  const t = dayStartMs(ymd);
  return t == null ? null : t + 24 * 3600 * 1000;
}

function parseTs(m) {
  if (!m) return 0;
  if (typeof m.tsMs === 'number' && Number.isFinite(m.tsMs)) return m.tsMs;
  const t = Date.parse(m.ts);
  return Number.isNaN(t) ? 0 : t;
}

// LIKE 转义：反斜杠、%、_ 都按普通字符处理。
function escapeLike(s) {
  return String(s).replace(/[\\%_]/g, (c) => `\\${c}`);
}

// FTS5 短语：整体双引号包裹，内部双引号翻倍。反斜杠在 FTS 短语里是普通字符。
function ftsPhrase(q) {
  return `"${String(q).replace(/"/g, '""')}"`;
}

function bodyHash(body) {
  return crypto.createHash('sha1').update(String(body ?? ''), 'utf8').digest('hex').slice(0, 16);
}

const isProjectFile = (name) => /^[A-Za-z0-9_-]+\.jsonl$/.test(name);

export class SearchIndex {
  // store 可选：传入后复用它的 readAll（坏行修复、fromId 补全）与 registry。
  constructor(dataDir, { store = null, onError = null } = {}) {
    this.dataDir = dataDir;
    this.store = store;
    this.onError = typeof onError === 'function' ? onError : () => {};
    this.dir = path.join(dataDir, '.search');
    this.dbPath = path.join(this.dir, 'index.sqlite');
    this.db = null;
    this.ready = false;
    this.building = false;
    this._syncing = null;
    this._syncAgain = false;
    this._timer = null;
    this.status = {
      state: DatabaseSync ? 'opening' : 'unsupported',
      messages: 0,
      projects: 0,
      lastSyncAt: null,
      lastBuildMs: null,
      error: DatabaseSync ? null : '当前运行时不支持 node:sqlite，搜索不可用（不影响聊天）',
      fts: 'trigram',
      version: SCHEMA_VERSION,
      dbBytes: 0,
    };
    if (DatabaseSync) this._open();
  }

  // ---------- 打开 / 建表 / 自愈 ----------

  _open(isRetry = false) {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.db = new DatabaseSync(this.dbPath);
      // WAL 让索引写入与查询互不长期阻塞；数据目录在本地盘。失败就退回默认日志模式。
      try { this.db.exec('PRAGMA journal_mode=WAL;'); } catch {}
      try { this.db.exec('PRAGMA synchronous=NORMAL;'); } catch {}
      try { this.db.exec('PRAGMA busy_timeout=5000;'); } catch {}

      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      const okSchema = this._hasTable('messages') && this._hasTable('fts');
      if (version !== SCHEMA_VERSION || !okSchema) {
        // 旧版本或残缺库：直接删掉重建（JSONL 不动）。
        this._closeQuiet();
        this._deleteDbFiles();
        this.db = new DatabaseSync(this.dbPath);
        try { this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;'); } catch {}
      }
      this._createSchema();
      this._prepare();
      this.ready = true;
      this.status.state = 'ready';
      this.status.error = null;
      this.refreshCounts();
    } catch (e) {
      this.status.state = 'error';
      this.status.error = String(e && e.message || e);
      this.onError('open', e);
      this._closeQuiet();
      // 损坏库 / 旧版本残留：删一次后立刻重建一个空库；重试仍失败则放弃（不影响聊天）。
      this._deleteDbFiles();
      if (!isRetry) {
        this._open(true);
      } else {
        this.status.state = 'error';
        this.ready = false;
      }
    }
  }

  _hasTable(name) {
    try {
      return !!this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
    } catch { return false; }
  }

  _createSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        rowid      INTEGER PRIMARY KEY AUTOINCREMENT,
        id         TEXT NOT NULL UNIQUE,
        project    TEXT NOT NULL,
        sender     TEXT,
        sender_id  TEXT,
        type       TEXT,
        ts_ms      INTEGER NOT NULL DEFAULT 0,
        date       TEXT,
        body       TEXT NOT NULL DEFAULT '',
        reply_to   TEXT,
        body_hash  TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_msg_project_ts ON messages(project, ts_ms);
      CREATE INDEX IF NOT EXISTS idx_msg_ts ON messages(ts_ms);
      CREATE INDEX IF NOT EXISTS idx_msg_sender ON messages(sender_id, sender);
      CREATE INDEX IF NOT EXISTS idx_msg_date ON messages(project, date);

      CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(
        body,
        project UNINDEXED,
        tokenize = 'trigram'
      );

      CREATE TABLE IF NOT EXISTS files (
        project       TEXT PRIMARY KEY,
        mtime_ms      INTEGER,
        size          INTEGER,
        byte_offset   INTEGER DEFAULT 0,
        line_count    INTEGER DEFAULT 0,
        last_id       TEXT,
        last_ts       TEXT,
        synced_at     INTEGER
      );

      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
  }

  _prepare() {
    this.stmts = {
      getById: this.db.prepare('SELECT rowid, project, body_hash, sender, sender_id, ts_ms FROM messages WHERE id=?'),
      insMsg: this.db.prepare(`INSERT INTO messages
        (id,project,sender,sender_id,type,ts_ms,date,body,reply_to,body_hash)
        VALUES (?,?,?,?,?,?,?,?,?,?)`),
      updMsg: this.db.prepare(`UPDATE messages SET
        project=?,sender=?,sender_id=?,type=?,ts_ms=?,date=?,body=?,reply_to=?,body_hash=?
        WHERE rowid=?`),
      delMsgRow: this.db.prepare('DELETE FROM messages WHERE rowid=?'),
      ftsIns: this.db.prepare('INSERT INTO fts(rowid,body,project) VALUES(?,?,?)'),
      ftsDel: this.db.prepare('DELETE FROM fts WHERE rowid=?'),
      delProjectMsgs: this.db.prepare('DELETE FROM messages WHERE project=?'),
      projectRowIds: this.db.prepare('SELECT rowid FROM messages WHERE project=?'),
      ftsDelByRow: this.db.prepare('DELETE FROM fts WHERE rowid=?'),
      getFile: this.db.prepare('SELECT * FROM files WHERE project=?'),
      upsertFile: this.db.prepare(`INSERT INTO files
        (project,mtime_ms,size,byte_offset,line_count,last_id,last_ts,synced_at)
        VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(project) DO UPDATE SET
          mtime_ms=excluded.mtime_ms, size=excluded.size, byte_offset=excluded.byte_offset,
          line_count=excluded.line_count, last_id=excluded.last_id, last_ts=excluded.last_ts,
          synced_at=excluded.synced_at`),
      delFile: this.db.prepare('DELETE FROM files WHERE project=?'),
      countMsg: this.db.prepare('SELECT COUNT(*) n FROM messages'),
      countProj: this.db.prepare('SELECT COUNT(DISTINCT project) n FROM messages'),
      dates: this.db.prepare("SELECT date, COUNT(*) n FROM messages WHERE project=? AND date<>'' GROUP BY date"),
      firstAtDate: this.db.prepare('SELECT id FROM messages WHERE project=? AND date=? ORDER BY ts_ms,rowid LIMIT 1'),
    };
  }

  _closeQuiet() {
    try { if (this.db) this.db.close(); } catch {}
    this.db = null;
  }

  _deleteDbFiles() {
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(this.dbPath + suffix, { force: true }); } catch {}
    }
  }

  // 运行中遇到库损坏：标记并尝试一次重建（不向外抛）。
  _markCorruptAndRebuild(err) {
    this.status.state = 'rebuilding';
    this.status.error = String(err && err.message || err);
    this.onError('query', err);
    this._closeQuiet();
    this._deleteDbFiles();
    this._open();
    if (this.ready) {
      // 后台重建，不阻塞当前请求返回。
      setImmediate(() => { this.rebuildAll().catch(() => {}); });
    }
  }

  refreshCounts() {
    if (!this.ready) return;
    try {
      this.status.messages = this.stmts.countMsg.get().n;
      this.status.projects = this.stmts.countProj.get().n;
      try { this.status.dbBytes = fs.statSync(this.dbPath).size; } catch {}
    } catch {}
  }

  // ---------- 消息映射 ----------

  _extract(m) {
    const tsMs = parseTs(m);
    let senderId = m.fromId || null;
    if (!senderId && this.store) {
      try {
        const reg = this.store.registry();
        if (reg[m.from] && reg[m.from].id) senderId = reg[m.from].id;
      } catch {}
    }
    return {
      id: String(m.id),
      project: String(m.project || ''),
      sender: m.from == null ? null : String(m.from),
      senderId,
      type: m.type || 'post',
      tsMs,
      date: localYmd(tsMs),
      body: String(m.body ?? ''),
      searchBody: messageSearchText(m.body),
      replyTo: m.replyTo || null,
      // v2：卡片 fence 索引改为可读摘要；旧库通过 hash 变化触发逐行更新。
      hash: bodyHash(`search-v2:${messageSearchText(m.body)}`),
    };
  }

  // 单条新增/更新（发消息后即时调用；幂等）。
  upsertMessage(m) {
    if (!this.ready || !m || !m.id) return false;
    try {
      const x = this._extract(m);
      const existing = this.stmts.getById.get(x.id);
      if (!existing) {
        const r = this.stmts.insMsg.run(
          x.id, x.project, x.sender, x.senderId, x.type, x.tsMs, x.date, x.body, x.replyTo, x.hash,
        );
        this.stmts.ftsIns.run(Number(r.lastInsertRowid), x.searchBody, x.project);
      } else if (
        existing.project !== x.project || existing.body_hash !== x.hash ||
        existing.sender !== x.sender || existing.sender_id !== x.senderId ||
        existing.ts_ms !== x.tsMs
      ) {
        this.stmts.updMsg.run(
          x.project, x.sender, x.senderId, x.type, x.tsMs, x.date, x.body, x.replyTo, x.hash,
          existing.rowid,
        );
        this.stmts.ftsDel.run(existing.rowid);
        this.stmts.ftsIns.run(existing.rowid, x.searchBody, x.project);
      }
      this.status.messages = this.stmts.countMsg.get().n;
      return true;
    } catch (e) {
      this.onError('upsert', e);
      return false;
    }
  }

  // ---------- 文件同步 ----------

  _projectFile(project) {
    return path.join(this.dataDir, `${project}.jsonl`);
  }

  _listProjectNames() {
    try {
      return fs.readdirSync(this.dataDir, { withFileTypes: true })
        .filter((d) => d.isFile() && isProjectFile(d.name))
        .map((d) => d.name.slice(0, -6));
    } catch { return []; }
  }

  scheduleSync(delay = 350) {
    if (!this.ready) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => { this.syncAll().catch((e) => this.onError('scheduleSync', e)); }, delay);
  }

  // 扫描数据目录：增量追新文件、全量对账被截断/改名/删除的频道。
  async syncAll() {
    if (!this.ready || !this.db) return;
    if (this._syncing) {
      // Coalesce requests during a scan, but revisit files which appeared after its directory snapshot.
      this._syncAgain = true;
      return this._syncing;
    }
    const task = (async () => {
      // Publish the promise before any empty scan can finish and run its cleanup.
      await Promise.resolve();
      const t0 = Date.now();
      try {
        do {
          this._syncAgain = false;
          const names = this._listProjectNames();
          const nameSet = new Set(names);
          for (const project of names) {
            try { await this.syncProject(project); } catch (e) { this.onError(`sync:${project}`, e); }
            // 每个频道后让出事件循环，避免大目录连续同步卡住收发。
            await new Promise((r) => setImmediate(r));
          }
          // 磁盘上已消失的频道（删除/改名前的旧名）：清掉其全部索引。
          try {
            const rows = this.db.prepare('SELECT DISTINCT project FROM messages').all();
            for (const { project } of rows) {
              if (!nameSet.has(project)) this._deleteProjectIndex(project);
            }
            const filesRows = this.db.prepare('SELECT project FROM files').all();
            for (const { project } of filesRows) {
              if (!nameSet.has(project)) this.stmts.delFile.run(project);
            }
          } catch (e) { this.onError('prune', e); }
  
          this.status.lastSyncAt = Date.now();
          this.refreshCounts();
        } while (this._syncAgain && this.ready && this.db);
      } finally {
        if (this._syncing === task) {
          this._syncing = null;
          this._syncAgain = false;
        }
      }
      return { ms: Date.now() - t0 };
    })();
    this._syncing = task;
    return task;
  }

  async syncProject(project) {
    if (!this.ready) return;
    const file = this._projectFile(project);
    let st;
    try { st = fs.statSync(file); } catch { return; }
    const rec = this.stmts.getFile.get(project);

    // 无同步记录、文件变小（截断/重写/改名落盘）：全量对账该频道。
    if (!rec || !(rec.byte_offset >= 0) || st.size < rec.byte_offset) {
      return this.fullReconcile(project);
    }
    // 大小与修改时间都没变：跳过。
    if (st.size === rec.byte_offset && rec.mtime_ms === st.mtimeMs) return { skipped: true };

    // 增量读取上次偏移之后的字节，只处理以换行结尾的完整行；尾部半行留给下一次。
    const offset = rec.byte_offset;
    if (st.size === offset) {
      // 大小相同但 mtime 变了（可能被原地改写），稳妥起见全量对账。
      if (rec.mtime_ms !== st.mtimeMs) return this.fullReconcile(project);
      return { skipped: true };
    }

    const len = st.size - offset;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try {
      let read = 0;
      while (read < len) {
        const n = fs.readSync(fd, buf, read, len - read, offset + read);
        if (!n) break;
        read += n;
      }
    } finally { fs.closeSync(fd); }

    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl < 0) {
      // 还没有完整新行（写了一半），不推进偏移。
      return { appended: 0, pending: true };
    }
    const complete = buf.subarray(0, lastNl + 1);
    const newOffset = offset + complete.length;
    let count = 0;
    let lastMsg = null;
    this.db.exec('BEGIN');
    try {
      for (const m of completeJsonlRows(complete)) {
        this.upsertMessage(m);
        count += 1;
        lastMsg = m;
      }
      this.stmts.upsertFile.run(
        project, st.mtimeMs, st.size, newOffset,
        (rec.line_count || 0) + count,
        lastMsg ? lastMsg.id : rec.last_id,
        lastMsg ? lastMsg.ts : rec.last_ts,
        Date.now(),
      );
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw e;
    }
    return { appended: count, offset: newOffset };
  }

  // 全量重建单个频道：清空该频道索引后按当前文件完整灌入。
  async fullReconcile(project) {
    if (!this.ready) return;
    const file = this._projectFile(project);
    let msgs = [];
    if (this.store && typeof this.store.readAll === 'function') {
      msgs = this.store.readAll(project, { passive: true });
    } else {
      try {
        msgs = [...completeJsonlRows(fs.readFileSync(file))];
      } catch { return; }
    }

    this._deleteProjectIndex(project);

    const st = fs.statSync(file);
    let lastId = null;
    let lastTs = null;
    let done = 0;
    this.db.exec('BEGIN');
    try {
      for (const m of msgs) {
        this.upsertMessage(m);
        lastId = m.id; lastTs = m.ts;
        done += 1;
        if (done % BATCH === 0) {
          this.db.exec('COMMIT');
          await new Promise((r) => setImmediate(r));
          this.db.exec('BEGIN');
        }
      }
      // 偏移停在最后一个完整换行处，避免把尾部半行当成已同步。
      let offset = st.size;
      try {
        const fd = fs.openSync(file, 'r');
        const tailLen = Math.min(st.size, 65536);
        const tail = Buffer.alloc(tailLen);
        fs.readSync(fd, tail, 0, tailLen, st.size - tailLen);
        fs.closeSync(fd);
        const nl = tail.lastIndexOf(0x0a);
        if (nl >= 0) offset = st.size - tailLen + nl + 1;
        else offset = 0;
      } catch {}
      this.stmts.upsertFile.run(project, st.mtimeMs, st.size, offset, msgs.length, lastId, lastTs, Date.now());
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw e;
    }
    this.refreshCounts();
    return { reconciled: msgs.length };
  }

  _deleteProjectIndex(project) {
    try {
      const rows = this.stmts.projectRowIds.all(project);
      this.db.exec('BEGIN');
      for (const r of rows) this.stmts.ftsDelByRow.run(r.rowid);
      this.stmts.delProjectMsgs.run(project);
      this.stmts.delFile.run(project);
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      this.onError('deleteProject', e);
    }
  }

  // 全量重建（首次、损坏恢复、手动诊断）。
  async rebuildAll() {
    if (!this.ready || this.building) return;
    this.building = true;
    this.status.state = 'building';
    const t0 = Date.now();
    try {
      this.db.exec('DELETE FROM fts; DELETE FROM messages; DELETE FROM files;');
      const names = this._listProjectNames();
      for (const p of names) {
        try { await this.fullReconcile(p); } catch (e) { this.onError(`rebuild:${p}`, e); }
        await new Promise((r) => setImmediate(r));
      }
      this.status.lastBuildMs = Date.now() - t0;
      this.status.lastSyncAt = Date.now();
      this.status.state = 'ready';
      this.refreshCounts();
    } catch (e) {
      this.status.state = 'error';
      this.status.error = String(e && e.message || e);
      this.onError('rebuildAll', e);
    } finally {
      this.building = false;
    }
  }

  // ---------- 查询 ----------

  // opts: { q, sender, project, projects, startMs, endMs, limit, offset }
  search(opts = {}) {
    if (!this.ready) {
      return { total: 0, items: [], degraded: true, error: this.status.error || '索引未就绪' };
    }
    const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
    const offset = Math.max(Number(opts.offset) || 0, 0);

    const build = (useFts) => {
      const where = [];
      const params = [];
      if (Array.isArray(opts.projects) && opts.projects.length) {
        where.push(`project IN (${opts.projects.map(() => '?').join(',')})`);
        params.push(...opts.projects);
      } else if (opts.project) {
        where.push('project = ?');
        params.push(opts.project);
      }
      if (opts.sender) {
        const sender = String(opts.sender).trim();
        // 同时兼容稳定 ID、历史显示名和输入片段；成员量很小，LIKE 成本可忽略。
        where.push("(sender_id = ? OR sender = ? OR sender LIKE ? ESCAPE '\\')");
        params.push(sender, sender, `%${escapeLike(sender)}%`);
      }
      if (opts.startMs != null) { where.push('ts_ms >= ?'); params.push(opts.startMs); }
      if (opts.endMs != null) { where.push('ts_ms < ?'); params.push(opts.endMs); }

      const term = String(opts.q || '').trim();
      let ftsOk = false;
      if (term) {
        if (useFts && [...term].length >= TRIGRAM_MIN_CHARS) {
          where.push('rowid IN (SELECT rowid FROM fts WHERE fts MATCH ?)');
          params.push(ftsPhrase(term));
          ftsOk = true;
        } else {
          where.push("body LIKE ? ESCAPE '\\'");
          params.push(`%${escapeLike(term)}%`);
        }
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      return { whereSql, params, ftsOk };
    };

    const run = (useFts) => {
      const { whereSql, params } = build(useFts);
      const total = this.db.prepare(`SELECT COUNT(*) n FROM messages m ${whereSql}`).get(...params).n;
      const items = this.db.prepare(`
        SELECT id, project, sender, sender_id AS senderId, type, ts_ms AS tsMs, date, body, reply_to AS replyTo
        FROM messages m ${whereSql}
        ORDER BY ts_ms DESC, rowid DESC
        LIMIT ? OFFSET ?
      `).all(...params, limit, offset);
      return {
        total,
        items: items.map((item) => ({ ...item, summary: messageSearchText(item.body) })),
      };
    };

    try {
      let result;
      try {
        result = run(true);
      } catch (e) {
        // FTS 语法/分词对极端输入不接受时，回退 LIKE，保证搜得到而不是报错。
        if (String(e && e.message || e).includes('fts') || /syntax|MATCH|trigram/i.test(String(e && e.message))) {
          result = run(false);
        } else {
          throw e;
        }
      }
      return { ...result, limit, offset, degraded: false };
    } catch (e) {
      // 查询期遇到损坏：尝试自愈重建，本次返回降级空结果。
      if (/malformed|not a database|disk image|corrupt/i.test(String(e && e.message))) {
        this._markCorruptAndRebuild(e);
      } else {
        this.onError('search', e);
      }
      return { total: 0, items: [], degraded: true, error: String(e && e.message || e) };
    }
  }

  dates(project) {
    if (!this.ready || !project) return {};
    try {
      const out = {};
      for (const r of this.stmts.dates.all(project)) out[r.date] = r.n;
      return out;
    } catch (e) { this.onError('dates', e); return {}; }
  }

  firstIdAtDate(project, ymd) {
    if (!this.ready) return null;
    try {
      const r = this.stmts.firstAtDate.get(project, ymd);
      return r ? r.id : null;
    } catch { return null; }
  }

  getStatus() {
    this.refreshCounts();
    return { ...this.status, ready: this.ready };
  }

  close() {
    clearTimeout(this._timer);
    this._closeQuiet();
  }
}
