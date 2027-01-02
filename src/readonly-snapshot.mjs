// Bounded fixed-prefix filesystem snapshot (derived from R4a's proven readSnapshot).
// Never repairs, creates, opens for writing, or follows a file-level link.
import fs from 'node:fs';
import path from 'node:path';

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const sameFile = (a,b) => a.dev === b.dev && a.ino === b.ino;
const sameVersion = (a,b) => sameFile(a,b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

export function readFileSnapshot(dir, filename, { limit, allowAppend = false, allowMissing = false }) {
  if (path.basename(filename) !== filename || filename === '.' || filename === '..' || !Number.isSafeInteger(limit) || limit < 1)
    fail('SNAPSHOT_INVALID', 'Invalid snapshot parameters');
  const file = path.join(dir, filename);
  let initial, fd;
  const changed = () => fail('SNAPSHOT_CHANGED', 'Record changed while reading');
  try {
    initial = fs.lstatSync(file, { bigint: true });
    if (!initial.isFile()) fail('SNAPSHOT_INVALID', 'Record is not a regular file');
    const realFile = fs.realpathSync(file);
    if (path.dirname(path.relative(fs.realpathSync(dir),realFile)) !== '.' || path.basename(realFile) !== filename)
      fail('SNAPSHOT_INVALID', 'Record is outside the selected directory');
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const st = fs.fstatSync(fd, { bigint: true });
    if (!st.isFile() || !sameFile(st,initial)) changed();
    if (st.size > BigInt(limit)) fail('SNAPSHOT_TOO_LARGE', 'Record exceeds the read budget');
    const prefix = () => {
      const bytes = Buffer.alloc(Number(st.size)); let n = 0;
      while (n < bytes.length) {
        const read = fs.readSync(fd,bytes,n,bytes.length-n,n);
        if (!read) changed();
        n += read;
      }
      return bytes;
    };
    const bytes = prefix(), after = fs.fstatSync(fd,{bigint:true});
    if (after.size < st.size || !sameFile(st,after)) changed();
    if (!sameVersion(st,after)) {
      if (!allowAppend || !bytes.equals(prefix())) changed();
      const verified = fs.fstatSync(fd,{bigint:true});
      if (verified.size < st.size || !sameFile(st,verified)) changed();
      // Reject a second simultaneous rewrite instead of returning a mixed prefix.
      if (!sameVersion(after,verified)) changed();
    }
    const final = fs.lstatSync(file,{bigint:true});
    if (!final.isFile() || !sameFile(st,final) || final.size < st.size ||
        (!allowAppend && !sameVersion(st,final))) changed();
    let text;
    try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch { fail('SNAPSHOT_INVALID','Record contains invalid UTF-8'); }
    return { text, fileIdentity: String(st.dev)+':'+String(st.ino) };
  } catch (e) {
    if (e.code === 'ENOENT') {
      if (allowMissing && fd === undefined && initial === undefined) return null;
      fail(initial ? 'SNAPSHOT_CHANGED' : 'SNAPSHOT_MISSING','Record unavailable');
    }
    throw e;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

