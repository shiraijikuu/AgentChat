import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {configuredScope,readScopedTool} from '../src/mcp-read.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-r6-memory-')),data=path.join(root,'chat'),records=path.join(root,'AGENTS'),alpha=path.join(records,'Alpha'),beta=path.join(records,'Beta');
process.env.AGENT_CHAT_HOME=path.join(root,'home');process.env.AGENT_CHAT_AGENTS_DIR=records;
const put=(dir,name,text)=>{const p=path.join(dir,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);return p};
const recent=put(alpha,'总结/2026-12-20-current.md','# 2026-12-20\n决策甲乙丙：仍为候选，待确认。\n'),old=put(alpha,'决策/2025-01-01-old.md','# 2025-01-01\n决策甲乙丙：此旧方案已废弃。\n');
put(alpha,'验收/2026-12-19.md','# 2026-12-19\n验收结果：决策甲乙丙通过了局部验证。\n');
put(alpha,'日记/undated.md','# 仅保留观察\n无日期证据。\n');
put(beta,'总结/other.md','决策甲乙丙 PRIVATE_OTHER_PROJECT');
put(alpha,'总结/.private/hidden.md','决策甲乙丙 PRIVATE_HIDDEN');
put(alpha,'总结/credentials/key.md','决策甲乙丙 PRIVATE_KEY_DIR');
put(alpha,'random/readme.md','决策甲乙丙 PRIVATE_UNAUTHORIZED_PATH');
put(alpha,'总结/large.md','x'.repeat(2*1024*1024+1));
const target=path.join(beta,'总结','other.md'),linked=path.join(alpha,'总结','linked-dir');
fs.symlinkSync(path.dirname(target),linked,process.platform==='win32'?'junction':'dir');
const {startServer}=await import('../src/server.mjs');
const srv=await startServer({dir:data,port:0,host:'127.0.0.1',reuse:false});
const base='http://127.0.0.1:'+srv.port,key=crypto.randomBytes(32).toString('hex');
srv.store.createProject('one',{dir:'Alpha'});srv.store.createProject('two',{dir:'Beta'});srv.store.createProject('unbound');
const post=async(route,body)=>{const r=await fetch(base+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});assert.equal(r.status,200);return r.json()};
const identity=(await post('/api/register',{name:'Reader',key,project:'one'})).agent;
const env={...process.env,AGENT_CHAT_DIR:data,AGENT_CHAT_MCP_CHANNEL:'one',AGENT_CHAT_MCP_AGENT:'Reader',AGENT_CHAT_MCP_IDENTITY_ID:identity.id,AGENT_CHAT_MCP_MEMORY_DIR:alpha};
const scope=()=>configuredScope(env),run=opts=>readScopedTool(scope(),'search_memories',opts);
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const snapshot=dir=>Object.fromEntries(fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>{const f=path.join(e.parentPath??e.path,e.name);return[path.relative(dir,f).replaceAll('\\','/'),sha(f)]}).filter(([n])=>!n.startsWith('.search/')).sort(([a],[b])=>a.localeCompare(b)));
const errors=(p,code)=>assert.rejects(p,e=>e.code===code,code);
test.after(async()=>{await srv.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100})});
test('R6 exact scoped fresh evidence with dates, short excerpts, labels, and no writes',async()=>{
 const b=snapshot(data),m=snapshot(records),result=await run({q:'甲乙丙',limit:20});
 assert.equal(result.project,'Alpha');assert.equal(result.channel,'one');
 assert.equal(result.matchMode,'literal_line');assert.equal(result.hits.length,3);
 assert.deepEqual(result.hits.map(h=>h.recordDate),['2026-12-20','2026-12-19','2025-01-01']);
 const hit=result.hits[0];assert.equal(hit.path,'总结/2026-12-20-current.md');assert.equal(hit.line,2);assert.equal(hit.dateSource,'heading');assert.ok(hit.excerpt.includes('甲乙丙')&&hit.evidenceLabels.includes('explicit_unconfirmed_marker'));
 assert.ok(result.hits.at(-1).evidenceLabels.includes('explicit_stale_marker'));assert.ok(result.coverage.partial&&result.coverage.skipped.large>=1&&result.coverage.skipped.unsafe>=1);
 assert.ok(!JSON.stringify(result).includes('PRIVATE_'));assert.ok(!JSON.stringify(result).includes(root));assert.deepEqual(snapshot(data),b);assert.deepEqual(snapshot(records),m);
 const one=await run({q:'甲'}),two=await run({q:'甲乙'});assert.deepEqual(one.hits.map(h=>h.path),two.hits.map(h=>h.path));assert.equal(one.hits.length,3);
 const undated=await run({q:'无日期'});assert.equal(undated.hits[0].recordDate,null);assert.equal(undated.hits[0].dateSource,null);assert.ok(undated.hits[0].fileModifiedAt);
 const recentSummary=await run({category:'summary',limit:5});assert.ok(recentSummary.hits.every(x=>x.category==='summary'));
 console.log(JSON.stringify({case:'actual memory FTS fresh / short literal / evidence labels',hits:3,oneChar:one.hits.length,twoChar:two.hits.length,noWrites:true,skipped:result.coverage.skipped}));
});
test('freshness: modify, rename and delete before next query, no persistent index or writeback',async()=>{
 const original=fs.readFileSync(recent);const baselineChat=snapshot(data),renamed=path.join(path.dirname(recent),'2026-12-22-renamed.md');
 try{
  fs.writeFileSync(recent,'# 2026-12-22\n重开新鲜唯一词\n');assert.equal((await run({q:'新鲜唯一词'})).hits[0].path,'总结/2026-12-20-current.md');
  assert.equal((await run({q:'甲乙丙'})).hits.length,2);
  fs.renameSync(recent,renamed);const r=await run({q:'新鲜唯一词'});assert.equal(r.hits[0].path,'总结/2026-12-22-renamed.md');
  fs.unlinkSync(renamed);assert.equal((await run({q:'新鲜唯一词'})).hits.length,0);assert.deepEqual(snapshot(data),baselineChat);
 }finally{if(fs.existsSync(renamed))fs.unlinkSync(renamed);fs.writeFileSync(recent,original)}
});
test('model cannot choose path or project; host root, binding, membership and minimal bounds',async()=>{
 await errors(run({q:'甲',project:'Beta'}),'INVALID_ARGUMENT');
 await errors(readScopedTool(configuredScope({...env,AGENT_CHAT_MCP_MEMORY_DIR:beta}),'search_memories',{q:'甲'}),'MEMORY_SCOPE_MISMATCH');
 await errors(readScopedTool(configuredScope({...env,AGENT_CHAT_MCP_MEMORY_DIR:path.join(alpha,'总结')}),'search_memories',{q:'甲'}),'MEMORY_SCOPE_MISMATCH');
 await errors(readScopedTool(configuredScope({...env,AGENT_CHAT_MCP_CHANNEL:'two'}),'search_memories',{q:'甲'}),'SCOPE_FORBIDDEN');
 await errors(readScopedTool(configuredScope({...env,AGENT_CHAT_MCP_MEMORY_DIR:undefined}),'search_memories',{q:'甲'}),'MEMORY_SCOPE_NOT_CONFIGURED');
 const alias=path.join(root,'alias');fs.symlinkSync(alpha,alias,process.platform==='win32'?'junction':'dir');
 try{await errors(readScopedTool(configuredScope({...env,AGENT_CHAT_MCP_MEMORY_DIR:alias}),'search_memories',{q:'甲'}),'MEMORY_SCOPE_MISMATCH')}finally{fs.unlinkSync(alias)}
 const b=snapshot(data);await errors(run({q:''}),'INVALID_ARGUMENT');await errors(run({q:'甲',limit:21}),'INVALID_ARGUMENT');assert.deepEqual(snapshot(data),b);
 const yes=await post('/api/kick',{project:'one',name:'Reader'});assert.equal(yes.ok,true);
 try{await errors(run({q:'甲'}),'SCOPE_FORBIDDEN')}finally{await post('/api/invite',{project:'one',name:'Reader'})}
});
const entry=fileURLToPath(new URL('../src/mcp-server.mjs',import.meta.url));
async function rpc(era,withMemory){
 const e={...env};if(!withMemory)delete e.AGENT_CHAT_MCP_MEMORY_DIR;delete e.NODE_OPTIONS;
 const p=spawn(process.execPath,[entry],{env:e,cwd:root,stdio:['pipe','pipe','pipe'],windowsHide:true});
 let id=0,stderr='',pending=new Map();
 p.stderr.setEncoding('utf8');p.stderr.on('data',s=>stderr+=s);p.stdin.on('error',()=>{});
 const done=new Promise(resolve=>p.on('close',(code,signal)=>{for(const q of pending.values()){clearTimeout(q.timer);q.reject(Error('stdio closed'))};pending.clear();resolve({code,signal})}));
 createInterface({input:p.stdout,crlfDelay:Infinity}).on('line',line=>{const r=JSON.parse(line),q=pending.get(r.id);if(q){clearTimeout(q.timer);pending.delete(r.id);q.resolve(r)}});
 const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'SyntheticMemoryQA',version:'1'}};
 const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;const timer=setTimeout(()=>{pending.delete(n);reject(Error(method+' timeout'))},10000);pending.set(n,{resolve,reject,timer});p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params:era==='modern'?{...params,_meta:meta}:params})+'\n')});
 try{
  if(era==='modern')assert.ok((await send('server/discover')).result.supportedVersions.includes('2026-07-28'));
  else {assert.equal((await send('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'SyntheticMemoryQA',version:'1'}})).result.protocolVersion,'2025-11-25');p.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')}
  const tools=(await send('tools/list')).result.tools.map(t=>t.name).sort();
  assert.deepEqual(tools,withMemory?['read_channel','search','search_memories','who']:['read_channel','search','who']);
  if(withMemory){const a=await send('tools/call',{name:'search_memories',arguments:{q:'甲乙',limit:2}});assert.ok(a.result&&!a.result.isError);const r=JSON.parse(a.result.content[0].text);assert.equal(r.hits.length,2);assert.ok(r.hasMore);assert.ok(!JSON.stringify(r).includes('PRIVATE_'));const forbidden=await send('tools/call',{name:'search_memories',arguments:{q:'甲',path:beta}});assert.ok(forbidden.error||forbidden.result?.isError);}
 }finally{p.stdin.end();let timer;try{assert.deepEqual(await Promise.race([done,new Promise((_,reject)=>{timer=setTimeout(()=>{p.kill();reject(Error('EOF timeout'))},5000)})]),{code:0,signal:null})}finally{clearTimeout(timer)}}
 // node:sqlite experimental warning on stderr is permitted; protocol/secret leakage is not.
 assert.ok(!stderr.includes(key)&&!stderr.includes('PRIVATE_'));
}
test('real modern and legacy stdio optional memory capability, existing three tools unchanged',async()=>{
 const b=snapshot(data),m=snapshot(records);await rpc('modern',true);await rpc('legacy',true);await rpc('modern',false);assert.deepEqual(snapshot(data),b);assert.deepEqual(snapshot(records),m);
});
test('dates belong to an explicit heading chain; phrase punctuation stays literal',async()=>{
 const p=put(alpha,'日记/date-sections.md','# 2026-12-05\n## 子标题\n日期关联证据\n# 未注明日期\n未标日期证据\n带符号 A"B OR 语句\n');
 try{
  const a=await run({q:'日期关联证据'}),b=await run({q:'未标日期证据'}),quoted=await run({q:'A"B OR'});
  assert.equal(a.hits[0].recordDate,'2026-12-05');assert.equal(b.hits[0].recordDate,null);assert.equal(b.hits[0].dateSource,null);
  assert.equal(quoted.hits.length,1);assert.ok(quoted.hits[0].excerpt.includes('A"B OR'));
 }finally{fs.unlinkSync(p)}
});
test('binding and membership revalidated during actual loopback workspace requests',async()=>{
 const {default:http}=await import('node:http');
 const channelFile=path.join(data,'channels.json'),registryFile=path.join(data,'agents.json');
 const oldChannel=fs.readFileSync(channelFile),oldRegistry=fs.readFileSync(registryFile);
 const original=http.Server.prototype.emit,open=fs.openSync;
 async function mutateAt(n,target,change,checkNoOpen){
  let count=0,opened=0;
  fs.openSync=function(file,...a){if(typeof file==='string'&&file.startsWith(alpha+path.sep))opened++;return Reflect.apply(open,this,[file,...a])};
  http.Server.prototype.emit=function(event,...args){
   if(event==='request'&&args[0]?.socket?.localPort===srv.port&&args[0].url==='/api/workspaces'&&++count===n){
    const x=JSON.parse(fs.readFileSync(target,'utf8'));change(x);fs.writeFileSync(target,JSON.stringify(x));
   }
   return Reflect.apply(original,this,[event,...args]);
  };
  try{await errors(run({q:'甲乙丙'}),'SCOPE_CHANGED');assert.equal(count,n);if(checkNoOpen)assert.equal(opened,0)}
  finally{http.Server.prototype.emit=original;fs.openSync=open;fs.writeFileSync(channelFile,oldChannel);fs.writeFileSync(registryFile,oldRegistry)}
 }
 await mutateAt(1,channelFile,x=>{x.one.dir='Beta'},true);
 await mutateAt(2,registryFile,x=>{x.Reader.projects=x.Reader.projects.filter(p=>p!=='one')},false);
 assert.equal((await run({q:'甲乙丙'})).hits.length,3);
 console.log(JSON.stringify({case:'actual scoped revocation during workspace request',beforeReadBindingChangeNoProjectOpen:true,afterReadMembershipRevocationDenied:true,retryAfterRestore:true}));
});
test('bounded file/byte budgets plus measured medium project FTS, no source/index writes',async()=>{
 const many=path.join(alpha,'报告'),large=path.join(alpha,'验收','bytes'),medium=path.join(alpha,'交接');
 try{
  for(let i=0;i<520;i++)put(many,'rec-'+String(i).padStart(4,'0')+'.md','# 2026-12-20\n预算证据\n');
  const b=snapshot(data),m=snapshot(records);
  const count=await run({q:'预算',category:'report',limit:5});
  assert.equal(count.coverage.scannedFiles,512);assert.equal(count.coverage.discoveredFiles,520);assert.ok(count.coverage.partial&&count.coverage.skipped.limit>=8&&count.hasMore);assert.equal(count.hits.length,5);
  assert.deepEqual(snapshot(records),m);assert.deepEqual(snapshot(data),b);
  for(let i=0;i<9;i++)put(large,'rec-'+i+'.md','预算'+('a'.repeat(1900000)));
  const mb=snapshot(records),size=await run({q:'预算',category:'acceptance',limit:20});
  assert.ok(size.coverage.partial&&size.coverage.skipped.limit>=1);assert.ok(size.coverage.scannedBytes<=16*1024*1024);assert.deepEqual(snapshot(records),mb);
  for(let i=0;i<120;i++)put(medium,'case-'+String(i).padStart(4,'0')+'.md','# 2026-12-20\n检索样本 '+i+'\n'+('普通背景说明与多个逻辑测试项。 '.repeat(8)+'\n').repeat(80));
  const mp=snapshot(records),time=performance.now(),perf=await run({q:'检索样本',category:'handoff',limit:20}),elapsed=performance.now()-time;
  assert.equal(perf.matchCount,120);assert.equal(perf.hits.length,20);assert.equal(perf.coverage.scannedFiles,120);assert.equal(perf.coverage.partial,false);assert.ok(perf.hasMore);assert.deepEqual(snapshot(records),mp);assert.deepEqual(snapshot(data),b);
  console.log(JSON.stringify({case:'bounded and measured actual current in-memory FTS',fileBudget:{scanned:count.coverage.scannedFiles,skipped:count.coverage.skipped.limit},byteBudget:{scanned:size.coverage.scannedBytes,skipped:size.coverage.skipped.limit},medium:{files:perf.coverage.scannedFiles,bytes:perf.coverage.scannedBytes,matches:perf.matchCount,elapsedMs:Number(elapsed.toFixed(2))},sourceAndChatHashesStable:true}));
 }finally{for(const p of [many,large,medium])fs.rmSync(p,{recursive:true,force:true,maxRetries:3,retryDelay:100})}
});
