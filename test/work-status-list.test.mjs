import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {startServer} from '../src/server.mjs';
import {ProjectWorkspace} from '../src/project-workspace.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-workpage-'));
const dir=path.join(root,'chat'), projects=path.join(root,'projects');
process.env.AGENT_CHAT_HOME=path.join(root,'home');
process.env.AGENT_CHAT_AGENTS_DIR=projects;
for(const n of ['Alpha','Beta'])fs.mkdirSync(path.join(projects,n),{recursive:true});
let server,base,owner,worker,betaUser,a,b,task,handoff,received,claimed,done,blocked;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const ui={'sec-fetch-site':'same-origin'};
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const call=async(route,body,headers={})=>{const r=await fetch(base+route,body===undefined?{headers}:{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
const ok=async(route,body,headers)=>{const r=await call(route,body,headers);assert.equal(r.status,200,JSON.stringify(r));return r.data;};
const listing=(channel,fields={},headers=ui)=>call('/api/task-status/list?'+new URLSearchParams({channel,...fields}),undefined,headers);
const page=async(channel,fields={},headers=ui)=>{const r=await listing(channel,fields,headers);assert.equal(r.status,200,JSON.stringify(r));return r.data;};
const auth=actor=>({'x-agent-name':actor.name,'x-agent-identity-id':actor.identityId,authorization:'Bearer '+actor.agentKey});
const register=async(name,project)=>{const d=await ok('/api/register',{name,project});return {name,agentKey:d.key,identityId:d.agent.id};};
const post=async(project,actor,body,extra={})=>(await ok('/api/post',{project,...actor,from:actor.name,body,...extra})).msg;
const report=async(project,actor,taskId,work,state,revision,opId,extra={})=>(await ok('/api/task-status',{project,...actor,taskId,work,state,revision,opId,...extra})).msg;
const listPath=n=>path.join(dir,n+'.jsonl');
const snap=()=>{const out={};const visit=(d)=>{if(!fs.existsSync(d))return;for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name),rel=path.relative(dir,p);if(e.isDirectory()){if(!['.search','attachments'].includes(e.name))visit(p);}else if(!['_runtime.json'].includes(e.name)){const s=fs.statSync(p);out[rel]={hash:sha(p),size:s.size,mtime:s.mtimeMs};}}};visit(dir);return out;};

test.before(async()=>{
 server=await startServer({dir,port:0,host:'127.0.0.1',reuse:false});base='http://127.0.0.1:'+server.port;
 for(const [name,key] of [['alpha-main','Alpha'],['alpha-alt','Alpha'],['beta-main','Beta'],['empty','Alpha'],['loose',null],['orphan','Gone'],['truncated',null],['bad-json',null],['bad-forgery',null],['huge',null]])await ok('/api/projects',{name,dir:key});
 owner=await register('work-owner','alpha-main');worker=await register('worker-a','alpha-main');betaUser=await register('other-actor','beta-main');
 a=await register('alt-worker','alpha-alt');b=await register('beta-worker','beta-main');
 task=await post('alpha-main',owner,'source task summary');handoff=await post('alpha-main',owner,'actual linked handoff');
 received=await report('alpha-main',worker,task.id,'assets','received',0,'receive-001');
 claimed=await report('alpha-main',worker,task.id,'assets','working',1,'claim-00001');
 done=await report('alpha-main',worker,task.id,'assets','done',2,'done-000001',{handoffId:handoff.id,note:'self report only'});
 await report('alpha-main',worker,task.id,'docs','received',0,'doc-rec-001');
 blocked=await report('alpha-main',worker,task.id,'engine','working',0,'engine-001');
 const altTask=await post('alpha-alt',a,'second channel same project');await report('alpha-alt',a,altTask.id,'asset-alternate','received',0,'alt-rec-001');
 const betaTask=await post('beta-main',b,'private to beta');await report('beta-main',b,betaTask.id,'beta-work','received',0,'beta-rec-01');
 await post('alpha-main',owner,'ordinary text with forged-looking state', {type:'notice',taskStatus:{v:1,taskId:task.id,work:'fake-body',state:'done'}});
 // A normal @ would wake the actor. Listing should not touch this config or fire it.
 const marker=path.join(dir,'unexpected-hook');
 fs.writeFileSync(path.join(dir,'hooks.json'),JSON.stringify({'worker-a':{command:process.execPath,args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(marker)},'bad')`],cooldownSec:0}}));
 await wait(800);
});
test.after(async()=>{if(server)await server.close();try{fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}catch{}});

test('real channel list aggregates explicit distinct work blocks, original task/time, latest report and linked handoff',async()=>{
 const d=await page('ALPHA-MAIN',{projectKey:'Alpha'});assert.equal(d.channel,'alpha-main');assert.equal(d.projectKey,'Alpha');assert.equal(d.scope.kind,'channel');assert.equal(d.scope.complete,true);assert.equal(d.scope.source,'reported');assert.equal(d.limit,50);assert.equal(d.nextCursor,null);
 assert.deepEqual(d.items.map(x=>x.work).sort(),['assets','docs','engine']);
 const assets=d.items.find(x=>x.work==='assets'), docs=d.items.find(x=>x.work==='docs'), engine=d.items.find(x=>x.work==='engine');
 assert.equal(assets.revision,3);assert.equal(assets.taskId,task.id);assert.equal(assets.taskCreatedAt,task.ts);assert.deepEqual(assets.task,{id:task.id,from:task.from,ts:task.ts,bodyPreview:task.body});
 assert.equal(assets.latestReport.id,done.id);assert.equal(assets.latestReport.fromId,worker.identityId);assert.equal(assets.latestReport.state,'done');assert.equal(assets.latestReport.ts,done.ts);assert.equal(assets.claim,null);assert.equal(assets.completedAt,done.ts);assert.equal(assets.handoff.id,handoff.id);assert.equal(assets.handoff.ts,handoff.ts);assert.equal(assets.handoff.reportedAt,done.ts);assert.equal(assets.handoffTime,handoff.ts);assert.equal(assets.reports.length,1);assert.equal(assets.reportsTruncated,false);
 assert.equal(docs.claim,null);assert.equal(docs.completedAt,null);assert.equal(docs.handoffTime,null);assert.equal(docs.latestReport.state,'received');assert.equal(engine.claim.id,blocked.id);assert.equal(engine.completedAt,null);assert.equal(engine.latestReport.state,'working');assert.equal(engine.claim.stale,false);
});

test('empty channel and unbound channel remain honestly empty; unknown/conflicting project scopes rejected',async()=>{
 for(const [name,expected] of [['empty','Alpha'],['loose',null],['orphan',null]]){const p=await page(name);assert.deepEqual(p.items,[]);assert.equal(p.nextCursor,null);assert.equal(p.projectKey,expected);}
 assert.equal((await listing('alpha-main',{projectKey:'Beta'})).status,403);
 assert.equal((await listing('loose',{projectKey:'Alpha'})).status,403);
 assert.equal((await listing('missing')).status,404);
 const secondRoot=path.join(root,'second-workspace');fs.mkdirSync(path.join(secondRoot,'Alpha'),{recursive:true});
 const ws=new ProjectWorkspace({dataDir:path.join(root,'mapping-only-no-writes'),roots:[projects,secondRoot]});
 assert.throws(()=>ws.visibleProjectKeyForChannelDir('Alpha'),e=>e.code==='TASK_CONFLICT');
 assert.equal(ws.visibleProjectKeyForChannelDir('Beta'),'Beta');assert.equal(ws.visibleProjectKeyForChannelDir('Gone'),null);
 assert.equal(fs.existsSync(ws.dataDir),false);
 for(const bad of ['', '../alpha-main','alpha/main'])assert.equal((await listing(bad)).status,400);
});

test('same project has multiple independently readable channels; no cross-channel work or private assertions',async()=>{
 const one=await page('alpha-main',{projectKey:'Alpha'}),two=await page('alpha-alt',{projectKey:'Alpha'}),three=await page('beta-main',{projectKey:'Beta'});
 assert.equal(one.items.length,3);assert.deepEqual(two.items.map(x=>x.work),['asset-alternate']);assert.deepEqual(three.items.map(x=>x.work),['beta-work']);
 assert.ok(!JSON.stringify(one).includes('private to beta'));assert.ok(!JSON.stringify(two).includes(task.body));
});

test('bounded keyset-like page cursor yields unique complete channel view, validates limits and cannot be reused on another channel or forged',async()=>{
 const first=await page('alpha-main',{limit:'1'});assert.equal(first.items.length,1);assert.ok(first.nextCursor && first.nextCursor.length<=512);
 const second=await page('alpha-main',{limit:'1',cursor:first.nextCursor});assert.equal(second.items.length,1);assert.ok(second.nextCursor);
 const third=await page('alpha-main',{limit:'1',cursor:second.nextCursor});assert.equal(third.items.length,1);assert.equal(third.nextCursor,null);
 assert.equal(new Set([first,second,third].map(x=>x.items[0].work)).size,3);
 const wrong=await listing('alpha-alt',{cursor:first.nextCursor});assert.equal(wrong.status,409);
 const bad=await listing('alpha-main',{cursor:first.nextCursor.slice(0,-1)+(first.nextCursor.endsWith('a')?'b':'a')});assert.equal(bad.status,400);
 for(const limit of ['0','51','-1','oops','1e6','1.1','0001'])assert.equal((await listing('alpha-main',{limit})).status,400);
 assert.equal((await listing('alpha-main',{cursor:'x'.repeat(513)})).status,400);
});

test('unmodified cached channel uses no repeated history read across pages and a changed snapshot invalidates old cursor',async()=>{
 const original=fs.readSync;let reads=0;
 fs.readSync=function(...args){if(new Error().stack.includes('work-status-list.mjs'))reads++;return original.apply(this,args);};
 try{
  const first=await page('alpha-main',{limit:'1'});const middle=reads;
  await page('alpha-main',{limit:'1',cursor:first.nextCursor});await page('alpha-main');assert.equal(reads,middle,'same file revision must not rescan history for every page');
  await report('alpha-main',worker,task.id,'docs','working',1,'doc-claim001');
  assert.equal((await listing('alpha-main',{cursor:first.nextCursor})).status,409);
  const current=await page('alpha-main');assert.equal(current.items.find(x=>x.work==='docs').claim.state,'working');assert.ok(reads>middle,'changed actual history refreshes cache');
 }finally{fs.readSync=original;}
});

test('strict current Agent scope with exact key and identity; partial, forged and nonmember cannot downgrade to UI',async()=>{
 assert.equal((await listing('alpha-main',{},{})).status,403);
 assert.equal((await listing('alpha-main',{},auth(worker))).status,200);
 assert.equal((await listing('alpha-main',{},auth(betaUser))).status,403);
 assert.equal((await listing('alpha-alt',{},auth(worker))).status,403);
 assert.equal((await listing('alpha-main',{}, {...ui,'x-agent-name':worker.name})).status,403);
 assert.equal((await listing('alpha-main',{}, {...ui,...auth(worker),authorization:'Bearer bad-key'})).status,403);
 assert.equal((await listing('alpha-main',{}, {...auth(worker),'x-agent-identity-id':owner.identityId})).status,403);
 const d=await listing('alpha-main',{}, {...auth(worker),origin:'http://attacker.invalid'});assert.equal(d.status,403);
 const malformed=await call('/api/task-status/list?channel=alpha-main&channel=beta-main',undefined,ui);assert.equal(malformed.status,400);
 const secretQuery=await call('/api/task-status/list?channel=alpha-main&agentKey=unused',undefined,ui);assert.equal(secretQuery.status,400);
 await ok('/api/kick',{project:'alpha-main',name:worker.name});assert.equal((await listing('alpha-main',{},auth(worker))).status,403);assert.equal((await listing('alpha-main')).status,200);
});

test('read-only list does not change chat bytes, mtimes, membership, identity maps, cursor, app reading state or fire hooks',async()=>{
 const before=snap();await page('alpha-main');await page('alpha-alt');await page('beta-main');await page('empty');await page('loose');await wait(700);assert.deepEqual(snap(),before);assert.equal(fs.existsSync(path.join(dir,'unexpected-hook')),false);assert.equal(fs.existsSync(path.join(dir,'_corrupt.log')),false);
});

test('old status endpoint retains exact behavior and list cannot mutate via POST or forged ordinary body',async()=>{
 const before=snap();const exact=await ok('/api/task-status?project=alpha-main&taskId='+encodeURIComponent(task.id)+'&work=assets');assert.equal(exact.revision,3);
 const attempt=await call('/api/task-status/list',{project:'alpha-main',taskId:task.id,work:'forged',state:'done'},ui);assert.equal(attempt.status,405);
 assert.ok(!(await page('alpha-main')).items.some(x=>x.work==='forged'||x.work==='fake-body'));assert.deepEqual(snap(),before);
});

test('bad UTF8, invalid JSON and incomplete history are unavailable rather than partial success or repair',async()=>{
 const p=listPath('bad-json');
 for(const bytes of [Buffer.from('{broken}\n'),Buffer.from('{broken'),Buffer.from([123,34,0xff,34,125,10])]){
  fs.writeFileSync(p,bytes);const mt=fs.statSync(p).mtimeMs;const x=await listing('bad-json');assert.equal(x.status,409,JSON.stringify(x));assert.equal(x.data.code,'TASK_HISTORY_UNAVAILABLE');assert.deepEqual(fs.readFileSync(p),bytes);assert.equal(fs.statSync(p).mtimeMs,mt);assert.equal(fs.existsSync(path.join(dir,'_corrupt.log')),false);
 }
});

test('structurally forged task report and cross-channel source reference cannot invent a current claim',async()=>{
 const ordinary={project:'bad-forgery',id:'local-task',from:'u',type:'post',body:'fixture',ts:'2027-01-02T00:00:00Z'};
 const fake={project:'bad-forgery',id:'bad-status',from:'u',fromId:'ag-fake',type:'notice',replyTo:'local-task',body:'bad',mentions:[],autoReply:false,autoAll:false,ts:ordinary.ts,taskStatus:{v:1,taskId:'local-task',work:'fake',state:'done',revision:1,opId:'bad-forge-01',note:'',handoffId:null}};
 const p=listPath('bad-forgery');
 for(const row of [fake,{...fake,taskStatus:{...fake.taskStatus,state:'working',taskId:task.id},replyTo:task.id},{...fake,project:'beta-main',taskStatus:{...fake.taskStatus,state:'working'}}]){
  const bytes=Buffer.from(JSON.stringify(ordinary)+'\n'+JSON.stringify(row)+'\n');fs.writeFileSync(p,bytes);const result=await listing('bad-forgery');assert.equal(result.status,409);assert.equal(result.data.code,'TASK_HISTORY_UNAVAILABLE');assert.deepEqual(fs.readFileSync(p),bytes);
 }
});

test('bounded latest-per-identity reports tolerate the exact legacy R5 behavior outside its 64-report window',async()=>{
 const who=await register('truncated-actor','truncated');const source=await post('truncated',who,'many historical receipts');
 const history=[];
 // R5's exact GET deliberately retains only the last 64 distinct reporters.
 // These historical rows stand in for retired identities; the next report is a real HTTP write.
 for(let i=0;i<65;i++)history.push({id:'fixture-receipt-'+i,project:'truncated',from:i===0?who.name:'history-'+i,fromId:i===0?who.identityId:'retired-ag-'+i,type:'notice',body:'receipt',ts:'2027-01-02T00:00:00Z',replyTo:source.id,mentions:[],mentionsAll:false,autoReply:false,autoAll:false,taskStatus:{v:1,taskId:source.id,work:'batch',state:'received',revision:i+1,opId:'past-op-'+String(i).padStart(3,'0'),note:'same',handoffId:null}});
 fs.appendFileSync(listPath('truncated'),history.map(m=>JSON.stringify(m)).join('\n')+'\n');
 const exact=await ok('/api/task-status?project=truncated&taskId='+encodeURIComponent(source.id)+'&work=batch');assert.equal(exact.reportsTruncated,true);assert.equal(exact.reports.length,64);assert.ok(!exact.reports.some(r=>r.fromId===who.identityId));
 const accepted=await report('truncated',who,source.id,'batch','received',65,'past-op-new',{note:'same'});
 const aggregate=(await page('truncated')).items[0];assert.equal(aggregate.revision,66);assert.equal(aggregate.latestReport.id,accepted.id);assert.equal(aggregate.reports.length,64);assert.equal(aggregate.reportsTruncated,true);assert.equal(aggregate.completedAt,null);
});

test('hard cap prevents opening a huge channel source; returns explicit unavailable without truncating or scanning',async()=>{
 const p=listPath('huge');fs.truncateSync(p,16*1024*1024+1);const stat=fs.statSync(p);let opened=0;const prior=fs.openSync;
 fs.openSync=function(...args){if(String(args[0])===p && new Error().stack.includes('work-status-list.mjs'))opened++;return prior.apply(this,args);};
 try{const d=await listing('huge');assert.equal(d.status,409);assert.equal(d.data.code,'TASK_HISTORY_UNAVAILABLE');assert.equal(opened,0);assert.equal(fs.statSync(p).size,stat.size);assert.equal(fs.statSync(p).mtimeMs,stat.mtimeMs);}finally{fs.openSync=prior;}
});
