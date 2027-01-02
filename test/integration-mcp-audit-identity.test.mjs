// Intended test path test/integration-mcp-audit-identity.test.mjs in final candidate.
// All app/server/child/stdio data are synthetic in one temporary directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {fixtureReceiptAndClose} from './wake-fixture-close.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-integrated-mcp-audit-'));
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const data=path.join(root,'data'),out=path.join(root,'out');
fs.mkdirSync(data);fs.mkdirSync(out);
const keys=Object.fromEntries(['a','b','c','reader'].map(n=>[n,crypto.createHash('sha256').update('INTEGRATED-QA-'+n).digest('hex')]));
const worker=path.join(root,'worker.cjs');
fs.writeFileSync(worker,`const fs=require('node:fs'),path=require('node:path'); const e=process.env; fs.writeFileSync(path.join(process.argv[2],e.AGENT_CHAT_MSG_ID+'-'+e.AGENT_CHAT_NAME+'.json'),JSON.stringify({pid:process.pid,wakeId:e.AGENT_CHAT_WAKE_ID??null,token:e.AGENT_CHAT_WAKE_TOKEN??null,chainId:e.AGENT_CHAT_CHAIN_ID??null}));`);
fs.writeFileSync(path.join(data,'hooks.json'),JSON.stringify(Object.fromEntries(['a','b'].map(n=>[n,{command:process.execPath,args:[worker,out],cooldownSec:0}]))));
const {startServer}=await import('../src/server.mjs');
const srv=await startServer({dir:data,port:0,host:'127.0.0.1',reuse:false});
const api='http://127.0.0.1:'+srv.port;
for(const p of ['one','two'])srv.store.createProject(p);
const identities={};
for(const n of ['a','b','c','reader']){const r=await request('/api/register',{name:n,key:keys[n],project:'one'});assert.equal(r.status,200);assert.equal(r.body.usable,true);identities[n]=r.body.agent}
const reader=identities.reader;
const entry=fileURLToPath(new URL('../src/mcp-server.mjs',import.meta.url));
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
async function request(route,body,extra={}){
 const r=await fetch(api+route,{method:'POST',headers:{'content-type':'application/json',origin:api,...extra},body:JSON.stringify(body)});
 return {status:r.status,body:await r.json()};
}
async function post(from,body,project='one',token){
 const r=await request('/api/post',{from,agentKey:keys[from],body,project},token?{'x-agentchat-wake-token':token}:{});
 assert.equal(r.status,200);return r.body;
}
const wakeStatus=async()=>(await(await fetch(api+'/api/wake-status?project=one')).json()).state;
const snap=()=>{
 const names=['one.jsonl','two.jsonl','wake-state.json','_wake-audit/one.jsonl','_wake-audit/two.jsonl','read-state.json','agents.json','_identity.log','_hooks.log','hooks.json','.identity-manager.key'];
 const cursors=path.join(data,'cursors');if(fs.existsSync(cursors))for(const n of fs.readdirSync(cursors))names.push('cursors/'+n);
 const keyDir=path.join(data,'.agents');if(fs.existsSync(keyDir))for(const n of fs.readdirSync(keyDir))names.push('.agents/'+n);
 return Object.fromEntries(names.map(n=>[n,fs.existsSync(path.join(data,n))?sha(fs.readFileSync(path.join(data,n))):null]));
};
const clients=new Set();
function rpc(id){
 const env={...process.env,AGENT_CHAT_DIR:data,AGENT_CHAT_MCP_CHANNEL:'one',AGENT_CHAT_MCP_AGENT:'reader',AGENT_CHAT_MCP_IDENTITY_ID:id};
 delete env.NODE_OPTIONS; // actual isolated stdio, not a provider or agent
 const proc=spawn(process.execPath,[entry],{env,cwd:root,stdio:['pipe','pipe','pipe']});
 let serial=0,exited=false;const pending=new Map(),raw=[],stderr=[];
 proc.stderr.setEncoding('utf8');proc.stderr.on('data',s=>stderr.push(s));
 proc.on('error',()=>{});proc.stdin.on('error',()=>{});
 const exit=new Promise(resolve=>proc.on('close',(code,signal)=>{exited=true;for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('stdio closed '+code))}pending.clear();resolve({code,signal})}));
 createInterface({input:proc.stdout,crlfDelay:Infinity}).on('line',line=>{
  const r=JSON.parse(line);raw.push(r);const p=pending.get(r.id);if(p){pending.delete(r.id);clearTimeout(p.timer);p.resolve(r)}
 });
 const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'IntegrationSynthetic',version:'1'}};
 const send=(method,params={})=>new Promise((resolve,reject)=>{
  if(exited)return reject(Error('stdio already closed'));
  const id=++serial,timer=setTimeout(()=>{pending.delete(id);reject(Error('stdio timeout '+method))},10000);
  pending.set(id,{resolve,reject,timer});proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params:{...params,_meta:meta}})+'\n');
 });
 const close=async()=>{if(exited)return;proc.stdin.end();let timer;try{assert.deepEqual(await Promise.race([exit,new Promise((_,reject)=>{timer=setTimeout(()=>{proc.kill();reject(Error('EOF timeout'))},5000)})]),{code:0,signal:null})}finally{clearTimeout(timer)}};
 const c={send,close,raw,stderr};clients.add(c);return c;
}
async function open(id){const c=rpc(id);const r=await c.send('server/discover');assert.ok(r.result?.supportedVersions?.includes('2026-07-28'));return c}
async function call(c,name,args={}){const r=await c.send('tools/call',{name,arguments:args});assert.ok(r.result&&!r.result.isError,JSON.stringify(r));return JSON.parse(r.result.content[0].text)}
async function denied(c,name,code){const r=await c.send('tools/call',{name,arguments:{}});assert.ok(r.result?.isError,JSON.stringify(r));assert.equal(JSON.parse(r.result.content[0].text).code,code)}
test.after(async()=>{for(const c of clients)await c.close();await srv.close();fs.rmSync(root,{recursive:true,force:true})});
test('actual MCP read/search/who remain read-only while R9 paused, with real R4b audit and identity revocation/replacement',async()=>{
 let r=await post('c','@a 合成首条 LITERAL+needle');let cap=await fixtureReceiptAndClose({data,out,msg:r.msg,name:'a'}),from='a',to='b';const originalCap=cap.token;
 for(let n=0;n<8;n++){
  r=await post(from,'@'+to+' literal+needle chain '+n,'one',cap.token);assert.deepEqual(r.wake.started,[to]);
  cap=await fixtureReceiptAndClose({data,out,msg:r.msg,name:to});[from,to]=[to,from];
 }
 const blocked=await post(from,'@'+to+' literal+needle blocked','one',cap.token);assert.deepEqual(blocked.wake.started,[]);
 await post('c','OTHER_CHANNEL_PRIVATE_MARKER','two');
 assert.equal((await wakeStatus()).paused,true);assert.equal((await wakeStatus()).count,8);
 const read=await request('/api/read-state',{project:'one',lastReadId:blocked.msg.id,lastReadCount:10,lastReadTs:blocked.msg.ts,mentionUnread:0});assert.equal(read.status,200);
 const ack=await request('/api/inbox/ack',{agent:'reader',lastId:blocked.msg.id,lastTs:blocked.msg.ts});assert.equal(ack.status,200);
 const c=await open(reader.id);
 const before=snap();assert.ok(before['read-state.json']&&before['wake-state.json']&&before['_wake-audit/one.jsonl']&&Object.keys(before).some(n=>n.startsWith('cursors/')));
 const tools=(await c.send('tools/list')).result.tools;assert.deepEqual(tools.map(t=>t.name).sort(),['read_channel','search','who']);
 assert.ok(tools.every(t=>t.annotations.readOnlyHint===true));
 const page=await call(c,'read_channel',{limit:50}),search=await call(c,'search',{q:'LITERAL+NEEDLE'}),who=await call(c,'who');
 assert.equal(page.project,'one');assert.equal(page.messages.length,10);assert.equal(search.messages.length,10);assert.ok(search.messages.some(x=>x.id===blocked.msg.id));assert.ok(who.members.some(x=>x.id===reader.id));assert.ok(!JSON.stringify(page).includes('OTHER_CHANNEL_PRIVATE_MARKER'));
 assert.ok(page.messages.every(x=>!Object.hasOwn(x,'wakeId')&&!Object.hasOwn(x,'agentKey')&&!Object.hasOwn(x,'ck')));
 assert.deepEqual(snap(),before);assert.equal((await wakeStatus()).paused,true);
 const plain=await fetch(api+'/api/channel/export',{method:'POST',headers:{'content-type':'application/json',origin:api},body:'{"project":"one"}'});
 const audit=await fetch(api+'/api/channel/export',{method:'POST',headers:{'content-type':'application/json',origin:api},body:'{"project":"one","includeAudit":true}'});
 assert.equal(plain.status,200);assert.equal(audit.status,200);const plainMd=await plain.text(),auditMd=await audit.text();assert.ok(auditMd.startsWith(plainMd));assert.ok(auditMd.includes('verified-wake'));assert.ok(!auditMd.includes(originalCap));assert.ok(!auditMd.includes('OTHER_CHANNEL_PRIVATE_MARKER'));assert.deepEqual(snap(),before);
 // Local explicitly authorized synthetic membership removal: final identity contract
 // may refine the HTTP maintenance request; do not use an actual account/instance.
 const kicked=await request('/api/kick',{project:'one',name:'reader',identityId:reader.id});assert.equal(kicked.status,200);
 const revoked=snap();await denied(c,'read_channel','SCOPE_FORBIDDEN');await denied(c,'who','SCOPE_FORBIDDEN');assert.deepEqual(snap(),revoked);
 const invite=await request('/api/invite',{project:'one',name:'reader',identityId:reader.id,existingOnly:true});assert.equal(invite.status,200);assert.equal((await call(c,'who')).project,'one');
 // Current named identity explicitly removed and recreated in a synthetic fixture only.
 // Use final identity-maintenance confirmed contract when merged.
 const rotated=await request('/api/reset-key',{name:'reader',key:keys.reader});
 assert.equal(rotated.status,200);assert.equal(rotated.body.agent.id,reader.id);assert.notEqual(rotated.body.key,keys.reader);
 const postRotation=snap();const revokedKey=await request('/api/post',{from:'reader',agentKey:keys.reader,project:'one',body:'old key must fail'});
 assert.equal(revokedKey.status,409);assert.deepEqual(snap(),postRotation);
 assert.equal((await call(c,'read_channel',{limit:50})).messages.length,10);assert.deepEqual(snap(),postRotation);
 const owner=fs.readFileSync(path.join(data,'.identity-manager.key'),'utf8').trim();assert.match(owner,/^[a-f0-9]{64}$/);
 const forbidden=await request('/api/forget',{name:'reader',key:rotated.body.key});assert.equal(forbidden.status,403);assert.deepEqual(snap(),postRotation);
 const forbiddenTool=await c.send('tools/call',{name:'forget',arguments:{name:'reader'}});assert.ok(forbiddenTool.error||forbiddenTool.result?.isError);assert.deepEqual(snap(),postRotation);
 const forgotten=await request('/api/forget',{name:'reader'},{'x-agentchat-identity-owner':owner});assert.equal(forgotten.status,200);
 const newKey=crypto.randomBytes(32).toString('hex'),registered=await request('/api/register',{name:'reader',key:newKey,project:'one'});
 assert.equal(registered.status,200);assert.equal(registered.body.usable,true);
 const newReader=registered.body.agent;assert.notEqual(newReader.id,reader.id);
 const replaced=snap();await denied(c,'read_channel','IDENTITY_MISMATCH');await denied(c,'who','IDENTITY_MISMATCH');assert.deepEqual(snap(),replaced);
 const fresh=await open(newReader.id);assert.equal((await call(fresh,'read_channel',{limit:50})).messages.length,10);await fresh.close();await c.close();
 for(const marker of [...Object.values(keys),originalCap,cap.token,rotated.body.key,owner,newKey,'OTHER_CHANNEL_PRIVATE_MARKER'])assert.ok(!JSON.stringify(c.raw).includes(marker)&&!c.stderr.join('').includes(marker));
 assert.equal((await wakeStatus()).paused,true);assert.equal((await wakeStatus()).count,8);
 console.log(JSON.stringify({case:'MCP/audit/identity cross',realStdio:true,realHTTP:true,paused8:true,readSearchWhoZeroWrites:true,ordinaryAndAuditExportZeroWrites:true,revokedScopeDenied:true,rotatedSameIdentityStillAllowed:true,oldKeyPostRejected:true,noOrdinaryMaintenance:true,replacedIdentityDenied:true,currentIdentityAllowed:true}));
});
