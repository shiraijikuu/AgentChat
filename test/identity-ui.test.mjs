import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import { startServer } from '../src/server.mjs';
import { installIdentityIpc, CHANNELS } from '../electron/identity-ipc.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)),source=path.resolve(here,'..');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-identity-ui-')),dir=path.join(root,'chat');
process.env.AGENT_CHAT_HOME=path.join(root,'home');process.env.AGENT_CHAT_AGENTS_DIR=path.join(root,'agents');
const srv=await startServer({dir,port:0,reuse:false});let active=srv;
const origin=()=> 'http://127.0.0.1:'+active.port;
const rand=()=>crypto.randomBytes(32).toString('hex');
async function call(route,body){
 const r=await fetch(origin()+route,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return r.json();
}
const handlers=new Map();
let page,frame,contents,win,epoch=0,confirmations=0,approve=true,confirmHook;
function rebindPage(){
 page=origin()+'/';frame={url:page};
 contents={mainFrame:frame,getURL:()=>page,isDestroyed:()=>false};
 win={webContents:contents,isDestroyed:()=>false};
}
rebindPage();
const event=()=>({sender:contents,senderFrame:frame});
installIdentityIpc({ipcMain:{handle:(c,fn)=>handlers.set(c,fn)},getWindow:()=>win,getUrl:()=>origin()+'/',getAuthority:()=>active.identityAdmin,getEpoch:()=>epoch,confirmRecovery:async(_win,before)=>{confirmations++;if(confirmHook)await confirmHook();return approve}});
function bridge(ev=event()){
 return {restore:name=>handlers.get(CHANNELS.restore)(ev,name),
 bind:(n,k)=>handlers.get(CHANNELS.bind)(ev,n,k),
 recover:(n,id)=>handlers.get(CHANNELS.recover)(ev,n,id)};
}
async function fixture(name){const k=rand(),d=await call('/api/register',{name,key:k});assert.equal(d.usable,true);return{name,key:k,id:d.agent.id}}
test.after(async()=>{await active.close();fs.rmSync(root,{recursive:true,force:true})});

test('narrow preload only exposes three identity functions in main frame; no arbitrary IPC',async()=>{
 const src=fs.readFileSync(path.join(source,'electron/identity-preload.cjs'),'utf8');
 for(const mainFrame of [true,false]){
  let exposed=null;const calls=[];
  vm.runInNewContext(src,{process:{isMainFrame:mainFrame},require:n=>{assert.equal(n,'electron');return{contextBridge:{exposeInMainWorld:(name,v)=>{assert.equal(name,'agentChatIdentity');exposed=v}},ipcRenderer:{invoke:(...a)=>calls.push(a)}}}});
  if(!mainFrame){assert.equal(exposed,null);continue}
  assert.deepEqual(Object.keys(exposed).sort(),['bind','recover','restore']);
  exposed.restore('fixture');exposed.bind('fixture','synthetic');exposed.recover('fixture','ag_fake');
  assert.deepEqual(calls,[[CHANNELS.restore,'fixture'],[CHANNELS.bind,'fixture','synthetic'],[CHANNELS.recover,'fixture','ag_fake']]);
 }
 const main=fs.readFileSync(path.join(source,'electron/main.mjs'),'utf8');
 assert.ok(main.includes("preload: path.join(HERE,'identity-preload.cjs')"));
 assert.ok(main.includes('getWindow:()=>win, getUrl:()=>url'));
 assert.ok(main.includes('server?.identityAdmin?.grantBrowser()'));
});
test('trusted actual handler restores only own bound identity; foreign window/subframe/equal-origin wrong URL denied',async()=>{
 const f=await fixture('native-bound'),other=await fixture('native-unrelated');
 assert.equal((await bridge().bind(f.name,f.key)).ok,true);assert.equal((await bridge().restore(f.name)).key,f.key);
 assert.equal(await bridge().restore(other.name),null);
 assert.equal(Object.hasOwn(await bridge().restore(f.name),'managementKey'),false);
 const untrusted=[
  {sender:{...contents},senderFrame:frame},
  {sender:contents,senderFrame:{url:page}},
  {sender:contents,senderFrame:{url:origin()+'/else'}},
 ];
 for(const e of untrusted){
  assert.equal(await bridge(e).restore(f.name),null);
  assert.equal((await bridge(e).bind(other.name,other.key)).ok,false);
  assert.equal((await bridge(e).recover(f.name,f.id)).ok,false);
 }
 page=origin()+'/different';frame.url=page;
 assert.equal(await bridge().restore(f.name),null);
 assert.equal((await bridge().bind(other.name,other.key)).ok,false);
 rebindPage();
 assert.equal((await bridge().restore()).id,f.id);
});
test('explicit lost-key recovery uses one native confirmation; cancellation/navigation never rotates',async()=>{
 const f=await fixture('native-recovery'),start=confirmations;
 await bridge().bind(f.name,f.key);
 approve=false;assert.equal((await bridge().recover(f.name,f.id)).code,'IDENTITY_CANCELLED');assert.equal(confirmations,start+1);
 assert.equal(active.store.verifyAgent(f.name,f.key).ok,true);
 approve=true;confirmHook=()=>{epoch++};
 assert.equal((await bridge().recover(f.name,f.id)).ok,false);assert.equal(active.store.verifyAgent(f.name,f.key).ok,true);
 confirmHook=null;
 const recovered=await bridge().recover(f.name,f.id);assert.equal(recovered.ok,true);assert.equal(recovered.agent.id,f.id);assert.equal(recovered.saved,true);assert.equal(confirmations,start+3);
 assert.equal(active.store.verifyAgent(f.name,f.key).ok,false);assert.equal(active.store.verifyAgent(f.name,recovered.key).ok,true);
 assert.equal((await bridge().restore()).key,recovered.key);
});
const sourceUi=fs.readFileSync(path.join(source,'ui/index.html'),'utf8');
function extract(a,b){const x=sourceUi.indexOf(a),y=sourceUi.indexOf(b,x);assert.ok(x>=0&&y>x);return sourceUi.slice(x,y)}
const script=extract('function myKey()','function openIdDlg()').replace(/function renderIdLine\(\)[\s\S]*?(?=async function checkIdentity)/,'function renderIdLine() {}\n')+
 extract('async function loadDefaultName()','// ---- 第一次打开先取名字 ----')+
 '\n globalThis.run=async(allowCreate)=>{await loadDefaultName();await checkIdentity(true,allowCreate);return {id:idState.agent?.id??null,name:meInput.value,ok:idState.ok,warning:idState.warning||""}}';
async function renderer({native=false,cache={},hash='',create=false,pathname='/',search=''}={}){
 const storage=new Map(Object.entries(cache)),calls=[],location={hash,pathname,search};
 const ctx=vm.createContext({window:native?{agentChatIdentity:bridge()}:{},location,history:{state:null,replaceState:()=>{location.hash=''}},
  state:{agents:Object.fromEntries(Object.entries(active.store.registry()).map(([n,a])=>[n,{id:a.id,locked:!!a.keyHash}]))},
  meInput:{value:cache['chat.me']||''},defaultName:'agent',crypto:globalThis.crypto,Uint8Array,
  localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
  $:()=>({textContent:''}),fetch:(u,opt)=>{calls.push((opt?.method||'GET')+' '+String(u).split('?')[0]);return fetch(origin()+u,u==='/api/ui-recovery'?{...opt,headers:{...opt?.headers,origin:origin(),referer:origin()+location.pathname+location.search}}:opt)}});
 vm.runInContext(script,ctx);const result=await ctx.run(create);return {result,storage,calls,location};
}
test('actual renderer functions + native IPC + actual service: blank origin auto-recovers original ID, no HTTP raw key',async()=>{
 const f=await fixture('ui-native-port');await bridge().bind(f.name,f.key);
 const previous=active.port;await active.close();active=await startServer({dir,port:previous+1,portSpan:8,reuse:false});rebindPage();
 const native=await renderer({native:true});
 assert.equal(native.result.ok,true);assert.equal(native.result.id,f.id);assert.equal(native.storage.get('chat.key'),f.key);
 assert.equal(native.calls.includes('GET /api/key'),false);assert.equal(native.calls.includes('POST /api/ui-identity'),false);
 const stale=await renderer({native:true,cache:{'chat.me':f.name,'chat.key':rand()}});
 assert.equal(stale.result.ok,true);assert.equal(stale.result.id,f.id);assert.equal(stale.storage.get('chat.key'),f.key);
 assert.equal(stale.calls.filter(x=>x==='POST /api/register').length,2);
});
test('actual renderer standalone cached identity and new registration continue; blind empty origin never extracts key',async()=>{
 const f=await fixture('ui-browser-cache');await bridge().bind(f.name,f.key);
 const existing=await renderer({cache:{'chat.me':f.name,'chat.key':f.key}});
 assert.equal(existing.result.ok,true);assert.equal(existing.result.id,f.id);
 assert.equal(existing.calls.includes('GET /api/key'),false);
 const blank=await renderer();assert.equal(blank.result.ok,false);assert.equal(blank.storage.get('chat.key'),undefined);
 assert.equal(blank.calls.includes('POST /api/register'),false);
 const fresh=await renderer({cache:{'chat.me':'brand-new-browser'},create:true});
 assert.equal(fresh.result.ok,true);assert.ok(fresh.storage.get('chat.key'));
 assert.equal(active.identityAdmin.restore().name,f.name); // standalone cannot replace desktop binding
 const nativeNew=await renderer({native:true,cache:{'chat.me':'brand-new-desktop'},create:true});
 assert.equal(nativeNew.result.ok,true);assert.equal(active.identityAdmin.restore().name,'brand-new-desktop');
});
test('actual renderer consumes only native/CLI-issued single identity grant, clears fragment and cannot replay',async()=>{
 const f=await fixture('ui-browser-grant');await bridge().bind(f.name,f.key);
 const g=active.identityAdmin.grantBrowser(),hash='#identity-restore='+g.grant;
 const wrong=await renderer({hash,pathname:'/other'});assert.equal(wrong.result.ok,false);assert.equal(wrong.location.hash,'');assert.equal(wrong.calls.includes('POST /api/ui-recovery'),false);
 const fresh=await renderer({hash});
 assert.equal(fresh.result.ok,true);assert.equal(fresh.result.id,f.id);assert.equal(fresh.storage.get('chat.key'),f.key);assert.equal(fresh.location.hash,'');
 assert.equal(fresh.calls.includes('POST /api/ui-recovery'),true);assert.equal(fresh.calls.includes('GET /api/key'),false);
 const replay=await renderer({hash});assert.equal(replay.result.ok,false);assert.equal(replay.location.hash,'');
});
