// Read-only single-channel archive. Do not call Store.readAll(): it repairs/truncates JSONL.
import fs from 'node:fs';
import path from 'node:path';
import { isValidName } from './store.mjs';

const INPUT_LIMIT = 16 * 1024 * 1024;
const OUTPUT_LIMIT = 32 * 1024 * 1024;

function fail(status, code, message) {
  throw Object.assign(new Error(message), { channelExportStatus: status, code });
}
function tooLarge() {
  fail(413, 'EXPORT_TOO_LARGE', '频道记录过大，超过本次导出上限（原始记录 16 MiB，导出文件 32 MiB）');
}
function missing() {
  fail(404, 'EXPORT_CHANNEL_MISSING', '此频道没有可读取的记录文件');
}
function corrupted(line) {
  fail(422, 'EXPORT_CORRUPT', '频道记录第 ' + line + ' 行不完整或格式异常，未修改原记录');
}

// Fresh physical names plus metadata spelling are checked without touching Store caches or repair paths.
function canonicalName(dir, requested) {
  if (!isValidName(requested)) fail(400, 'EXPORT_INVALID_CHANNEL', '请选择一个有效频道');
  const lower = requested.toLowerCase();
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const names = entries.filter(e => e.isFile() && e.name.endsWith('.jsonl'))
    .map(e => e.name.slice(0, -6)).filter(n => isValidName(n) && n.toLowerCase() === lower);
  if (!names.length) missing();
  const matches = new Set(names);
  const metadata = path.join(dir, 'channels.json');
  // Only read the small existing metadata name index, never copy its contents to the archive.
  let info;
  try { info = fs.lstatSync(metadata); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (info) {
    if (!info.isFile() || info.size > 1024 * 1024) {
      fail(422, 'EXPORT_CHANNEL_INDEX_INVALID', '频道索引异常，无法确认唯一的频道');
    }
    let raw;
    try { raw = JSON.parse(fs.readFileSync(metadata, 'utf8')); }
    catch { fail(422, 'EXPORT_CHANNEL_INDEX_INVALID', '频道索引异常，无法确认唯一的频道'); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail(422, 'EXPORT_CHANNEL_INDEX_INVALID', '频道索引异常，无法确认唯一的频道');
    }
    for (const name of Object.keys(raw)) {
      if (isValidName(name) && name.toLowerCase() === lower) matches.add(name);
    }
  }
  if (matches.size !== 1) fail(409, 'EXPORT_CASE_AMBIGUOUS', '频道存在大小写冲突，无法唯一导出');
  return names[0];
}

function readSnapshot(dir, name) {
  const file = path.join(dir, name + '.jsonl');
  let initial, realFile, realDir, fd;
  try {
    initial = fs.lstatSync(file, { bigint: true });
    if (!initial.isFile()) missing();
    realDir = fs.realpathSync(dir);
    realFile = fs.realpathSync(file);
    if (path.dirname(path.relative(realDir, realFile)) !== '.' || path.basename(realFile) !== name + '.jsonl') missing();
    fd = fs.openSync(file, fs.constants.O_RDONLY |
      (process.platform === 'win32' ? 0 : (fs.constants.O_NOFOLLOW || 0)));
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.ino !== initial.ino || stat.dev !== initial.dev) {
      fail(409, 'EXPORT_CHANNEL_CHANGED', '频道记录刚刚变化，请重试导出');
    }
    if (stat.size > BigInt(INPUT_LIMIT)) tooLarge();
    // One fixed-length snapshot; messages appended after fstat belong to the next export.
    const changed = () => fail(409, 'EXPORT_CHANNEL_CHANGED', '频道记录刚刚变化，请重试导出');
    const readPrefix = () => {
      const result = Buffer.alloc(Number(stat.size));
      let read = 0;
      while (read < result.length) {
        const n = fs.readSync(fd, result, read, result.length - read, read);
        if (!n) changed();
        read += n;
      }
      return result;
    };
    const bytes = readPrefix();
    const after = fs.fstatSync(fd, { bigint: true });
    if (after.size < stat.size) changed();
    if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs) {
      // A legitimate append is fine if the captured prefix itself is unchanged.
      // Reject observable truncation or in-place rewrite instead of silently mixing versions.
      if (!bytes.equals(readPrefix()) || fs.fstatSync(fd, { bigint: true }).size < stat.size) changed();
    }
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { fail(422, 'EXPORT_CORRUPT', '频道记录存在无效 UTF-8，未修改原记录'); }
    if (bytes.length && bytes[bytes.length - 1] !== 10) {
      fail(422, 'EXPORT_CORRUPT', '频道记录尾部尚未写完（缺少换行），未修改原记录');
    }
    return text;
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ELOOP') missing();
    throw e;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function longestRun(s, char) {
  let longest = 0, current = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === char) { current++; if (current > longest) longest = current; }
    else current = 0;
  }
  return longest;
}

// Metadata is a literal inline code span; JSON quoting preserves any old special characters.
function literal(value) {
  const s = JSON.stringify(value);
  const tick = String.fromCharCode(96);
  const fence = tick.repeat(Math.max(1, longestRun(s, tick) + 1));
  return fence + ' ' + s + ' ' + fence;
}
function literalBody(body) {
  const n = Math.max(3, longestRun(body, '~') + 1);
  if (n * 2 > OUTPUT_LIMIT) tooLarge();
  const fence = '~'.repeat(n);
  // Never render message HTML or auto-load remote images. Preserve the original message body literally.
  return fence + 'text\n' + body + (body.endsWith('\n') ? '' : '\n') + fence + '\n\n';
}
function parseMessage(line, number, name) {
  let m;
  try { m = JSON.parse(line); } catch { corrupted(number); }
  if (!m || typeof m !== 'object' || Array.isArray(m) ||
      ['id','ts','from','body'].some(k => typeof m[k] !== 'string') ||
      !m.id || !m.ts || !m.from ||
      /[\uD800-\uDFFF]/u.test(m.body) ||
      (m.project != null && (typeof m.project !== 'string' || m.project.toLowerCase() !== name.toLowerCase())) ||
      (m.type != null && typeof m.type !== 'string') ||
      (m.replyTo != null && typeof m.replyTo !== 'string') ||
      (m.fromId != null && typeof m.fromId !== 'string')) corrupted(number);
  return m;
}

export function exportChannelMarkdown(dir, requested, audit = null) {
  const name = canonicalName(dir, requested);
  const text = readSnapshot(dir, name);
  const sections = [];
  const auditRows = audit ? new Map() : null;
  let lineNumber = 0, count = 0, total = 0, pos = 0;
  // Scan incrementally rather than split millions of blank lines into an array.
  while (pos < text.length) {
    const next = text.indexOf('\n', pos);
    const end = next < 0 ? text.length : next;
    let line = text.slice(pos, end);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    pos = next < 0 ? text.length : next + 1;
    lineNumber++;
    if (!line) continue;
    const m = parseMessage(line, lineNumber, name);
    if(auditRows) auditRows.set(m.id,auditRows.has(m.id)?null:{fromId:m.fromId||null});
    const fields = ['## 消息 ' + (++count), '', '- 时间：' + literal(m.ts),
      '- 作者：' + literal(m.from), '- 消息 ID：' + literal(m.id)];
    if (m.fromId != null) fields.push('- 作者 ID：' + literal(m.fromId));
    if (m.type != null) fields.push('- 类型：' + literal(m.type));
    if (m.replyTo != null) fields.push('- 回复 ID：' + literal(m.replyTo));
    const section = fields.join('\n') + '\n\n' + literalBody(m.body);
    total += Buffer.byteLength(section, 'utf8');
    if (total > OUTPUT_LIMIT) tooLarge();
    sections.push(section);
  }
  const heading = '# ' + name + ' · AgentChat 频道记录\n\n消息数：' + count + '\n\n';
  if (total + Buffer.byteLength(heading, 'utf8') > OUTPUT_LIMIT) tooLarge();
  if(auditRows){
    const snapshot=audit.snapshot(name),byMsg=new Map();
    for(const e of snapshot.events){
      const m=auditRows.get(e.msgId);
      if(!m||m.fromId!==e.fromId)continue;
      let a=byMsg.get(e.msgId);if(!a){a=[];byMsg.set(e.msgId,a)}a.push(e);
    }
    const auditHeading='## 唤醒审计（仅已观察包装进程，不代表任务完成）\n\n- evidence: '+snapshot.state+'；历史或缺失消息来源为 unknown。\n';
    total+=Buffer.byteLength(auditHeading);sections.push(auditHeading);
    for(const [id,m] of auditRows){
      const events=byMsg.get(id)||[],source=events.find(e=>e.kind==='source');
      let line='\n- '+literal(id)+' source: '+(source?.source||'unknown');
      if(source?.reason)line+=' reason: '+source.reason;
      if(source?.source==='verified-wake')line+=' wakeId: '+literal(source.wakeId)+' chainId: '+literal(source.chainId)+' triggerMsgId: '+literal(source.triggerMsgId)+(auditRows.get(source.triggerMsgId)?'':' (reference unavailable)');
      line+='\n';
      for(const e of events.filter(e=>e.kind==='attempt')){
        line+='  - '+literal(e.attemptId)+' target: '+literal(e.target)+' phase: '+e.phase+' atMs: '+e.atMs;
        if(e.targetId)line+=' targetId: '+literal(e.targetId);
        if(e.wakeId)line+=' wakeId: '+literal(e.wakeId)+' chainId: '+literal(e.chainId);
        if(e.phase==='close-observed')line+=' exitCode: '+literal(e.exitCode)+' signal: '+literal(e.signal)+' wrapperDurationMs: '+literal(e.wrapperDurationMs);
        line+='\n';
      }
      total+=Buffer.byteLength(line);if(total>OUTPUT_LIMIT)tooLarge();sections.push(line);
    }
    if(Buffer.byteLength(heading)+total>OUTPUT_LIMIT)tooLarge();
  }
  return { name, bytes: Buffer.from(heading + sections.join(''), 'utf8') };
}