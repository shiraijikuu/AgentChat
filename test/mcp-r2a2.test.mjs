import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-r2a2-'));
const entry=fileURLToPath(new URL('../src/mcp-server.mjs',import.meta.url));
const D='Alpha', worker='Worker', own='ag_11111111';
const truth={
 Worker:{id:own,projects:['Alpha'],spoken:['Alpha'],keyHash:'PRIVATE-HASH-ONE'},
 Peer:{id:'ag_22222222',projects:['Alpha','Beta'],spoken:['Beta'],keyHash:'PRIVATE-HASH-TWO'},
 Other:{id:'ag_33333333',projects:['Beta'],spoken:['Beta'],keyHash:'PRIVATE-HASH-THREE'},
};
const msg=(id,body='body '+id,project=D)=>({id,ts:'2027-01-02T00:00:00.000Z',project,from:'Peer',fromId:'ag_22222222',type:'message',body,replyTo:null,files:[{path:'PRIVATE-ATTACHMENT'}],mentions:['PRIVATE-MENTION'],ck:'PRIVATE-CLIENT-KEY',unrecognized:'PRIVATE-UNKNOWN'});
const lines=rows=>rows.map(r=>JSON.stringify(r)+'\n').join('');
const hash=b=>createHash('sha256').update(b).digest('hex');
function snapshot(dir){
 return Object.fromEntries(fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(x=>x.isFile()).map(e=>{const f=path.join(e.parentPath??e.path,e.name);return [path.relative(dir,f),hash(fs.readFileSync(f))]}).sort(([a],[b])=>a.localeCompare(b)));
}
let seq=0;
async function fixture(){
 const dir=path.join(root,'fixture-'+(++seq));fs.mkdirSync(dir);
 const healthRequests=[];let behavior='normal',reads=0;
 const server=http.createServer((req,res)=>{
  healthRequests.push({url:req.url,authorization:req.headers.authorization??null,host:req.headers.host});
  if(req.url!=='/api/health'){res.writeHead(500);return res.end('unexpected');}
  reads++;
  const h={...runtime,ok:true,capabilities:{strictOnboarding:1},defaultName:'PRIVATE-HEALTH-NAME'};
  if(behavior==='mismatch')h.instanceId='wrong';
  if(behavior==='second-shift'&&reads===2){fs.writeFileSync(path.join(dir,'_runtime.json'),JSON.stringify({...runtime,instanceId:'replacement'}));}
  if(behavior==='second-authority'&&reads===2){fs.writeFileSync(path.join(dir,'agents.json'),JSON.stringify({...truth,Worker:{...truth.Worker,projects:[]}}));}
  if(behavior==='second-unrelated'&&reads===2){fs.writeFileSync(path.join(dir,'agents.json'),JSON.stringify({...truth,Other:{...truth.Other,lastSeen:'later'},Peer:{...truth.Peer,lastSeen:'later'}}));}
  if(behavior==='second-member'&&reads===2){fs.writeFileSync(path.join(dir,'agents.json'),JSON.stringify({...truth,Other:{...truth.Other,projects:['Alpha','Beta']}}));}
  if(behavior==='second-channel'&&reads===2){const file=path.join(dir,'Alpha.jsonl');fs.renameSync(file,file+'.old');fs.writeFileSync(file,lines([msg('replacement')]));}
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(h));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const runtime={app:'agent-chat',pid:process.pid,port:server.address().port,instanceId:'fixture-'+seq,dir,host:'127.0.0.1'};
 const put=(file,data)=>fs.writeFileSync(path.join(dir,file),typeof data==='string'?data:JSON.stringify(data));
 put('_runtime.json',runtime);put('agents.json',truth);put('channels.json',{Alpha:{dir:'PRIVATE-BOUND-DIR'},Beta:{note:'PRIVATE-CHANNEL-NOTE'},general:{}});
 put('Alpha.jsonl',lines(Array.from({length:5},(_,i)=>msg('a'+(i+1)))));
 put('Beta.jsonl',lines([msg('b1','PRIVATE-OTHER-CHANNEL','Beta')]));
 put('general.jsonl','');put('_corrupt.log','prior log\n');fs.mkdirSync(path.join(dir,'cursors'));put('cursors/Worker.json','{"marker":"PRIVATE-CURSOR"}');
 fs.mkdirSync(path.join(dir,'.agents'));put('.agents/Worker.key','PRIVATE-KEY-ON-DISK');
 return {dir,server,put,healthRequests,change:b=>{behavior=b;reads=0},close:()=>new Promise(r=>server.close(r))};
}
const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'R2a2Synthetic',version:'1'}};
function rpc(f,era='modern',overrides={}){
 const env={...process.env,AGENT_CHAT_HOME:path.join(root,'home'),AGENT_CHAT_AGENTS_DIR:path.join(root,'unrelated-agents'),
  AGENT_CHAT_DIR:f.dir,AGENT_CHAT_MCP_CHANNEL:D,AGENT_CHAT_MCP_AGENT:worker,AGENT_CHAT_MCP_IDENTITY_ID:own,...overrides};delete env.NODE_OPTIONS;
 for(const [key,v] of Object.entries(env))if(v===undefined)delete env[key];
 const proc=spawn(process.execPath,[entry],{env,cwd:root,stdio:['pipe','pipe','pipe']});let serial=0,exited=false;
 const pending=new Map(),raw=[],stderr=[];
 proc.on('error',()=>{});proc.stdin.on('error',()=>{});
 const exit=new Promise(r=>proc.on('close',(code,signal)=>{exited=true;for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error('stdio exited '+code))};pending.clear();r({code,signal})}));
 proc.stderr.setEncoding('utf8');proc.stderr.on('data',v=>stderr.push(v));
 createInterface({input:proc.stdout,crlfDelay:Infinity}).on('line',line=>{
  try{const r=JSON.parse(line);raw.push(r);const p=pending.get(r.id);if(p){pending.delete(r.id);clearTimeout(p.timer);p.resolve(r)}}catch{raw.push({nonProtocol:true})}
 });
 function send(method,params={}){
  if(exited)throw new Error('closed');
  const id=++serial, req={jsonrpc:'2.0',id,method,params:era==='modern'?{...params,_meta:meta}:params};
  return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject,timer:setTimeout(()=>{pending.delete(id);reject(new Error(method+' timeout'))},6000)});proc.stdin.write(JSON.stringify(req)+'\n')});
 }
 async function open(){
  if(era==='modern'){const r=await send('server/discover');assert.ok(r.result?.supportedVersions?.includes('2026-07-28'),JSON.stringify(r))}
  else{const r=await send('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'R2a2Synthetic',version:'1'}});assert.equal(r.result?.protocolVersion,'2025-11-25');proc.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')}
 }
 async function close(){
  proc.stdin.end();let timer;
  try{assert.deepEqual(await Promise.race([exit,new Promise((_,reject)=>{timer=setTimeout(()=>{proc.kill();reject(new Error('EOF timeout'))},4000)})]),{code:0,signal:null})}finally{clearTimeout(timer)}
  assert.ok(raw.every(x=>x.jsonrpc==='2.0'));
  // Entire byte-oriented RPC/diagnostic output must not disclose fixture credential/registry or other channel data.
  for(const marker of ['PRIVATE-HASH','PRIVATE-KEY-ON-DISK','PRIVATE-ATTACHMENT','PRIVATE-MENTION','PRIVATE-CLIENT-KEY','PRIVATE-UNKNOWN','PRIVATE-OTHER-CHANNEL','PRIVATE-BOUND-DIR','PRIVATE-CHANNEL-NOTE','PRIVATE-CURSOR','PRIVATE-HEALTH-NAME'])
   assert.ok(!JSON.stringify(raw).includes(marker)&&!stderr.join('').includes(marker),'private marker leaked: '+marker);
 }
 return {send,open,close};
}
async function call(c,name,args={}){
 const r=await c.send('tools/call',{name,arguments:args});
 assert.ok(r.result&&!r.result.isError,JSON.stringify(r));
 assert.equal(r.result.content?.length,1,JSON.stringify(r));
 return JSON.parse(r.result.content[0].text);
}
async function err(c,name,args,code){
 const r=await c.send('tools/call',{name,arguments:args});
 assert.ok(r.error||r.result?.isError,JSON.stringify(r));
 if(code){assert.equal(JSON.parse(r.result?.content?.[0]?.text??'{}').code,code,JSON.stringify(r));}
 return r;
}
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
for(const era of ['modern','legacy']){
 test(era+' real tools are scope limited, paginate and do not modify data',async()=>{
  const f=await fixture();const c=rpc(f,era);
  try{
   await c.open();const before=snapshot(f.dir);
   const tools=(await c.send('tools/list')).result?.tools;assert.deepEqual(tools?.map(t=>t.name).sort(),['read_channel','search','who']);
   for(const t of tools){assert.equal(t.annotations?.readOnlyHint,true);assert.equal(t.inputSchema.additionalProperties,false);}
   const page=await call(c,'read_channel',{limit:2});
   assert.equal(page.project,'Alpha');assert.deepEqual(page.messages.map(m=>m.id),['a4','a5']);assert.equal(page.hasMore,true);assert.equal(page.nextBefore,'a4');assert.equal(page.messages[0].body,'body a4');
   assert.deepEqual(Object.keys(page.messages[0]).sort(),['body','from','fromId','id','replyTo','ts','type']);
   const older=await call(c,'read_channel',{before:page.nextBefore,limit:2});assert.deepEqual(older.messages.map(m=>m.id),['a2','a3']);
   const last=await call(c,'read_channel',{before:older.nextBefore,limit:2});assert.deepEqual(last.messages.map(m=>m.id),['a1']);assert.equal(last.hasMore,false);assert.equal(last.nextBefore,null);
   const w=await call(c,'who');assert.equal(w.project,'Alpha');assert.deepEqual(w.members.sort((a,b)=>a.name.localeCompare(b.name)),[{name:'Peer',id:'ag_22222222',joined:false},{name:'Worker',id:own,joined:true}]);
   await err(c,'read_channel',{before:'b1'},'CURSOR_UNKNOWN');
   await err(c,'read_channel',{project:'Beta'},null);await err(c,'who',{agent:'Other'},null);
   await err(c,'read_channel',{limit:101},null);await err(c,'send_message',{},null);await err(c,'inbox',{},null);await err(c,'ack_inbox',{},null);await err(c,'search_memories',{},null);
   assert.deepEqual(snapshot(f.dir),before);
   assert.ok(f.healthRequests.every(x=>x.url==='/api/health'&&x.authorization===null&&x.host==='127.0.0.1:'+f.server.address().port));
  }finally{await c.close();await f.close()}
 });
}
test('missing scope advertises zero tools, stale identity/name/membership and ambiguous channel fail without writes',async()=>{
 const f=await fixture();
 try{
  for(const [overrides,code] of [[{AGENT_CHAT_MCP_CHANNEL:undefined},null],[{AGENT_CHAT_MCP_IDENTITY_ID:'ag_99999999'},'IDENTITY_MISMATCH'],[{AGENT_CHAT_MCP_AGENT:'worker'},'IDENTITY_MISMATCH'],[{AGENT_CHAT_MCP_AGENT:'Other',AGENT_CHAT_MCP_IDENTITY_ID:'ag_33333333'},'SCOPE_FORBIDDEN'],[{AGENT_CHAT_MCP_CHANNEL:'missing'},'CHANNEL_MISSING']]){
   const before=snapshot(f.dir),c=rpc(f,'modern',overrides);try{await c.open();if(code)await err(c,'read_channel',{},code);else assert.deepEqual((await c.send('tools/list')).result?.tools,[]);assert.deepEqual(snapshot(f.dir),before)}finally{await c.close()}
  }
  const c=rpc(f);try{
   await c.open();
   f.put('agents.json',{...truth,worker:{...truth.Worker,id:'ag_44444444'}});let before=snapshot(f.dir);await err(c,'who',{},'IDENTITY_AMBIGUOUS');assert.deepEqual(snapshot(f.dir),before);
   f.put('agents.json',{...truth,Duplicate:{...truth.Worker}});before=snapshot(f.dir);await err(c,'who',{},'IDENTITY_AMBIGUOUS');assert.deepEqual(snapshot(f.dir),before);
   f.put('agents.json',truth);f.put('channels.json',{Alpha:{},alpha:{},Beta:{},general:{}});before=snapshot(f.dir);await err(c,'who',{},'CHANNEL_AMBIGUOUS');assert.deepEqual(snapshot(f.dir),before);
  }finally{await c.close()}
 }finally{await f.close()}
});
test('general uses current all-member semantics, empty valid channel and stale registry fail honestly',async()=>{
 const f=await fixture(),c=rpc(f,'modern',{AGENT_CHAT_MCP_CHANNEL:'general'});
 try{
  await c.open();let before=snapshot(f.dir);let p=await call(c,'read_channel');assert.deepEqual(p.messages,[]);assert.equal(p.hasMore,false);
  const w=await call(c,'who');assert.deepEqual(w.members.map(m=>m.name).sort(),['Other','Peer','Worker']);assert.deepEqual(snapshot(f.dir),before);
  f.put('agents.json','{bad');before=snapshot(f.dir);await err(c,'who',{},'REGISTRY_INVALID');assert.deepEqual(snapshot(f.dir),before);
 }finally{await c.close();await f.close()}
});
test('malformed rows, duplicate ids, incomplete tails, budget and explicit page truncation',async()=>{
 const f=await fixture(),c=rpc(f);
 try{
  await c.open();
  for(const bad of ['{bad}\n',JSON.stringify(msg('a1')),lines([msg('dup'),msg('dup')]),lines([msg('bad','wrong project','Beta')]),lines([msg('x'.repeat(257))])]){
   f.put('Alpha.jsonl',bad);const before=snapshot(f.dir);await err(c,'read_channel',{},'CHANNEL_CORRUPT');assert.deepEqual(snapshot(f.dir),before);
  }
  f.put('Alpha.jsonl',lines([msg('long','x'.repeat(80000))]));let before=snapshot(f.dir);await err(c,'read_channel',{},'MESSAGE_TOO_LARGE');assert.deepEqual(snapshot(f.dir),before);
  f.put('Alpha.jsonl',lines([msg('p1','X'.repeat(30000)),msg('p2','Y'.repeat(30000)),msg('p3','Z'.repeat(30000))]));before=snapshot(f.dir);
  const p=await call(c,'read_channel');assert.deepEqual(p.messages.map(m=>m.id),['p2','p3']);assert.equal(p.hasMore,true);assert.equal(p.nextBefore,'p2');assert.equal(p.messages[0].body.length,30000);
  assert.deepEqual((await call(c,'read_channel',{before:p.nextBefore})).messages.map(m=>m.id),['p1']);assert.deepEqual(snapshot(f.dir),before);
  const fd=fs.openSync(path.join(f.dir,'Alpha.jsonl'),'w');fs.ftruncateSync(fd,16*1024*1024+1);fs.closeSync(fd);before=snapshot(f.dir);await err(c,'read_channel',{},'CHANNEL_TOO_LARGE');assert.deepEqual(snapshot(f.dir),before);
 }finally{await c.close();await f.close()}
});
test('wrong running instance, replacement during read and scope withdrawal do not return any channel data',async()=>{
 const f=await fixture();const c=rpc(f);
 try{
  await c.open();f.change('mismatch');let before=snapshot(f.dir);await err(c,'read_channel',{},'INSTANCE_MISMATCH');assert.deepEqual(snapshot(f.dir),before);
  f.change('second-shift');await err(c,'read_channel',{},'INSTANCE_CHANGED');
  f.put('_runtime.json',{app:'agent-chat',pid:process.pid,port:f.server.address().port,instanceId:'fixture-'+seq,dir:f.dir,host:'127.0.0.1'});
  f.change('second-authority');await err(c,'read_channel',{},'SCOPE_CHANGED');
 }finally{await c.close();await f.close()}
});
test('unrelated registry activity does not break valid reads, but visible membership and same-name file replacement fail',async()=>{
 const f=await fixture();const c=rpc(f);
 try{
  await c.open();f.change('second-unrelated');assert.equal((await call(c,'read_channel')).messages.length,5);
  f.put('agents.json',truth);f.change('second-unrelated');assert.equal((await call(c,'who')).members.length,2);
  f.put('agents.json',truth);f.change('second-member');await err(c,'who',{},'SCOPE_CHANGED');
  f.put('agents.json',truth);f.change('second-channel');await err(c,'read_channel',{},'SCOPE_CHANGED');
 }finally{await c.close();await f.close()}
});
test('actual fd fixed prefix excludes append, and actual rewrite fails without repair',async()=>{
 const {readFileSnapshot}=await import('../src/readonly-snapshot.mjs');
 const dir=path.join(root,'fd');fs.mkdirSync(dir);const file=path.join(dir,'data.jsonl');
 const initial='first\n';fs.writeFileSync(file,initial);const realRead=fs.readSync;let once=false;
 try{
  fs.readSync=function(...args){if(!once){once=true;fs.appendFileSync(file,'second\n')}return realRead.apply(this,args)};
  const snap=readFileSnapshot(dir,'data.jsonl',{limit:100,allowAppend:true});assert.equal(snap.text,initial);assert.equal(fs.readFileSync(file,'utf8'),initial+'second\n');
 }finally{fs.readSync=realRead}
 fs.writeFileSync(file,initial);once=false;
 try{
  fs.readSync=function(...args){const n=realRead.apply(this,args);if(!once){once=true;fs.writeFileSync(file,'other\n')}return n};
  assert.throws(()=>readFileSnapshot(dir,'data.jsonl',{limit:100,allowAppend:true}),e=>e.code==='SNAPSHOT_CHANGED');assert.equal(fs.readFileSync(file,'utf8'),'other\n');
 }finally{fs.readSync=realRead}
});


for(const era of ['modern','legacy']){
 test(era+' literal search uses current complete channel snapshot, not the FTS database',async()=>{
  const f=await fixture(),c=rpc(f,era);
  try{
   const card=String.fromCharCode(96).repeat(3)+'agentchat-card\n'+JSON.stringify({version:'1.0',title:'检索卡片',components:[{type:'text',text:'文本短词'}]})+'\n'+String.fromCharCode(96).repeat(3);
   f.put('Alpha.jsonl',lines([msg('s1','A+B [C] 100% _'),msg('s2','ordinary needle'),msg('s3',card)]));
   await c.open();
   let before=snapshot(f.dir);
   let p=await call(c,'search',{q:'a+b [c] 100% _'});
   assert.equal(p.project,'Alpha');assert.equal(p.matchMode,'literal_lowercase_message_search_text');assert.deepEqual(p.messages.map(m=>m.id),['s1']);
   assert.deepEqual((await call(c,'search',{q:'短词'})).messages.map(m=>m.id),['s3']);
   for(const q of ['PRIVATE-ATTACHMENT','PRIVATE-OTHER-CHANNEL','PRIVATE-HASH','PRIVATE-KEY-ON-DISK'])assert.deepEqual((await call(c,'search',{q})).messages,[]);
   const miss=await call(c,'search',{q:'genuinely no hit'});assert.equal(miss.count,0);assert.equal(miss.hasMore,false);assert.equal(miss.nextBefore,null);
   assert.deepEqual(snapshot(f.dir),before);assert.equal(fs.existsSync(path.join(f.dir,'.search')),false);
   fs.mkdirSync(path.join(f.dir,'.search'));f.put('.search/index.sqlite','synthetic corrupt index must remain byte-identical');
   fs.appendFileSync(path.join(f.dir,'Alpha.jsonl'),lines([msg('s4','newly appended unique term')]));
   before=snapshot(f.dir);
   assert.deepEqual((await call(c,'search',{q:'newly appended unique'})).messages.map(m=>m.id),['s4']);
   assert.deepEqual(snapshot(f.dir),before);
   await err(c,'search',{q:'   '},'INVALID_ARGUMENT');
   await err(c,'search',{q:'needle',project:'Beta'},null);await err(c,'search',{q:'needle',agent:'Other'},null);
   await err(c,'search',{q:'x'.repeat(257)},null);
  }finally{await c.close();await f.close()}
 });
}
test('search pagination validates matched anchors, preserves complete rows, and reports corrupt/oversized inputs',async()=>{
 const f=await fixture(),c=rpc(f);
 try{
  f.put('Alpha.jsonl',lines([msg('n0','not matching'),...Array.from({length:5},(_,i)=>msg('n'+(i+1),'needle '+i))]));
  await c.open();let before=snapshot(f.dir);
  const p=await call(c,'search',{q:'needle',limit:2});
  assert.deepEqual(p.messages.map(m=>m.id),['n4','n5']);assert.equal(p.hasMore,true);assert.equal(p.nextBefore,'n4');
  const more=await call(c,'search',{q:'needle',limit:2,before:p.nextBefore});assert.deepEqual(more.messages.map(m=>m.id),['n2','n3']);
  const last=await call(c,'search',{q:'needle',limit:2,before:more.nextBefore});assert.deepEqual(last.messages.map(m=>m.id),['n1']);assert.equal(last.hasMore,false);
  await err(c,'search',{q:'needle',before:'b1'},'CURSOR_UNKNOWN');await err(c,'search',{q:'needle',before:'n0'},'CURSOR_NOT_MATCHING');
  assert.deepEqual(snapshot(f.dir),before);
  f.put('Alpha.jsonl',lines([msg('p1','needle'+'X'.repeat(30000)),msg('p2','needle'+'Y'.repeat(30000)),msg('p3','needle'+'Z'.repeat(30000))]));before=snapshot(f.dir);
  const bounded=await call(c,'search',{q:'needle'});assert.deepEqual(bounded.messages.map(m=>m.id),['p2','p3']);assert.equal(bounded.nextBefore,'p2');assert.equal(bounded.messages[0].body.length,30006);assert.equal(bounded.hasMore,true);assert.deepEqual(snapshot(f.dir),before);
  f.put('Alpha.jsonl',lines([msg('huge','needle'+'X'.repeat(80000))]));before=snapshot(f.dir);
  await err(c,'search',{q:'needle'},'MESSAGE_TOO_LARGE');assert.deepEqual(snapshot(f.dir),before);
  f.put('Alpha.jsonl','{bad}\n');before=snapshot(f.dir);await err(c,'search',{q:'never matches'},'CHANNEL_CORRUPT');assert.deepEqual(snapshot(f.dir),before);
  const fd=fs.openSync(path.join(f.dir,'Alpha.jsonl'),'w');fs.ftruncateSync(fd,16*1024*1024+1);fs.closeSync(fd);before=snapshot(f.dir);
  await err(c,'search',{q:'needle'},'CHANNEL_TOO_LARGE');assert.deepEqual(snapshot(f.dir),before);
 }finally{await c.close();await f.close()}
});
test('search scope rejects stale identity, wrong instance and instance/membership replacement mid-read',async()=>{
 const f=await fixture();
 try{
  const stale=rpc(f,'modern',{AGENT_CHAT_MCP_IDENTITY_ID:'ag_99999999'});
  try{await stale.open();await err(stale,'search',{q:'body'},'IDENTITY_MISMATCH')}finally{await stale.close()}
  const c=rpc(f);try{
   await c.open();f.change('mismatch');let before=snapshot(f.dir);await err(c,'search',{q:'body'},'INSTANCE_MISMATCH');assert.deepEqual(snapshot(f.dir),before);
   f.change('second-shift');await err(c,'search',{q:'body'},'INSTANCE_CHANGED');
   f.put('_runtime.json',{app:'agent-chat',pid:process.pid,port:f.server.address().port,instanceId:'fixture-'+seq,dir:f.dir,host:'127.0.0.1'});
   f.change('second-authority');await err(c,'search',{q:'body'},'SCOPE_CHANGED');
  }finally{await c.close()}
 }finally{await f.close()}
});

