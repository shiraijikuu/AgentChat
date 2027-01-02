import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const wait=ms=>new Promise(r=>setTimeout(r,ms));
const pair=JSON.stringify;
const source=path.resolve(process.argv[2]||'.');
const redOnly=process.argv.includes('--join-only');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ac-member-browser-'));
process.env.AGENT_CHAT_HOME=path.join(profile,'home');
process.env.AGENT_CHAT_AGENTS_DIR=path.join(profile,'agents');
const data=path.join(profile,'data');
const {startServer}=await import(pathToFileURL(path.join(source,'src/server.mjs')));
let server=await startServer({dir:data,port:0,reuse:false,host:'127.0.0.1'});
const base='http://127.0.0.1:'+server.port;
const edge=process.env.AC_EDGE_TEST_EXE || path.join(process.env['ProgramFiles(x86)']||'', 'Microsoft','Edge','Application','msedge.exe');
let browser,bcall;const sockets=[];
const request=async (route,body,headers={})=>{
 const r=await fetch(base+route,body?{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)}:{});
 return {status:r.status, data:await r.json()};
};
const ensure=async(route,body)=>{const r=await request(route,body);assert.equal(r.status,200,route); return r.data;};
let serial=0;
const reg=async(name,project)=> {
 const key=(++serial).toString(16).padStart(64,'f');
 const d=await ensure('/api/register',{name,key,createOnly:true});
 if(project)await ensure('/api/invite',{project,name,identityId:d.agent.id,existingOnly:true});
 return {...d.agent,key};
};
async function until(fn, label, timeout=6500){
 const end=Date.now()+timeout;
 while(Date.now()<end){const x=await fn();if(x)return x;await wait(70);}
 throw Error(label);
}
function cdp(url){
 return new Promise((resolve,reject)=>{
  const ws=new WebSocket(url);sockets.push(ws);
  ws.onerror=reject;
  ws.onopen=()=>{
   let seq=0;const pending=new Map();
   ws.onmessage=e=>{const m=JSON.parse(e.data);const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
   resolve((method,params={})=>new Promise((res,rej)=>{
    const id=++seq;pending.set(id,{resolve:res,reject:rej});
    ws.send(JSON.stringify({id,method,params}));
    setTimeout(()=>{if(pending.delete(id))rej(Error(method+' timeout'));},6000).unref();
   }));
  };
 });
}
try {
 await ensure('/api/projects',{name:'alpha'});
 await ensure('/api/projects',{name:'beta'});
 const starter=await reg('qa-starter','alpha');
 const seed=await reg('qa-beta-starter','beta');
 if(!redOnly){
  let prior;
  for(let n=0;n<36;n++)prior=server.store.post({project:'alpha',from:'qa-starter',agentKey:starter.key,body:'fixture-line-'+n,clientKey:'fixture-key-'+n});
  server.store.setCursor('qa-starter','alpha',prior.msg.id);
 }
 const health=await ensure('/api/health');
 const browserProfile=path.join(profile,'browser');
 browser=spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking','--disable-sync','--disable-extensions',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1','--user-data-dir='+browserProfile,'about:blank'],{windowsHide:true,stdio:'ignore'});
 browser.on('error',()=>{});
 const dport=await until(()=>{
  try{return +(fs.readFileSync(path.join(browserProfile,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0]);}catch{return 0;}
 },'headless loopback DevTools did not start');
 const debug='http://127.0.0.1:'+dport;
 const wire=await (await fetch(debug+'/json/version')).json();
 bcall=await cdp(wire.webSocketDebuggerUrl);
 async function newPage(project){
  const id=(await bcall('Target.createTarget',{url:'about:blank'})).targetId;
  const pages=await (await fetch(debug+'/json/list')).json();
  const page=pages.find(p=>p.id===id);
  assert.ok(page?.webSocketDebuggerUrl,'headless page did not publish');
  const call=await cdp(page.webSocketDebuggerUrl);
  await call('Page.enable');
  const evals=async expression=>{
   const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
   if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||'page evaluation error');
   return r.result.value;
  };
  await call('Page.navigate',{url:base});
  const members=()=>evals('[...document.querySelectorAll("#members .member .nm")].map(x=>x.textContent)');
  const settled=await until(async()=>{try{return await evals('typeof window.switchProject==="function" && document.querySelector("#projects")?.textContent.includes('+pair(project)+')');}catch{return false;}},'application did not start: '+project);
  if(!await evals('document.querySelectorAll("#members .member").length>0')) await evals('Array.from(document.querySelectorAll("#projects .proj")).find(x=>x.textContent.includes('+pair(project)+')).click();true');
  await until(async()=> (await members()).length,'sidebar did not load: '+project);
  await evals('window.__memberRequests=[];const realFetch=window.fetch.bind(window);window.fetch=(x,y)=>{window.__memberRequests.push({url:String(x),m:y?.method||"GET"});return realFetch(x,y);};true');
  return {call,evals,members,settled};
 }
 const a=await newPage('alpha');
 const b=await newPage('alpha');
 assert.deepEqual(await a.members(),['qa-starter']);
 assert.deepEqual(await b.members(),['qa-starter']);
 const name='qa-joins';
 const joined=await reg(name,'alpha');
 assert.ok(joined.id && (await ensure('/api/members?project=alpha')).members.some(m=>m.name===name),'join mutation not in API');
 const refresh=()=>Promise.all([a.members(),b.members()]);
 try{await until(async()=>(await refresh()).every(x=>x.includes(name)),'actual sidebar never reflected successful join',redOnly?1400:4300);}
 catch(e){ console.log(JSON.stringify({product:health.build||'source',serverListsNew:true,uiA:await a.members(),uiB:await b.members(),
  automaticUpdate:false,reason:e.message}));throw e; }
 const evidence={product:health.build||'source',nativeNode:true,browserClients:2,automaticUpdate:true};
 if(!redOnly){
  await wait(500);
  const cursor=await ensure('/api/cursor?agent=qa-starter');
  await a.call('Emulation.setDeviceMetricsOverride',{width:1280,height:860,deviceScaleFactor:1,mobile:false});
  await a.call('Page.bringToFront'); // Select only this tab in isolated headless Chromium.
  await wait(300);
  const pos=await a.evals('(()=>{const b=document.getElementById("stream"),r=b.getBoundingClientRect();window.__savedMessage=b.firstElementChild;return {x:Math.floor(r.left+r.width/2),y:Math.floor(r.top+r.height/2),old:b.scrollTop};})()');
  await a.call('Input.dispatchMouseEvent',{type:'mouseWheel',x:pos.x,y:pos.y,deltaX:0,deltaY: pos.old>600 ? -420 : 340});
  await until(async()=>await a.evals('document.getElementById("stream").scrollTop')!==pos.old,'native wheel did not move history');
  await a.evals('window.ACChatScroll.saveNow()');
  await until(async()=> (await a.evals('document.getElementById("stream").scrollTop'))>0,'history cannot scroll');
  await wait(1000);
  const savedTop=await a.evals('document.getElementById("stream").scrollTop');
  const baseline=await ensure('/api/read-state');
  await Promise.all([a,b].map(p=>p.evals('window.__memberRequests.length=0;true')));
  const outside=await reg('qa-other-channel','beta');
  const invalid=await request('/api/invite',{project:'alpha',name:outside.name||'qa-other-channel',identityId:'stale-id',existingOnly:true});
  assert.equal(invalid.status,409);
  await ensure('/api/invite',{project:'alpha',name,identityId:joined.id,existingOnly:true});
  await ensure('/api/register',{name,key:joined.key,identityId:joined.id,createOnly:true});
  await wait(550);
  const readSideEffects=async(page)=>page.evals('window.__memberRequests.filter(x=>/api\\/(messages|read-state|cursor|members|projects)/.test(x.url))');
  assert.deepEqual(await readSideEffects(a),[],'unrelated/duplicate/failed mutation must not fetch current roster or alter read state');
  assert.deepEqual(await readSideEffects(b),[]);
  evidence.unrelatedFailedDuplicateNoReload=true;
  const selectCandidates=()=>a.evals('Array.from(document.querySelectorAll("#channelMemberChoices button")).map(x=>x.textContent)');
  const list=await ensure('/api/invite-candidates?project=ALPHA');
  assert.equal(list.project,'alpha');
  assert.ok(list.candidates.length && list.candidates.every(x=>Object.keys(x).sort().join() === 'id,name'));
  assert.ok(!list.candidates.some(x=>x.name===name||x.name==='qa-starter'));
  assert.deepEqual(await ensure('/api/invite-candidates?project=general'),{project:'general',candidates:[]});
  assert.equal((await request('/api/invite-candidates?project=missing')).status,404);
  assert.equal((await request('/api/invite-candidates?project=')).status,400);
  // Desktop keyboard opens native dialog using its public button.
  const key=async(page,k,c,v)=>{const keyId={key:k,code:c,windowsVirtualKeyCode:v,nativeVirtualKeyCode:v};await page.call('Input.dispatchKeyEvent',{...keyId,type:k==='Enter'?'keyDown':'rawKeyDown',...(k==='Enter'?{text:'\r',unmodifiedText:'\r'}:{})});await page.call('Input.dispatchKeyEvent',{...keyId,type:'keyUp'});};
  assert.equal(await a.evals('(()=>{const b=document.getElementById("btnAddChannelMember"); b.focus(); return document.activeElement===b;})()'),true,'desktop invite button can receive keyboard focus');
  await key(a,'Enter','Enter',13);
  await until(async()=> (await selectCandidates()).includes('qa-other-channel'),'direct picker did not list a registered nonmember').catch(async(e)=>{
    e.message+='; '+JSON.stringify(await a.evals('({focus:document.activeElement.id, width:innerWidth, open:document.getElementById("channelMemberDlg").open, requests:window.__memberRequests.map(x=>x.url), hint:document.getElementById("channelMemberStatus").textContent})')); throw e;
  });
  assert.ok(!((await selectCandidates()).includes(name)));
  assert.equal(await a.evals('document.getElementById("channelMemberDlg").open'),true);
  await a.evals('Array.from(document.querySelectorAll("#channelMemberChoices button")).find(x=>x.textContent==="qa-other-channel").focus();true');
  await key(a,'Enter','Enter',13);
  await until(async()=>(await refresh()).every(x=>x.includes('qa-other-channel')),'adding from the target channel did not update both clients');
  assert.equal(await a.evals('document.getElementById("channelMemberDlg").open'),false);
  assert.equal(await a.evals('window.__savedMessage===document.querySelector("#stream").firstElementChild'),true,'message DOM was replaced');
  assert.equal(await a.evals('document.getElementById("stream").scrollTop'),savedTop,'current reading position moved');
  assert.deepEqual(await ensure('/api/cursor?agent=qa-starter'),cursor);
  assert.deepEqual(await ensure('/api/read-state'),baseline);
  evidence.directKeyboardInviteHistoryAndConsumptionUnchanged=true;
  await ensure('/api/kick',{project:'alpha',name:'qa-other-channel'});
  await until(async()=>(await refresh()).every(x=>!x.includes('qa-other-channel')),'kick did not update both clients');
  // Old selection must not attach a different identity reused under the same name.
  await a.evals('document.getElementById("btnAddChannelMember").click();true');
  await until(async()=>(await selectCandidates()).includes('qa-other-channel'),'pickable after kick');
  const own={'x-agentchat-identity-owner':fs.readFileSync(path.join(data,'.identity-manager.key'),'utf8').trim()};
  assert.equal((await request('/api/forget',{name:'qa-other-channel'},own)).status,200);
  const replacement=await reg('qa-other-channel','beta');assert.notEqual(replacement.id,outside.id);
  await a.evals('Array.from(document.querySelectorAll("#channelMemberChoices button")).find(x=>x.textContent==="qa-other-channel").click();true');
  await until(async()=>a.evals('document.getElementById("channelMemberStatus").textContent.includes("身份已变化")'),'stale candidate was not rejected');
  assert.ok(!(await ensure('/api/members?project=alpha')).members.some(m=>m.id===replacement.id));
  await key(a,'Escape','Escape',27);
  assert.equal(await a.evals('document.getElementById("channelMemberDlg").open'),false);
  evidence.kickStaleIdentityAndEscape=true;
  // Force an old alpha response to complete after the user really switched to beta.
  await a.evals('window.__holdMembers=true;const keep=window.fetch.bind(window);window.fetch=async(x,y)=>{const r=await keep(x,y);if(window.__holdMembers&&String(x)==="/api/members?project=alpha"){await new Promise(done=>{window.__memberRelease=done;});} return r;};true');
  await reg('qa-delayed','alpha');
  await until(()=>a.evals('typeof window.__memberRelease==="function"'),'alpha refresh did not enter delayed response');
  await a.evals('Array.from(document.querySelectorAll("#projects .proj")).find(x=>x.textContent.includes("beta")).click();true');
  await until(async()=>(await a.members()).includes('qa-beta-starter'),'beta sidebar not selected');
  await a.evals('window.__holdMembers=false;window.__memberRelease();true');
  await wait(200);
  assert.ok(!(await a.members()).includes('qa-delayed'));
  assert.ok((await b.members()).includes('qa-delayed'));
  evidence.oldResponseCannotPaintNewChannel=true;
  // Reconnect to the same origin after a durable change while stream is absent.
  const port=server.port;
  await server.close(); server=null;
  const {Store}=await import(pathToFileURL(path.join(source,'src/store.mjs')));
  const offline=new Store(data);offline.removeFromProject('alpha','qa-delayed');
  server=await startServer({dir:data,port,reuse:false,host:'127.0.0.1'});
  await until(async()=>!(await b.members()).includes('qa-delayed'),'reconnect did not refresh roster',9000);
  assert.ok((await a.members()).includes('qa-beta-starter'));
  evidence.reconnectedRoster=true;
  // The same minimal control remains reachable at mobile width, in both colors.
  await a.call('Emulation.setDeviceMetricsOverride',{width:390,height:800,deviceScaleFactor:1,mobile:false});
  for(const scheme of ['light','dark']){
   await a.call('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:scheme},{name:'prefers-reduced-motion',value:'reduce'}]});
   assert.equal(await a.evals('matchMedia("(prefers-color-scheme: '+scheme+')").matches'),true);
   const narrow=await a.evals('(()=>{const n=document.getElementById("btnAddChannelMemberNarrow");const r=n.getBoundingClientRect();return {ok:r.width>0 && r.left>=0 && r.right<=innerWidth && getComputedStyle(document.querySelector(".people")).display==="none", w:innerWidth, rect:r.toJSON(), hidden:n.hidden, styles:getComputedStyle(n).display, sidebar:getComputedStyle(document.querySelector(".people")).display, title:document.getElementById("projName").textContent}})()');
   assert.equal(narrow.ok,true,'narrow add control fits viewport '+JSON.stringify(narrow));
   await a.evals('document.getElementById("btnAddChannelMemberNarrow").click();true');
   await until(()=>a.evals('document.getElementById("channelMemberDlg").open'),'narrow dialog did not open');
   assert.equal(await a.evals('getComputedStyle(document.getElementById("channelMemberDlg")).animationName'), 'none');
   await key(a,'Escape','Escape',27);
  }
  evidence.narrowLightDarkAndReducedMotion=true;
 }
 console.log(JSON.stringify(evidence));
} finally{
 if(bcall)await Promise.race([wait(900),bcall('Browser.close').catch(()=>{})]);
 for(const w of sockets)try{w.close();}catch{}
 if(browser&&browser.exitCode===null){browser.kill();await Promise.race([wait(1100),new Promise(r=>browser.once('close',r))]);}
 if(server)await server.close();
 try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:1});}catch{}
}
