// R6a: bounded, current project evidence only. No persistent cache or writes.
import fs from 'node:fs';
import path from 'node:path';
import {readFileSnapshot} from './readonly-snapshot.mjs';

export const MEMORY_CATEGORIES=['summary','diary','report','decision','acceptance','handoff','guidelines'];
const GROUPS={
 summary:['总结','summary','summaries'],
 diary:['日记','diary','journal','logs'],
 report:['报告','调研','测试报告','report','reports'],
 decision:['决策','裁定','decision','decisions'],
 acceptance:['验收','验收报告','acceptance','verification'],
 handoff:['交接','handoff'],
 guidelines:['准则','规范','guidelines','rules'],
};
const ROOT_FILES=new Map([
 ['PROJECT-SUMMARY.md','summary'],['SUMMARY.md','summary'],['总结.md','summary'],['项目总结.md','summary'],
 ['DECISIONS.md','decision'],['决策.md','decision'],['ACCEPTANCE.md','acceptance'],['验收.md','acceptance'],
 ['HANDOFF.md','handoff'],['交接.md','handoff'],['准则.md','guidelines'],['日记.md','diary'],
]);
const categories=new Map(Object.entries(GROUPS).flatMap(([cat,names])=>names.map(n=>[n.toLowerCase(),cat])));
const EXT=new Set(['.md','.markdown','.txt']);
const LIMIT={file:2*1024*1024,bytes:16*1024*1024,files:512,entries:4096,depth:3,lines:100000};
export class MemoryReadError extends Error{constructor(code,message){super(message);this.code=code}}
const fail=(c,m)=>{throw new MemoryReadError(c,m)};
const changed=()=>fail('MEMORY_CHANGED','Selected project records changed during reading; retry.');
const mismatch=()=>fail('MEMORY_SCOPE_MISMATCH','The explicit memory directory must match the current channel binding and live configured workspace.');
const limitCode=()=>fail('INVALID_ARGUMENT','Provide a nonempty literal phrase or one record category; limit 1–20.');
const comparable=s=>process.platform==='win32'?path.normalize(s).toLowerCase():path.normalize(s);
const eqPath=(a,b)=>comparable(a)===comparable(b);
export const memoryPathConfigured=p=>typeof p==='string'&&p.trim()===p&&path.isAbsolute(p)&&(process.platform!=='win32'||/^[a-z]:[\\/]/i.test(p))&&!/[\u0000-\u001f]/.test(p);
const privateName=n=>n.startsWith('.')||n.startsWith('_')||/^(chat|cache|node_modules|attachments|cursors|archive|backup)$/i.test(n)||/(^|[_. -])(private|secret|secrets|keys?|tokens?|passwords?|credentials?|config|env)([_. -]|$)/i.test(n)||/隐私|密钥|凭证|密码|私密/.test(n);
const segment=n=>typeof n==='string'&&n.length>0&&n.length<=120&&n===n.trim()&&!privateName(n)&&n!=='.'&&n!=='..'&&!/[\\/<>:"|?*\u0000-\u001f]/.test(n)&&!/[ .]$/.test(n);
const stat=p=>fs.lstatSync(p,{bigint:true});
const id=s=>String(s.dev)+':'+String(s.ino);
const version=(a,b)=>id(a)===id(b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
function directoryProof(input){
 if(!memoryPathConfigured(input))mismatch();
 try{
  const p=path.resolve(input),r=path.parse(p).root;
  let cursor=r;
  for(const n of path.relative(r,p).split(path.sep).filter(Boolean)){
   cursor=path.join(cursor,n);
   const s=stat(cursor);if(!s.isDirectory()||s.isSymbolicLink())mismatch();
  }
  const real=fs.realpathSync(p),s=stat(p);
  if(!s.isDirectory()||s.isSymbolicLink()||!eqPath(p,real))mismatch();
  return {path:p,stat:s,real};
 }catch(e){if(e instanceof MemoryReadError)throw e;mismatch()}
}
function projectProof(root,binding,selected){
 if(!segment(binding))fail('MEMORY_UNBOUND','The selected channel has no supported project binding.');
 if(!memoryPathConfigured(selected))fail('MEMORY_SCOPE_NOT_CONFIGURED','Configure the exact project records directory in AGENT_CHAT_MCP_MEMORY_DIR.');
 const ws=directoryProof(root),expected=path.join(ws.path,binding);
 if(!eqPath(path.resolve(selected),expected))mismatch();
 const project=directoryProof(selected);
 if(!eqPath(project.real,expected)||path.basename(project.real)!==binding||!eqPath(path.dirname(project.real),ws.real))mismatch();
 return {ws,project};
}
function dateIn(text){
 const m=/\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?(?!\d)/.exec(text);
 if(!m)return null;
 const [y,mo,da,hr,mi,se]=m.slice(1).map(Number);
 const date=new Date(Date.UTC(y,mo-1,da));
 if(date.getUTCFullYear()!==y||date.getUTCMonth()+1!==mo||date.getUTCDate()!==da||m[4]&&(hr>23||mi>59||m[6]&&se>59))return null;
 return m[1]+'-'+m[2]+'-'+m[3]+(m[4]?'T'+m[4]+':'+m[5]+(m[6]?':'+m[6]:''):'');
}
function parseArgs(args){
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['q','category','limit'].includes(k)))limitCode();
 const {q,category,limit=10}=args;
 if(q!==undefined&&(typeof q!=='string'||!q.trim()||q.length>256||/[\u0000-\u001f\uD800-\uDFFF]/u.test(q)))limitCode();
 if(category!==undefined&&!MEMORY_CATEGORIES.includes(category)||q===undefined&&category===undefined||!Number.isInteger(limit)||limit<1||limit>20)limitCode();
 return {term:q?.trim().toLowerCase(),category,limit};
}
function collect(project,category){
 const found=[],dirs=[],skipped={unsafe:0,large:0,invalid:0,limit:0};
 let entries=0,exhausted=false;
 function walk(dir,cat,depth){
  if(exhausted)return;
  let st,h;
  try{st=stat(dir);if(!st.isDirectory()||st.isSymbolicLink()||!eqPath(fs.realpathSync(dir),dir)){skipped.unsafe++;return}h=fs.opendirSync(dir)}
  catch{skipped.invalid++;return}
  dirs.push({path:dir,stat:st});
  try{
   for(let e;(e=h.readSync());){
    if(++entries>LIMIT.entries){skipped.limit++;exhausted=true;break}
    const full=path.join(dir,e.name);
    // Root admits only exact record categories and the named root summaries.
    if(!cat){
     const nextCat=categories.get(e.name.toLowerCase()),fileCat=ROOT_FILES.get(e.name);
     if(nextCat&&(!category||nextCat===category)){
      if(e.isSymbolicLink()){skipped.unsafe++;continue}
      if(e.isDirectory())walk(full,nextCat,1);
      continue;
     }
     if(!fileCat||category&&fileCat!==category)continue;
     catFile(full,e,fileCat);
    }else{
     if(privateName(e.name)||e.isSymbolicLink()){skipped.unsafe++;continue}
     if(e.isDirectory()){
      if(depth>=LIMIT.depth)skipped.limit++;else walk(full,cat,depth+1);
     }else if(EXT.has(path.extname(e.name).toLowerCase()))catFile(full,e,cat);
    }
   }
  }catch{skipped.invalid++}finally{h.closeSync()}
 }
 function catFile(full,e,cat){
  if(!segment(e.name)||e.isSymbolicLink()||!e.isFile()){skipped.unsafe++;return}
  try{
   const s=stat(full);
   if(!s.isFile()||s.isSymbolicLink()||s.nlink>1n||!eqPath(fs.realpathSync(full),full)){skipped.unsafe++;return}
   if(s.size>BigInt(LIMIT.file)){skipped.large++;return}
   found.push({full,rel:path.relative(project.path,full).split(path.sep).join('/'),stat:s,cat,filenameDate:dateIn(e.name),mtime:new Date(Number(s.mtimeMs)).toISOString()});
  }catch{skipped.invalid++}
 }
 walk(project.path,null,0);
 found.sort((a,b)=>(b.filenameDate||b.mtime).localeCompare(a.filenameDate||a.mtime)||b.mtime.localeCompare(a.mtime)||a.rel.localeCompare(b.rel));
 return {found,dirs,skipped,entries:Math.min(entries,LIMIT.entries)};
}
function evidenceLabels(text,date){
 const labels=[];
 if(/待确认|未确认|待验收|未验收|未经验证|候选|草案|未通过|draft|unverified|pending/i.test(text))labels.push('explicit_unconfirmed_marker');
 if(/已废弃|已过期|已替代|作废|superseded|obsolete|deprecated/i.test(text))labels.push('explicit_stale_marker');
 if(date&&Date.now()-Date.parse(date.slice(0,10)+'T00:00:00Z')>=90*86400000)labels.push('older_than_90_days_may_be_stale');
 return labels;
}
function excerpt(line,term){
 const at=term===undefined?0:Math.max(0,line.toLowerCase().indexOf(term));
 let a=Math.max(0,at-140),b=Math.min(line.length,at+(term?.length??0)+250);
 if(a>0&&/[\uDC00-\uDFFF]/.test(line[a]))a--;
 if(b<line.length&&/[\uD800-\uDBFF]/.test(line[b-1]))b++;
 return {excerpt:line.slice(a,b),column:a+1,excerptTruncated:a!==0||b!==line.length};
}
// SQLite is deliberately loaded only for the opt-in memory query. No on-disk DB,
// cache or reuse of the asynchronously indexed chat history.
async function matchingRows(rows,term){
 if(term===undefined)return rows;
 if([...term].length<3)return rows.filter(r=>r.lower.includes(term));
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(':memory:');
 try{
  db.exec("CREATE VIRTUAL TABLE records USING fts5(text,tokenize='trigram')");
  const insert=db.prepare('INSERT INTO records(rowid,text) VALUES(?,?)');
  db.exec('BEGIN');for(let i=0;i<rows.length;i++)insert.run(i+1,rows[i].lower);db.exec('COMMIT');
  const hits=db.prepare('SELECT rowid FROM records WHERE records MATCH ?').all('"'+term.replaceAll('"','""')+'"');
  return hits.map(h=>rows[Number(h.rowid)-1]).filter(r=>r.lower.includes(term));
 }finally{db.close()}
}
export async function readProjectMemories({workspaceRoot,binding,selectedDir,channel,args}){
 const {term,category,limit}=parseArgs(args);
 const {ws,project}=projectProof(workspaceRoot,binding,selectedDir);
 const {found,dirs,skipped,entries}=collect(project,category),scanned=[],rows=[];
 let bytes=0,linesRead=0;
 for(const f of found){
  if(scanned.length>=LIMIT.files||bytes+Number(f.stat.size)>LIMIT.bytes){skipped.limit++;continue}
  try{
   const parent=directoryProof(path.dirname(f.full)),before=stat(f.full);
   if(!version(before,f.stat))changed();
   const snap=readFileSnapshot(parent.path,path.basename(f.full),{limit:LIMIT.file});
   if(snap.fileIdentity!==id(before)||!version(before,stat(f.full)))changed();
   if(!version(parent.stat,stat(parent.path)))changed();
   bytes+=Number(before.size);scanned.push(f);
   if(snap.text.includes('\0')){skipped.invalid++;continue}
   const lines=snap.text.split(/\r?\n/);
   if(linesRead+lines.length>LIMIT.lines){skipped.limit++;continue}linesRead+=lines.length;
   const headings=[];let first=true;
   for(let i=0;i<lines.length;i++){
    const line=lines[i];if(!line.trim())continue;
    const header=/^\s*(#{1,6})\s/.exec(line),d=header?dateIn(line):null;
    if(header){
     const level=header[1].length;
     while(headings.length&&headings.at(-1).level>=level)headings.pop();
     headings.push({level,date:d,text:line.slice(0,400)});
    }
    const headingDate=[...headings].reverse().find(x=>x.date)?.date||null;
    const heading=headings.at(-1)?.text||'';
    if(term===undefined&&!first&&!d)continue;
    first=false;
    const recordDate=headingDate||f.filenameDate||null;
    const row={path:f.rel,category:f.cat,line:i+1,recordDate,dateSource:headingDate?'heading':f.filenameDate?'filename':null,fileModifiedAt:f.mtime,recordText:line,lower:line.toLowerCase(),heading};
    rows.push(row);
   }
  }catch(e){
   if(e instanceof MemoryReadError||e.code==='SNAPSHOT_CHANGED')changed();
   if(e.code==='SNAPSHOT_TOO_LARGE')skipped.large++;else skipped.invalid++;
  }
 }
 const matched=await matchingRows(rows,term);
 matched.sort((a,b)=>(b.recordDate||b.fileModifiedAt).localeCompare(a.recordDate||a.fileModifiedAt)||b.fileModifiedAt.localeCompare(a.fileModifiedAt)||a.path.localeCompare(b.path)||a.line-b.line);
 const hits=matched.slice(0,limit).map(({recordText,lower,heading,...h})=>({...h,...excerpt(recordText,term),evidenceLabels:evidenceLabels(h.path+'\n'+heading+'\n'+recordText,h.recordDate)}));
 function verify(){
  const p=projectProof(workspaceRoot,binding,selectedDir);
  if(id(p.ws.stat)!==id(ws.stat)||id(p.project.stat)!==id(project.stat))changed();
  try{
   for(const d of dirs){const cur=directoryProof(d.path);if(!version(cur.stat,d.stat))changed()}
   for(const f of scanned){const s=stat(f.full);if(!s.isFile()||s.isSymbolicLink()||!version(s,f.stat)||!eqPath(fs.realpathSync(f.full),f.full))changed()}
  }catch{changed()}
 }
 verify();
 const partial=Object.values(skipped).some(n=>n>0);
 return {verify,result:{project:binding,channel,matchMode:'literal_line',order:'record_date_desc_else_mtime_not_authored_date',hits,matchCount:matched.length,hasMore:matched.length>hits.length,coverage:{partial,discoveredFiles:found.length,scannedFiles:scanned.length,scannedBytes:bytes,entries,skipped,limits:LIMIT},note:'Date and literal status markers are evidence only, not authoritative decisions. Results may be incomplete when coverage.partial; refine category or query.'}};
}
