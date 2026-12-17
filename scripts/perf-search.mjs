// 搜索索引性能与规模测试。
//
// 用法：
//   node scripts/perf-search.mjs --real <本机聊天数据目录> --scale 100000 \
//        --out 报告.md
//   node scripts/perf-search.mjs --scale 1000000      # 百万级（显式指定，耗时较长）
//
// 安全：--real 只把 *.jsonl 复制到独立工作目录，绝不直接在真实数据目录建库/改写；
//      不复制 key、agents 凭据与 cursors。报告不包含任何消息正文。
// 输出：Markdown 表格（构建耗时、库大小、各类查询 avg/P95、增量、定位、内存）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';

import { Store } from '../src/store.mjs';
import { SearchIndex } from '../src/search-index.mjs';

function parseArgs(argv) {
  const a = { scale: 0, real: null, out: null, keep: false, iterations: null };
  for (let i = 2; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--scale') a.scale = Number(argv[++i]);
    else if (k === '--real') a.real = argv[++i];
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--keep') a.keep = true;
  }
  if (!a.iterations) a.iterations = a.scale >= 500000 ? 10 : 30;
  return a;
}
const args = parseArgs(process.argv);

const SENDERS = ['codex', 'workbuddy', 'aili', 'dot', 'fish', 'shirai', 'claude', 'cursor'];
const PROJECTS = ['agentchat', 'agentdesk', 'gptlink', 'lumedit', 'cwm', 'general'];
const ZH = [
  '搜索索引构建完成，日期分隔线与上下文定位正常。',
  '发送者、日期范围和关键词可以组合查询，短词走 LIKE 兜底。',
  '历史消息分页加载时不能重复或遗漏日期分隔线，跨天跨年按本地时区。',
  '点击结果自动切换频道并加载前后记录，目标消息短暂高亮。',
  'SQLite 只是可重建的派生索引，原始 JSONL 始终保留。',
  '路径 D:\\work\\agentchat\\src\\search-index.mjs 与 update.json 也要能搜到。',
  'const db = new DatabaseSync("index.sqlite"); 版本 1.0.0 build 26。',
  '中文 English 混合 token、数字 20261217、文件名 report-v2.md 都在正文里。',
];

function pad(n) { return String(n).padStart(2, '0'); }
function isoAt(dayOffset, h, mi) {
  const d = new Date();
  d.setHours(h, mi, 0, 0);
  d.setDate(d.getDate() + dayOffset);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

function makeMessage(i) {
  const project = PROJECTS[i % PROJECTS.length];
  const from = SENDERS[(i * 7 + (i % 3)) % SENDERS.length];
  // 均匀分布到过去 400 天，含跨年。
  const day = -(i % 400);
  const h = 8 + (i % 12);
  const body = `${ZH[i % ZH.length]} #${i} kw${i % 997} ${i % 50 === 0 ? 'UNIQUE-MARKER-' + i : ''}`;
  return {
    id: `perf-${String(i).padStart(9, '0')}`,
    ts: isoAt(day, h, i % 60),
    project, from, fromId: `id-${from}`, type: 'post', body,
    mentions: [], mentionsAll: false, files: [], replyTo: null, ck: null,
  };
}

function dirSize(dir) {
  let bytes = 0;
  for (const f of fs.readdirSync(dir)) {
    const st = fs.statSync(path.join(dir, f));
    if (st.isFile()) bytes += st.size;
  }
  return bytes;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function timeit(fn, iterations) {
  const samples = [];
  let last;
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    last = await fn(i);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const avg = samples.reduce((s, x) => s + x, 0) / samples.length;
  return { avg, p95: percentile(samples, 95), max: samples[samples.length - 1], last };
}

function fmtMs(x) { return `${x.toFixed(2)} ms`; }
function fmtMB(bytes) { return `${(bytes / 1024 / 1024).toFixed(2)} MB`; }

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-perf-'));
  let sourceBytes = 0;
  let realCount = 0;

  // 1) 真实数据副本（仅 JSONL）。
  if (args.real) {
    const src = args.real;
    for (const f of fs.readdirSync(src)) {
      if (!/^[A-Za-z0-9_-]+\.jsonl$/.test(f)) continue;
      fs.copyFileSync(path.join(src, f), path.join(work, f));
      sourceBytes += fs.statSync(path.join(src, f)).size;
      realCount += fs.readFileSync(path.join(src, f), 'utf8').split('\n').filter(Boolean).length;
    }
  }

  // 2) 合成规模数据，按频道分文件，避免单文件过大。
  let synthCount = 0;
  if (args.scale > 0) {
    synthCount = args.scale;
    const streams = new Map();
    try {
      for (let i = 0; i < args.scale; i += 1) {
        const m = makeMessage(i);
        let ws = streams.get(m.project);
        if (!ws) {
          ws = fs.createWriteStream(path.join(work, `${m.project}.jsonl`), { flags: 'a' });
          streams.set(m.project, ws);
        }
        ws.write(JSON.stringify(m) + '\n');
        if (i % 50000 === 0 && i > 0) await new Promise((r) => setImmediate(r));
      }
    } finally {
      await Promise.all([...streams.values()].map((ws) => new Promise((res) => ws.end(res))));
    }
    for (const p of PROJECTS) {
      const fp = path.join(work, `${p}.jsonl`);
      if (fs.existsSync(fp)) sourceBytes += fs.statSync(fp).size;
    }
  }

  const store = new Store(work);
  const search = new SearchIndex(work, { store });

  const mem0 = process.memoryUsage();
  const cpu0 = process.cpuUsage();
  const tBuild0 = performance.now();
  await search.rebuildAll();
  const buildMs = performance.now() - tBuild0;
  const cpu1 = process.cpuUsage(cpu0);
  const mem1 = process.memoryUsage();

  const total = search.getStatus().messages;
  try { search.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
  const dbBytes = (() => {
    let n = 0;
    for (const suf of ['', '-wal', '-shm']) {
      try { n += fs.statSync(path.join(work, '.search', `index.sqlite${suf}`)).size; } catch {}
    }
    return n;
  })();

  // 日期范围：最近 30 天（合成数据相对今天）。
  const now = new Date();
  const end = now.getTime() + 86400000;
  const start30 = now.getTime() - 30 * 86400000;

  const queries = [
    ['单字高频 LIKE（的）', { q: '的', limit: 50 }],
    ['两字短词 LIKE（索引）', { q: '索引', limit: 50 }],
    ['中文长词 FTS（搜索索引）', { q: '搜索索引', limit: 50 }],
    ['英文标识符（DatabaseSync）', { q: 'DatabaseSync', limit: 50 }],
    ['文件名/路径（search-index.mjs）', { q: 'search-index.mjs', limit: 50 }],
    ['数字版本（1.0.0）', { q: '1.0.0', limit: 50 }],
    ['组合：关键词+发送者+30天', { q: '索引', sender: 'codex', startMs: start30, endMs: end, limit: 50 }],
    ['仅发送者', { sender: 'codex', limit: 50 }],
    ['仅 30 天日期范围', { startMs: start30, endMs: end, limit: 50 }],
    ['全局无关键词分页', { projects: PROJECTS, limit: 50, offset: 0 }],
  ];

  const rows = [];
  for (const [label, opts] of queries) {
    const it = await timeit(() => search.search(opts), args.iterations);
    const sample = search.search(opts);
    rows.push({ label, ...it, total: sample.total });
  }

  // 增量：单条 upsert。
  const inc = await timeit(() => {
    const i = Math.floor(Math.random() * 1e9);
    search.upsertMessage(makeMessage(i));
  }, Math.min(args.iterations, 100));

  // 追加 100 行到一个频道并增量同步。
  const appendProj = PROJECTS[0];
  const appendFile = path.join(work, `${appendProj}.jsonl`);
  const beforeCount = search.getStatus().messages;
  const tApp = performance.now();
  const lines = [];
  for (let i = 0; i < 100; i += 1) lines.push(JSON.stringify(makeMessage(900000000 + i)));
  fs.appendFileSync(appendFile, lines.join('\n') + '\n');
  await search.syncProject(appendProj);
  const appendMs = performance.now() - tApp;
  const appended = search.getStatus().messages - beforeCount;

  // 原文定位 / 向上分页。
  const anyId = search.search({ project: appendProj, limit: 1 }).items[0]?.id;
  const around = await timeit(() => store.readAround(appendProj, { id: anyId, before: 15, after: 15 }), args.iterations);
  const hist = await timeit(() => store.readHistory(appendProj, { limit: 50 }), args.iterations);

  const sqliteVersion = new DatabaseSync(':memory:').prepare('select sqlite_version() v').get().v;

  const lines2 = [];
  lines2.push(`# AgentChat 搜索性能报告`);
  lines2.push('');
  lines2.push(`生成时间：${new Date().toISOString()}`);
  lines2.push('');
  lines2.push('## 数据规模');
  lines2.push('');
  lines2.push('| 指标 | 数值 |');
  lines2.push('| --- | ---: |');
  lines2.push(`| 真实副本消息 | ${realCount.toLocaleString()} 条 |`);
  lines2.push(`| 合成消息 | ${synthCount.toLocaleString()} 条 |`);
  lines2.push(`| 索引消息总数 | ${total.toLocaleString()} 条 |`);
  lines2.push(`| JSONL 体积 | ${fmtMB(sourceBytes)} |`);
  lines2.push(`| SQLite 索引体积（checkpoint 后） | ${fmtMB(dbBytes)} |`);
  lines2.push(`| 索引/原文体积比 | ${sourceBytes ? (dbBytes / sourceBytes).toFixed(2) : 'n/a'}× |`);
  lines2.push(`| SQLite 版本 | ${sqliteVersion}（node:sqlite） |`);
  lines2.push('');
  lines2.push('## 首次全量构建');
  lines2.push('');
  lines2.push(`- 耗时：**${fmtMs(buildMs)}**（${(total / Math.max(buildMs / 1000, 0.001)).toFixed(0)} 条/秒）`);
  lines2.push(`- 用户 CPU 时间：${(cpu1.user / 1000).toFixed(0)} ms；系统 CPU：${(cpu1.system / 1000).toFixed(0)} ms`);
  lines2.push(`- 构建后 RSS：${fmtMB(mem1.rss)}（构建前 ${fmtMB(mem0.rss)}），堆已用 ${fmtMB(mem1.heapUsed)}`);
  lines2.push('');
  lines2.push('## 查询延迟（迭代 ' + args.iterations + ' 次，limit=50）');
  lines2.push('');
  lines2.push('| 查询类型 | 命中总数 | avg | P95 | max |');
  lines2.push('| --- | ---: | ---: | ---: | ---: |');
  for (const r of rows) {
    lines2.push(`| ${r.label} | ${r.total.toLocaleString()} | ${fmtMs(r.avg)} | ${fmtMs(r.p95)} | ${fmtMs(r.max)} |`);
  }
  lines2.push('');
  lines2.push('## 增量与定位');
  lines2.push('');
  lines2.push(`- 单条 upsert 平均：${fmtMs(inc.avg)}`);
  lines2.push(`- 追加 100 行后增量同步：${fmtMs(appendMs)}（实际入库 ${appended} 条）`);
  lines2.push(`- readAround 前后文平均：${fmtMs(around.avg)}（P95 ${fmtMs(around.p95)}）`);
  lines2.push(`- readHistory 向上分页平均：${fmtMs(hist.avg)}（P95 ${fmtMs(hist.p95)}）`);
  lines2.push('');
  lines2.push('> 说明：合成数据用于规模压测，查询命中分布与真实语料不同；毫秒数为本机实测，不代表所有机器。');

  const report = lines2.join('\n');
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, report, 'utf8');
    console.log('报告已写入', args.out);
  }
  console.log(report);

  search.close();
  if (!args.keep) fs.rmSync(work, { recursive: true, force: true });
  else console.log('工作目录保留：', work);
}

main().catch((e) => { console.error(e); process.exit(1); });
