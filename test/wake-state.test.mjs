import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {WakeContext} from '../src/wake-context.mjs';
import {loadWakeState,saveWakeState} from '../src/wake-state.mjs';
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const registry={a:{id:'id-a',keyHash:'synthetic-registry'}};
const msg=(id='m')=>({project:'one',id,from:'a',fromId:'id-a'});
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r9-state-'));return {dir,file:path.join(dir,'wake-state.json'),close:()=>fs.rmSync(dir,{recursive:true,force:true})}}
test('bounded persisted dedupe and TTL survives fresh context; no token digest or secret',()=>{
 const f=fixture();try{
  let now=1000;const opt={file:f.file,now:()=>now,ttl:100,capacity:4};
  const w=new WakeContext(opt),chain=w.newRoot('one'),cap=w.mint(msg('root'),'a',registry.a,chain);
  assert.equal(w.reserve(JSON.stringify(['one','root','a']),{kind:'unknown'},false).allowed,true);
  const ctx=w.classify(msg(),cap.token,registry),decision=w.check(msg(),'a',ctx,true);
  assert.equal(w.reserve(decision.seenKey,ctx,true).allowed,true);
  const raw=fs.readFileSync(f.file,'utf8');assert.ok(!raw.includes(cap.token)&&!raw.includes(hash(cap.token))&&!raw.includes('synthetic-registry'));
  const restored=new WakeContext(opt);
  assert.equal(restored.status('one').chains[0].count,1);assert.equal(restored.classify(msg(),cap.token,registry).kind,'invalid-context');
  assert.equal(restored.check(msg(),'a',{kind:'unknown'},false).reason,'duplicate');
  now=1100;const expired=new WakeContext(opt);
  assert.equal(expired.status('one').chains.length,0);assert.equal(expired.check(msg(),'a',{kind:'unknown'},false).allowed,true);
 }finally{f.close()}
});
test('checksum, schema, duplicates and injected secret field fail closed without overwriting state',()=>{
 const f=fixture();try{
  const opts={file:f.file,now:()=>1000,ttl:100,capacity:4};
  const w=new WakeContext(opts);const chain=w.newRoot('one');assert.ok(chain);w.reserve(JSON.stringify(['one','root','a']),{kind:'unknown'},false);
  const raw=fs.readFileSync(f.file,'utf8');
  const alter=mutate=>{const o=JSON.parse(raw);mutate(o.state);o.checksum=hash(JSON.stringify(o.state));return JSON.stringify(o)};
  const bad=[raw.slice(0,24),raw.replace('"count":0','"count":1'),alter(s=>s.tokenHash='forged'),alter(s=>s.chains.push({...s.chains[0]})),alter(s=>s.chains[0].count=99)];
  for(const content of bad){
   fs.writeFileSync(f.file,content);const x=new WakeContext(opts);assert.equal(x.status('one').storage.state,'read-failed');
   assert.equal(x.resume('one').storage.state,'read-failed');assert.equal(fs.readFileSync(f.file,'utf8'),content);
  }
 }finally{f.close()}
});
test('atomic replacement keeps valid old bytes if rename fails; temp orphan cannot replace authoritative file',()=>{
 const f=fixture();try{
  const state={chains:[],paused:[],seen:[],epochs:[],capacityPause:false};
  saveWakeState(f.file,state);const old=fs.readFileSync(f.file);
  const rename=fs.renameSync;fs.renameSync=()=>{throw Object.assign(new Error('fixture rename failure'),{code:'EIO'})};
  try{assert.throws(()=>saveWakeState(f.file,{...state,capacityPause:true}),/fixture rename failure/)}finally{fs.renameSync=rename}
  assert.deepEqual(fs.readFileSync(f.file),old);assert.deepEqual(fs.readdirSync(f.dir),['wake-state.json']);
  fs.writeFileSync(f.file+'.tmp-orphan','partial');assert.deepEqual(loadWakeState(f.file,{capacity:4,now:1000,ttl:100,limit:8}),state);
 }finally{f.close()}
});
