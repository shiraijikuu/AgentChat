import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fixtureReceiptAndClose } from './wake-fixture-close.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-integration-r4-r9-'));
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const data=path.join(root,'chat'),out=path.join(root,'out'),file=path.join(data,'wake-state.json');
fs.mkdirSync(data,{recursive:true});fs.mkdirSync(out,{recursive:true});
const worker=path.join(root,'worker.cjs');
fs.writeFileSync(worker,`const fs=require('node:fs'),path=require('node:path');const e=process.env;fs.writeFileSync(path.join(process.argv[2],e.AGENT_CHAT_MSG_ID+'-'+e.AGENT_CHAT_NAME+'.json'),JSON.stringify({pid:process.pid,wakeId:e.AGENT_CHAT_WAKE_ID??null,token:e.AGENT_CHAT_WAKE_TOKEN??null,chainId:e.AGENT_CHAT_CHAIN_ID??null}));`);
const names=['a','b','c','d'],keys=Object.fromEntries(names.map(n=>[n,crypto.createHash('sha256').update('integration-synthetic-'+n).digest('hex')]));
fs.writeFileSync(path.join(data,'hooks.json'),JSON.stringify(Object.fromEntries(names.map(n=>[n,{command:process.execPath,args:[worker,out],cooldownSec:0}]))));
const {startServer}=await import('../src/server.mjs');
let srv,api;
const open=async()=>{srv=await startServer({dir:data,port:0,reuse:false,host:'127.0.0.1'});api='http://127.0.0.1:'+srv.port};
const restart=async()=>{await srv.close();srv=null;await open()};
await open();
for(const n of names)srv.store.registerAgent(n,{key:keys[n]});
for(const p of ['one','two'])srv.store.createProject(p);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const post=async(from,body,project='one',token=undefined)=>{
 const headers={'content-type':'application/json'};if(token!==undefined)headers['x-agentchat-wake-token']=token;
 const r=await fetch(api+'/api/post',{method:'POST',headers,body:JSON.stringify({from,agentKey:keys[from],body,project})});
 assert.equal(r.status,200);return r.json()
};
const status=async project=>(await(await fetch(api+'/api/wake-status?project='+project)).json()).state;
const resume=async(project,headers={'content-type':'application/json',origin:api})=>fetch(api+'/api/wake-resume',{method:'POST',headers,body:JSON.stringify({project})});
async function cap(msg,name){return fixtureReceiptAndClose({data,out,msg,name})}
test.after(async()=>{if(srv)await srv.close();fs.rmSync(root,{recursive:true,force:true})});

test('R4a export and R9 persistent pause coexist without ACK or mutation; resume does not change timeline',async()=>{
 const request=async(route,body,origin=api,type='application/json')=>fetch(api+route,{method:'POST',headers:{'content-type':type,origin},body:JSON.stringify(body)});
 let r=await post('c','@a root integration'),c=await cap(r.msg,'a'),from='a',to='b';
 for(let i=0;i<8;i++){
  r=await post(from,'@'+to+' integrated follow '+i,'one',c.token);
  assert.deepEqual(r.wake.started,[to]);c=await cap(r.msg,to);[from,to]=[to,from];
 }
 await post('c','other channel marker','two');
 r=await post(from,'@d auto blocked but included in export','one',c.token);assert.deepEqual(r.wake.started,[]);
 const last=r.msg;
 assert.equal((await status('one')).paused,true);
 const read=await request('/api/read-state',{project:'one',lastReadId:last.id,lastReadCount:10,lastReadTs:last.ts,mentionUnread:0});
 assert.equal(read.status,200);
 const ack=await request('/api/inbox/ack',{agent:'a',lastId:last.id,lastTs:last.ts});
 assert.equal(ack.status,200);
 await restart();
 await sleep(350);
 const snapshot=()=>{
  const names=['one.jsonl','two.jsonl','wake-state.json','read-state.json','agents.json','hooks.json'];
  const cursorDir=path.join(data,'cursors');if(fs.existsSync(cursorDir))for(const n of fs.readdirSync(cursorDir))names.push('cursors/'+n);
  return Object.fromEntries(names.map(n=>[n,fs.existsSync(path.join(data,n))?crypto.createHash('sha256').update(fs.readFileSync(path.join(data,n))).digest('hex'):null]));
 };
 const readCursor=async()=>Promise.all(['/api/read-state','/api/cursor?agent=a'].map(async q=>(await fetch(api+q)).json()));
 const before=snapshot(),cursorBefore=await readCursor(),paused=await status('one');
 assert.equal(paused.count,8);assert.equal(paused.paused,true);
 assert.ok(before['one.jsonl']&&before['two.jsonl']&&before['wake-state.json']&&before['read-state.json']);
 assert.ok(Object.keys(before).some(n=>n.startsWith('cursors/')),'actual cursor file exists');
 const exportOne=async()=>{
  const e=await request('/api/channel/export',{project:'one'});assert.equal(e.status,200);
  assert.equal(e.headers.get('content-type'),'text/markdown; charset=utf-8');return Buffer.from(await e.arrayBuffer());
 };
 const first=await exportOne(),content=first.toString('utf8');
 assert.ok(content.includes('auto blocked but included in export'));assert.ok(!content.includes('other channel marker'));assert.ok(!content.includes(c.token));
 assert.deepEqual(snapshot(),before);assert.deepEqual(await readCursor(),cursorBefore);assert.deepEqual(await status('one'),paused);
 for(const [origin,type,code] of [['http://foreign.invalid','application/json',403],[api,'text/plain',415]]){
  assert.equal((await request('/api/channel/export',{project:'one'},origin,type)).status,code);
  assert.equal((await request('/api/wake-resume',{project:'one'},origin,type)).status,code);
 }
 assert.deepEqual(snapshot(),before);assert.deepEqual(await status('one'),paused);
 const recovered=await resume('one');assert.equal(recovered.status,200);
 assert.equal((await status('one')).paused,false);
 const second=await exportOne(),after=snapshot();
 assert.deepEqual(first,second);assert.notEqual(after['wake-state.json'],before['wake-state.json']);
 delete after['wake-state.json'];delete before['wake-state.json'];assert.deepEqual(after,before);assert.deepEqual(await readCursor(),cursorBefore);
 await restart();assert.equal((await status('one')).paused,false);assert.deepEqual(await exportOne(),first);
 console.log(JSON.stringify({crossFeature:'actual HTTP export+paused restart+explicit resume',chainCount:8,exportSHA256:crypto.createHash('sha256').update(first).digest('hex'),timelineBytes:first.length,exportNoACK:true,exportNoWakeMutation:true,foreignAndNonJsonDenied:true,resumeChangesOnlyWakeState:true,restartPreservesExportAndResume:true}));
});
