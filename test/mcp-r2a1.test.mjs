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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-r2a1-'));
const entry = fileURLToPath(new URL('../src/mcp-server.mjs', import.meta.url));
const uri = 'agentchat://connection-status';
const fixtureEnv = { ...process.env, AGENT_CHAT_HOME: path.join(root,'home'), AGENT_CHAT_AGENTS_DIR: path.join(root,'agents') };
delete fixtureEnv.AGENT_CHAT_DIR;
for(const key of ['AGENT_CHAT_MCP_CHANNEL','AGENT_CHAT_MCP_AGENT','AGENT_CHAT_MCP_IDENTITY_ID'])delete fixtureEnv[key];
delete fixtureEnv.NODE_OPTIONS;
process.env.AGENT_CHAT_HOME = fixtureEnv.AGENT_CHAT_HOME;
process.env.AGENT_CHAT_AGENTS_DIR = fixtureEnv.AGENT_CHAT_AGENTS_DIR;
const {startServer} = await import('../src/server.mjs');
const actualDir=path.join(root,'actual');
const actual=await startServer({dir:actualDir,port:0,reuse:false});
test.after(async()=>{await actual.close();fs.rmSync(root,{recursive:true,force:true})});
const sha=b=>createHash('sha256').update(b).digest('hex');
function snapshot(dir){
 return Object.fromEntries(fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>{const f=path.join(e.parentPath??e.path,e.name);return [path.relative(dir,f),sha(fs.readFileSync(f))]}).sort(([a],[b])=>a.localeCompare(b)));
}
function request(port,route,opts={}){
 return new Promise((resolve,reject)=>{
  const r=http.request({hostname:'127.0.0.1',port,path:route,method:opts.method??'GET',headers:opts.headers??{},agent:false},res=>{
   let body='';res.setEncoding('utf8');res.on('data',d=>body+=d);res.on('end',()=>resolve({status:res.statusCode,body,headers:res.headers}));
  }); r.setTimeout(3000,()=>r.destroy(new Error('fixture timeout')));r.on('error',reject);r.end(opts.body);
 });
}
const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'R2a1Synthetic',version:'1'}};
function rpc(era, dir){
 const env={...fixtureEnv};if(dir!==undefined)env.AGENT_CHAT_DIR=dir;
 const proc=spawn(process.execPath,[entry],{env,cwd:root,stdio:['pipe','pipe','pipe']});
 const pending=new Map(), raw=[], stderr=[];let serial=0,exited=false;let exitResult;
 const exit=new Promise(resolve=>proc.once('close',(code,signal)=>{
  exited=true;exitResult={code,signal};
  for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error('stdio exited before reply ('+code+')'))};pending.clear();resolve(exitResult);
 }));
 proc.on('error',()=>{});proc.stdin.on('error',()=>{});proc.stderr.setEncoding('utf8');proc.stderr.on('data',d=>stderr.push(d));
 createInterface({input:proc.stdout,crlfDelay:Infinity}).on('line',line=>{
  try{const msg=JSON.parse(line);raw.push(msg);const p=pending.get(msg.id);if(p){clearTimeout(p.timer);pending.delete(msg.id);p.resolve(msg)}}catch{raw.push({nonProtocolLine:true})}
 });
 async function send(method,params={},override){
  if(exited)throw new Error('stdio exited '+exitResult?.code);
  const id=++serial;
  const message={jsonrpc:'2.0',id,method,params:era==='modern'?{...params,_meta:{...meta,...override}}:params};
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{pending.delete(id);reject(new Error(method+' response timeout'))},5000);
   pending.set(id,{resolve,reject,timer});proc.stdin.write(JSON.stringify(message)+'\n');
  });
 }
 function notify(method,params={}){proc.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params})+'\n')}
 async function end(){
  proc.stdin.end();let timer;
  try{return await Promise.race([exit,new Promise((_,reject)=>{timer=setTimeout(()=>{proc.kill();reject(new Error('stdio did not exit on EOF'))},4000)})])}
  finally{clearTimeout(timer)}
 }
 return {send,notify,end,raw,stderr,proc};
}
async function handshake(c,era){
 if(era==='legacy'){
  const r=await c.send('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'R2a1Synthetic',version:'1'}});
  assert.equal(r.result?.protocolVersion,'2025-11-25');
  assert.equal(r.result?.serverInfo?.name,'AgentChat');
  c.notify('notifications/initialized');
 }else{
  const r=await c.send('server/discover');
  assert.ok(r.result,r.error?.message);
  assert.ok(r.result.supportedProtocolVersions?.includes('2026-07-28')||r.result.protocolVersions?.includes('2026-07-28')||r.result.supportedVersions?.includes('2026-07-28'),JSON.stringify(r.result));
 }
}
async function status(c){
 const r=await c.send('resources/read',{uri});
 assert.equal(r.result?.contents?.length,1,JSON.stringify(r));
 const element=r.result.contents[0];assert.equal(element.uri,uri);assert.equal(element.mimeType,'application/json');
 return JSON.parse(element.text);
}
function assertProjected(value,connected,code){
 assert.equal(value.connected,connected);
 assert.equal(value.code,code);
 assert.ok(Object.keys(value).every(x=>['connected','code','message'].includes(x)),JSON.stringify(value));
}
for(const era of ['modern','legacy']){
 test(era+' real stdio handshake, exposes only diagnostic resource, accurate connected status and EOF',async()=>{
  const c=rpc(era,actualDir);
  try{
   await handshake(c,era);
   const resources=await c.send('resources/list');assert.deepEqual(resources.result?.resources?.map(r=>r.uri),[uri],JSON.stringify(resources));
   const tools=await c.send('tools/list');assert.deepEqual(tools.result?.tools,[],JSON.stringify(tools));
   const before=snapshot(actualDir);
   const st=await status(c);assertProjected(st,true,'CONNECTED');
   const stable=o=>Object.fromEntries(Object.entries(o).filter(([k])=>!k.startsWith('.search')));
   assert.deepEqual(stable(snapshot(actualDir)),stable(before));
   const never=await c.send('tools/call',{name:'send_message',arguments:{project:'synthetic',body:'must never send'}});assert.ok(never.error||never.result?.isError,JSON.stringify(never));
   const foreign=await c.send('resources/read',{uri:'file:///no-real-read.json'});assert.ok(foreign.error,JSON.stringify(foreign));
   if(era==='modern'){
    const bad={'io.modelcontextprotocol/protocolVersion':'2099-01-01'};
    for(const [method, params] of [['server/discover',{}],['resources/list',{}],['resources/read',{uri}],['tools/list',{}],['resources/templates/list',{}]]){
     const v=await c.send(method,params,bad);assert.equal(v.error?.code,-32022,JSON.stringify(v));
    }
    const missing=await c.send('resources/read',{uri},{'io.modelcontextprotocol/clientCapabilities':undefined});assert.equal(missing.error?.code,-32602,JSON.stringify(missing));
    const unknown=await c.send('not-a-real-method');assert.equal(unknown.error?.code,-32601);
    assertProjected(await status(c),true,'CONNECTED');
   }
  }finally{assert.deepEqual(await c.end(),{code:0,signal:null});assert.ok(c.raw.every(x=>x.jsonrpc==='2.0'),JSON.stringify(c.raw))}
 });
}
test('real API card is read-only, bounded and protected by B-R1 boundary',async()=>{
 const origin='http://127.0.0.1:'+actual.port;
 const before=sha(fs.readFileSync(path.join(actualDir,'_runtime.json')));
 const card=await request(actual.port,'/api/agent-card',{headers:{origin}});
 assert.equal(card.status,200);
 const val=JSON.parse(card.body);assert.equal(val.name,'AgentChat');assert.equal(val.cardSchemaVersion,1);assert.equal(val.stdio.transport,'stdio');assert.deepEqual(val.stdio.tools,['read_channel','who','search']);assert.equal(val.stdio.searchMode,'literal_single_channel_snapshot');assert.equal(val.stdio.requiresHostChannelBinding,true);assert.deepEqual(val.stdio.hostConfiguration,['AGENT_CHAT_DIR','AGENT_CHAT_MCP_CHANNEL','AGENT_CHAT_MCP_AGENT','AGENT_CHAT_MCP_IDENTITY_ID']);
 assert.ok(!['_runtime','instanceId','defaultName','keyHash','.agents','dataDir'].some(k=>card.body.includes(k)));
 assert.equal((await request(actual.port,'/api/agent-card',{headers:{origin:'http://foreign.invalid'}})).status,403);
 assert.equal((await request(actual.port,'/api/agent-card',{headers:{host:'foreign.invalid'}})).status,403);
 assert.equal((await request(actual.port,'/api/agent-card',{method:'HEAD'})).body,'');
 assert.equal((await request(actual.port,'/api/agent-card',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,405);
 assert.equal(before,sha(fs.readFileSync(path.join(actualDir,'_runtime.json'))));
});
test('unconfigured and missing dir are read-only, not implicitly created or started',async()=>{
 const absent=path.join(root,'new-not-created');
 for(const [dir,code] of [[undefined,'NOT_CONFIGURED'],[absent,'NOT_RUNNING']]){
  const c=rpc('modern',dir);
  try{await handshake(c,'modern');assertProjected(await status(c),false,code)}finally{assert.equal((await c.end()).code,0)}
 }
 assert.equal(fs.existsSync(absent),false);assert.equal(fs.existsSync(path.join(root,'home')),false);
});
test('exact dynamic instance refuses wrong runtime, wrong health, redirect, record mutation and accepts owned local fixture',async()=>{
 const dir=path.join(root,'fixture');fs.mkdirSync(dir);
 const runtimePath=path.join(dir,'_runtime.json'), sentinel=path.join(dir,'unrelated.json');fs.writeFileSync(sentinel,'{"untouched":true}');
 let health,behavior='normal',seen=[];
 const server=http.createServer((req,res)=>{
  seen.push({url:req.url,authorization:req.headers.authorization??null,host:req.headers.host});
  if(req.url!=='/api/health'){res.writeHead(500);return res.end('unexpected')}
  if(behavior==='redirect'){res.writeHead(302,{location:'http://127.0.0.1:'+server.address().port+'/unexpected'});return res.end()}
  if(behavior==='changed'){const changed=JSON.parse(fs.readFileSync(runtimePath));fs.writeFileSync(runtimePath,JSON.stringify({...changed,instanceId:'changed'}))}
  if(behavior==='oversize'){res.writeHead(200,{'content-type':'application/json'});return res.end('a'.repeat(40000))}
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(health));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const info={app:'agent-chat',pid:process.pid,port:server.address().port,instanceId:'fixture-secret-instance',dir,host:'127.0.0.1'};
 const c=rpc('modern',dir);
 try{
  await handshake(c,'modern');
  const write=(over={})=>fs.writeFileSync(runtimePath,JSON.stringify({...info,...over}));
  const baseHealth={...info,ok:true,version:'1.1.0',capabilities:{strictOnboarding:1},defaultName:'fixture-private-identity'};
  write();health=baseHealth;let before=snapshot(dir);assertProjected(await status(c),true,'CONNECTED');assert.deepEqual(snapshot(dir),before);
  for(const over of [{port:'7788'},{port:0},{pid:0},{instanceId:''},{dir:path.join(root,'other')},{host:'foreign.invalid'}]){
   write(over);seen=[];before=snapshot(dir);assertProjected(await status(c),false,'RUNTIME_INVALID');assert.deepEqual(seen,[]);assert.deepEqual(snapshot(dir),before);
  }
  for(const over of [{pid:process.pid+1},{port:1},{instanceId:'wrong'},{dir:path.join(root,'other')},{capabilities:{strictOnboarding:0}},{app:'not-agentchat'}]){
   write();health={...baseHealth,...over};before=snapshot(dir);assertProjected(await status(c),false,'INSTANCE_MISMATCH');assert.deepEqual(snapshot(dir),before);
  }
  write();health=baseHealth;seen=[];behavior='redirect';assertProjected(await status(c),false,'HEALTH_UNAVAILABLE');assert.equal(seen.length,1);
  write();behavior='oversize';assertProjected(await status(c),false,'HEALTH_UNAVAILABLE');
  write();behavior='changed';assertProjected(await status(c),false,'INSTANCE_CHANGED');
  behavior='normal';write();assertProjected(await status(c),true,'CONNECTED');
  assert.ok(seen.every(x=>x.authorization===null&&x.host==='127.0.0.1:'+info.port&&x.url==='/api/health'));
  assert.equal(fs.readFileSync(sentinel,'utf8'),'{"untouched":true}');
 }finally{await c.end();await new Promise(r=>server.close(r))}
});

