// R4b server-only evidence, not a task ledger. Never ingest raw hook logs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
const LIMIT=1024*1024, MAX_EVENT=2048, MAX_CHANNELS=128;
const name=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
const msgId=v=>typeof v==='string'&&/^\d{8}-\d{6}-[a-z0-9]{1,4}-[a-f0-9]{4}\d{3,6}$/.test(v);
const agentId=v=>typeof v==='string'&&/^ag_[0-9a-f]{8}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const nullable=(v,check)=>v===null||check(v);
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===keys.slice().sort().join(',');
const base=['version','kind','project','msgId','fromId','atMs'];
const phases=['accepted','spawn-observed','spawn-error','close-observed'];
const reasons=['unknown-token','state-unavailable','expired-or-revoked','identity-mismatch','channel-mismatch'];
const boundedInt=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const signals=new Set(['SIGTERM','SIGKILL','SIGINT','SIGHUP','SIGQUIT','SIGBREAK','SIGABRT','SIGSEGV','SIGPIPE','SIGUSR1','SIGUSR2']);
const noFollow=process.platform==='win32'?0:(fs.constants.O_NOFOLLOW||0);
function valid(e,project){
 if(!e||e.version!==1||e.project!==project||!name(project)||!msgId(e.msgId)||!agentId(e.fromId)||!boundedInt(e.atMs,0,Number.MAX_SAFE_INTEGER))return false;
 if(e.kind==='source'){
  if(!exact(e,[...base,'source','reason','wakeId','chainId','triggerMsgId']))return false;
  if(e.source==='verified-wake')return e.reason===null&&uuid(e.wakeId)&&uuid(e.chainId)&&msgId(e.triggerMsgId);
  return (e.source==='unknown'&&e.reason===null||e.source==='invalid-context'&&reasons.includes(e.reason))&&e.wakeId===null&&e.chainId===null&&e.triggerMsgId===null;
 }
 if(e.kind!=='attempt'||!exact(e,[...base,'attemptId','target','targetId','wakeId','chainId','phase','exitCode','signal','wrapperDurationMs']))return false;
 if(!uuid(e.attemptId)||!name(e.target)||!nullable(e.targetId,agentId)||!nullable(e.wakeId,uuid)||!nullable(e.chainId,uuid)||(e.wakeId===null)!==(e.chainId===null)||!phases.includes(e.phase))return false;
 if(e.phase!=='close-observed')return e.exitCode===null&&e.signal===null&&e.wrapperDurationMs===null;
 return nullable(e.exitCode,v=>boundedInt(v,-2147483648,4294967295))&&nullable(e.signal,v=>signals.has(v))&&nullable(e.wrapperDurationMs,v=>boundedInt(v,0,Number.MAX_SAFE_INTEGER));
}
function baseRow(msg,kind){return{version:1,kind,project:msg.project,msgId:msg.id,fromId:msg.fromId,atMs:Date.now()}}
export class WakeAudit{
 constructor(dir,{limit=LIMIT}={}){this.dir=dir;this.root=path.join(dir,'_wake-audit');this.limit=limit;this.faults=new Set();this.globalFault=false}
 fault(project){if(this.faults.size<MAX_CHANNELS)this.faults.add(project);else this.globalFault=true}
 // Validate physical root, reject links/reparse points; no external path traversal.
 file(project,create){
  if(!name(project))throw Error('invalid');
  if(create)try{fs.mkdirSync(this.root,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
  const root=fs.lstatSync(this.root);if(!root.isDirectory()||root.isSymbolicLink()||fs.realpathSync(this.root)!==path.join(fs.realpathSync(this.dir),'_wake-audit'))throw Error('invalid root');
  const file=path.join(this.root,project+'.jsonl');
  let st;try{st=fs.lstatSync(file,{bigint:true})}catch(e){if(e.code!=='ENOENT'||!create)throw e}
  if(st&&(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(file)!==path.join(fs.realpathSync(this.root),project+'.jsonl')))throw Error('invalid file');
  if(!st){
   // Stop at capacity without enumerating unbounded history.
   const d=fs.opendirSync(this.root);let count=0;try{while(d.readSync()){if(++count>=MAX_CHANNELS)throw Error('capacity')}}finally{d.closeSync()}
  }
  return {file,st};
 }
 append(e){
  const project=e?.project;let fd;
  try{
   if(!valid(e,project))throw Error('invalid record');
   const bytes=Buffer.from(JSON.stringify(e)+'\n','utf8');if(bytes.length>MAX_EVENT)throw Error('event capacity');
   const {file,st}=this.file(project,true);
   fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_APPEND|noFollow|(st?0:fs.constants.O_CREAT|fs.constants.O_EXCL),0o600);
   const opened=fs.fstatSync(fd,{bigint:true});if(!opened.isFile()||(st&&(opened.ino!==st.ino||opened.dev!==st.dev)))throw Error('changed');
   const size=Number(opened.size);
   // Once the reserved final event margin is reached, persistently report partial without rolling over.
   if(size>=this.limit-MAX_EVENT||size+bytes.length>this.limit)throw Error('capacity');
   if(size){const tail=Buffer.alloc(1);if(fs.readSync(fd,tail,0,1,size-1)!==1||tail[0]!==10)throw Error('truncated')}
   if(fs.writeSync(fd,bytes)!==bytes.length)throw Error('short write');
   return true;
  }catch{this.fault(project);return false}finally{if(fd!==undefined)try{fs.closeSync(fd)}catch{}}
 }
 source(msg,ctx){
  const verified=ctx.kind==='verified-wake';
  return this.append({...baseRow(msg,'source'),source:ctx.kind,reason:ctx.reason||null,wakeId:verified?ctx.wakeId:null,chainId:verified?ctx.chainId:null,triggerMsgId:verified?ctx.triggerMsgId:null});
 }
 begin(msg,target,agent,cap){
  const common={...baseRow(msg,'attempt'),attemptId:crypto.randomUUID(),target,targetId:agentId(agent?.id)?agent.id:null,wakeId:cap?.wakeId||null,chainId:cap?.chainId||null};
  let spawnAt=null,spawnRecorded=false;
  return (phase,exitCode=null,signal=null)=>{
   // Each append is independent; missing source/lifecycle is incomplete evidence, not a failed message.
   if(phase==='spawn-observed')spawnAt=performance.now();
   const row={...common,atMs:Date.now(),phase,exitCode:boundedInt(exitCode,-2147483648,4294967295)?exitCode:null,signal:signals.has(signal)?signal:null,wrapperDurationMs:phase==='close-observed'&&spawnAt!==null&&spawnRecorded?Math.max(0,Math.round(performance.now()-spawnAt)):null};
   const ok=this.append(row);if(phase==='spawn-observed')spawnRecorded=ok;
   return ok;
  };
 }
 snapshot(project){
  let fd;
  try{
   const {file,st}=this.file(project,false);if(st.size>BigInt(this.limit))throw Error('oversized');
   fd=fs.openSync(file,fs.constants.O_RDONLY|noFollow);
   const before=fs.fstatSync(fd,{bigint:true});if(!before.isFile()||before.ino!==st.ino||before.dev!==st.dev||before.size!==st.size)throw Error('changed');
   const bytes=Buffer.alloc(Number(before.size));let pos=0;while(pos<bytes.length){const n=fs.readSync(fd,bytes,pos,bytes.length-pos,pos);if(!n)throw Error('short');pos+=n}
   const after=fs.fstatSync(fd,{bigint:true});if(after.size!==before.size||after.mtimeNs!==before.mtimeNs||after.ctimeNs!==before.ctimeNs)throw Error('changed');
   if(bytes.length&&bytes[bytes.length-1]!==10)throw Error('truncated');
   const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
   const events=[],seen=new Set(),attempts=new Map();
   for(const line of text.split('\n')){
    if(!line)continue;
    if(Buffer.byteLength(line)>MAX_EVENT)throw Error('oversized event');
    const e=JSON.parse(line);if(!valid(e,project))throw Error('schema');
    const key=e.kind==='source'?'source:'+e.msgId:e.attemptId+':'+e.phase;
    if(seen.has(key))throw Error('duplicate');seen.add(key);
    if(e.kind==='attempt'){
     const a=attempts.get(e.attemptId);
     const key=JSON.stringify([e.msgId,e.fromId,e.target,e.targetId,e.wakeId,e.chainId]);
     if(a&&a.key!==key)throw Error('attempt mismatch');
     if(!a)attempts.set(e.attemptId,{key,spawn:false});
     const cur=attempts.get(e.attemptId);
     if(e.phase==='spawn-observed')cur.spawn=true;
     if(e.wrapperDurationMs!==null&&!cur.spawn)throw Error('duration unobserved');
    }
    events.push(e);
   }
   return{state:this.globalFault||this.faults.has(project)||bytes.length>=this.limit-MAX_EVENT?'partial':'available',events};
  }catch{return{state:'unavailable',events:[]}}finally{if(fd!==undefined)try{fs.closeSync(fd)}catch{}}
 }
}
