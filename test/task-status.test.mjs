import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../src/server.mjs';

test('explicit R5 reports: scope, silent receipt, competing claims, CAS, persisted retry and handoff',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ac-r5-'));let server,base;try{
 fs.writeFileSync(path.join(dir,'hooks.json'),'{}');
 const start=async()=>{server=await startServer({dir,port:0,host:'127.0.0.1',reuse:false,onLog:()=>{}});base=`http://127.0.0.1:${server.port}`};await start();
 async function call(p,b){let r=await fetch(base+p,b===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});return {status:r.status,data:await r.json()}}
 const register=async(name,project)=>{const r=await call('/api/register',{name,project});assert.equal(r.status,200);return {name,agentKey:r.data.key,identityId:r.data.agent.id}};
 const owner=await register('owner','R5Demo'), a=await register('workerA','R5Demo'),b=await register('workerB','R5Demo'),outsider=await register('outside','OtherDemo');
 const task=(await call('/api/post',{project:'R5Demo',...owner,from:owner.name,body:'@workerA @workerB work on demo'})).data.msg;
 const other=(await call('/api/post',{project:'OtherDemo',...outsider,from:outsider.name,body:'other task'})).data.msg;
 const handoff=(await call('/api/post',{project:'R5Demo',...owner,from:owner.name,body:'handoff artifact reference'})).data.msg;
 const baseReport={project:'r5demo',taskId:task.id,work:'asset'};const P=(i,state,revision,opId,extra={})=>({...baseReport,...i,state,revision,opId,...extra});
 const send=x=>call('/api/task-status',x);const read=()=>call(`/api/task-status?project=r5demo&taskId=${task.id}&work=asset`);
 const snap=()=>fs.readFileSync(path.join(dir,'R5Demo.jsonl'));
 // A normal reply to owner would attempt a hook; status must not enter hooks at all.
 const marker=path.join(dir,'unexpected-hook');
 fs.writeFileSync(path.join(dir,'hooks.json'),JSON.stringify({owner:{command:process.execPath,args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(marker)},'unexpected')`],cooldownSec:0}}));
 const prior=snap();
 for(const bad of [P(a,'received',0,'bad000001',{agentKey:'bad'}),P(a,'received',0,'bad000002',{identityId:b.identityId}),P(outsider,'received',0,'bad000003')]){const resp=await send(bad);assert.equal(resp.status,403,JSON.stringify(resp));}
 assert.equal((await send(P(a,'received',0,'bad000004',{taskId:other.id}))).status,404);
 assert.equal((await send(P(a,'done',0,'bad000005'))).status,409);assert.deepEqual(snap(),prior);
 const inbox0=(await call('/api/inbox?agent=workerA&unread=1')).data.total;
 const r1=P(a,'received',0,'receive01');const rec=await send(r1);assert.equal(rec.status,200);assert.deepEqual(rec.data.msg.mentions,[]);assert.equal(rec.data.msg.autoReply,false);assert.equal(rec.data.msg.replyTo,task.id);assert.equal((await read()).data.claim,null);
 const rec2=await send(P(b,'received',1,'receive02'));assert.equal(rec2.status,200);assert.equal((await read()).data.reports.length,2);assert.equal((await call('/api/inbox?agent=workerA&unread=1')).data.total,inbox0);
 const x=P(a,'working',2,'claim0001'), y=P(b,'working',2,'claim0002');const rs=await Promise.all([send(x),send(y)]);assert.deepEqual(rs.map(r=>r.status).sort(),[200,409]);const win=rs[0].status===200?a:b;const lose=win===a?b:a;const op=win===a?x:y;
 const status=(await read()).data;assert.equal(status.claim.fromId,win.identityId);assert.equal(status.revision,3);
 assert.equal((await send(P(lose,'working',3,'conflict01'))).status,409);
 assert.equal((await send(P(win,'blocked',3,'block0001',{note:'waiting for assets'}))).status,200);
 assert.equal((await send(P(win,'done',4,'bad000006',{handoffId:other.id}))).status,404);
 const before=snap();await server.close();server=null;await start();
 assert.deepEqual(snap(),before);assert.equal((await read()).data.claim.state,'blocked');
 const replay=await send(op);assert.equal(replay.status,200);assert.equal(replay.data.deduped,true);assert.deepEqual(snap(),before);
 assert.equal((await send({...op,note:'changed'})).status,409);
 assert.equal((await send(P(win,'released',4,'release01',{handoffId:handoff.id}))).status,200);
 assert.equal((await read()).data.claim,null);assert.equal((await send(P(lose,'working',5,'claim0003'))).status,200);
 assert.equal((await send(P(lose,'done',6,'done00001',{handoffId:handoff.id}))).status,200);assert.equal((await read()).data.claim,null);
 assert.equal((await read()).data.revision,7);assert.equal(fs.existsSync(marker),false);assert.equal((await call('/api/inbox?agent=workerA&unread=1')).data.total,inbox0);
 const rows=fs.readFileSync(path.join(dir,'R5Demo.jsonl'),'utf8').trim().split('\n').map(JSON.parse);const reports=rows.filter(m=>m.taskStatus);assert.equal(reports.length,7);for(const m of reports){assert.deepEqual(m.mentions,[]);assert.equal(m.autoReply,false);assert.equal(m.ck,null);assert.ok(!JSON.stringify(m).includes(a.agentKey));}
 const stable=snap();
 // A stale claim is still a claim, never interpreted as online or silently released.
 const st=P(a,'working',7,'stale0001');assert.equal((await send(st)).status,200);
 await server.close();server=null;const historic=fs.readFileSync(path.join(dir,'R5Demo.jsonl'),'utf8').trim().split('\n').map(JSON.parse);historic.at(-1).ts='2000-01-01T00:00:00Z';fs.writeFileSync(path.join(dir,'R5Demo.jsonl'),historic.map(x=>JSON.stringify(x)).join('\n')+'\n');await start();
 assert.equal((await read()).data.claim.stale,true);assert.equal((await send(P(b,'working',8,'stalecont'))).status,409);
 const staleHistory=snap();fs.appendFileSync(path.join(dir,'R5Demo.jsonl'),'{broken');assert.equal((await read()).status,409);assert.equal((await send(P(a,'working',8,'damage001'))).status,409);assert.equal(snap().length,staleHistory.length+7);
 }finally{if(server)await server.close();fs.rmSync(dir,{recursive:true,force:true})}
});

import vm from 'node:vm';
import { bindText, bindAttr, bindComputed, t, translate, setLocalePreference } from '../ui/i18n.mjs';
test('actual message renderer: short status link reads current conflict, no state writes or ordinary message change',async()=>{
 const html=fs.readFileSync(new URL('../ui/index.html',import.meta.url),'utf8');
 const source=html.slice(html.indexOf('function buildMessageNode('),html.indexOf('\nfunction appendMessageFragment('));
 assert.ok(source.startsWith('function buildMessageNode('));
 // The renderer and its color helper are declared in the same real module.
 // Extract the production helper as well; do not stub or reimplement it.
 const moduleStart=html.lastIndexOf('<script type="module">',html.indexOf('function buildMessageNode('));
 const moduleEnd=html.indexOf('</script>',moduleStart);
 assert.ok(moduleStart>=0&&moduleEnd>moduleStart);
 const module=html.slice(moduleStart,moduleEnd);
 const tone=module.match(/^function workTone\([^\n]+$/m)?.[0];
 assert.ok(tone&&module.includes(source),'production renderer and its tone helper share one module');
 assert.ok(module.includes("from './i18n.mjs'")&&['bindText','bindAttr','bindComputed','t'].every(name=>module.match(/import \{[^}]+\} from '\.\/i18n\.mjs';/)[0].includes(name)),'real locale imports in the same renderer module');
 const bodyHelpers=module.slice(module.indexOf('function escapeHtml('),module.indexOf('function agoText('));
 const dateHelpers=module.slice(module.lastIndexOf('function pad2(',module.indexOf('function ymdOf(')),module.indexOf('function dateSepText('));
 assert.ok(bodyHelpers.includes('function decorateBody(')&&bodyHelpers.includes('function fmtTime(')&&dateHelpers.includes('function ymdOf('));
 setLocalePreference('zh-Hans');
 const task={id:'task',from:'owner',body:'task original'}, status={id:'report',project:'Demo',from:'workerA',type:'notice',body:'进行中 · asset',ts:'2027-01-01',replyTo:'task',mentions:[],taskStatus:{v:1,state:'working',work:'asset',taskId:'task',handoffId:'actual-handoff'}};
 const toasts=[],requests=[];let response={ok:true,claim:{from:'workerB',stale:true}};
 function element(tag){return {tag,children:[],dataset:{},appendChild(x){this.children.push(x)},append(...x){this.children.push(...x)},attrs:{},setAttribute(k,v){this.attrs[k]=String(v);if(k==='title')this.title=String(v);},querySelectorAll(selector){assert.equal(this.className,'bubble');assert.ok(['.fref.cand[data-ac-path-alternatives]','a.fref[data-path]'].includes(selector));assert.ok(!this.innerHTML.includes('class="fref'),'this plain-body fixture must not hide a rendered file reference');return [];}}}
 const ctx=vm.createContext({document:{createElement:element},state:{messages:[task]},bindText,bindAttr,bindComputed,t,URLSearchParams,fetch:async(...a)=>{requests.push(a);return {ok:response.ok,json:async()=>response}},toast:x=>toasts.push(x)});
 vm.runInContext([tone,bodyHelpers,dateHelpers,source].join('\n'),ctx);
 const node=ctx.buildMessageNode(status,'owner');const tag=node.children[0].children[1],detail=node.children[2],summary=detail.children[0];assert.equal(tag.tag,'button');assert.equal(tag.dataset.workTone,'working');assert.equal(tag.textContent,'进行中');assert.match(tag.title,/自报/);assert.equal(node.children[1].dataset.replyId,'task');assert.equal(node.children[0].children[0].textContent,status.from);assert.equal(node.children.at(-1).innerHTML,status.body);assert.equal(detail.hidden,true);assert.equal(tag.attrs['aria-expanded'],'false');assert.equal(tag.attrs['aria-controls'],detail.id);assert.equal(detail.children[1].dataset.replyId,'actual-handoff');
 await tag.onclick();assert.equal(detail.hidden,false);assert.equal(tag.attrs['aria-expanded'],'true');assert.deepEqual(requests,[['/api/task-status?project=Demo&taskId=task&work=asset']]);assert.match(summary.textContent,/workerB.*陈旧.*协调释放/);
 await tag.onclick();assert.equal(requests.length,1);assert.equal(detail.hidden,true);
 response={ok:true,claim:null};await tag.onclick();assert.match(summary.textContent,/不代表无人工作/);await tag.onclick();
 response={ok:false};await tag.onclick();assert.equal(summary.textContent,'当前认领不可用');
  for(const [state,tone] of [['done','done'],['blocked','blocked'],['received','neutral'],['released','neutral'],['unknown','neutral']]){const msg=ctx.buildMessageNode({...status,taskStatus:{...status.taskStatus,state}},'owner');assert.equal(msg.children[0].children[1].dataset.workTone,tone);}
 const legacy=ctx.buildMessageNode({...status,taskStatus:undefined,type:'handoff'},'owner');assert.equal(legacy.children[0].children[1].tag,'span');assert.equal(legacy.children[0].children[1].textContent,'交接');assert.equal(requests.length,3);
 // Exercise the actual product renderer/action and real locale module in each
 // supported language. No helper is emulated; only the plain synthetic DOM and
 // fetch response stand in for their host environment.
 try{
  const expectedWorking={'zh-Hans':'\u8fdb\u884c\u4e2d',en:'In progress',ja:'\u9032\u884c\u4e2d',ko:'\uc9c4\ud589 \uc911'};
  const originalName='\u539f\u6587 \u65e5\u672c\u8a9e \ud55c\uad6d\uc5b4 <tag>& {param}';
  const originalBody='\u4e2d\u6587 \u65e5\u672c\u8a9e \ud55c\uad6d\uc5b4 <tag>& {param}';
  for(const locale of ['zh-Hans','en','ja','ko']){
   setLocalePreference(locale);
   const localized=ctx.buildMessageNode({...status,from:originalName,body:originalBody},'owner');
   const tag=localized.children[0].children[1],detail=localized.children[2],summary=detail.children[0];
   assert.equal(tag.tag,'button');assert.equal(tag.dataset.workTone,'working');assert.equal(tag.textContent,expectedWorking[locale]);assert.equal(tag.title,translate(locale,'chat.reportHint'));
   assert.equal(localized.children[0].children[0].textContent,originalName);assert.equal(localized.children.at(-1).innerHTML,originalBody.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'));
   assert.equal(localized.children[1].dataset.replyId,'task');assert.equal(localized.children[1].textContent,translate(locale,'chat.quote',{name:task.from,body:task.body}));assert.equal(detail.children[1].dataset.replyId,'actual-handoff');assert.equal(detail.children[1].textContent,translate(locale,'chat.viewHandoff'));
   assert.equal(detail.hidden,true);assert.equal(tag.attrs['aria-expanded'],'false');const start=requests.length;
   response={ok:true,claim:{from:originalName,stale:true}};await tag.onclick();assert.equal(detail.hidden,false);assert.equal(tag.attrs['aria-expanded'],'true');assert.deepEqual(requests[start],['/api/task-status?project=Demo&taskId=task&work=asset']);assert.equal(summary.textContent,translate(locale,'chat.claimInfo',{name:originalName,stale:translate(locale,'work.stale')}));assert.ok(summary.textContent.includes(originalName));
   await tag.onclick();assert.equal(detail.hidden,true);assert.equal(requests.length,start+1);
   response={ok:true,claim:null};await tag.onclick();assert.equal(summary.textContent,translate(locale,'work.noClaim'));await tag.onclick();
   response={ok:false};await tag.onclick();assert.equal(summary.textContent,translate(locale,'chat.claimUnavailable'));
   for(const [state,tone] of [['done','done'],['blocked','blocked'],['received','neutral'],['released','neutral'],['unknown','neutral']]){const msg=ctx.buildMessageNode({...status,taskStatus:{...status.taskStatus,state}},'owner');const child=msg.children[0].children[1];assert.equal(child.dataset.workTone,tone);assert.equal(child.textContent,translate(locale,state==='unknown'?'chat.report':'work.'+state));}
   const legacy=ctx.buildMessageNode({...status,taskStatus:undefined,type:'handoff'},'owner');assert.equal(legacy.children[0].children[1].tag,'span');assert.equal(legacy.children[0].children[1].textContent,translate(locale,'composer.handoff'));assert.equal(requests.length,start+3);
  }
 }finally{setLocalePreference('zh-Hans');}

});
