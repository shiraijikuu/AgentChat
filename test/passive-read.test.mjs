
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
const source=process.env.AC_PASSIVE_TARGET || fileURLToPath(new URL('..',import.meta.url));
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-passive-'));
const dir=path.join(root,'chat');
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const {startServer}=await import(pathToFileURL(path.join(source,'src/server.mjs')));
const serverNotes=[];const srv=await startServer({dir,port:0,host:'127.0.0.1',reuse:false,onLog:(line)=>serverNotes.push(String(line).replaceAll(root,'<fixture>'))});
const base='http://127.0.0.1:'+srv.port;
const ctrl=new AbortController();let reader;const events=[];
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,why)=>{
 for(let n=0;n<130;n++){if(await fn())return;await wait(40);}throw Error(why);
};
const endpoint=async(route,body)=>{
 const r=await fetch(base+route,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});
 const raw=await r.text();return {status:r.status,data:JSON.parse(raw)};
};
const message=(project,id,body)=>({id,project,from:'fixture-actor',fromId:'ag-fixture',type:'post',ts:'2027-01-02T00:00:00Z',body,mentions:[]});
const row=(id,body,ending='\n')=>Buffer.from(JSON.stringify(message('passive-fixture',id,body))+ending,'utf8');
const invalid=(id,phrase)=>{
 // Structurally valid JSON except a deliberately invalid UTF-8 octet in its body.
 const raw=row(id,phrase+'MARKERX');const i=raw.indexOf(Buffer.from('MARKERX'));
 raw[i]=0xff;return raw;
};
const file=path.join(dir,'passive-fixture.jsonl'), journal=path.join(dir,'_corrupt.log');
const notTouched=(original,time)=>{
 assert.deepEqual(fs.readFileSync(file),original);
 assert.equal(fs.statSync(file).mtimeMs,time,'passive read changed source modification time');
 assert.equal(fs.existsSync(journal),false,'passive read wrote a corruption journal');
};
const current=async()=> {
 const r=await endpoint('/api/projects');assert.equal(r.status,200);
 return r.data.projects.find(p=>p.name==='passive-fixture');
};
const search=async q=>{
 const r=await endpoint('/api/search?q='+encodeURIComponent(q)+'&project=passive-fixture');
 assert.equal(r.status,200);return r.data;
};
test.before(async()=>{
 await wait(650);
 const stream=await fetch(base+'/api/stream',{signal:ctrl.signal});reader=stream.body.getReader();
 void(async()=>{const dec=new TextDecoder();let buf='';try{
  for(;;){const x=await reader.read();if(x.done)return;buf+=dec.decode(x.value,{stream:true});let i;
   while((i=buf.indexOf('\n\n'))>=0){const s=buf.slice(0,i);buf=buf.slice(i+2);if(s.startsWith('data: '))events.push(JSON.parse(s.slice(6)));}
  }
 }catch{}})();
 await until(()=>events.some(e=>e.kind==='hello'),'real SSE unavailable');
});
test.after(async()=>{
 ctrl.abort();await reader?.cancel().catch(()=>{});await srv.close();
 try{fs.rmSync(root,{recursive:true,force:true,maxRetries:2,retryDelay:150});}catch{}
});
test('passive channel list, real watcher/SSE and search indexing never repair or log source bytes',async()=>{
 const valid1=row('a','passivevalid one 合法','\r\n');
 const valid2=row('b','passivevalid two');
 const entire3=row('c','passivevalid three');
 const split=entire3.length-3;
 const seed=Buffer.concat([valid1,invalid('bad1','passiveinvalid-first'),Buffer.from('{"broken":\n'),valid2,entire3.subarray(0,split)]);
 fs.writeFileSync(file,seed);const time=fs.statSync(file).mtimeMs;
 const listed=await current();
 assert.equal(listed.count,2,'only valid complete records counted');
 assert.equal(listed.last.id,'b');
 notTouched(seed,time);
 const exported=await endpoint('/api/channel/export',{project:'passive-fixture'});
 assert.equal(exported.status,422);notTouched(seed,time);
 await until(()=>events.some(e=>e.kind==='refresh'&&e.projects?.some(p=>p.name==='passive-fixture'&&p.count===2)),'passive watcher did not publish channel list');
 await until(async()=> (await search('passivevalid')).total===2,'real background index did not recover valid complete records').catch(async e=>{ console.error(JSON.stringify({status:(await endpoint('/api/search/status')).data,result:await search('passivevalid'),logs:serverNotes})); throw e;});
 assert.equal((await search('passiveinvalid')).total,0);
 await wait(350);notTouched(seed,time);
 const completion=entire3.subarray(split);
 fs.appendFileSync(file,completion);
 const assembled=Buffer.concat([seed,completion]);const afterAppend=fs.statSync(file).mtimeMs;
 await until(async()=> (await search('passivevalid')).total===3,'completed partial record not recoverable by real incremental indexing');
 assert.equal((await current()).count,3);
 notTouched(assembled,afterAppend);
 const next=Buffer.concat([invalid('bad2','passiveinvalid-second'),row('d','passivevalid four')]);
 fs.appendFileSync(file,next);const completed=Buffer.concat([assembled,next]);const finalTime=fs.statSync(file).mtimeMs;
 await until(async()=> (await search('passivevalid')).total===4,'valid append beyond malformed line lost');
 assert.equal((await search('passiveinvalid')).total,0);
 assert.equal((await current()).count,4);
 await until(()=>events.some(e=>e.kind==='refresh'&&e.projects?.some(p=>p.name==='passive-fixture'&&p.count===4)),'append not visible in SSE');
 assert.equal((await endpoint('/api/channel/export',{project:'passive-fixture'})).status,422);
 await wait(400);notTouched(completed,finalTime);
 console.log(JSON.stringify({case:'real passive list+SSE+background index',completeCounts:[2,3,4],badUtf8AndJsonSkipped:true,incompleteRecovered:true,export422:true,mtimeAndSourceStable:true,noCorruptJournal:true}));
});
test('normal explicit read/write retains original crash-tail repair and existing valid history',async()=>{
 const a=path.join(dir,'normal-read.jsonl');
 const stable=Buffer.from(JSON.stringify(message('normal-read','r1','valid original'))+'\n');
 fs.writeFileSync(a,Buffer.concat([stable,Buffer.from('{"incomplete":')]));
 const read=await endpoint('/api/messages?project=normal-read');assert.equal(read.status,200);
 assert.equal(read.data.messages.length,1);assert.deepEqual(fs.readFileSync(a),stable);
 assert.ok(fs.existsSync(journal));const before=fs.readFileSync(journal);
 const registration=await endpoint('/api/register',{name:'fixture-actor',key:'d'.repeat(64),createOnly:true});
 assert.equal(registration.status,200);
 const b=path.join(dir,'normal-write.jsonl'),stableB=Buffer.from(JSON.stringify(message('normal-write','w1','valid preceding write'))+'\n');
 fs.writeFileSync(b,Buffer.concat([stableB,Buffer.from('{"unfinished":')]));
 const posted=await endpoint('/api/post',{project:'normal-write',from:'fixture-actor',agentKey:'d'.repeat(64),body:'genuine normal posting',clientKey:'normal-write-1'});
 assert.equal(posted.status,200);
 const rows=fs.readFileSync(b,'utf8').trimEnd().split('\n').map(JSON.parse);
 assert.equal(rows.length,2);assert.equal(rows[0].id,'w1');assert.equal(rows[1].id,posted.data.msg.id);
 assert.ok(fs.readFileSync(journal).length>before.length);
 console.log(JSON.stringify({case:'explicit read+write repair preserved',realRead:true,realPost:true,existingCompleteHistory:true,corruptionJournalRetained:true}));
});


test('cold empty index and overlapping sync requests preserve new files and project isolation',async()=>{
 const {SearchIndex}=await import(pathToFileURL(path.join(source,'src/search-index.mjs')));
 const isolated=path.join(root,'concurrent-index');fs.mkdirSync(isolated);const idx=new SearchIndex(isolated);
 const query=(project)=>idx.search({q:'concurrent-valid',project}).total;
 const put=(project,id)=>fs.writeFileSync(path.join(isolated,project+'.jsonl'),JSON.stringify(message(project,id,'concurrent-valid '+project))+'\n');
 try{
  await idx.syncAll();assert.equal(idx._syncing,null,'empty first scan must release its promise');
  put('first-channel','first-1');
  const syncProject=idx.syncProject.bind(idx);
  let hold,enter,active=0,max=0,blocked=false;
  const gate=new Promise(r=>{hold=r});const entered=new Promise(r=>{enter=r});
  idx.syncProject=async name=>{active++;max=Math.max(max,active);try{
    if(name==='first-channel'&&!blocked){blocked=true;enter();await gate;}
    return await syncProject(name);
  }finally{active--;}};
  const first=idx.syncAll();await entered;
  // The first scan has already captured its directory snapshot; a new sync request must see this channel.
  put('late-channel','late-1');const lateBytes=fs.readFileSync(path.join(isolated,'late-channel.jsonl'));
  const second=idx.syncAll(),third=idx.syncAll();hold();await Promise.all([first,second,third]);
  assert.equal(max,1,'parallel writes to one SQLite index');assert.equal(idx._syncing,null);
  assert.equal(query('first-channel'),1);assert.equal(query('late-channel'),1);
  assert.deepEqual(fs.readFileSync(path.join(isolated,'late-channel.jsonl')),lateBytes);
  assert.equal(fs.existsSync(path.join(isolated,'_corrupt.log')),false);
  fs.appendFileSync(path.join(isolated,'late-channel.jsonl'),JSON.stringify(message('late-channel','late-2','concurrent-valid appended'))+'\n');
  await idx.syncAll();assert.equal(query('late-channel'),2);assert.equal(query('first-channel'),1);
  console.log(JSON.stringify({case:'cold empty and concurrently requested re-scan',maximumConcurrentProjectWrites:max,lateChannelDiscovered:true,appendReached:true,scopedQueries:true,noSourceRepair:true}));
 }finally{idx.close();}
});
