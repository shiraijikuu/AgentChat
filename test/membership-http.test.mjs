
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ac-roster-http-'));
process.env.AGENT_CHAT_HOME=path.join(tmp,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(tmp,'agents');
const dir=path.join(tmp,'chat');
const {startServer}=await import('../src/server.mjs');
const srv=await startServer({dir,port:0,reuse:false});
const base='http://127.0.0.1:'+srv.port;
const controller=new AbortController();
const responses=[];
let reader;
const timeout=(ms)=>new Promise(r=>setTimeout(r,ms));
let seq=0;
async function req(route,body,headers={}){
 const response=await fetch(base+route,{method:body?'POST':'GET',
   ...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json',...headers}}:{headers})});
 return {code:response.status,data:await response.json()};
}
async function reg(name) {
 const key=(++seq).toString(16).padStart(64,'f');
 const r=await req('/api/register',{name,createOnly:true,key});
 assert.equal(r.code,200);
 return {name,key,...r.data.agent};
}
const invite=(channel,member,id=member.id)=>req('/api/invite',{project:channel,name:member.name,identityId:id,existingOnly:true});
async function waitFor(fn,descriptor){
 for(let n=0;n<45;n++){const x=fn();if(x)return x;await timeout(35);}
 throw Error(descriptor);
}
test.before(async()=>{
 for(const name of ['Sample','other'])assert.equal((await req('/api/projects',{name})).code,200);
 const resp=await fetch(base+'/api/stream',{signal:controller.signal});
 reader=resp.body.getReader();
 void (async()=>{
  const dec=new TextDecoder();let buf='';
  try {
   for(;;){
    const val=await reader.read();if(val.done)return;
    buf+=dec.decode(val.value,{stream:true});
    let split;
    while((split=buf.indexOf('\n\n'))>=0){
     const next=buf.slice(0,split);buf=buf.slice(split+2);
     if(next.startsWith('data: '))responses.push(JSON.parse(next.slice(6)));
    }
   }
  } catch {}
 })();
 await waitFor(()=>responses.some(x=>x.kind==='hello'),'stream did not attach');
});
test.after(async()=>{
 controller.abort();
 await reader?.cancel().catch(()=>{});
 await srv.close();
 try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:1});}catch{}
});
const events=()=>responses.filter(x=>x.kind==='members');
test('only changed projects receive roster invalidation; exact-case project payload; no receipts or credentials',async()=>{
 const before=events().length;
 const first=await reg('membership-http');
 await waitFor(()=>events().length>before,'register event absent');
 assert.deepEqual(events().at(-1),{kind:'members',projects:['general']});
 const one=await invite('sAMPLE',first);
 assert.equal(one.code,200);
 await waitFor(()=>events().length>before+1,'invite event absent');
 assert.deepEqual(events().at(-1),{kind:'members',projects:['Sample']});
 const count=events().length;
 assert.equal((await invite('Sample',first)).code,200);
 assert.equal((await invite('other',first,'ag_unrelated')).code,409);
 assert.equal((await req('/api/register',{name:first.name,createOnly:true,key:first.key,identityId:first.id})).code,200);
 assert.equal((await req('/api/kick',{project:'other',name:first.name})).code,200);
 await timeout(400);
 assert.equal(events().length,count);
 await req('/api/kick',{project:'Sample',name:first.name});
 await waitFor(()=>events().length>count,'kick event absent');
 assert.deepEqual(events().at(-1),{kind:'members',projects:['Sample']});
});
test('candidate list is read-only, minimal, target scoped and excludes legacy unlocked identities',async()=>{
 const a=await reg('listed');
 const b=await reg('already-here');
 await invite('Sample',b);
 srv.store.registry()['not-yet-locked']={id:'ag_fixture',keyHash:null,projects:[],spoken:[],createdAt:null,lastSeen:null};
 srv.store._saveRegistry();
 const status=(await req('/api/invite-candidates?project=SAMPLE'));
 assert.equal(status.code,200);
 assert.ok(status.data.candidates.some(x=>x.name===a.name&&x.id===a.id));
 assert.ok(!status.data.candidates.some(x=>x.name===b.name||x.name==='not-yet-locked'));
 assert.ok(status.data.candidates.every(x=>Object.keys(x).sort().join(',')==='id,name'));
 assert.deepEqual((await req('/api/invite-candidates?project=general')).data.candidates,[]);
 assert.equal((await req('/api/invite-candidates?project=missing')).code,404);
 assert.equal((await req('/api/invite-candidates?project=')).code,400);
 assert.deepEqual((await req('/api/cursor?agent='+a.name)).data.cursor,{});
});

