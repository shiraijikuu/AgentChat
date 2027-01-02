import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.mjs';
import { readKey, saveKey } from '../src/keys.mjs';
const dirOf=path.dirname(fileURLToPath(import.meta.url));
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-identity-boundary-'));
const home=path.join(root,'home'), agents=path.join(root,'agents'), dir=path.join(root,'chat');
fs.mkdirSync(home);fs.mkdirSync(agents);
process.env.AGENT_CHAT_HOME=home;
process.env.AGENT_CHAT_AGENTS_DIR=agents;
process.env.PROJECT_QUICK_PANEL_DIR=path.join(root,'qp');
const srv=await startServer({dir,port:0,reuse:false});
let active=srv;
const base=()=> 'http://127.0.0.1:'+active.port;
const key=()=>crypto.randomBytes(32).toString('hex');
const ownerFile=()=>path.join(dir,'.identity-manager.key');
function ownerHeaders(){return {'x-agentchat-identity-owner':fs.readFileSync(ownerFile(),'utf8').trim()}}
async function call(route,body,headers={}){
 if(route==='/api/ui-recovery')headers={origin:base(),referer:base()+'/',...headers};
 const r=await fetch(base()+route,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
 return {status:r.status,data:await r.json()};
}
async function fixture(name,cache=true){
 const k=key(),r=await call('/api/register',{name,key:k});
 assert.equal(r.status,200);assert.equal(r.data.usable,true);
 if(cache)assert.equal(saveKey(dir,name,k),true);
 return {name,key:k,id:r.data.agent.id};
}
function snapshot(){const read=f=>fs.existsSync(f)?crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'):null;
 const p=path.join(dir,'.agents');
 return {registry:read(active.store.registryFile),ui:read(path.join(dir,'ui-state.json')),audit:read(path.join(dir,'_identity.log')),keys:fs.existsSync(p)?Object.fromEntries(fs.readdirSync(p).sort().map(x=>[x,read(path.join(p,x))])):{}}}
const rejected=x=>x.status===403||x.status===409;
const postMsg=(f,k)=>call('/api/post',{project:'general',from:f.name,body:'synthetic no mention',agentKey:k});
test.after(async()=>{await active.close();fs.rmSync(root,{recursive:true,force:true});});
test('public key GET never exports plaintext, even same-origin, other key, or owner header',async()=>{
 const f=await fixture('get-fixture'),other=await fixture('other-get');
 const headers=[{},{origin:base()},{authorization:'Bearer '+other.key},{'x-agentchat-identity-owner':key()}];
 if(fs.existsSync(ownerFile()))headers.push(ownerHeaders());
 for(const h of headers){const r=await call('/api/key?name='+f.name,undefined,h);
 assert.ok(r.data.key==null);assert.equal(JSON.stringify(r.data).includes(f.key),false);}
});
test('valid cache save succeeds only for existing locked exact identity; wrong/unregistered no writes',async()=>{
 const f=await fixture('cache-fixture'), before=snapshot();
 assert.ok(rejected(await call('/api/key',{name:f.name,key:key()})));
 assert.deepEqual(snapshot(),before);
 assert.ok(rejected(await call('/api/key',{name:'unregistered-fixture',key:key()})));
 assert.deepEqual(snapshot(),before);
 const good=await call('/api/key',{name:f.name,key:f.key});assert.equal(good.status,200);assert.equal(good.data.saved,true);assert.equal(readKey(dir,f.name),f.key);
});
test('same-name registry aliases cannot overwrite another cache on case-insensitive hosts',async()=>{
 const a=await fixture('CaseProbe',false), b=await fixture('caseprobe',false);
 const before=snapshot();
 const r=await call('/api/key',{name:b.name,key:b.key});assert.ok(rejected(r));assert.deepEqual(snapshot(),before);
 assert.equal((await postMsg(a,a.key)).status,200);assert.equal((await postMsg(b,b.key)).status,200);
});
test('no old proof or unrelated bearer cannot reset, same-origin/by not owner; correct old key rotates original id',async()=>{
 const f=await fixture('reset-fixture'),other=await fixture('reset-other'),before=snapshot();
 for(const [x,h] of [[{name:f.name},{}],[{name:f.name,by:'ui'},{origin:base()}],[{name:f.name},{authorization:'Bearer '+other.key}]]){
  assert.ok(rejected(await call('/api/reset-key',x,h)));assert.deepEqual(snapshot(),before);
 }
 const r=await call('/api/reset-key',{name:f.name,key:f.key});
 assert.equal(r.status,200);assert.equal(r.data.agent.id,f.id);assert.equal((await postMsg(f,f.key)).status,409);assert.equal((await postMsg(f,r.data.key)).data.msg.fromId,f.id);
});
test('owner file is separate, ordinary API cannot get global capability; actual owner only rescue',async()=>{
 const f=await fixture('owner-lost');const before=snapshot();
 const cap=fs.readFileSync(ownerFile(),'utf8').trim();
 assert.equal(/^[0-9a-f]{64}$/.test(cap),true);
 for(const route of ['/api/health','/api/who','/api/key?name='+f.name,'/api/ui-identity']){
  const r=await call(route);assert.equal(JSON.stringify(r.data).includes(cap),false);}
 const resp=await fetch(base()+'/');assert.equal((await resp.text()).includes(cap),false);
 for(const h of [{},{'x-agentchat-identity-owner':key()},{origin:'http://foreign.invalid',...ownerHeaders()}]){
  assert.ok(rejected(await call('/api/reset-key',{name:f.name},h)));assert.deepEqual(snapshot(),before);
 }
 const r=await call('/api/reset-key',{name:f.name},ownerHeaders());
 assert.equal(r.status,200);assert.equal(r.data.agent.id,f.id);assert.equal((await postMsg(f,r.data.key)).status,200);
});
test('forget, seal, global UI state require separate management, ordinary agent keys do not suffice',async()=>{
 const f=await fixture('forget-fixture'), ui=await fixture('ui-fixture');
 active.store.registry()['legacy-fixture']={id:'ag_legacy_synthetic',createdAt:'2020-01-01T00:00:00Z',lastSeen:null,projects:[],spoken:[],keyHash:null,lockedAt:null,resetCount:0};
 active.store._saveRegistry();const before=snapshot();
 for(const [route,b] of [['/api/forget',{name:f.name,key:f.key}],['/api/seal',{keys:{}}],['/api/ui-identity',{name:ui.name,key:ui.key}]]){
  assert.ok(rejected(await call(route,b,{origin:base()})));assert.deepEqual(snapshot(),before);
 }
 const bind=await call('/api/ui-identity',{name:ui.name,key:ui.key},ownerHeaders());assert.equal(bind.status,200);
 assert.equal((await call('/api/ui-identity')).data.name,ui.name);
 const seal=await call('/api/seal',{keys:{}},ownerHeaders());assert.equal(seal.status,200);assert.equal(seal.data.sealed.find(x=>x.name==='legacy-fixture').id,'ag_legacy_synthetic');
 const forget=await call('/api/forget',{name:f.name},ownerHeaders());assert.equal(forget.status,200);
 assert.equal(Object.hasOwn(active.store.registry(),f.name),false);
});
test('actual local CLI explicit maintenance remains without user configuration; everyday agent unaffected',async()=>{
 const f=await fixture('cli-managed'), other=await fixture('cli-post');
 const run=(...args)=>promisify(execFile)(process.execPath,[path.resolve(dirOf,'../src/cli.mjs'),...args],{env:{...process.env,AGENT_CHAT_HOME:home,AGENT_CHAT_AGENTS_DIR:agents,AGENT_CHAT_DIR:dir},cwd:path.resolve(dirOf,'..'),timeout:10000});
 const r=JSON.parse((await run('register',other.name,'--json')).stdout);assert.equal(r.agent.id,other.id);
 const p=JSON.parse((await run('post','general','synthetic CLI no mention','--as',other.name,'--json')).stdout);assert.equal(p.msg.fromId,other.id);
 const old=readKey(dir,f.name);
 const noForce=await run('reset',f.name);assert.equal(noForce.stdout.includes('--force'),true);assert.equal(readKey(dir,f.name),old);
 active.store.registry()['cli-legacy-fixture']={id:'ag_cli_legacy',createdAt:'2020-01-01T00:00:00Z',lastSeen:null,projects:[],spoken:[],keyHash:null,lockedAt:null,resetCount:0};
 active.store._saveRegistry();
 await run('seal');assert.equal(active.store.verifyAgent('cli-legacy-fixture',readKey(dir,'cli-legacy-fixture')).ok,true);
 assert.ok(readKey(dir,'cli-legacy-fixture'));
 const rr=JSON.parse((await run('reset',f.name,'--force','--json')).stdout);assert.equal(rr.agent.id,f.id);assert.equal(readKey(dir,f.name),rr.key);assert.notEqual(rr.key,old);
 await run('forget',f.name,'--force');assert.equal(Object.hasOwn(active.store.registry(),f.name),false);assert.equal(readKey(dir,f.name),null);
});
test('desktop manager restores only current bound exact identity; no alternate direct key read, stale binding invalid',async()=>{
 const f=await fixture('native-own'), other=await fixture('native-other');
 const native=active.identityAdmin;assert.ok(native);
 assert.equal(native.bind(f.name,f.key).ok,true);
 assert.equal(native.restore(f.name).key,f.key);
 assert.equal(native.restore().id,f.id);
 assert.equal(native.restore(other.name),null);
 assert.equal(native.bind(other.name,key()).ok,false);
 assert.equal(native.restore().name,f.name);
 saveKey(dir,f.name,key());assert.equal(native.restore(f.name),null);
 assert.equal(native.bind(f.name,f.key).ok,true);
 assert.equal(native.restore().id,f.id);
});
test('desktop auto recovery across actual server restart + port and legacy binding without new token to renderer',async()=>{
 const f=await fixture('restart-own'), other=await fixture('restart-other');
 fs.writeFileSync(path.join(dir,'ui-state.json'),JSON.stringify({name:f.name,updatedAt:'legacy'}));
 const oldPort=active.port;await active.close();active=await startServer({dir,port:oldPort+1,portSpan:8,reuse:false});
 assert.notEqual(active.port,oldPort);
 assert.equal(active.identityAdmin.restore().id,f.id);assert.equal(active.identityAdmin.restore().key,f.key);
 assert.equal(active.identityAdmin.restore(other.name),null);
 assert.equal((await call('/api/key?name='+f.name)).data.key,null);
});
test('failed registry rotation leaves old identity and returns no new key',async()=>{
 const f=await fixture('failed-rotate'),before=active.store.registry()[f.name].keyHash,orig=active.store.registryFile;
 try{
  active.store.registryFile=path.join(dir,'never-dir');fs.mkdirSync(active.store.registryFile);
  const r=await call('/api/reset-key',{name:f.name,key:f.key});
  assert.ok(r.status>=400);assert.equal(r.data.key,undefined);assert.equal(active.store.registry()[f.name].keyHash,before);
 }finally{active.store.registryFile=orig}
 assert.equal((await postMsg(f,f.key)).status,200);
});
test('explicit local browser recovery grant is current-identity-only, one-use and not global owner proof',async()=>{
 const f=await fixture('browser-grant-owner'),other=await fixture('browser-other');
 assert.equal(active.identityAdmin.bind(f.name,f.key).ok,true);
 const before=snapshot();
 const denied=await call('/api/ui-recovery-grant',{name:other.name,key:other.key});
 assert.equal(denied.status,403);assert.deepEqual(snapshot(),before);
 const g=await call('/api/ui-recovery-grant',{},ownerHeaders());assert.equal(g.status,200);
 assert.equal((await call('/api/ui-recovery',{grant:g.data.grant},{referer:base()+'/other'})).status,403);
 assert.equal((await call('/api/ui-recovery',{grant:g.data.grant},{origin:'http://localhost:'+active.port})).status,403);
 const forward=await call('/api/ui-recovery',{grant:g.data.grant},{origin:base()});
 assert.equal(forward.status,200);assert.equal(forward.data.id,f.id);assert.equal(forward.data.key,f.key);
 assert.equal((await call('/api/ui-recovery',{grant:g.data.grant})).status,403);
 assert.equal((await call('/api/forget',{name:other.name},{'x-agentchat-identity-owner':g.data.grant})).status,403);
 assert.deepEqual(snapshot(),before);
 const g2=active.identityAdmin.grantBrowser();assert.equal(g2.ok,true);
 assert.equal(active.identityAdmin.bind(other.name,other.key).ok,true);
 assert.equal((await call('/api/ui-recovery',{grant:g2.grant})).status,403);
});
test('browser grant invalidates on rotation, timeout or server restart',async()=>{
 const f=await fixture('browser-grant-rotate');
 assert.equal(active.identityAdmin.bind(f.name,f.key).ok,true);
 let g=active.identityAdmin.grantBrowser();
 const rotate=await call('/api/reset-key',{name:f.name,key:f.key});assert.equal(rotate.status,200);
 assert.equal(active.identityAdmin.bind(f.name,rotate.data.key).ok,true);
 assert.equal((await call('/api/ui-recovery',{grant:g.grant})).status,403);
 g=active.identityAdmin.grantBrowser();
 const oldNow=Date.now;try{Date.now=()=>oldNow()+61000;assert.equal((await call('/api/ui-recovery',{grant:g.grant})).status,403);}finally{Date.now=oldNow}
 g=active.identityAdmin.grantBrowser();
 const p=active.port;await active.close();active=await startServer({dir,port:p+1,portSpan:8,reuse:false});
 assert.equal((await call('/api/ui-recovery',{grant:g.grant})).status,403);
});
test('local owner cap cannot be exposed via document preview or ordinary broad APIs; malformed file does not prevent normal Agent',async()=>{
 const root2=path.join(root,'bad-owner');fs.mkdirSync(root2);
 fs.writeFileSync(path.join(root2,'.identity-manager.key'),'malformed');
 const other=await startServer({dir:root2,port:0,reuse:false});
 try{
  assert.equal(fs.readFileSync(path.join(root2,'.identity-manager.key'),'utf8'),'malformed');
  const url='http://127.0.0.1:'+other.port;
  const k=key();
  const r=await fetch(url+'/api/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'ordinary-new',key:k})});
  assert.equal((await r.json()).usable,true);
  const denied=await fetch(url+'/api/reset-key',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'ordinary-new'})});
  assert.equal(denied.status,403);
 }finally{await other.close()}
 const cap=fs.readFileSync(ownerFile(),'utf8').trim();
 const r=await call('/api/project-space/file?path='+encodeURIComponent(ownerFile()));
 assert.ok(r.status>=400);assert.equal(JSON.stringify(r.data).includes(cap),false);
});
test('actual local CLI ui-link grants only explicit local saved identity, no owner exposure in output',async()=>{
 const f=await fixture('cli-browser-link');
 const out=await promisify(execFile)(process.execPath,[path.resolve(dirOf,'../src/cli.mjs'),'ui-link',f.name],{cwd:path.resolve(dirOf,'..'),env:{...process.env,AGENT_CHAT_HOME:home,AGENT_CHAT_AGENTS_DIR:agents,AGENT_CHAT_DIR:dir},timeout:10000});
 const u=new URL(out.stdout.trim());
 assert.equal(u.origin,base());assert.ok(/^#identity-restore=[0-9a-f]{64}$/.test(u.hash));assert.equal(out.stdout.includes(fs.readFileSync(ownerFile(),'utf8').trim()),false);
 const r=await call('/api/ui-recovery',{grant:u.hash.slice('#identity-restore='.length)});assert.equal(r.status,200);assert.equal(r.data.id,f.id);assert.equal(r.data.key,f.key);
});
test('local maintenance must not overwrite or remove an ambiguous case-shared legacy cache',async()=>{
 const a=await fixture('LegacyCase',false),b=await fixture('legacycase',false);
 assert.equal(saveKey(dir,a.name,a.key),true);
 const before=snapshot();
 for(const route of ['/api/reset-key','/api/forget']){
  const r=await call(route,{name:b.name},ownerHeaders());assert.equal(r.status,409);assert.equal(r.data.code,'IDENTITY_CACHE_AMBIGUOUS');assert.deepEqual(snapshot(),before);
 }
 const own=await call('/api/reset-key',{name:b.name,key:b.key});
 assert.equal(own.status,200);assert.equal(own.data.agent.id,b.id);
 assert.equal(readKey(dir,a.name),a.key);
});
test('management client refuses non-loopback destination before any actual network request',async()=>{
 const {ChatClient}=await import('../src/client.mjs');
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;throw new Error('synthetic fetch should not run')};
 try{
  await assert.rejects(new ChatClient({base:'https://example.invalid'}).forget('fixture','local',key()),/回环/);
  assert.equal(calls,0);
 }finally{globalThis.fetch=original}
});
test('privileged renderer HTML disallows framing while keeping normal static serving',async()=>{
 const r=await fetch(base()+'/');assert.equal(r.status,200);
 assert.equal(r.headers.get('x-frame-options'),'DENY');
 assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'; frame-src 'none'/);
 assert.match(await r.text(),/AgentChat/);
});
