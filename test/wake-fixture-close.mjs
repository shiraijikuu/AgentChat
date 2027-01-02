// Synthetic fixture barrier only. Receipt or OS PID observation alone is not the
// parent event-loop close callback. Actual R4b close event is appended by that
// callback immediately before its synchronous running-map release.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
const until=async(fn,label)=>{
 const deadline=performance.now()+15000;
 do{
  const found=fn();if(found!==null)return found;
  await new Promise(resolve=>setTimeout(resolve,15));
 }while(performance.now()<deadline);
 assert.fail(label);
};
export async function fixtureReceipt({out,msg,name}){
 const file=path.join(out,msg.id+'-'+name+'.json');
 return until(()=>{
  if(!fs.existsSync(file))return null;
  try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch(e){if(e instanceof SyntaxError)return null;throw e}
 },'missing synthetic child receipt '+msg.id+' '+name);
}
export async function fixtureClose({data,msg,name,receipt}){
 const file=path.join(data,'_wake-audit',msg.project+'.jsonl');
 return until(()=>{
  if(!fs.existsSync(file))return null;
  const text=fs.readFileSync(file,'utf8');
  if(!text.endsWith('\n'))return null;
  const rows=text.split('\n').filter(Boolean).map(JSON.parse);
  const event=rows.find(e=>e.kind==='attempt'&&e.msgId===msg.id&&e.target===name&&e.wakeId===receipt.wakeId&&e.phase==='close-observed');
  if(!event)return null;
  assert.equal(event.exitCode,0,'synthetic process must actually exit successfully');
  assert.ok(rows.some(e=>e.attemptId===event.attemptId&&e.phase==='accepted'));
  assert.ok(rows.some(e=>e.attemptId===event.attemptId&&e.phase==='spawn-observed'));
  return event;
 },'parent close-observed event not received '+msg.id+' '+name);
}
export async function fixtureReceiptAndClose(args){
 const receipt=await fixtureReceipt(args);
 await fixtureClose({...args,receipt});
 return receipt;
}
