import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fixtureReceiptAndClose } from './wake-fixture-close.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-r9-persist-http-'));
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const data=path.join(root,'chat'),out=path.join(root,'out'),file=path.join(data,'wake-state.json');
fs.mkdirSync(data,{recursive:true});fs.mkdirSync(out,{recursive:true});
const worker=path.join(root,'worker.cjs');
fs.writeFileSync(worker,`const fs=require('node:fs'),path=require('node:path');const e=process.env;fs.writeFileSync(path.join(process.argv[2],e.AGENT_CHAT_MSG_ID+'-'+e.AGENT_CHAT_NAME+'.json'),JSON.stringify({pid:process.pid,wakeId:e.AGENT_CHAT_WAKE_ID??null,token:e.AGENT_CHAT_WAKE_TOKEN??null,chainId:e.AGENT_CHAT_CHAIN_ID??null}));`);
const names=['a','b','c','d'],keys=Object.fromEntries(names.map(n=>[n,crypto.createHash('sha256').update('r9-2-synthetic-'+n).digest('hex')]));
fs.writeFileSync(path.join(data,'hooks.json'),JSON.stringify(Object.fromEntries(names.map(n=>[n,{command:process.execPath,args:[worker,out],cooldownSec:0}]))));
const {startServer}=await import('../src/server.mjs');
let srv,api;
const open=async()=>{srv=await startServer({dir:data,port:0,reuse:false,host:'127.0.0.1'});api='http://127.0.0.1:'+srv.port};
const restart=async()=>{await srv.close();srv=null;await open()};
await open();
for(const n of names)srv.store.registerAgent(n,{key:keys[n]});
for(const p of ['one','two'])srv.store.createProject(p);
const post=async(from,body,project='one',token=undefined)=>{
 const headers={'content-type':'application/json'};if(token!==undefined)headers['x-agentchat-wake-token']=token;
 const r=await fetch(api+'/api/post',{method:'POST',headers,body:JSON.stringify({from,agentKey:keys[from],body,project})});
 assert.equal(r.status,200);return r.json()
};
const status=async project=>(await(await fetch(api+'/api/wake-status?project='+project)).json()).state;
const resume=async(project,headers={'content-type':'application/json',origin:api})=>fetch(api+'/api/wake-resume',{method:'POST',headers,body:JSON.stringify({project})});
async function cap(msg,name){return fixtureReceiptAndClose({data,out,msg,name})}
test.after(async()=>{if(srv)await srv.close();fs.rmSync(root,{recursive:true,force:true})});
test('real service restart preserves pause, bounded chain counts and epoch; old cap invalid; resume target persists',async()=>{
 let r=await post('c','@a root'),c=await cap(r.msg,'a'),first=c.chainId,from='a',to='b';
 for(let i=0;i<9;i++){
  r=await post(from,'@'+to+' follow '+i,'one',c.token);
  if(i<8){assert.deepEqual(r.wake.started,[to]);c=await cap(r.msg,to);[from,to]=[to,from]}
  else assert.deepEqual(r.wake.started,[])
 }
 assert.equal((await status('one')).paused,true);
 const old=c.token;
 let b=await post('c','@a root two','two'),other=await cap(b.msg,'a');
 b=await post('a','@b follow two','two',other.token);assert.deepEqual(b.wake.started,['b']);other=await cap(b.msg,'b');
 const otherId=other.chainId,before=srv.store.readAll('one').length;
 await restart();
 const paused=await status('one'),active=await status('two');
 assert.equal(paused.paused,true);assert.equal(paused.count,8);assert.equal(paused.chainId,first);
 assert.equal(active.paused,false);assert.ok(active.chains.some(x=>x.chainId===otherId&&x.count===1));
 assert.equal(srv.store.readAll('one').length,before);
 const bad=await post(from,'@d old capability','one',old);assert.equal(bad.wake.source,'invalid-context');assert.deepEqual(bad.wake.started,[]);
 const manual=await post('c','@a explicit unknown','one');assert.equal(manual.wake.source,'unknown');assert.deepEqual(manual.wake.started,['a']);const fresh=await cap(manual.msg,'a');
 const auto=await post('a','@b paused new chain','one',fresh.token);assert.deepEqual(auto.wake.started,[]);assert.equal((await status('one')).paused,true);
 for(const headers of [{'content-type':'application/json',origin:'http://foreign.invalid'},{'content-type':'text/plain'}]){
  const denied=await resume('one',headers);assert.ok([403,415].includes(denied.status));assert.equal((await status('one')).paused,true)
 }
 const persisted=fs.readFileSync(file,'utf8');
 for(const secret of [old,other.token,fresh.token]){assert.ok(!persisted.includes(secret));assert.ok(!persisted.includes(crypto.createHash('sha256').update(secret).digest('hex')))}
 const good=await resume('one');assert.equal(good.status,200);const epoch=(await status('one')).epoch;assert.ok(epoch);
 await restart();assert.equal((await status('one')).paused,false);assert.equal((await status('one')).epoch,epoch);
 assert.ok((await status('two')).chains.some(x=>x.chainId===otherId&&x.count===1));
 const stale=await post('a','@b stale post resume','one',fresh.token);assert.equal(stale.wake.source,'invalid-context');assert.deepEqual(stale.wake.started,[]);
 console.log(JSON.stringify({case:'real restart',pauseRetained:true,chain8Retained:true,otherCount1Retained:true,oldCapRejected:true,manualCompatible:true,resumeEpochRetained:true,noSecretsOrHashes:true}))
});
test('actual filesystem write failure blocks dispatch before spawn and explicitly recovers without false debit',async()=>{
 const r=await post('c','@a root for IO failure','one'),c=await cap(r.msg,'a');
 const backup=file+'.qa-backup';const old=fs.readFileSync(file);
 fs.renameSync(file,backup);fs.mkdirSync(file);
 try{
  const x=await post('a','@b should not spawn on failed durable reservation','one',c.token);
  assert.deepEqual(x.wake.started,[]);assert.equal((await status('one')).storage.state,'write-failed');
  assert.ok((await status('one')).chains.some(v=>v.chainId===c.chainId&&v.count===0));
  assert.equal(fs.existsSync(path.join(out,x.msg.id+'-b.json')),false);
  assert.deepEqual(fs.readFileSync(backup),old);
  const m=await post('c','@a compatible during write failure','one');assert.deepEqual(m.wake.started,['a']);assert.equal((await cap(m.msg,'a')).token,null);
  const blocked=await resume('one');assert.equal(blocked.status,409);
 }finally{fs.rmdirSync(file);fs.renameSync(backup,file)}
 const recovered=await resume('one');assert.equal(recovered.status,200);assert.equal((await status('one')).storage.state,'ok');
 await restart();assert.equal((await status('one')).storage.state,'ok');assert.ok((await status('one')).chains.some(v=>v.chainId===c.chainId&&v.count===0));
 const stale=await post('a','@b old after failed-state recovery','one',c.token);assert.equal(stale.wake.source,'invalid-context');assert.deepEqual(stale.wake.started,[]);
 console.log(JSON.stringify({case:'real write failure',preSpawnBlocked:true,manualCompatible:true,failedNoDebit:true,explicitRecovery:true,restartHealthy:true,oldCapRejected:true}))
});
test('truncated persisted state after real restart fail-safe auto, manual compatible and no overwrite',async()=>{
 await srv.close();srv=null;
 fs.writeFileSync(file,'{"version":1,"chains":[');
 const corrupt=fs.readFileSync(file);await open();
 const s=await status('one');assert.equal(s.paused,true);assert.equal(s.storage.state,'read-failed');
 const bad=await post('a','@b stale cap on broken state','one','0'.repeat(64));assert.equal(bad.wake.source,'invalid-context');assert.deepEqual(bad.wake.started,[]);
 // A legacy implicit reply is automatic; a root explicit no-cap post still works.
 const prior=await post('c','synthetic parent no mention');
 const r=await fetch(api+'/api/post',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({project:'one',from:'a',agentKey:keys.a,body:'implicit reply',replyTo:prior.msg.id})});
 const x=await r.json();assert.equal(r.status,200);assert.deepEqual(x.wake.started,[]);
 const manual=await post('c','@a manual-compatible');assert.deepEqual(manual.wake.started,['a']);assert.equal((await cap(manual.msg,'a')).token,null);
 const recover=await resume('one');assert.equal(recover.status,409);assert.deepEqual(fs.readFileSync(file),corrupt);
 console.log(JSON.stringify({case:'corrupt restart',globalAutoFailSafe:true,manualCompatible:true,corruptBytesPreserved:true}))
});
