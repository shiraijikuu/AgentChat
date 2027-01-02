import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fixtureReceipt, fixtureClose, fixtureReceiptAndClose } from './wake-fixture-close.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-r4b-r9-'));
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const data=path.join(root,'chat'),out=path.join(root,'out'),file=path.join(data,'wake-state.json');
fs.mkdirSync(data,{recursive:true});fs.mkdirSync(out,{recursive:true});
const worker=path.join(root,'worker.cjs');
fs.writeFileSync(worker,`const fs=require('node:fs'),path=require('node:path');const e=process.env;fs.writeFileSync(path.join(process.argv[2],e.AGENT_CHAT_MSG_ID+'-'+e.AGENT_CHAT_NAME+'.json'),JSON.stringify({pid:process.pid,wakeId:e.AGENT_CHAT_WAKE_ID??null,token:e.AGENT_CHAT_WAKE_TOKEN??null,chainId:e.AGENT_CHAT_CHAIN_ID??null}));if(process.argv[3]==='hold'){const flag=path.join(process.argv[2],e.AGENT_CHAT_MSG_ID+'-'+e.AGENT_CHAT_NAME+'.release');const deadline=Date.now()+15000;const t=setInterval(()=>{if(fs.existsSync(flag)||Date.now()>=deadline)clearInterval(t)},20);}`);
const names=['a','b','c','d'],keys=Object.fromEntries(names.map(n=>[n,crypto.createHash('sha256').update('integration-synthetic-'+n).digest('hex')]));
fs.writeFileSync(path.join(data,'hooks.json'),JSON.stringify(Object.fromEntries(names.map(n=>[n,{command:process.execPath,args:n==='d'?[worker,out,'hold']:[worker,out],cooldownSec:0}]))));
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



test('receipt alone demonstrably precedes close and guard release; late close changes only audit before observation barrier',async()=>{
 const first=await post('c','@d held fixture','two');assert.deepEqual(first.wake.started,['d']);
 const release=path.join(out,first.msg.id+'-d.release');
 try{
  const receipt=await fixtureReceipt({out,msg:first.msg,name:'d'});
  const guarded=await post('c','@d while receipt exists','two');
  assert.deepEqual(guarded.wake.started,[]);assert.ok(guarded.wake.blocked.some(x=>x.name==='d'&&x.reason==='running'));
  const audit=path.join(data,'_wake-audit','two.jsonl'),read=()=>fs.readFileSync(audit);
  const before=read(),stateBefore=fs.readFileSync(file),messageBefore=fs.readFileSync(path.join(data,'two.jsonl'));
  assert.ok(!before.toString().split('\n').filter(Boolean).map(JSON.parse).some(e=>e.msgId===first.msg.id&&e.phase==='close-observed'));
  fs.writeFileSync(release,'release controlled fixture');
  await fixtureClose({data,msg:first.msg,name:'d',receipt});
  const after=read();assert.ok(after.length>before.length);assert.deepEqual(after.subarray(0,before.length),before);
  const added=after.subarray(before.length).toString().trim().split('\n').map(JSON.parse);
  assert.equal(added.length,1);assert.equal(added[0].phase,'close-observed');assert.equal(added[0].msgId,first.msg.id);
  assert.deepEqual(fs.readFileSync(file),stateBefore);assert.deepEqual(fs.readFileSync(path.join(data,'two.jsonl')),messageBefore);
  const next=await post('c','@d after observed close','two');assert.deepEqual(next.wake.started,['d']);
  const releaseNext=path.join(out,next.msg.id+'-d.release');
  try{const r=await fixtureReceipt({out,msg:next.msg,name:'d'});fs.writeFileSync(releaseNext,'release');await fixtureClose({data,msg:next.msg,name:'d',receipt:r})}
  finally{fs.writeFileSync(releaseNext,'cleanup')}
  console.log(JSON.stringify({case:'controlled receipt-close race',realReceiptBeforeClose:true,guardStillRunning:true,lateAuditAppendBytes:after.length-before.length,onlyAuditChanged:true,afterObservedCloseGuardReleased:true}));
 }finally{fs.writeFileSync(release,'cleanup')}
});

test('real pause survives audit read and failed audit write; skipped auto never recorded as attempt',async()=>{
 let r=await post('c','@a root'),c=await cap(r.msg,'a'),from='a',to='b';
 for(let i=0;i<8;i++){r=await post(from,'@'+to+' step '+i,'one',c.token);assert.deepEqual(r.wake.started,[to]);c=await cap(r.msg,to);[from,to]=[to,from]}
 assert.equal((await status('one')).paused,true);assert.equal((await status('one')).count,8);
 const fileAudit=path.join(data,'_wake-audit','one.jsonl'),read=()=>[file,fileAudit,path.join(data,'one.jsonl')].map(p=>fs.readFileSync(p));
 const before=read();
 const audit=await fetch(api+'/api/channel/export',{method:'POST',headers:{'content-type':'application/json',origin:api},body:'{"project":"one","includeAudit":true}'});
 assert.equal(audit.status,200);assert.ok((await audit.text()).includes('verified-wake'));assert.deepEqual(read(),before);
 const backup=fileAudit+'.backup';fs.renameSync(fileAudit,backup);fs.mkdirSync(fileAudit);let blocked;
 try{
  blocked=await post(from,'@'+to+' must remain blocked with audit fault','one',c.token);
  assert.deepEqual(blocked.wake.started,[]);assert.equal((await status('one')).paused,true);assert.equal((await status('one')).count,8);
 }finally{fs.rmdirSync(fileAudit);fs.renameSync(backup,fileAudit)}
 assert.deepEqual(fs.readFileSync(fileAudit),before[1]);assert.ok(!fs.readFileSync(fileAudit,'utf8').includes(blocked.msg.id));
 const x=await fetch(api+'/api/channel/export',{method:'POST',headers:{'content-type':'application/json',origin:api},body:'{"project":"one","includeAudit":true}'});
 const text=await x.text();assert.ok(text.includes('partial'));assert.ok(text.includes(blocked.msg.id));assert.ok(text.includes('must remain blocked'));assert.equal((await status('one')).paused,true);
 console.log(JSON.stringify({case:'R9 interop',realPause8:true,exportZeroWrites:true,auditWriteFaultNoDebitOrSpawn:true,missingSourceUnknown:true}));
});
