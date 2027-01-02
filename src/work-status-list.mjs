// Local, read-only projection of explicit R5 reports from one existing channel.
// No new durable schema, writes, activity, ACK, hook, or MCP tools.
import fs from 'node:fs';
import crypto from 'node:crypto';
import {isValidName} from './store.mjs';

const MAX_BYTES=16*1024*1024;
const MAX_ROWS=200000;
const MAX_BLOCKS=20000;
const MAX_CACHE=4;
const MAX_LIMIT=50;
const STATES=new Set(['received','working','blocked','done','released']);
const WORK=/^[a-z0-9_-]{1,48}$/;
const OP=/^[A-Za-z0-9_-]{8,80}$/;
const METADATA=['handoffId','note','opId','revision','state','taskId','v','work'];
const own=(obj,k)=>Object.hasOwn(obj,k);
const text=(s,max=128)=>typeof s==='string' && s.length>0 && s.length<=max;
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const date=s=>typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(s) && Number.isFinite(Date.parse(s))?s:null;
const err=(code,message)=>Object.assign(new Error(message),{code});
const unavailable=()=>err('TASK_HISTORY_UNAVAILABLE','Channel history unavailable for a complete task list');
const invalid=()=>err('TASK_INPUT','Invalid task-list request');
const scopeDenied=()=>err('TASK_IDENTITY_REQUIRED','Existing channel membership or the local same-origin UI is required');
const staleCursor=()=>err('TASK_CONFLICT','Channel work list changed; reload from the first page');
const fileStamp=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const briefMessage=m=>({id:m.id,from:typeof m.from==='string'?m.from.slice(0,64):null,ts:date(m.ts),bodyPreview:typeof m.body==='string'?m.body.slice(0,240):''});
const reportBrief=(m,now)=>({...m,stale:m.ts===null?null:now-Date.parse(m.ts)>24*3600*1000});

function uniqueHeader(req,name){
 const values=[];
 for(let i=0;i<req.rawHeaders.length;i+=2)if(req.rawHeaders[i].toLowerCase()===name)values.push(req.rawHeaders[i+1]);
 if(values.length>1)throw scopeDenied();
 return values.length?values[0]:null;
}
function authorize(req,store,channel){
 const name=uniqueHeader(req,'x-agent-name'), id=uniqueHeader(req,'x-agent-identity-id');
 const auth=uniqueHeader(req,'authorization'), localKey=uniqueHeader(req,'x-agent-key');
 if([name,id,auth,localKey].every(x=>x===null)){
  // This is the existing trusted local browser boundary, not a sandbox against
  // already-trusted arbitrary local processes. Cross-site Host/Origin is checked by server.
  if(uniqueHeader(req,'sec-fetch-site')!=='same-origin')throw scopeDenied();
  return;
 }
 if(!isValidName(name)||!text(id)||((auth===null)===(localKey===null)))throw scopeDenied();
 const key=auth!==null?/^Bearer\s+(\S+)$/i.exec(auth)?.[1]:localKey;
 if(!text(key,512))throw scopeDenied();
 const reg=store.registry(), actor=own(reg,name)?reg[name]:null;
 if(!actor?.keyHash||actor.id!==id||!store.verifyAgent(name,key).ok||!store.membersOf(channel).some(m=>m.id===id&&m.name===name))throw scopeDenied();
}

function readSnapshot(file,expected){
 let fd;
 try{
  fd=fs.openSync(file,'r');
  const before=fs.fstatSync(fd,{bigint:true});
  if(!before.isFile()||fileStamp(before)!==expected||before.size>BigInt(MAX_BYTES))throw unavailable();
  const bytes=Buffer.alloc(Number(before.size));
  let pos=0;while(pos<bytes.length){const n=fs.readSync(fd,bytes,pos,bytes.length-pos,pos);if(n<=0)throw unavailable();pos+=n;}
  const after=fs.fstatSync(fd,{bigint:true}), named=fs.lstatSync(file,{bigint:true});
  if(fileStamp(after)!==expected||!named.isFile()||fileStamp(named)!==expected)throw unavailable();
  return bytes;
 }catch(e){if(e.code==='TASK_HISTORY_UNAVAILABLE')throw e;throw unavailable();}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}

function collect(bytes,channel){
 if(bytes.length&&bytes[bytes.length-1]!==10)throw unavailable();
 let raw;try{raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw unavailable();}
 const ids=new Set(), ordinary=new Map(), blocks=new Map(), operations=new Set();
 let number=0;
 for(const line of raw.split('\n')){
  if(!line||line==='\r')continue;
  if(++number>MAX_ROWS)throw unavailable();
  let m;try{m=JSON.parse(line);}catch{throw unavailable();}
  if(!record(m)||!text(m.id)||ids.has(m.id)||m.project!==channel)throw unavailable();
  ids.add(m.id);
  if(!own(m,'taskStatus')){ordinary.set(m.id,briefMessage(m));continue;}
  const t=m.taskStatus;
  // Reject invalid metadata / state transitions rather than infer current work from corrupt/forged rows.
  if(!record(t)||Object.keys(t).sort().join(',')!==METADATA.join(',')||t.v!==1||!text(t.taskId)||!text(t.work,48)||!WORK.test(t.work)||!STATES.has(t.state)||!Number.isSafeInteger(t.revision)||t.revision<1||!text(t.opId,80)||!OP.test(t.opId)||typeof t.note!=='string'||t.note.length>160||/[\x00-\x1f\x7f]/.test(t.note)||!(t.handoffId===null||text(t.handoffId))||m.type!=='notice'||m.replyTo!==t.taskId||!isValidName(m.from)||!text(m.fromId)||!Array.isArray(m.mentions)||m.mentions.length!==0||m.mentionsAll!==false||m.autoReply!==false||m.autoAll!==false)throw unavailable();
  const task=ordinary.get(t.taskId), handoff=t.handoffId===null?null:ordinary.get(t.handoffId);
  if(!task||(t.handoffId!==null&&(!handoff||!['done','released'].includes(t.state))))throw unavailable();
  const op=JSON.stringify([m.fromId,t.opId]);if(operations.has(op))throw unavailable();operations.add(op);
  const key=JSON.stringify([t.taskId,t.work]);
  let block=blocks.get(key);
  if(!block){if(blocks.size>=MAX_BLOCKS)throw unavailable();block={task,taskId:t.taskId,work:t.work,revision:0,claim:null,latestReport:null,reports:new Map(),handoff:null,order:0};blocks.set(key,block);}
  if(t.revision!==block.revision+1||(block.claim?.fromId===m.fromId&&t.state==='received')||(block.claim&&block.claim.fromId!==m.fromId&&t.state!=='received')||(!block.claim&&['blocked','done','released'].includes(t.state)))throw unavailable();
  const report={id:m.id,ts:date(m.ts),from:m.from,fromId:m.fromId,v:1,taskId:t.taskId,work:t.work,state:t.state,revision:t.revision,opId:t.opId,note:t.note,handoffId:t.handoffId};
  block.revision=t.revision;block.latestReport=report;block.order=number;block.reports.set(m.fromId,report);
  if(['working','blocked'].includes(t.state))block.claim=report;
  else if(['done','released'].includes(t.state))block.claim=null;
  if(handoff)block.handoff={...handoff,reportId:report.id,reportedAt:report.ts};
 }
 return [...blocks.values()].sort((a,b)=>b.order-a.order).map(b=>({...b,reports:[...b.reports.values()].slice(-64),reportsTruncated:b.reports.size>64}));
}

export class WorkStatusList {
 constructor(store,workspace){this.store=store;this.workspace=workspace;this.cache=new Map();this.cursorKey=crypto.randomBytes(32);}
 _cursor(payload){const token=Buffer.from(JSON.stringify(payload)).toString('base64url');const sig=crypto.createHmac('sha256',this.cursorKey).update(token).digest('base64url');return token+'.'+sig;}
 _readCursor(value){
  if(typeof value!=='string'||value.length>512||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value))throw invalid();
  const [token,sig]=value.split('.'), sigBytes=Buffer.from(sig,'base64url');
  const expected=crypto.createHmac('sha256',this.cursorKey).update(token).digest();
  if(sigBytes.toString('base64url')!==sig||sigBytes.length!==expected.length||!crypto.timingSafeEqual(sigBytes,expected))throw invalid();
  const payload=Buffer.from(token,'base64url');if(payload.toString('base64url')!==token)throw invalid();
  let c;try{c=JSON.parse(payload.toString('utf8'));}catch{throw invalid();}
  if(!record(c)||c.v!==1||!isValidName(c.channel)||!(c.projectKey===null||text(c.projectKey,120))||!text(c.snapshot,64)||!Number.isSafeInteger(c.offset)||c.offset<=0)throw invalid();
  return c;
 }
 _channelSnapshot(channel,file){
  let st;try{st=fs.lstatSync(file,{bigint:true});}catch(e){if(e.code==='ENOENT')throw err('PROJECT_MISSING','Channel missing');throw unavailable();}
  if(!st.isFile()||st.size>BigInt(MAX_BYTES))throw unavailable();
  const stamp=fileStamp(st), old=this.cache.get(channel);
  if(old?.stamp===stamp){this.cache.delete(channel);this.cache.set(channel,old);return old;}
  this.cache.delete(channel);
  const bytes=readSnapshot(file,stamp), list=collect(bytes,channel);
  const current={stamp,snapshot:sha(stamp+':'+sha(bytes)),list};
  this.cache.set(channel,current);while(this.cache.size>MAX_CACHE)this.cache.delete(this.cache.keys().next().value);
  return current;
 }
 read(req,params){
  for(const k of new Set(params.keys()))if(!['channel','projectKey','limit','cursor'].includes(k)||params.getAll(k).length!==1)throw invalid();
  const channelArg=params.get('channel');if(!isValidName(channelArg))throw invalid();
  const requested=params.get('projectKey');if(requested!==null&&!text(requested,120))throw invalid();
  const limitText=params.get('limit')??String(MAX_LIMIT);if(!/^[1-9][0-9]?$/.test(limitText)||+limitText>MAX_LIMIT)throw invalid();
  const limit=+limitText;
  const cursor=params.has('cursor')?this._readCursor(params.get('cursor')):null;
  let channel=this.store.resolveProjectName(channelArg);let file=this.store.projectPath(channel);
  if(!fs.existsSync(file)){this.store._invalidateProjectNameIndex();channel=this.store.resolveProjectName(channelArg);file=this.store.projectPath(channel);}
  if(!fs.existsSync(file))throw err('PROJECT_MISSING','Channel missing');
  authorize(req,this.store,channel);
  const projectKey=this.workspace.visibleProjectKeyForChannelDir(this.store.channelOf(channel).dir);
  if(requested!==null&&requested!==projectKey)throw err('TASK_IDENTITY_REQUIRED','Project key does not match the existing channel binding');
  if(cursor&&(cursor.channel!==channel||cursor.projectKey!==projectKey))throw staleCursor();
  const snap=this._channelSnapshot(channel,file);
  const offset=cursor?.offset??0;
  if(cursor&&(cursor.snapshot!==snap.snapshot||offset>=snap.list.length))throw staleCursor();
  const now=Date.now();const items=snap.list.slice(offset,offset+limit).map(b=>({channel,projectKey,taskId:b.taskId,work:b.work,revision:b.revision,task:b.task,taskCreatedAt:b.task.ts,latestReport:reportBrief(b.latestReport,now),claim:b.claim?reportBrief(b.claim,now):null,reports:b.reports.map(m=>reportBrief(m,now)),reportsTruncated:b.reportsTruncated,handoff:b.handoff,handoffTime:b.handoff?.ts??null,completedAt:b.latestReport.state==='done'&&!b.claim?b.latestReport.ts:null}));
  const next=offset+items.length;
  return {ok:true,channel,projectKey,items,limit,nextCursor:next<snap.list.length?this._cursor({v:1,channel,projectKey,snapshot:snap.snapshot,offset:next}):null,scope:{kind:'channel',complete:true,source:'reported'}};
 }
}
