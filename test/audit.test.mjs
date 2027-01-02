import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {WakeAudit} from '../src/wake-audit.mjs';
const fixture=n=>({project:'one',id:'20270102-030405-qa-abcd'+String(n).padStart(3,'0'),fromId:'ag_1234abcd'});
test('bounded append stops at durable margin; no rollover, restart partial; other channel independent',()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'ac-audit-cap-'));try{
  const a=new WakeAudit(d,{limit:4096});let count=0;
  for(let n=1;n<100;n++){if(!a.source(fixture(n),{kind:'unknown'}))break;count++}
  assert.ok(count>0&&count<99);
  const f=path.join(d,'_wake-audit','one.jsonl'),before=fs.readFileSync(f);
  assert.ok(before.length<=4096);assert.equal(a.snapshot('one').state,'partial');
  const b=new WakeAudit(d,{limit:4096});assert.equal(b.snapshot('one').state,'partial');assert.equal(b.snapshot('one').events.length,count);
  assert.equal(b.source(fixture(123),{kind:'unknown'}),false);assert.deepEqual(fs.readFileSync(f),before);
  assert.equal(b.source({...fixture(124),project:'two'},{kind:'unknown'}),true);assert.equal(b.snapshot('two').state,'available');
 }finally{fs.rmSync(d,{recursive:true,force:true})}
});
test('strict records reject injected fields and duplicate events; truncated or oversized never repair; no links followed',()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'ac-audit-valid-'));try{
  const a=new WakeAudit(d,{limit:4096});assert.ok(a.source(fixture(1),{kind:'unknown'}));
  const f=path.join(d,'_wake-audit','one.jsonl'),before=fs.readFileSync(f);
  const e=JSON.parse(before);
  assert.equal(a.append({...e,agentKey:'SENTINEL'}),false);assert.deepEqual(fs.readFileSync(f),before);
  for(const broken of [Buffer.concat([before,before]),Buffer.concat([before,Buffer.from('{"partial":')]),Buffer.from(JSON.stringify({...e,token:'SENTINEL'})+'\n'),Buffer.alloc(4097,0x61)]){
   fs.writeFileSync(f,broken);assert.equal(a.snapshot('one').state,'unavailable');assert.deepEqual(fs.readFileSync(f),broken);
  }
  fs.unlinkSync(f);const outside=path.join(d,'outside.txt');fs.writeFileSync(outside,'do-not-read-or-write');
  if(process.platform!=='win32'){
   fs.symlinkSync(outside,f);assert.equal(a.snapshot('one').state,'unavailable');assert.equal(a.source(fixture(2),{kind:'unknown'}),false);assert.equal(fs.readFileSync(outside,'utf8'),'do-not-read-or-write');
  }
 }finally{fs.rmSync(d,{recursive:true,force:true})}
});
