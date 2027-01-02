import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { listGuideBindings, MAX_GUIDE_BYTES } from '../src/memory-bootstrap.mjs';

const ID = /^\d{8}T\d{9}Z-[a-f0-9]{8}$/;
const safeSegment=n=>typeof n==='string'&&!!n&&n!=='.'&&n!=='..'&&!/[<>:\x22|?*\x00-\x1f\\/]/.test(n)&&!/[ .]$/.test(n)&&!/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(n);
const projectName = n=>safeSegment(n)&&typeof n==='string'&&!!n.trim()&&n===n.trim()&&n.length<=128&&!n.startsWith('.')&&!/[<>:\x22|?*\x00-\x1f\\/]/.test(n)&&!/[ .]$/.test(n);
const ignored = new Set(['.search','_server.lock','_runtime.json','node_modules','.git','cache','synthetic','test-fixtures','fixtures','.testdata','__pycache__']);
const memoryScopes=new Set(['总结','日记','准则','交接','summary','summaries','diary','diaries','rules','handoff','handoffs','memory','notes']);
const inside = (p,r) => { const rel=path.relative(r,p); return !rel || (!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)); };
const fail = () => { throw new Error('Update backup could not be safely verified'); };
function safeStat(p) {
  const st=fs.lstatSync(p);
  if(st.isSymbolicLink() || (!st.isDirectory()&&!st.isFile())) fail();
  if(path.relative(path.resolve(p),fs.realpathSync(p))) fail();
  return st;
}
function hash(file) {
  const h=createHash('sha256'), fd=fs.openSync(file,'r'), buf=Buffer.allocUnsafe(1024*1024);
  try { let n; while((n=fs.readSync(fd,buf,0,buf.length,null)))h.update(buf.subarray(0,n)); }
  finally {fs.closeSync(fd);}
  return h.digest('hex');
}
function entry(file,rel) {
  const st=safeStat(file);
  if(!st.isFile() || st.nlink>1) fail();
  const sha256=hash(file), after=safeStat(file);
  if(st.size!==after.size || st.mtimeMs!==after.mtimeMs || st.ino!==after.ino) fail();
  return {file,rel,size:st.size,sha256};
}
function exists(p) {try{fs.lstatSync(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
function walk(dir,prefix,out,filter=()=>true,depth=0,budget={n:0},exclusions=[]) {
  if(depth>32 || !safeStat(dir).isDirectory()) fail();
  for(const name of fs.readdirSync(dir).sort()) {
    if(++budget.n>100000||!safeSegment(name))fail();
    if(prefix==='data'&&['.search','_server.lock','_runtime.json'].includes(name.toLowerCase()))continue;
    if(prefix.startsWith('memory/')&&ignored.has(name.toLowerCase())){exclusions.push(prefix+'/'+name);continue;}
    const file=path.join(dir,name), rel=prefix+'/'+name, st=safeStat(file);
    if(st.isDirectory()){
      if(prefix.startsWith('memory/')&&depth===0&&(!memoryScopes.has(name.toLowerCase())||prefix==='memory/_agentchat')){exclusions.push(rel);continue;}
      walk(file,rel,out,filter,depth+1,budget,exclusions);
    }
    else if(filter(rel))out.push(entry(file,rel));
    if(out.length>30000)fail();
  }
}
function publicRecord(m){return {id:m.id,date:m.date,version:m.version,size:m.size};}
export function createUpdateBackups({root,dataDir,memoryRoot,configs=[],version,protectedDirs=[]}={}){
  root=path.resolve(root); dataDir=path.resolve(dataDir); memoryRoot=memoryRoot&&path.resolve(memoryRoot);
  function validateRoot(create=false){
    for(const p of [dataDir,memoryRoot,...protectedDirs].filter(Boolean).map(p=>path.resolve(p)))if(inside(root,p)||inside(p,root))fail();
    if(create){let parent=root;while(!exists(parent)){const next=path.dirname(parent);if(next===parent)fail();parent=next;}if(!safeStat(parent).isDirectory())fail();fs.mkdirSync(root,{recursive:true,mode:0o700});}
    if(exists(root)&&!safeStat(root).isDirectory())fail();
  }
  function inventory(){
    const out=[],exclusions=[];
    walk(dataDir,'data',out);
    for(const {label,file} of configs)if(exists(file)){
      if(!/^[a-z0-9_-]+$/i.test(label))fail();
      out.push(entry(file,'config/'+label+'/'+path.basename(file)));
    }
    if(memoryRoot&&exists(memoryRoot)){
      if(!safeStat(memoryRoot).isDirectory())fail();
      const files=['AGENTS.md','INDEX.md'];
      for(const name of files){const file=path.join(memoryRoot,name);if(exists(file))out.push(entry(file,'memory/'+name));}
      const linked=new Set();
      const channelFile=path.join(dataDir,'channels.json');
      if(exists(channelFile)){
        const channelMeta=JSON.parse(fs.readFileSync(channelFile,'utf8'));
        for(const v of Object.values(channelMeta))if(projectName(v?.dir))linked.add(v.dir);
      }
      if(path.basename(memoryRoot).toLowerCase()==='agents'){
        for(const name of fs.readdirSync(memoryRoot))if(projectName(name)&&!name.startsWith('_')&&!ignored.has(name.toLowerCase())&&name!==path.basename(dataDir)&&fs.lstatSync(path.join(memoryRoot,name)).isDirectory())linked.add(name);
      }
      for(const name of [...linked,'_agentchat']){
        const dir=path.join(memoryRoot,name);
        if(!exists(dir))continue;
        if(inside(dir,dataDir)||inside(dataDir,dir))continue;
        walk(dir,'memory/'+name,out,rel=>/\.(md|markdown)$/i.test(rel)||(/^memory\/_agentchat\/[^/]+\.json$/i.test(rel)),0,{n:0},exclusions);
      }
      // Existing explicit guide bindings are exact individual files, never a directory scan.
      for(const item of listGuideBindings(memoryRoot)){
        if(!item.bound || !item.external || !item.exists)continue;
        const file=path.resolve(item.path);
        if(!/\.(md|markdown)$/i.test(file)||!item.isFile||inside(file,root))fail();
        const e=entry(file,'memory/_linked-guides/'+item.key+'/'+path.basename(file));
        if(e.size>MAX_GUIDE_BYTES)fail();
        out.push(e);
      }
    }
    out.sort((a,b)=>a.rel.localeCompare(b.rel));
    if(out.length>30000||out.reduce((n,e)=>n+e.size,0)>4*1024**3)fail();
    if(new Set(out.map(e=>e.rel.toLowerCase())).size!==out.length)fail();
    out.exclusions=[...new Set(exclusions)].sort();return out;
  }
  function record(id,verify=false){
    if(!ID.test(id))fail();
    validateRoot();
    const dir=path.join(root,id);
    if(!safeStat(dir).isDirectory())fail();
    const manifest=path.join(dir,'manifest.json');
    if(!safeStat(manifest).isFile())fail();
    const m=JSON.parse(fs.readFileSync(manifest,'utf8'));
    if(m.format!==1||m.id!==id||!Array.isArray(m.files)||typeof m.version!=='string'||!Number.isFinite(Date.parse(m.date))||!Number.isSafeInteger(m.size)||m.size<0||m.files.length>30000)fail();
    const seen=new Set();
    let size=0;
    for(const f of m.files){
      if(typeof f.rel!=='string'|| !/^(data|config|memory)\//.test(f.rel)||f.rel.split('/').some(s=>!safeSegment(s))||seen.has(f.rel.toLowerCase())||!Number.isSafeInteger(f.size)||f.size<0||!/^[a-f0-9]{64}$/.test(f.sha256))fail();
      seen.add(f.rel.toLowerCase()); size+=f.size;
      if(verify){
        const file=path.join(dir,...f.rel.split('/'));
        const e=entry(file,f.rel);if(e.size!==f.size||e.sha256!==f.sha256)fail();
      }
    }
    if(size!==m.size)fail();
    return m;
  }
  function list(){
    validateRoot();
    if(!exists(root))return [];
    const out=[];
    for(const id of fs.readdirSync(root))if(ID.test(id)){try{out.push(publicRecord(record(id)));}catch{}}
    return out.sort((a,b)=>b.date.localeCompare(a.date));
  }
  function create(){
    try { return createVerified(); } catch { fail(); }
  }
  function createVerified(){
    validateRoot(true);
    const date=new Date().toISOString(), id=date.replace(/[-:.]/g,'')+'-'+randomUUID().slice(0,8);
    const staging=path.join(root,'.pending-'+id), target=path.join(root,id);
    fs.mkdirSync(staging,{mode:0o700});
    try {
      const before=inventory(), files=[];
      for(const {file,rel,size,sha256} of before){
        const dst=path.join(staging,...rel.split('/'));
        fs.mkdirSync(path.dirname(dst),{recursive:true,mode:0o700});
        fs.copyFileSync(file,dst,fs.constants.COPYFILE_EXCL);
        const e=entry(dst,rel);if(e.size!==size||e.sha256!==sha256)fail();
        files.push({rel,size,sha256,source:path.resolve(file)});
      }
      const afterInventory=inventory();
      if(JSON.stringify(before.exclusions)!==JSON.stringify(afterInventory.exclusions))fail();
      const after=afterInventory.map(({file,rel,size,sha256})=>({rel,size,sha256,source:path.resolve(file)}));
      if(JSON.stringify(files)!==JSON.stringify(after))fail();
      const m={format:1,id,date,version:String(version),exclusions:before.exclusions,sources:{data:dataDir,memory:memoryRoot||null,config:Object.fromEntries(configs.map(c=>[c.label,path.resolve(c.file)]))},size:files.reduce((n,e)=>n+e.size,0),files};
      fs.writeFileSync(path.join(staging,'manifest.json'),JSON.stringify(m,null,2),{flag:'wx',mode:0o600});
      fs.renameSync(staging,target);
      record(id,true);
      return publicRecord(m);
    }catch{fail();}
  }
  function remove(id){
    record(id,true);
    const dir=path.join(root,id);
    // Never recursively delete: enumerate every entry, verify manifest exactly,
    // then unlink only these verified files and remove only empty folders.
    const all=[], dirs=[];
    function scan(folder,prefix){
      if(!safeStat(folder).isDirectory())fail();
      dirs.push(folder);
      for(const name of fs.readdirSync(folder)){
        const file=path.join(folder,name),rel=prefix+'/'+name,st=safeStat(file);
        if(st.isDirectory())scan(file,rel);
        else all.push(entry(file,rel));
      }
    }
    for(const name of fs.readdirSync(dir)){
      if(name==='manifest.json')continue;
      if(!['data','memory','config'].includes(name))fail();
      scan(path.join(dir,name),name);
    }
    const expected=record(id,true).files.map(e=>e.rel).sort();
    const expectedDirs=new Set();for(const e of expected){const parts=e.split('/');parts.pop();while(parts.length){expectedDirs.add(path.join(dir,...parts));parts.pop();}}
    if(dirs.some(folder=>!expectedDirs.has(folder)))fail();
    if(JSON.stringify(expected)!==JSON.stringify(all.map(e=>e.rel).sort()))fail();
    for(const e of all){const now=entry(e.file,e.rel);if(now.sha256!==e.sha256)fail();fs.unlinkSync(e.file);}
    for(const folder of dirs.reverse())fs.rmdirSync(folder);
    fs.unlinkSync(path.join(dir,'manifest.json'));
    fs.rmdirSync(dir);
    return true;
  }
  function location(id=null,create=false){
    validateRoot(create);
    return id==null?root:(record(id,true),path.join(root,id));
  }
  return {create,list,remove,location};
}
