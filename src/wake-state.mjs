// R9-2 persistence: strictly bounded non-secret state; no capability material.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const name=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(s);
const uuid=s=>typeof s==='string'&&/^[a-f0-9-]{36}$/.test(s);
const epoch=s=>s==='0'||uuid(s);
const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===keys.slice().sort().join(',');
const assert=x=>{if(!x)throw new Error('Invalid wake state')};
const MAX_BYTES=8*1024*1024;
export function loadWakeState(file,{capacity,now,ttl,limit}){
 let raw;
 try{
  const st=fs.lstatSync(file);assert(st.isFile()&&!st.isSymbolicLink()&&st.size<=MAX_BYTES);
  raw=fs.readFileSync(file,'utf8');
 }catch(e){if(e.code==='ENOENT')return null;throw e}
 const envelope=JSON.parse(raw);
 assert(exact(envelope,['version','state','checksum'])&&envelope.version===1&&envelope.checksum===sha(JSON.stringify(envelope.state)));
 const s=envelope.state;
 assert(exact(s,['chains','paused','seen','epochs','capacityPause'])&&typeof s.capacityPause==='boolean');
 for(const [k,max]of [['chains',capacity],['paused',capacity],['epochs',capacity],['seen',capacity*4]])assert(Array.isArray(s[k])&&s[k].length<=max);
 const unique=(rows,key)=>assert(new Set(rows.map(x=>x[key])).size===rows.length);
 for(const e of s.epochs)assert(exact(e,['project','epoch'])&&name(e.project)&&epoch(e.epoch));
 unique(s.epochs,'project');const epochs=new Map(s.epochs.map(e=>[e.project,e.epoch]));
 const maxTime=now+ttl+24*60*60*1000;
 for(const c of s.chains)assert(exact(c,['chainId','project','count','expires','epoch'])&&uuid(c.chainId)&&name(c.project)&&integer(c.count,0,limit)&&integer(c.expires,0,maxTime)&&c.epoch===(epochs.get(c.project)||'0'));
 unique(s.chains,'chainId');
 for(const p of s.paused)assert(exact(p,['project','reason','count','limit','chainId','epoch'])&&name(p.project)&&p.reason==='chain-limit'&&p.count===limit&&p.limit===limit&&uuid(p.chainId)&&p.epoch===(epochs.get(p.project)||'0'));
 unique(s.paused,'project');
 for(const v of s.seen){
  assert(exact(v,['key','expires'])&&typeof v.key==='string'&&v.key.length<=512&&integer(v.expires,0,maxTime));
  const k=JSON.parse(v.key);assert(Array.isArray(k)&&k.length===3&&name(k[0])&&typeof k[1]==='string'&&k[1].length>0&&k[1].length<=256&&name(k[2]));
 }
 unique(s.seen,'key');
 return s;
}
export function saveWakeState(file,state){
 const bytes=Buffer.from(JSON.stringify({version:1,state,checksum:sha(JSON.stringify(state))})+'\n','utf8');
 assert(bytes.length<=MAX_BYTES);
 // Same directory temp + exclusive create + flushed data + atomic replace.
 const temp=file+'.tmp-'+crypto.randomBytes(8).toString('hex');
 let fd=null;
 try{
  fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=null;
  fs.renameSync(temp,file);
  // Directory durability where supported. Windows generally cannot fsync a directory.
  if(process.platform!=='win32'){
   const d=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(d)}finally{fs.closeSync(d)}
  }
 }catch(e){if(fd!==null)try{fs.closeSync(fd)}catch{};try{fs.unlinkSync(temp)}catch{};throw e}
}
