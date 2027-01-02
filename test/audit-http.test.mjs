import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-r4b-red-'));
const data=path.join(root,'chat'), out=path.join(root,'proof');
fs.mkdirSync(data);fs.mkdirSync(out);
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const worker=path.join(root,'worker.cjs');
// Synthetic CLI wrapper exits immediately after starting an independent harmless marker writer.
fs.writeFileSync(worker,`const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const e=process.env,dir=process.argv[2],file=path.join(dir,e.AGENT_CHAT_MSG_ID+'-'+e.AGENT_CHAT_NAME+'.receipt');
fs.writeFileSync(file,JSON.stringify({token:e.AGENT_CHAT_WAKE_TOKEN,chainId:e.AGENT_CHAT_CHAIN_ID,wakeId:e.AGENT_CHAT_WAKE_ID}));
const done=file+'.later';const child=spawn(process.execPath,['-e','setTimeout(()=>require("node:fs").writeFileSync(process.argv[1],"synthetic later marker"),700)',done],{stdio:'ignore',detached:true});child.unref();`);
const keys=Object.fromEntries(['a','b','c'].map(n=>[n,crypto.createHash('sha256').update('r4b-synthetic-'+n).digest('hex')]));
fs.writeFileSync(path.join(data,'hooks.json'),JSON.stringify({a:{command:process.execPath,args:[worker,out],cooldownSec:0},b:{command:path.join(root,'does-not-exist'),cooldownSec:0}}));
const src=new URL('../src/server.mjs',import.meta.url);
const {startServer}=await import(src);
let srv=await startServer({dir:data,port:0,reuse:false,host:'127.0.0.1'}),base='http://127.0.0.1:'+srv.port;
for(const n of Object.keys(keys))srv.store.registerAgent(n,{key:keys[n]});
srv.store.createProject('one');srv.store.createProject('two');
const log=()=>fs.readFileSync(path.join(data,'_hooks.log'),'utf8');
const rows=()=>fs.readFileSync(path.join(data,'one.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<160;i++){try{if(fn())return}catch{}await sleep(20)}assert.fail('synthetic observation timeout')}
async function post(from,body,token,extra={}){
 const headers={'content-type':'application/json'};if(token!==undefined)headers['x-agentchat-wake-token']=token;
 const r=await fetch(base+'/api/post',{method:'POST',headers,body:JSON.stringify({from,body,agentKey:keys[from],project:'one',...extra})});
 assert.equal(r.status,200);return r.json()
}
async function exportMd(includeAudit=false,project='one',origin=base,mime='application/json'){const r=await fetch(base+'/api/channel/export',{method:'POST',headers:{'content-type':mime,origin},body:JSON.stringify({project,includeAudit})});assert.equal(r.status,200);return r.text()}
test.after(async()=>{if(srv)await srv.close();fs.rmSync(root,{recursive:true,force:true})});

const auditFile=path.join(data,'_wake-audit','one.jsonl');
const records=()=>fs.readFileSync(auditFile,'utf8').trim().split('\n').map(JSON.parse);
const hashFiles=()=>Object.fromEntries(['one.jsonl','two.jsonl','wake-state.json','read-state.json','_wake-audit/one.jsonl'].map(n=>{const f=path.join(data,n);return[n,fs.existsSync(f)?crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'):null]}));
let firstCap,firstMsg;
test('durable source for verified no-mention message and exact trigger, unknown and invalid, no raw secrets or ACK',async()=>{
 const rootMsg=await post('c','@a synthetic root');firstMsg=rootMsg.msg;
 const receipt=path.join(out,rootMsg.msg.id+'-a.receipt');await until(()=>fs.existsSync(receipt));
 const cap=JSON.parse(fs.readFileSync(receipt,'utf8'));firstCap=cap;
 const decoy=await post('a','earlier decoy self message');
 const actual=await post('a','no mention verified response',cap.token,{replyTo:decoy.msg.id,clientKey:'once',wakeId:'CLIENT_FORGED_WAKE',chainId:'CLIENT_FORGED_CHAIN',triggeredBy:'manual',elapsedMs:9999});
 const retry=await post('a','same clientKey forged retry',undefined,{clientKey:'once'});
 assert.equal(retry.deduped,true);
 const invalid=await post('a','no mention invalid context','0'.repeat(64));
 const unknown=await post('a','no mention unknown origin');
 const foreign=await post('a','other channel sentinel',cap.token,{project:'two'});
 assert.equal(foreign.wake.source,'invalid-context');
 await until(()=>log().includes('wake_id='+cap.wakeId+' child-close'));
 const all=records();const source=all.find(x=>x.kind==='source'&&x.msgId===actual.msg.id);
 assert.equal(source.source,'verified-wake');assert.equal(source.triggerMsgId,rootMsg.msg.id);assert.equal(source.wakeId,cap.wakeId);assert.equal(source.chainId,cap.chainId);assert.equal(source.fromId,actual.msg.fromId);
 assert.equal(all.filter(x=>x.kind==='source'&&x.msgId===actual.msg.id).length,1);
 assert.equal(all.find(x=>x.kind==='source'&&x.msgId===invalid.msg.id).source,'invalid-context');
 assert.equal(all.find(x=>x.kind==='source'&&x.msgId===unknown.msg.id).source,'unknown');
 assert.ok(all.some(x=>x.kind==='attempt'&&x.phase==='accepted'&&x.msgId===rootMsg.msg.id));
 assert.ok(all.some(x=>x.kind==='attempt'&&x.phase==='spawn-observed'&&x.msgId===rootMsg.msg.id));
 const close=all.find(x=>x.kind==='attempt'&&x.phase==='close-observed'&&x.msgId===rootMsg.msg.id);assert.ok(Number.isInteger(close.wrapperDurationMs));
 assert.equal(fs.existsSync(receipt+'.later'),false);
 await until(()=>fs.existsSync(receipt+'.later'));
 const before=hashFiles();const plain=await exportMd(),audit=await exportMd(true);
 assert.ok(!plain.includes('verified-wake'));assert.ok(audit.startsWith(plain));assert.ok(audit.includes('verified-wake'));assert.ok(audit.includes(rootMsg.msg.id));assert.ok(audit.includes('wrapperDurationMs'));assert.ok(!audit.includes('other channel sentinel'));
 assert.ok(!audit.includes(cap.token));assert.ok(!audit.includes(crypto.createHash('sha256').update(cap.token).digest('hex')));assert.ok(!audit.includes('CLIENT_FORGED_'));
 assert.deepEqual(hashFiles(),before);assert.ok(!fs.readFileSync(auditFile,'utf8').includes(cap.token));
 console.log(JSON.stringify({case:'verified source/attempt export',trueTrigger:true,oldReplyDecoy:true,dedupe:true,wrapperDurationOnly:true,defaultUnchanged:true,zeroWrites:true,secretFree:true}));
});
test('actual accepted but async ENOENT does not become observed spawn or duration, audit unavailable does not block normal messages',async()=>{
 const r=await post('c','@b synthetic nonexistent executable');assert.deepEqual(r.wake.started,['b']);
 await until(()=>log().includes('revoked=spawn-error'));
 const attempts=records().filter(x=>x.kind==='attempt'&&x.msgId===r.msg.id);
 assert.ok(attempts.some(x=>x.phase==='accepted'));assert.ok(attempts.some(x=>x.phase==='spawn-error'));
 assert.ok(!attempts.some(x=>x.phase==='spawn-observed'));assert.ok(!attempts.some(x=>Number.isInteger(x.wrapperDurationMs)));
 const old=fs.readFileSync(auditFile),backup=auditFile+'.backup';fs.renameSync(auditFile,backup);fs.mkdirSync(auditFile);
 try{
  const m=await post('a','message survives audit I/O failed');assert.equal(m.ok,true);
  assert.ok(rows().some(x=>x.id===m.msg.id));
  assert.ok((await exportMd(true)).includes('unavailable'));
 }finally{fs.rmdirSync(auditFile);fs.renameSync(backup,auditFile)}
 assert.deepEqual(fs.readFileSync(auditFile),old);
 const after=await exportMd(true);assert.ok(after.includes('partial'));assert.ok(after.includes('unknown'));
 const before=hashFiles();await srv.close();srv=await startServer({dir:data,port:0,reuse:false,host:'127.0.0.1'});base='http://127.0.0.1:'+srv.port;
 const afterRestart=await exportMd(true);assert.ok(afterRestart.includes('verified-wake'));assert.ok(afterRestart.includes('unknown'));assert.deepEqual(hashFiles(),before);
 const stale=await post('a','old token rejected after restart',firstCap.token);assert.equal(stale.wake.source,'invalid-context');
 console.log(JSON.stringify({case:'actual async spawn error and write fault',acceptedNotSpawn:true,noFalseDuration:true,messageSurvives:true,restartReadsEvidence:true,oldTokenRejected:true}));
});
test('legacy row and corrupt audit retain R4a plain export; cross origin and plain text rejected',async()=>{
 const before=fs.readFileSync(auditFile);
 fs.appendFileSync(path.join(data,'one.jsonl'),JSON.stringify({id:'legacy-row',project:'one',ts:'2025-01-01T00:00:00Z',from:'legacy',body:'legacy source absent'})+'\n');
 const plain=await exportMd();const full=await exportMd(true);assert.ok(full.startsWith(plain));assert.ok(full.includes('legacy-row'));assert.ok(full.includes('unknown'));
 for(const [origin,mime,code] of [['http://foreign.invalid','application/json',403],[base,'text/plain',415]]){
  const r=await fetch(base+'/api/channel/export',{method:'POST',headers:{'content-type':mime,origin},body:JSON.stringify({project:'one',includeAudit:true})});assert.equal(r.status,code)
 }
 fs.writeFileSync(auditFile,Buffer.concat([before,Buffer.from('{"broken":')]));
 const corrupt=fs.readFileSync(auditFile);assert.equal(await exportMd(),plain);
 assert.ok((await exportMd(true)).includes('unavailable'));assert.deepEqual(fs.readFileSync(auditFile),corrupt);
 fs.writeFileSync(auditFile,before);
 console.log(JSON.stringify({case:'legacy/corrupt and boundary',unknownLegacy:true,corruptAuditDoesNotBreakBase:true,foreignAndNonJsonDenied:true}));
});
