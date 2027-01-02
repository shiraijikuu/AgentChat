// Read-only local MCP adapter. Do not call Store.readAll(), registry(), pull(), or inbox.
import fs from 'node:fs';
import path from 'node:path';
import { readFileSnapshot } from './readonly-snapshot.mjs';
import { inspectConnection, readWorkspaceRoot } from './mcp-discovery.mjs';
import { memoryPathConfigured, readProjectMemories, MemoryReadError } from './memory-search.mjs';
import { messageSearchText } from './card-protocol.mjs';

const MAX_INDEX = 1024*1024;
const MAX_HISTORY = 16*1024*1024;
const MAX_PAGE = 64*1024;
const nameOK = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x);
const idOK = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);
const plain = x => !!x && typeof x === 'object' && !Array.isArray(x);
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const validText = x => typeof x === 'string' && !/[\uD800-\uDFFF]/u.test(x);
const fail = (code,message) => { throw new ReadonlyToolError(code,message); };
export class ReadonlyToolError extends Error {
  constructor(code,message){super(message);this.code=code;}
}

// Host-level scope binding only. This does not create a new account or authenticate via a key.
export function configuredScope(env=process.env){
  const {AGENT_CHAT_MCP_CHANNEL:channel,AGENT_CHAT_MCP_AGENT:agent,AGENT_CHAT_MCP_IDENTITY_ID:identityId,AGENT_CHAT_DIR:dataDir}=env;
  if (!nameOK(channel)||!nameOK(agent)||!idOK(identityId)||typeof dataDir!=='string'||!path.isAbsolute(dataDir)) return null;
  const memoryDir=env.AGENT_CHAT_MCP_MEMORY_DIR;
  return Object.freeze({channel,agent,identityId,dataDir,...(memoryPathConfigured(memoryDir)?{memoryDir}:{})});
}
function readIndex(dir,file,required,code){
  let result, data;
  try { result=readFileSnapshot(dir,file,{limit:MAX_INDEX,allowMissing:!required}); }
  catch(e){
    if(e.code==='SNAPSHOT_CHANGED')fail('SCOPE_CHANGED','Channel or identity changed during reading; retry.');
    fail(code,'Selected scope index is missing, malformed or exceeds the limit.');
  }
  if(!result)return {data:{},snapshot:null};
  try{data=JSON.parse(result.text)}catch{fail(code,'Selected scope index is malformed.')}
  if(!plain(data))fail(code,'Selected scope index is malformed.');
  return {data,snapshot:result};
}
function resolveChannel(dir,requested,metadata){
  let entries;
  try{entries=fs.readdirSync(dir,{withFileTypes:true})}catch{fail('CHANNEL_MISSING','Selected channel is unavailable.')}
  const matching=entries.filter(e=>e.name.endsWith('.jsonl')&&same(e.name.slice(0,-6),requested));
  const names=new Set(matching.map(e=>e.name.slice(0,-6)));
  for(const nm of Object.keys(metadata))if(nameOK(nm)&&same(nm,requested))names.add(nm);
  if(names.size>1)fail('CHANNEL_AMBIGUOUS','Selected channel has a case conflict.');
  if(matching.length!==1||!matching[0].isFile())fail('CHANNEL_MISSING','Selected channel has no readable record.');
  const canonical=matching[0].name.slice(0,-6);
  if(canonical!==requested)fail('CHANNEL_MISMATCH','Use the exact canonical channel in the host configuration.');
  let st;
  try { st=fs.lstatSync(path.join(dir,canonical+'.jsonl'),{bigint:true}); } catch { fail('CHANNEL_MISSING','Selected channel record is unavailable.'); }
  if(!st.isFile())fail('CHANNEL_MISSING','Selected channel has no readable record.');
  return {project:canonical,channelIdentity:String(st.dev)+':'+String(st.ino)};
}
function refs(value){
  if(!plain(value))return null;
  const projects=Array.isArray(value.projects)?value.projects: nameOK(value.project)?[value.project]:[];
  const spoken=Array.isArray(value.spoken)?value.spoken:projects;
  return {projects:projects.filter(nameOK),spoken:spoken.filter(nameOK)};
}
const belongs=(value,project)=>project==='general'||refs(value)?.projects.some(x=>same(x,project));
function scopeRead(dir,scope){
  const channels=readIndex(dir,'channels.json',false,'CHANNEL_INDEX_INVALID');
  const {project,channelIdentity}=resolveChannel(dir,scope.channel,channels.data);
  const registry=readIndex(dir,'agents.json',true,'REGISTRY_INVALID');
  const all=Object.entries(registry.data), names=all.filter(([name])=>same(name,scope.agent));
  if(names.length>1||all.filter(([,value])=>plain(value)&&value.id===scope.identityId).length>1)
    fail('IDENTITY_AMBIGUOUS','Configured identity is ambiguous.');
  const entry=names[0];
  if(!entry||entry[0]!==scope.agent||!plain(entry[1])||entry[1].id!==scope.identityId)
    fail('IDENTITY_MISMATCH','Configured identity is missing or changed.');
  if(!belongs(entry[1],project))fail('SCOPE_FORBIDDEN','Configured identity is not a member of the selected channel.');
  // Keep raw indices internal. Do not serialize registry, metadata or credential hashes.
  const meta=Object.hasOwn(channels.data,project)?channels.data[project]:null;
  return {project,channelIdentity,all,memoryBinding:plain(meta)&&typeof meta.dir==='string'?meta.dir:null};
}
function verifyScope(dir,scope,before,tool,result){
  let current;
  try {
    current=scopeRead(dir,scope);
    if(current.project!==before.project||current.channelIdentity!==before.channelIdentity||
       (tool==='who'&&JSON.stringify(membersOf(current))!==JSON.stringify(result))||
       (tool==='search_memories'&&current.memoryBinding!==before.memoryBinding))
      fail('SCOPE_CHANGED','Channel or identity changed during reading; retry.');
  } catch { fail('SCOPE_CHANGED','Channel or identity changed during reading; retry.'); }
  // Unrelated agent activity/keyHash/lastSeen or channel title changes do not invalidate this read.
}
function readLog(dir,project,channelIdentity){
  try{
    const s=readFileSnapshot(dir,project+'.jsonl',{limit:MAX_HISTORY,allowAppend:true});
    if(s.fileIdentity!==channelIdentity)fail('SCOPE_CHANGED','Selected channel was replaced during reading; retry.');
    if(s.text && !s.text.endsWith('\n'))fail('CHANNEL_CORRUPT','Selected channel has an incomplete record; no repair performed.');
    return s.text;
  }catch(e){
    if(e instanceof ReadonlyToolError)throw e;
    if(e.code==='SNAPSHOT_TOO_LARGE')fail('CHANNEL_TOO_LARGE','Selected channel exceeds the 16 MiB snapshot limit.');
    if(e.code==='SNAPSHOT_CHANGED')fail('CHANNEL_CHANGED','Selected channel changed during reading; retry.');
    if(e.code==='SNAPSHOT_MISSING')fail('CHANNEL_MISSING','Selected channel record is unavailable.');
    fail('CHANNEL_CORRUPT','Selected channel record is malformed; no repair performed.');
  }
}
function parseRow(line,project){
  let m;try{m=JSON.parse(line)}catch{fail('CHANNEL_CORRUPT','Selected channel has an invalid record; no repair performed.')}
  if(!plain(m)||!['id','ts','from','body'].every(k=>validText(m[k]))||!m.id||m.id.length>256||!m.ts||!m.from||
     (m.project!=null&&(!validText(m.project)||!same(m.project,project)))||
     ['fromId','type','replyTo'].some(k=>m[k]!=null&&!validText(m[k])))fail('CHANNEL_CORRUPT','Selected channel has an invalid message record; no repair performed.');
  const result={id:m.id,ts:m.ts,from:m.from,body:m.body};
  for(const k of ['fromId','type','replyTo'])if(Object.hasOwn(m,k))result[k]=m[k];
  return result;
}
function pageOf(dir,{project,channelIdentity},{limit=50,before,q}={},search=false){
  if(!Number.isInteger(limit)||limit<1||limit>100||(before!==undefined&&(!validText(before)||!before||before.length>256)))
    fail('INVALID_ARGUMENT','Invalid pagination parameters.');
  if(search&&(!validText(q)||q.length>256||!q.trim()))fail('INVALID_ARGUMENT','Provide a nonempty literal search phrase (up to 256 characters).');
  // Use the existing pure card searchable-text projection consistently for every query length.
  // Literal JavaScript lowercase/substring comparison, not FTS syntax, scoring or indexed freshness.
  const term=search?q.trim().toLowerCase():null;
  const text=readLog(dir,project,channelIdentity), ids=new Set(), recent=[];
  let found=before===undefined, past=false, eligible=0, pos=0;
  while(pos<text.length){
    const end=text.indexOf('\n',pos);
    let line=text.slice(pos,end);pos=end+1;if(line.endsWith('\r'))line=line.slice(0,-1);if(!line)continue;
    const row=parseRow(line,project);
    if(ids.has(row.id))fail('CHANNEL_CORRUPT','Selected channel contains duplicate message IDs; no repair performed.');
    ids.add(row.id);
    const matches=!search||messageSearchText(row.body).toLowerCase().includes(term);
    if(before!==undefined&&row.id===before){
      if(!matches)fail('CURSOR_NOT_MATCHING','The requested message is not a hit for this search.');
      found=true;past=true;continue;
    }
    if(!past&&matches){eligible++;recent.push(row);if(recent.length>limit)recent.shift();}
  }
  if(!found)fail('CURSOR_UNKNOWN','The requested message ID is not in the selected channel.');
  // Most recent complete rows only. Never truncate message body or silently skip an oversized row.
  const chosen=[];
  const pack=rows=>({project,...(search?{matchMode:'literal_lowercase_message_search_text'}:{}),messages:rows,count:rows.length,hasMore:eligible>rows.length,nextBefore:eligible>rows.length&&rows.length?rows[0].id:null});
  for(let i=recent.length-1;i>=0;i--){
    const row=recent[i], next=[row,...chosen];
    const size=Buffer.byteLength(JSON.stringify(pack(next)),'utf8');
    if(size>MAX_PAGE){if(!chosen.length)fail('MESSAGE_TOO_LARGE','One complete message exceeds the 64 KiB page limit.');break;}
    chosen.unshift(row);
  }
  return pack(chosen);
}
function membersOf({all,project}){
  const members=[],seenNames=new Set(),seenIds=new Set();
  for(const [name,v] of all){
    if(!nameOK(name)||!belongs(v,project))continue;
    if(!plain(v)||!idOK(v.id)||seenNames.has(name.toLowerCase())||seenIds.has(v.id))
      fail('REGISTRY_INVALID','Selected channel member identities are malformed or ambiguous.');
    seenNames.add(name.toLowerCase());seenIds.add(v.id);
    members.push({name,id:v.id,joined:refs(v).spoken.some(x=>same(x,project))});
  }
  members.sort((a,b)=>a.name.localeCompare(b.name,'en'));
  const result={project,count:members.length,members};
  if(members.length>500||Buffer.byteLength(JSON.stringify(result),'utf8')>MAX_PAGE)
    fail('MEMBERS_TOO_LARGE','Selected channel member list exceeds the response limit.');
  return result;
}
export async function readScopedTool(scope,tool,args={}){
  if(!scope)fail('SCOPE_NOT_CONFIGURED','Configure the host channel and registered identity first.');
  const first=await inspectConnection(scope.dataDir);
  if(!first.lease)fail(first.status.code,first.status.message);
  const lease=first.lease;
  const selected=scopeRead(lease.dir,scope);
  let result,memory,workspaceRoot;
  if(tool==='search_memories'){
    if(!scope.memoryDir)fail('MEMORY_SCOPE_NOT_CONFIGURED','Configure the exact project records directory in AGENT_CHAT_MCP_MEMORY_DIR.');
    if(!selected.memoryBinding)fail('MEMORY_UNBOUND','The selected channel is not bound to project records.');
    workspaceRoot=await readWorkspaceRoot(lease);
    if(!workspaceRoot)fail('MEMORY_WORKSPACE_UNAVAILABLE','The running service has no unambiguous existing memory workspace.');
    verifyScope(lease.dir,scope,selected,tool,null);
    try{
      memory=await readProjectMemories({workspaceRoot,binding:selected.memoryBinding,selectedDir:scope.memoryDir,channel:selected.project,args});
      result=memory.result;
    }catch(e){if(e instanceof MemoryReadError)fail(e.code,e.message);fail('MEMORY_READ_UNAVAILABLE','Project memory reading failed; no writeback or repair performed.')}
  }else result=tool==='read_channel'?pageOf(lease.dir,selected,args):tool==='search'?pageOf(lease.dir,selected,args,true):tool==='who'?membersOf(selected):fail('TOOL_UNAVAILABLE','Tool unavailable.');
  const last=await inspectConnection(scope.dataDir);
  if(!last.lease||last.lease.dir!==lease.dir||last.lease.rootIdentity!==lease.rootIdentity||
    last.lease.runtimeIdentity!==lease.runtimeIdentity||last.lease.runtimeText!==lease.runtimeText)
    fail('INSTANCE_CHANGED','AgentChat changed during reading; retry.');
  verifyScope(lease.dir,scope,selected,tool,result);
  if(memory){
    if(await readWorkspaceRoot(last.lease)!==workspaceRoot)fail('MEMORY_SCOPE_CHANGED','Live memory workspace changed during reading; retry.');
    // The workspace query itself yields to the server. Recheck the same runtime
    // lease and scoped membership after that await, before releasing excerpts.
    const final=await inspectConnection(scope.dataDir);
    if(!final.lease||final.lease.dir!==lease.dir||final.lease.rootIdentity!==lease.rootIdentity||
      final.lease.runtimeIdentity!==lease.runtimeIdentity||final.lease.runtimeText!==lease.runtimeText)
      fail('INSTANCE_CHANGED','AgentChat changed during reading; retry.');
    verifyScope(lease.dir,scope,selected,tool,result);
    try{memory.verify()}catch(e){if(e instanceof MemoryReadError)fail(e.code,e.message);fail('MEMORY_CHANGED','Project memory changed during reading; retry.')}
  }
  return result;
}

