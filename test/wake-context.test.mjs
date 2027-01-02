import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {WakeContext} from '../src/wake-context.mjs';
import {Hooks} from '../src/hooks.mjs';
import {ChatClient} from '../src/client.mjs';
const reg=Object.fromEntries(['a','b','c','d','e','f','g','h','i','j','k'].map(name=>[name,{id:'id-'+name,keyHash:'synthetic-locked'}]));
const msg=(id,from,mentions,project='one',autoReply=false)=>({id,from,fromId:reg[from]?.id,project,mentions,autoReply,autoAll:false,body:'synthetic'});
test('cap is random, opaque, identity/channel-bound and expires; unknown never human',()=>{
 let now=0; const w=new WakeContext({now:()=>now,ttl:100,capacity:3});
 const root=msg('r','c',['a']),chain=w.newRoot('one'),cap=w.mint(root,'a',reg.a,chain);
 assert.match(cap.token,/^[a-f0-9]{64}$/);assert.notEqual(cap.wakeId,cap.token);assert.ok(!JSON.stringify([...w.tokens]).includes(cap.token));
 const m=msg('m','a',['b']);
 assert.deepEqual(w.classify(m,undefined,reg),{kind:'unknown'});
 assert.equal(w.classify(m,cap.token,reg).kind,'verified-wake');
 for(const [bad,token,registry] of [[msg('x','b',['a']),cap.token,reg],[msg('x','a',['b'],'two'),cap.token,reg],[m,cap.wakeId,reg],[m,'',reg],[m,cap.token,{...reg,a:{...reg.a,id:'changed'}}]]){
  assert.equal(w.classify(bad,token,registry).kind,'invalid-context');
 }
 now=100;assert.equal(w.classify(m,cap.token,reg).kind,'invalid-context');assert.equal(w.tokens.size,0);
});
test('bounded context capacity, channel pause and resume only once; expired unknown old token denied',()=>{
 const limited=new WakeContext({capacity:1}),smallChain=limited.newRoot('one');
 assert.ok(limited.mint(msg('r','c',['a']),'a',reg.a,smallChain));
 assert.equal(limited.newRoot('two'),null);
 assert.equal(limited.mint(msg('x','c',['b']),'b',reg.b,smallChain),null);
 const w=new WakeContext({capacity:4}),chain=w.newRoot('one'),cap=w.mint(msg('r','c',['a']),'a',reg.a,chain);
 const context=w.classify(msg('m','a',['b']),cap.token,reg);
 for(let i=0;i<8;i++){const v=w.check(msg('m'+i,'a',['b']),'b',context,true);assert.equal(v.allowed,true);w.markAttempt(v.seenKey);w.count(context)}
 assert.equal(w.check(msg('m0','a',['b']),'b',context,true).reason,'duplicate');
 assert.equal(w.check(msg('m9','a',['b']),'b',context,true).reason,'chain-limit');
 assert.equal(w.status('one').paused,true);
 assert.equal(w.check(msg('manual','c',['a']),'a',{kind:'unknown'},false).allowed,true);
 assert.equal(w.status('one').paused,true);
 assert.equal(w.resume('two').paused,false);assert.equal(w.status('one').paused,true);
 w.resume('one');assert.equal(w.classify(msg('m','a',['b']),cap.token,reg).kind,'invalid-context');assert.equal(w.status('one').paused,false);
 const next=w.newRoot('one'),fresh=w.mint(msg('r2','c',['a']),'a',reg.a,next);
 w.resume('one');assert.equal(w.classify(msg('m','a',['b']),fresh.token,reg).kind,'verified-wake');
});
function fixture(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ac-r9-unit-'));
 const cfg=Object.fromEntries(Object.keys(reg).map(n=>[n,{command:'DO-NOT-EXECUTE',cooldownSec:0}]));
 cfg.wake={loopGuard:{enabled:true,maxPerMinute:2}};cfg.j.enabled=false;delete cfg.k;cfg.desktopNotify=['k'];
 fs.writeFileSync(path.join(dir,'hooks.json'),JSON.stringify(cfg));
 const h=new Hooks(dir),events=[],notifies=[];
 h._spawn=(name,hook,m,channel,cap)=>{events.push({name,cap});return name!=='i'};
 h._notify=(name)=>{notifies.push(name);return true};
 function fire(m,token){
  const context=h.classifyWake(m,token,reg),receipt={source:context.kind,started:[],blocked:[]};
  receipt.started=h.fire(m,{name:m.project},context,reg,receipt);return receipt;
 }
 return {h,events,notifies,fire,close:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
test('verified fanout counts targets, not messages; cooldown/running/disabled/notify-only/sync-failure no debit',()=>{
 const f=fixture();try{
  assert.deepEqual(f.fire(msg('root','c',['a'])).started,['a']);const cap=f.events[0].cap;
  f.h.last.set('b',Date.now());f.h.config().b.cooldownSec=60;
  f.h.running.set('c',{child:{exitCode:null},at:Date.now()});
  const r=f.fire(msg('one','a',['b','c','d','e','i','j','k']),cap.token);
  assert.deepEqual(r.started,['d','e']);assert.deepEqual(r.blocked.map(x=>x.reason),['cooldown','running','spawn-failed']);assert.deepEqual(f.notifies,['k']);
  assert.equal(f.h.wakeContext.chains.get(cap.chainId).count,2);
  f.h.last.delete('b');f.h.running.delete('c');
  assert.deepEqual(f.fire(msg('two','a',['b','c','d','e','f','g','h']),cap.token).started,['b','c','d','e','f','g']);
  assert.equal(f.h.wakeContext.chains.get(cap.chainId).count,8);assert.equal(f.h.wakeStatus('one').paused,true);
  assert.equal(f.h.wakeStatus('two').paused,false);
  const dup=f.fire(msg('one','a',['d']),cap.token);assert.equal(dup.started.length,0);
 }finally{f.close()}
});
test('legacy implicit reply rate guard counts only eligible dispatched targets, not skipped or fanout messages',()=>{
 const f=fixture();try{
  f.h.last.set('b',Date.now());f.h.config().b.cooldownSec=60;
  const before=f.fire(msg('cool','a',['b','i','j','k'],'one',true));
  assert.deepEqual(before.started,[]);assert.equal((f.h.autoWakeEvents.get('one')||[]).length,0);
  f.h.last.delete('b');const r=f.fire(msg('fan','a',['b','c','d','e'],'one',true));
  assert.deepEqual(r.started,['b','c']);assert.deepEqual(r.blocked.map(x=>x.reason),['legacy-frequency','legacy-frequency']);
  assert.equal(f.h.autoWakeEvents.get('one').length,2);
  assert.deepEqual(f.fire(msg('manual','a',['d'],'one')).started,['d']);
 }finally{f.close()}
});
test('ChatClient forwards inherited token even if requested identity/channel changes; no env token means no header',async()=>{
 const saved=process.env.AGENT_CHAT_WAKE_TOKEN;
 const client=new ChatClient({base:'http://unused.invalid'});let captured;
 client._call=(method,route,body,headers)=>{captured={method,route,body,headers};return {}};
 try{
  process.env.AGENT_CHAT_WAKE_TOKEN='a'.repeat(64);
  await client.post({project:'other',from:'wrong',body:'@a'});assert.equal(captured.headers['x-agentchat-wake-token'],'a'.repeat(64));assert.ok(!Object.hasOwn(captured.body,'wake_id'));
  delete process.env.AGENT_CHAT_WAKE_TOKEN;await client.post({project:'one',from:'a',body:'@b'});assert.deepEqual(captured.headers,{});
 }finally{if(saved===undefined)delete process.env.AGENT_CHAT_WAKE_TOKEN;else process.env.AGENT_CHAT_WAKE_TOKEN=saved}
});
test('actual async spawn-error revokes cap without printing it (missing synthetic executable only)',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ac-r9-error-'));
 try{
  fs.writeFileSync(path.join(dir,'hooks.json'),JSON.stringify({a:{command:path.join(dir,'never-exists.exe'),cooldownSec:0}}));
  const hooks=new Hooks(dir),real=hooks._spawn.bind(hooks);
  let cap;hooks._spawn=(...args)=>{cap=args[4];return real(...args)};
  const r=hooks.fire(msg('error-root','c',['a']),{name:'one'},{kind:'unknown'},reg);
  assert.deepEqual(r,['a']);assert.ok(cap?.token);
  for(let n=0;n<100&&hooks.wakeContext.tokens.size;n++)await new Promise(r=>setTimeout(r,10));
  assert.equal(hooks.wakeContext.tokens.size,0);
  assert.equal(hooks.classifyWake(msg('error-reply','a',['b']),cap.token,reg).kind,'invalid-context');
  const log=fs.readFileSync(path.join(dir,'_hooks.log'),'utf8');assert.match(log,/revoked=spawn-error/);assert.ok(!log.includes(cap.token));
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
