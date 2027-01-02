import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-browser-boundary-'));
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const {startServer}=await import('../src/server.mjs');
const srv=await startServer({dir:path.join(root,'chat'),port:0,reuse:false});
const port=srv.port,host='127.0.0.1:'+port,origin='http://'+host;
function request({address='127.0.0.1',port:targetPort=port,method='GET',route='/api/health',headers={},body,stream=false}={}){
 return new Promise((resolve,reject)=>{
  const req=http.request({hostname:address,port:targetPort,path:route,method,headers,agent:false},res=>{
   if(stream){res.once('data',d=>{resolve({status:res.statusCode,headers:res.headers,text:String(d)});res.destroy()});return;}
   let text='';res.setEncoding('utf8');res.on('data',d=>text+=d);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text,body:JSON.parse(text)}));
  });
  req.setTimeout(5000,()=>req.destroy(new Error('timeout')));req.on('error',reject);req.end(body);
 });
}
test.after(async()=>{await srv.close();fs.rmSync(root,{recursive:true,force:true})});
const reg=(name,headers={},opts={})=>request({method:'POST',route:'/api/register',headers:{'content-type':'application/json',...headers},body:JSON.stringify({name,key:'a'.repeat(64)}),...opts});
const absent=name=>assert.ok(!Object.hasOwn(srv.store.registry(),name),name+' must not be registered');
test('wrong Host rejects write before state mutation',async()=>{
 const r=await reg('badhost',{host:'example.invalid:'+port});assert.equal(r.status,403);absent('badhost');
});
test('actual port required; local hostname alias accepted',async()=>{
 for(const h of ['127.0.0.1:1','127.0.0.1','127.0.0.1.example.invalid:'+port,'127.1:'+port,'127.0.0.1@evil.invalid:'+port]){
  const r=await reg('badport',{host:h});assert.equal(r.status,403);absent('badport');
 }
 for(const h of [host,'localhost:'+port,'[::1]:'+port]){
  const r=await request({headers:{host:h}});assert.equal(r.status,200);
 }
});
test('foreign or null Origin rejects both reads and writes',async()=>{
 for(const o of ['null','https://'+host,'http://localhost:'+port,'http://127.0.0.1:1','http://evil.invalid','http://'+host+'/']){
  const r=await reg('cross',{origin:o});assert.equal(r.status,403);absent('cross');
  assert.equal((await request({headers:{origin:o}})).status,403);
 }
});
test('JSON content type mandatory for writes including missing and text/plain',async()=>{
 for(const ct of ['text/plain','text/plain;charset=UTF-8','application/x-www-form-urlencoded','multipart/form-data','application/jsonx','application/json; charset=gbk','application/json, text/plain']){
  const r=await reg('badtype',{'content-type':ct});assert.equal(r.status,415);absent('badtype');
 }
 const r=await request({method:'POST',route:'/api/register',body:JSON.stringify({name:'badtype',key:'a'.repeat(64)})});
 assert.equal(r.status,415);absent('badtype');
});
test('OPTIONS/preflight denied and no CORS headers',async()=>{
 for(const o of [origin,'http://other.invalid']){
  const r=await request({method:'OPTIONS',route:'/api/register',headers:{origin:o,'access-control-request-method':'POST','access-control-request-headers':'content-type'}});
  assert.ok([403,405].includes(r.status));assert.ok(!r.headers['access-control-allow-origin']);
 }
});
test('same-origin UI write, no-Origin CLI and charset accepted',async()=>{
 for(const [name,headers] of [['ui',{origin}],['cli',{}],['jsoncharset',{'content-type':'Application/JSON; Charset="UTF-8"'}],['alias-ui',{host:'localhost:'+port,origin:'http://localhost:'+port}]]){
  const r=await reg(name,headers);assert.equal(r.status,200);assert.equal(r.body.usable,true);assert.ok(srv.store.registry()[name]);
 }
});
test('same-origin SSE and no-origin SSE preserved, foreign SSE blocked',async()=>{
 for(const headers of [{origin},{}]){
  const r=await request({route:'/api/stream',headers,stream:true});assert.equal(r.status,200);assert.match(r.headers['content-type'],/^text\/event-stream/);assert.match(r.text,/"kind":"hello"/);
 }
 assert.equal((await request({route:'/api/stream',headers:{origin:'null'}})).status,403);
});
test('same-origin UI uses JSON empty payload for bodyless actions',async()=>{
 const r=await request({method:'POST',route:'/api/update/download',headers:{origin,'content-type':'application/json'},body:'{}'});
 assert.equal(r.status,400); // source server has no updater, handler reached
 const denied=await request({method:'POST',route:'/api/update/download',headers:{origin}});
 assert.equal(denied.status,415);
});
test('explicit wildcard binding retains actual local-address HTTP aliases',async()=>{
 const lan=await startServer({dir:path.join(root,'lan'),port:0,host:'0.0.0.0',reuse:false});
 try{
  const host='127.0.0.1:'+lan.port;
  const r=await request({port:lan.port,headers:{host,origin:'http://'+host}});assert.equal(r.status,200);
  const bad=await request({port:lan.port,headers:{host:'example.invalid:'+lan.port}});assert.equal(bad.status,403);
 }finally{await lan.close()}
});
const jsonPost=(route,body)=>request({method:'POST',route,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const strictReg=(name,key,extra={})=>jsonPost('/api/register',{name,key,createOnly:true,...extra});
const strictInvite=(project,name,identityId)=>jsonPost('/api/invite',{project,name,identityId,existingOnly:true});
const regBytes=()=>fs.readFileSync(srv.store.registryFile,'utf8');
test('createOnly blocks legacy unlocked, case collision and mismatched keys without any writes',async()=>{
 // Existing legacy identity fixture, explicitly unlocked. Never call real user identities.
 const legacy={id:'ag_legacy_fixture',createdAt:'2020-01-01T00:00:00Z',lastSeen:null,projects:[],spoken:[],keyHash:null,lockedAt:null,resetCount:0};
 srv.store.registry()['legacy-fixture']=legacy;srv.store._saveRegistry();
 const prev=regBytes();
 for(const [name,key] of [['legacy-fixture','b'.repeat(64)],['UI','a'.repeat(64)],['ui','b'.repeat(64)]]){
  const r=await strictReg(name,key);assert.equal(r.status,409);assert.equal(regBytes(),prev);
 }
 assert.equal(srv.store.registry()['legacy-fixture'].keyHash,null);
 for(const [name,key,extra] of [['strict-invalid','short',{}],['strict-invalid','a'.repeat(64),{project:'target'}],['toString','a'.repeat(64),{}]]){
  const r=await strictReg(name,key,extra);assert.equal(r.status,400);assert.equal(regBytes(),prev);
 }
});
test('createOnly racing callers yield one actual new identity; same key retry is byte-stable',async()=>{
 const [a,b]=await Promise.all([strictReg('strict-race','c'.repeat(64)),strictReg('strict-race','d'.repeat(64))]);
 assert.deepEqual([a.status,b.status].sort(),[200,409]);
 const winner=a.status===200?a:b,key=a.status===200?'c'.repeat(64):'d'.repeat(64),before=regBytes(),id=winner.body.agent.id;
 assert.equal(winner.body.created,true);assert.equal(winner.body.usable,true);assert.equal(winner.body.claimed,false);assert.equal(winner.body.key,null);
 const retry=await strictReg('strict-race',key);assert.equal(retry.status,200);assert.equal(retry.body.created,false);assert.equal(retry.body.agent.id,id);assert.equal(regBytes(),before);
 assert.equal((await strictReg('strict-race',key,{identityId:'wrong-id'})).status,409);assert.equal(regBytes(),before);
 assert.equal((await strictReg('absent-strict','c'.repeat(64),{identityId:id})).status,409);assert.equal(regBytes(),before);
});
test('existingOnly never creates missing or deleted channel; wrong ID never invites',async()=>{
 const r=await strictReg('strict-invite','e'.repeat(64));assert.equal(r.status,200);const id=r.body.agent.id;
 const file=srv.store.projectPath('gone-strict');
 const before=regBytes();
 assert.equal((await strictInvite('gone-strict','strict-invite',id)).status,404);
 assert.equal(fs.existsSync(file),false);assert.equal(regBytes(),before);
 await jsonPost('/api/projects',{name:'gone-strict'});
 await jsonPost('/api/delete-project',{project:'gone-strict'});
 assert.equal(fs.existsSync(file),false);const afterDelete=regBytes();
 assert.equal((await strictInvite('gone-strict','strict-invite',id)).status,404);
 assert.equal(fs.existsSync(file),false);assert.equal(regBytes(),afterDelete);
 await jsonPost('/api/projects',{name:'strict-target'});
 const targetBytes=regBytes();
 assert.equal((await strictInvite('strict-target','strict-invite','wrong-id')).status,409);assert.equal(regBytes(),targetBytes);
 const good=await strictInvite('strict-target','strict-invite',id);assert.equal(good.status,200);assert.equal(good.body.id,id);
 const final=regBytes();assert.ok(srv.store.membersOf('strict-target').some(m=>m.id===id&&!m.joined));
 assert.equal((await strictInvite('strict-target','strict-invite',id)).status,200);assert.equal(regBytes(),final);
});
test('cross-origin actual /api/post cannot change channel; same origin and CLI still can',async()=>{
 await jsonPost('/api/projects',{name:'boundary-post'});
 const before=fs.readFileSync(srv.store.projectPath('boundary-post'));
 const body=JSON.stringify({project:'boundary-post',from:'ui',agentKey:'a'.repeat(64),body:'synthetic no mention'});
 for(const headers of [{origin:'http://127.0.0.1:1','content-type':'application/json'},{'content-type':'text/plain'},{host:'invalid.example:'+port,'content-type':'application/json'}]){
  const r=await request({method:'POST',route:'/api/post',headers,body});assert.ok([403,415].includes(r.status));assert.deepEqual(fs.readFileSync(srv.store.projectPath('boundary-post')),before);
 }
 for(const headers of [{origin,'content-type':'application/json'},{'content-type':'application/json'}]){
  const r=await request({method:'POST',route:'/api/post',headers,body});assert.equal(r.status,200);
 }
 assert.equal(srv.store.readAll('boundary-post').length,2);
});
test('bodyless action requires real JSON rather than merely claiming the MIME type',async()=>{
 let downloads=0,installs=0;
 const updater={download:async()=>{downloads++;return {ok:true}},install:()=>{installs++;return {ok:true}},snapshot:()=>({})};
 const s=await startServer({dir:path.join(root,'updates'),port:0,reuse:false,updater});
 try{
  for(const [route,count] of [['/api/update/download',()=>downloads],['/api/update/install',()=>installs]]){
   for(const body of ['not-json','null','[]','']){
    const r=await request({port:s.port,method:'POST',route,headers:{'content-type':'application/json'},body});assert.equal(r.status,400);assert.equal(count(),0);
   }
   const r=await request({port:s.port,method:'POST',route,headers:{'content-type':'application/json'},body:'{}'});assert.equal(r.status,200);assert.equal(count(),1);
  }
 }finally{await s.close()}
});
test('invalid opt-in types fail instead of silently doing a legacy operation',async()=>{
 for(const value of [null,'true',1,{}]){
  const r=await jsonPost('/api/register',{name:'bad-opt-in',key:'a'.repeat(64),createOnly:value});assert.equal(r.status,400);absent('bad-opt-in');
  const r2=await jsonPost('/api/invite',{name:'ui',project:'bad-opt-in-channel',existingOnly:value});assert.equal(r2.status,400);assert.ok(!fs.existsSync(srv.store.projectPath('bad-opt-in-channel')));
 }
});

test('health advertises the numeric strict onboarding contract only through the allowed local boundary',async()=>{
 const before=regBytes();
 const allowed=[{}, {origin}, {host:'localhost:'+port,origin:'http://localhost:'+port}];
 let first;
 for(const headers of allowed){
  const r=await request({headers});assert.equal(r.status,200);assert.deepEqual(r.body.capabilities,{strictOnboarding:1,taskStatus:1});assert.equal(typeof r.body.capabilities.strictOnboarding,'number');
  const {uptime,...rest}=r.body;assert.equal(typeof uptime,'number');
  assert.equal(rest.ok,true);assert.equal(rest.port,port);assert.equal(rest.instanceId,srv.instanceId);assert.equal(rest.pid,process.pid);
  for(const key of ['app','version','build','host','dir','startedAt','defaultName'])assert.ok(Object.hasOwn(rest,key),key);
  if(first)assert.deepEqual(rest,first);else first=rest;
  assert.ok(!r.headers['access-control-allow-origin']);
 }
 for(const headers of [{origin:'null'},{origin:'http://other.invalid'},{host:'invalid.example:'+port}]){
  const r=await request({headers});assert.equal(r.status,403);assert.ok(!Object.hasOwn(r.body,'capabilities'));assert.ok(!r.headers['access-control-allow-origin']);
 }
 assert.equal(regBytes(),before);
});
