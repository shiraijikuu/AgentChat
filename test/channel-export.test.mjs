// Synthetic isolated HTTP acceptance for R4a. Never connects to an existing AgentChat.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-export-r4a-'));
const dir=path.join(root,'chat');
fs.mkdirSync(dir);
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const {startServer}=await import('../src/server.mjs');
const srv=await startServer({dir,port:0,host:'127.0.0.1',reuse:false});
const base='http://127.0.0.1:'+srv.port;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const write=(n,t)=>fs.writeFileSync(path.join(dir,n),t);
const msg=(project,id,body,extra={})=>({id,project,ts:'2026-12-31T12:34:56+08:00',from:'qa-speaker',fromId:'ag-fixture',type:'post',body,replyTo:null,...extra});
const row=x=>JSON.stringify(x)+'\n';
const tick3=String.fromCharCode(96).repeat(3);
const BODY='第一条 原始 Unicode 🌙\n'+tick3+'js\nconsole.log("原文")\n'+tick3+'\n~~~~~~\n<script>local fixture</script>\n[external](https://example.invalid)\n末行';
const filenames=['ExportCase.jsonl','other-channel.jsonl','empty-export.jsonl','broken-export.jsonl','bad-utf8.jsonl','misfiled-export.jsonl','escaped-surrogate.jsonl','large-export.jsonl','channels.json','agents.json','hooks.json','read-state.json','cursors/qa-speaker.json','_hook-out/hidden-fixture.log','_corrupt.log'];
const snapshot=()=>Object.fromEntries(filenames.map(n=>[n,fs.existsSync(path.join(dir,n))?sha(fs.readFileSync(path.join(dir,n))):null]));
function request(body,{method='POST',headers={},route='/api/channel/export'}={}) {
 return new Promise((resolve,reject)=>{
  const req=http.request(base+route,{method,headers:{'content-type':'application/json',...headers},agent:false},res=>{
   const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{const bytes=Buffer.concat(chunks);resolve({status:res.statusCode,headers:res.headers,bytes,text:bytes.toString('utf8')})});
  });req.on('error',reject);req.setTimeout(10000,()=>req.destroy(new Error('timeout')));req.end(body===undefined?undefined:JSON.stringify(body));
 });
}
test.before(async()=>{
 // Let startup/background indexing settle before adding synthetic malformed records. Export alone must not repair them.
 await new Promise(r=>setTimeout(r,250));
 let text=row(msg('ExportCase','r4a-id-0001',BODY,{type:'handoff',replyTo:'older-id',ck:'NO_CLIENT_KEY',keyHash:'NO_KEY_HASH',agentKey:'NO_AGENT_KEY',files:[{path:'NO_EXTERNAL_ATTACHMENT_PATH'}]}));
 for(let i=2;i<=2501;i++) text+=row(msg('ExportCase','r4a-id-'+String(i).padStart(4,'0'),'record '+i));
 write('ExportCase.jsonl',text);
 write('other-channel.jsonl',row(msg('other-channel','other-id','NO_OTHER_CHANNEL_SENTINEL')));
 write('empty-export.jsonl','');
 // Duplicate metadata spellings demonstrate deterministic ambiguity even on case-insensitive NTFS.
 write('channels.json',JSON.stringify({Conflict:{},CONFLICT:{}}));
 write('Conflict.jsonl','');
 write('agents.json',JSON.stringify({'qa-speaker':{id:'ag-fixture',keyHash:'NO_REGISTRY_SECRET',projects:['ExportCase']}}));
 write('hooks.json',JSON.stringify({'qa-speaker':{enabled:false,command:'NO_HOOK_COMMAND'}}));
 write('read-state.json',JSON.stringify({ExportCase:{lastReadId:'do-not-change'}}));
 fs.mkdirSync(path.join(dir,'cursors'),{recursive:true});write('cursors/qa-speaker.json','{"ExportCase":{"lastId":"do-not-change"}}');
 fs.mkdirSync(path.join(dir,'_hook-out'),{recursive:true});write('_hook-out/hidden-fixture.log','NO_HOOK_OUTPUT');
 fs.mkdirSync(path.join(dir,'not-a-file.jsonl'));
 fs.writeFileSync(path.join(root,'outside-fixture.jsonl'),row(msg('linked-export','outside-id','NO_OUTSIDE_CONTENT')));
 // Existing directory watcher remains enabled; let its normal post-fixture activity settle.
 await new Promise(r=>setTimeout(r,1000));
});
test.after(async()=>{await srv.close();fs.rmSync(root,{recursive:true,force:true})});
test('actual HTTP exports all 2501 messages in source order; canonical filename and exact UTF-8 text',async()=>{
 const before=snapshot();const r=await request({project:'exportcase'},{headers:{origin:base}});
 assert.equal(r.status,200,'R4a export endpoint must exist');
 assert.equal(r.headers['content-type'],'text/markdown; charset=utf-8');
 assert.equal(r.headers['content-disposition'],'attachment; filename="ExportCase-timeline.md"');
 assert.equal(r.headers['cache-control'],'no-store');
 assert.equal(Number(r.headers['content-length']),r.bytes.length);
 assert.match(r.text,/^# ExportCase /);
 assert.equal((r.text.match(/^## 消息 \d+$/gm)||[]).length,2501);
 assert.ok(r.text.indexOf('r4a-id-0001')<r.text.indexOf('r4a-id-2501'));
 for(const value of ['2026-12-31T12:34:56+08:00','qa-speaker','ag-fixture','handoff','older-id',BODY])assert.ok(r.text.includes(value),value);
 assert.ok(r.text.includes('~~~~~~~text\n'+BODY+'\n~~~~~~~'));
 for(const value of ['NO_OTHER_CHANNEL_SENTINEL','NO_CLIENT_KEY','NO_KEY_HASH','NO_AGENT_KEY','NO_REGISTRY_SECRET','NO_EXTERNAL_ATTACHMENT_PATH','NO_HOOK_COMMAND','NO_HOOK_OUTPUT'])assert.ok(!r.text.includes(value),value);
 assert.deepEqual(snapshot(),before);
});
test('empty physical channel is valid, missing/invalid/non-file/ambiguous names do not disclose or create data',async()=>{
 const before=snapshot();
 const empty=await request({project:'empty-export'});assert.equal(empty.status,200);assert.match(empty.text,/消息数：0/);
 for(const p of ['missing-export','not-a-file'])assert.equal((await request({project:p})).status,404,p);
 for(const p of ['../outside-fixture','..\\outside-fixture','ExportCase.jsonl','',null,1])assert.equal((await request({project:p})).status,400,String(p));
 assert.equal((await request({project:'conflict'})).status,409);
 assert.equal((await request({project:'CONFLICT'})).status,409);
 assert.equal(fs.existsSync(path.join(dir,'missing-export.jsonl')),false);assert.deepEqual(snapshot(),before);
});
test('bad/truncated JSON, invalid UTF-8 and wrong-project rows fail without repairing or previewing content',async()=>{
 // Each malformed file exists only for its actual request; unrelated 300ms background file watcher
 // is still active but cannot become the author of this request's byte comparison.
 const cases=[
  ['broken-export',row(msg('broken-export','b-good','valid'))+'{"id":'],
  ['bad-utf8',Buffer.from([0xff,0xfe,0x0a])],
  ['misfiled-export',row(msg('other-channel','wrong-project','NO_MISFILED_CONTENT'))],
  ['escaped-surrogate',row(msg('escaped-surrogate','broken-unicode',String.fromCharCode(0xd800)))],
 ];
 for(const [p,content] of cases){
  const name=p+'.jsonl';write(name,content);
  try{
   const before=snapshot();const r=await request({project:p});assert.equal(r.status,422,p);
   assert.ok(!r.headers['content-disposition']);assert.ok(!r.text.includes('NO_MISFILED_CONTENT'));assert.ok(!r.text.includes('{"id":'));
   assert.deepEqual(snapshot(),before);
  }finally{fs.unlinkSync(path.join(dir,name))}
 }
});
test('snapshot size is bounded without reading or mutating oversized channel',async()=>{
 const name='large-export.jsonl',file=path.join(dir,name);
 // Complete, legal JSONL above the actual limit. A sparse all-zero file
 // has no terminal LF and is repaired by the independent background index
 // before the HTTP request under load, so it is not a stable oversize fixture.
 const body='x'.repeat(16384);
 write(name,Array.from({length:1024},(_,i)=>row(msg('large-export','large-id-'+i,body))).join(''));
 assert.ok(fs.statSync(file).size>16*1024*1024);
 try{const before=snapshot();const r=await request({project:'large-export'});assert.equal(r.status,413);assert.ok(!r.headers['content-disposition']);assert.deepEqual(snapshot(),before)}
 finally{fs.unlinkSync(file)}
});
test('direct archive reader preserves malformed bytes and cannot invoke background file repair',async()=>{
 const {exportChannelMarkdown}=await import('../src/channel-export.mjs');
 const isolated=path.join(root,'pure');fs.mkdirSync(isolated);
 const file=path.join(isolated,'pure-bad.jsonl');
 const bytes=Buffer.from(row(msg('pure-bad','partial','before tail'))+'{"id":','utf8');
 fs.writeFileSync(file,bytes);
 assert.throws(()=>exportChannelMarkdown(isolated,'pure-bad'),e=>e.channelExportStatus===422);
 assert.deepEqual(fs.readFileSync(file),bytes);assert.deepEqual(fs.readdirSync(isolated),['pure-bad.jsonl']);
});
test('real Host/Origin/JSON gates preserved; GET cannot initiate a full export',async()=>{
 const before=snapshot();const body={project:'ExportCase'};
 for(const headers of [{origin:'http://127.0.0.1:1'},{host:'external.invalid:'+srv.port},{origin:'null'}]){const r=await request(body,{headers});assert.equal(r.status,403);assert.ok(!r.headers['content-disposition']);assert.ok(!r.headers['access-control-allow-origin']);}
 assert.equal((await request(body,{headers:{'content-type':'text/plain'}})).status,415);
 assert.equal((await request(undefined,{method:'GET',route:'/api/channel/export?project=ExportCase'})).status,405);
 assert.deepEqual(snapshot(),before);
});
test('symbolic-link channel cannot read outside the selected data directory',async t=>{
 const link=path.join(dir,'linked-export.jsonl');
 try{fs.symlinkSync(path.join(root,'outside-fixture.jsonl'),link,'file')}catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code)){t.skip('Windows local account cannot create symlink fixture');return}throw e}
 const r=await request({project:'linked-export'});assert.equal(r.status,404);assert.ok(!r.text.includes('NO_OUTSIDE_CONTENT'));assert.equal(fs.lstatSync(link).isSymbolicLink(),true);
});
test('packaged page exposes a single current-channel export button and real server route',async()=>{
 const r=await request(undefined,{method:'GET',route:'/'});
 assert.equal(r.status,200);assert.ok(r.text.includes('id="btnExportChannel"'),'one-click export button');
 assert.match(r.text,/fetch\('\/api\/channel\/export'/);assert.match(r.text,/URL\.createObjectURL/);
 assert.match(r.text,/导出 Markdown/);
});

test('descriptor snapshot exports only complete prefix at captured length; external append is not silently folded in',async()=>{
 const {exportChannelMarkdown}=await import('../src/channel-export.mjs');
 const isolated=path.join(root,'append-snapshot');fs.mkdirSync(isolated);
 const file=path.join(isolated,'append-test.jsonl');
 fs.writeFileSync(file,row(msg('append-test','first-only','one complete record')));
 const originalRead=fs.readSync;let added=false;
 fs.readSync=(...args)=>{const n=originalRead(...args);if(!added){added=true;fs.appendFileSync(file,row(msg('append-test','later-only','later complete record')))}return n};
 let exported;
 try{exported=exportChannelMarkdown(isolated,'append-test')}finally{fs.readSync=originalRead}
 assert.equal(added,true);assert.match(exported.bytes.toString('utf8'),/消息数：1/);assert.ok(!exported.bytes.toString('utf8').includes('later-only'));
 assert.match(exportChannelMarkdown(isolated,'append-test').bytes.toString('utf8'),/消息数：2/);
});
test('concurrent truncate or in-place rewrite during real file read fails rather than exporting a mixed snapshot',async()=>{
 const {exportChannelMarkdown}=await import('../src/channel-export.mjs');
 const isolated=path.join(root,'changed-snapshot');fs.mkdirSync(isolated);
 const file=path.join(isolated,'changed-test.jsonl');
 const original=row(msg('changed-test','old-id','original'));
 const modified=row(msg('changed-test','old-id','modified'));
 assert.equal(Buffer.byteLength(original),Buffer.byteLength(modified));
 for(const change of [()=>fs.truncateSync(file,0),()=>{fs.writeFileSync(file,modified);fs.utimesSync(file,new Date(),new Date(Date.now()+2000))}]){
  fs.writeFileSync(file,original);
  const originalRead=fs.readSync;let mutated=false;
  fs.readSync=(...args)=>{const n=originalRead(...args);if(!mutated){mutated=true;change()}return n};
  try{assert.throws(()=>exportChannelMarkdown(isolated,'changed-test'),e=>e.channelExportStatus===409)}
  finally{fs.readSync=originalRead}
  assert.equal(mutated,true);
 }
});
test('nonterminated tail is not a committed JSONL row even if currently valid JSON',async()=>{
 const {exportChannelMarkdown}=await import('../src/channel-export.mjs');
 const isolated=path.join(root,'tail-snapshot');fs.mkdirSync(isolated);
 const file=path.join(isolated,'tail-test.jsonl');
 const raw=JSON.stringify(msg('tail-test','uncommitted-id','final newline not yet written'));
 fs.writeFileSync(file,raw);
 assert.throws(()=>exportChannelMarkdown(isolated,'tail-test'),e=>e.channelExportStatus===422);
 assert.equal(fs.readFileSync(file,'utf8'),raw);
});