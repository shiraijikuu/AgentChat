// Optional isolated Chromium UI exercise. Test-only helper, no user profile.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
export async function clickRecovery({browser,root,base,project}) {
 const profile=path.join(root,'chromium-qa-profile');
 fs.mkdirSync(profile);
 const args=['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--disable-background-networking','--disable-sync','--disable-extensions','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,base];
 const child=spawn(browser,args,{stdio:'ignore',windowsHide:true});
 let ws;
 try{
  const marker=path.join(profile,'DevToolsActivePort');
  for(let n=0;n<150&&!fs.existsSync(marker);n++)await wait(50);
  assert.ok(fs.existsSync(marker),'headless DevTools port missing');
  const port=Number(fs.readFileSync(marker,'utf8').split(/\r?\n/)[0]);
  let page;
  for(let n=0;n<100;n++){
   const pages=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();
   page=pages.find(p=>p.type==='page'&&p.url.startsWith(base));if(page)break;await wait(50);
  }
  assert.ok(page?.webSocketDebuggerUrl);
  ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
  let seq=0;const pending=new Map();
  ws.onmessage=e=>{const r=JSON.parse(e.data),p=pending.get(r.id);if(p){pending.delete(r.id);r.error?p.reject(new Error(r.error.message)):p.resolve(r.result)}};
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));setTimeout(()=>{if(pending.delete(id))reject(new Error(method+' timeout'))},5000).unref()});
  const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('browser evaluation failed');return r.result.value};
  for(let n=0;n<100;n++){if(await evaluate("!!document.getElementById('btnSettings') && document.readyState==='complete'"))break;await wait(50)}
  // Execute actual DOM button callbacks in the isolated headless page; not a
  // proof of physical human presence or a claim about an existing user profile.
  await evaluate("document.getElementById('btnSettings').click()");
  for(let n=0;n<100;n++){if(await evaluate("document.getElementById('settingsDlg').open"))break;await wait(50)}
  await evaluate("document.querySelector('[data-settings-page=behavior]').click()");
  const selector=`Array.from(document.querySelectorAll('#wakeChannels .wakeChannelRow')).find(row=>row.querySelector('.wakeChannelName')?.textContent===${JSON.stringify(project)})`;
  for(let n=0;n<100;n++){if(await evaluate(`!!(${selector})?.querySelector('button')`))break;await wait(50)}
  const label=await evaluate(`(${selector})?.querySelector('button')?.textContent`);
  assert.equal(label,'恢复自动唤醒');
  await evaluate(`(${selector}).querySelector('button').click()`);
  for(let n=0;n<100;n++){
   const status=await(await fetch(base+'/api/wake-status?project='+encodeURIComponent(project))).json();
   if(!status.state.paused)break;await wait(50);
  }
  const status=await(await fetch(base+'/api/wake-status?project='+encodeURIComponent(project))).json();
  assert.equal(status.state.paused,false);
  console.log('R9 UI PRIVATE PROBE PASS: isolated Chromium DOM behavior settings → recovery button → real same-origin API → channel unpaused');
 }finally{
  if(ws)ws.close();
  child.kill();await Promise.race([new Promise(r=>child.once('close',r)),wait(1500)]);
 }
}
