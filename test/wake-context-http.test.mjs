import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fixtureReceiptAndClose } from './wake-fixture-close.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-r9-http-'));
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const data=path.join(root,'chat'),out=path.join(root,'worker-out');
fs.mkdirSync(data,{recursive:true});fs.mkdirSync(out,{recursive:true});
const worker=path.join(root,'worker.cjs');
// Harmless local child writes only its own synthetic env receipt into fixture.
fs.writeFileSync(worker,`const fs=require('node:fs'),path=require('node:path'); const e=process.env; fs.writeFileSync(path.join(process.argv[2],e.AGENT_CHAT_MSG_ID+'-'+e.AGENT_CHAT_NAME+'.json'),JSON.stringify({pid:process.pid,name:e.AGENT_CHAT_NAME,project:e.AGENT_CHAT_PROJECT,wakeId:e.AGENT_CHAT_WAKE_ID??null,chainId:e.AGENT_CHAT_CHAIN_ID??null,token:e.AGENT_CHAT_WAKE_TOKEN??null}));`);
const names=['a','b','c','d','e'],keys=Object.fromEntries(names.map(n=>[n,crypto.createHash('sha256').update('synthetic-'+n).digest('hex')]));
const config=Object.fromEntries([...names,'u'].map(n=>[n,{command:process.execPath,args:[worker,out],cooldownSec:0}]));
const oldEnv=process.env.AGENT_CHAT_WAKE_TOKEN;process.env.AGENT_CHAT_WAKE_TOKEN='f'.repeat(64);
fs.writeFileSync(path.join(data,'hooks.json'),JSON.stringify(config));
const {startServer}=await import('../src/server.mjs');
const srv=await startServer({dir:data,port:0,reuse:false,host:'127.0.0.1'});
for(const n of names)srv.store.registerAgent(n,{key:keys[n]});
for(const p of ['one','two','three'])srv.store.createProject(p);
const api='http://127.0.0.1:'+srv.port;
const posted=async(from,body,project='one',token=undefined,extra={})=>{
 const headers={'content-type':'application/json'};if(token!==undefined)headers['x-agentchat-wake-token']=token;
 const r=await fetch(api+'/api/post',{method:'POST',headers,body:JSON.stringify({from,agentKey:keys[from],body,project,...extra})});
 assert.equal(r.status,200);return r.json();
};
const state=async project=>(await(await fetch(api+'/api/wake-status?project='+project)).json()).state;
const resume=async project=>{const r=await fetch(api+'/api/wake-resume',{method:'POST',headers:{'content-type':'application/json',origin:api},body:JSON.stringify({project})});assert.equal(r.status,200);return r.json()};
async function capture(msg,name){return fixtureReceiptAndClose({data,out,msg,name})}
test.after(async()=>{await srv.close();if(oldEnv===undefined)delete process.env.AGENT_CHAT_WAKE_TOKEN;else process.env.AGENT_CHAT_WAKE_TOKEN=oldEnv;fs.rmSync(root,{recursive:true,force:true})});
test('real synthetic child gets cap; ten explicitly addressed automatic posts permit exactly eight, messages retained',async()=>{
 let r=await posted('c','@a root fixture');assert.equal(r.wake?.source,'unknown');
 let child=await capture(r.msg,'a');assert.match(String(child.token),/^[a-f0-9]{64}$/);assert.ok(child.wakeId);assert.ok(child.chainId);
 assert.ok(!JSON.stringify(r).includes(child.token));
 const rootChain=child.chainId;let from='a',to='b',accepted=0,blocked=0;
 for(let i=0;i<10;i++){
  const r=await posted(from,'@'+to+' auto fixture '+i,'one',child.token,i===0?{source:'human',wake_id:'fake',chain_id:'fake'}:{});
  assert.equal(r.msg.autoReply,false);assert.equal(r.wake?.source,'verified-wake');
  assert.ok(!JSON.stringify(r).includes(child.token));
  if(i<8){
   assert.deepEqual(r.wake.started,[to]);accepted++;
   child=await capture(r.msg,to);assert.equal(child.chainId,rootChain);[from,to]=[to,from];
  }else{assert.deepEqual(r.wake.started,[]);blocked++}
 }
 assert.equal(accepted,8);assert.equal(blocked,2);assert.equal(srv.store.readAll('one').length,11);
 assert.equal((await state('one')).paused,true);
 // Paused channel permits explicitly addressed no-cap legacy/manual compatible work;
 // never mark it as authenticated human or clear the pause.
 const m=await posted('c','@d explicitly dispatched without cap');assert.equal(m.wake.source,'unknown');assert.deepEqual(m.wake.started,['d']);
 await capture(m.msg,'d');assert.equal((await state('one')).paused,true);
 const other=await posted('c','@a independent channel','two');const otherChild=await capture(other.msg,'a');
 const otherAuto=await posted('a','@b automatic other','two',otherChild.token);assert.equal(otherAuto.wake.source,'verified-wake');assert.deepEqual(otherAuto.wake.started,['b']);
 await capture(otherAuto.msg,'b');assert.equal((await state('two')).paused,false);
 // Invalid cap is not a fallback to unknown. Non-waking message continues.
 for(const [who,channel,token] of [['a','one','0'.repeat(64)],['c','two',otherChild.token],['a','three',otherChild.token]]){
  const bad=await posted(who,'@e invalid cap',channel,token);assert.equal(bad.wake.source,'invalid-context');assert.deepEqual(bad.wake.started,[]);
 }
 const quiet=await posted('c','ordinary unknown no mention');assert.equal(quiet.wake.source,'unknown');assert.deepEqual(quiet.wake.started,[]);
 assert.equal((await state('one')).paused,true);
 const before=srv.store.readAll('one').length;
 for(const headers of [{'content-type':'application/json',origin:'http://foreign.invalid'},{'content-type':'text/plain'}]){
  const denied=await fetch(api+'/api/wake-resume',{method:'POST',headers,body:JSON.stringify({project:'one'})});
  assert.ok([403,415].includes(denied.status));assert.equal((await state('one')).paused,true);
 }
 if(process.env.R9_QA_BROWSER){
  const {clickRecovery}=await import('./r9-ui-private-probe.mjs');
  await clickRecovery({browser:process.env.R9_QA_BROWSER,root,base:api,project:'one'});
 }else await resume('one');
 assert.equal((await state('one')).paused,false);assert.equal(srv.store.readAll('one').length,before);
 const revoked=await posted(from,'@e old cap after resume','one',child.token);assert.equal(revoked.wake.source,'invalid-context');assert.deepEqual(revoked.wake.started,[]);
 const fresh=await posted('c','@a fresh root','one');const freshChild=await capture(fresh.msg,'a');
 const first=await posted('a','@b deduped auto','one',freshChild.token,{clientKey:'dedupe-fixture'});assert.deepEqual(first.wake.started,['b']);await capture(first.msg,'b');
 const retry=await posted('a','@b deduped auto','one',freshChild.token,{clientKey:'dedupe-fixture'});assert.equal(retry.deduped,true);assert.equal(retry.msg.id,first.msg.id);assert.equal(retry.wake,null);
 // Secret never persisted into application journal, logs or exported payloads.
 const legacy=await posted('c','@u unregistered configured target','three');
 const noCap=await capture(legacy.msg,'u');assert.equal(noCap.token,null);assert.equal(noCap.wakeId,null);assert.equal(noCap.chainId,null);
 const secrets=[freshChild.token,otherChild.token,child.token,'f'.repeat(64)];
 for(const n of fs.readdirSync(data,{recursive:true})){
  const p=path.join(data,n);if(!fs.statSync(p).isFile())continue;
  const bytes=fs.readFileSync(p);for(const token of secrets)assert.ok(!bytes.includes(Buffer.from(token)),n+' leaked capability');
 }
 console.log(JSON.stringify({case:'R9 real isolated HTTP',accepted,blocked,channelOneLoopMessages:11,manualCompatible:true,otherChannel:true,invalidContextsBlocked:true,resumed:true,deduped:true,staleEnvCleared:true,appFilesSecretScan:true,syntheticChildrenOnly:true}));
});
