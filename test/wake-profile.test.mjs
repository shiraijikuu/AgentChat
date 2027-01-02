import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import { Hooks } from '../src/hooks.mjs';

// The fixture is an inert, unknown provider with an unconventional exact session flag.
// It requires an explicitly named session and records the raw argv and actual payload;
// no model, real provider, GUI, network, or user data is touched.
const cli=fileURLToPath(new URL('../src/cli.mjs',import.meta.url));
const sha='e'.repeat(64);
const name='alien',id='ag_12345678';
const hookName='hooks.json';
const managed=p=>({command:p.command,args:p.args,cwd:p.cwd,cooldownSec:p.cooldownSec,enabled:true,
 wakeProfile:{schema:p.schema,identityId:p.identityId,session:p.session,verification:p.verification}});
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ac-profile-fixture-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const data=path.join(root,'data'),work=path.join(root,'work & % space');
 fs.mkdirSync(data);fs.mkdirSync(work);
 const marker=path.join(work,'proof.json'),release=path.join(work,'release.flag'),script=path.join(work,'strange cli.cjs');
 fs.writeFileSync(script,`const fs=require('node:fs');if(process.argv[2]==='--help'){console.log('strange CLI: --select=ID selects an existing session; --inspect=ID checks exact known session; --version');process.exit(0)}if(process.argv[2]==='--version'){console.log('fixture-1');process.exit(0)}if(process.argv[2]==='--inspect=unique-42'){console.log(JSON.stringify({session:'unique-42',launchable:true,frontend:'not-required-in-fixture'}));process.exit(0)}const [marker,release,session,literal,exit]=process.argv.slice(2);if(session!=='--select=unique-42')process.exit(19);const payload=JSON.parse(fs.readFileSync(process.env.AGENT_CHAT_PAYLOAD,'utf8'));fs.appendFileSync(marker,JSON.stringify({argv:process.argv.slice(2),cwd:process.cwd(),body:payload.body,id:payload.msgId})+'\\n');console.log('synthetic provider observed');const timer=setInterval(()=>{if(fs.existsSync(release)){clearInterval(timer);process.exit(Number(exit));}},25);setTimeout(()=>{clearInterval(timer);process.exit(98)},8000).unref();`);
 const registry={[name]:{id,keyHash:sha},sender:{id:'ag_87654321',keyHash:sha},other:{id:'ag_11112222',keyHash:sha}};
 fs.writeFileSync(path.join(data,'agents.json'),JSON.stringify(registry));
 const legacy={desktopNotify:false,wake:{fallbackAll:false},legacy:{run:'legacy user-owned command',cwd:'X:/old',enabled:false},misc:{keep:42}};
 fs.writeFileSync(path.join(data,hookName),JSON.stringify(legacy));
 const profile={schema:'agentchat-wake-profile/1',name,identityId:id,command:process.execPath,args:[script,marker,release,'--select=unique-42','literal & | % ^', '0'],cwd:work,cooldownSec:0,
 session:{mode:'resume-exact',id:'unique-42',argumentIndex:3,prefix:'--select='},
 verification:{source:'agent-reported',help:'synthetic fixture has --select=ID',version:'fixture-1',result:'isolated-resume-observed'}};
 const input=path.join(root,'profile.json');
 const write=p=>fs.writeFileSync(input,JSON.stringify(p));
 write(profile);
 const read=()=>fs.readFileSync(path.join(data,hookName),'utf8');
 const config=()=>JSON.parse(read());
 const invoke=(op,...extra)=>{
  const res=spawnSync(process.execPath,[cli,'hook-profile',op,'--data-dir',data,'--profile',input,...extra],{cwd:root,encoding:'utf8',windowsHide:true,env:{...process.env,AGENT_CHAT_HOME:path.join(root,'empty'),AGENT_CHAT_DIR:data,AGENT_CHAT_AGENTS_DIR:path.join(root,'empty-agents')},timeout:4000});
  let body;try{body=JSON.parse(res.stdout)}catch{body={unparsed:res.stdout,stderr:res.stderr}};
  return {status:res.status,...body};
 };
 const msg=(n,body='@alien content & anything')=>({id:'20270102-040506-qa-abcd'+String(n).padStart(3,'0'),project:'one',from:'sender',fromId:registry.sender.id,body,mentions:[name],type:'post'});
 const wait=async(fn)=>{for(let n=0;n<200;n++){if(fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('fixture deadline')};
 return {root,data,work,script,marker,release,registry,legacy,profile,input,write,read,config,invoke,msg,wait};
}

test('managed identity mismatch blocks before process launch; invalid saved session pin blocks too',t=>{
 const f=fixture(t), hooks=new Hooks(f.data);
 const saved=managed(f.profile);saved.wakeProfile.identityId='ag_00000000';
 hooks.config=()=>({[name]:saved});let spawns=0;
 hooks._spawn=()=>{spawns++;return true};
 const receipt={blocked:[]};assert.deepEqual(hooks.fire(f.msg(1),null,{kind:'unknown'},f.registry,receipt),[]);
 assert.equal(receipt.blocked[0]?.reason,'profile-identity-mismatch');assert.equal(spawns,0);
 saved.wakeProfile.identityId=id;saved.args[3]='--select=wrong';
 const receipt2={blocked:[]};assert.deepEqual(hooks.fire(f.msg(2),null,{kind:'unknown'},f.registry,receipt2),[]);
 assert.equal(receipt2.blocked[0]?.reason,'profile-invalid');assert.equal(spawns,0);
});

test('managed live child never becomes stale merely because 15 minutes pass; legacy rule unchanged',t=>{
 const f=fixture(t), hooks=new Hooks(f.data);
 hooks.config=()=>({[name]:managed(f.profile)});
 const child={exitCode:null,signalCode:null};hooks.running.set(name,{child,at:Date.now()-16*60*1000,profile:true});
 assert.equal(hooks._isRunning(name),true);
 child.exitCode=0;assert.equal(hooks._isRunning(name),false);
 hooks.running.set(name,{child:{exitCode:null,signalCode:null},at:Date.now()-16*60*1000});
 assert.equal(hooks._isRunning(name),false);
});

// Before the new CLI entrypoint exists, this direct module import must fail with
// the expected missing feature. Do not call the legacy unknown CLI branch,
// which could start a service.
const probe=await import('../src/hook-profile.mjs').catch(e=>e);
test('self-service profile maintenance is available',()=>{assert.equal(typeof probe.runHookProfileCli,'function','profile maintenance entrypoint missing')});

test('plan is read-only; no approval/no unknown execution; exact one-agent apply is idempotent',t=>{
 assert.equal(typeof probe.runHookProfileCli,'function');
 const f=fixture(t),before=f.read();
 const plan=f.invoke('plan');assert.equal(plan.status,0,JSON.stringify(plan));assert.equal(plan.state,'ready-for-owner');assert.match(plan.digest,/^[0-9a-f]{64}$/);
 assert.equal(plan.verification,'agent-reported-not-independent');assert.equal(f.read(),before);assert.equal(fs.existsSync(f.marker),false);
 const missing=f.invoke('apply');assert.notEqual(missing.status,0);assert.equal(missing.code,'OWNER_CONFIRMATION_REQUIRED');assert.equal(f.read(),before);
 const wrong=f.invoke('apply','--approve','0'.repeat(64));assert.notEqual(wrong.status,0);assert.equal(wrong.code,'PLAN_CHANGED');assert.equal(f.read(),before);
 const applied=f.invoke('apply','--approve',plan.digest);assert.equal(applied.status,0,JSON.stringify(applied));assert.equal(applied.state,'saved');
 assert.deepEqual(f.config(),{...f.legacy,[name]:managed(f.profile)});assert.equal(fs.existsSync(f.marker),false);
 const final=f.read();const again=f.invoke('plan');assert.equal(again.state,'already-current');
 assert.equal(f.invoke('apply','--approve',again.digest).state,'already-current');assert.equal(f.read(),final);
});

test('unsupported/unknown and malformed evidence or shell profile never execute or overwrite',t=>{
 assert.equal(typeof probe.runHookProfileCli,'function');
 const f=fixture(t),before=f.read();
 const cases=[
  [{...f.profile,session:{mode:'unknown'}},'SESSION_CAPABILITY_UNKNOWN'],
  [{...f.profile,session:{mode:'constructor'}},'PROFILE_INVALID'],
  [{...f.profile,session:{mode:'unsupported'}},'SESSION_RESUME_UNSUPPORTED'],
  [{...f.profile,session:{mode:'new-only'}},'SESSION_NEW_ONLY'],
  [{...f.profile,session:{mode:'desktop-only'}},'SESSION_DESKTOP_ONLY'],
  [{...f.profile,session:{...f.profile.session,id:'wrong'}},'PROFILE_INVALID'],
  [{...f.profile,args:[...f.profile.args,'--last']},'PROFILE_INVALID'],
  [{...f.profile,run:'unknown shell command'},'PROFILE_INVALID'],
  [{...f.profile,command:'untrusted-command-name'},'PROFILE_INVALID'],
  [{...f.profile,command:path.join(f.work,'missing.exe')},'EXECUTABLE_UNAVAILABLE'],
  [{...f.profile,verification:{...f.profile.verification,result:'help-only'}},'PROFILE_TEST_REQUIRED'],
  [{...f.profile,identityId:'ag_99999999'},'IDENTITY_MISMATCH'],
  [{...f.profile,name:'wake'},'PROFILE_INVALID'],
 ];
 for(const [p,code] of cases){f.write(p);const r=f.invoke('plan');assert.notEqual(r.status,0,code);assert.equal(r.code,code,JSON.stringify(r));assert.equal(f.read(),before);assert.equal(fs.existsSync(f.marker),false)}
});

test('changes to configuration or target identity invalidate approval; corrupt input is preserved; duplicate exact session cannot be installed twice',t=>{
 assert.equal(typeof probe.runHookProfileCli,'function');
 const f=fixture(t);const a=f.invoke('plan');assert.equal(a.state,'ready-for-owner');
 fs.writeFileSync(path.join(f.data,hookName),JSON.stringify({...f.legacy,other:{keep:'new'}}));const newer=f.read();
 assert.equal(f.invoke('apply','--approve',a.digest).code,'PLAN_CHANGED');assert.equal(f.read(),newer);
 const b=f.invoke('plan');fs.writeFileSync(path.join(f.data,'agents.json'),JSON.stringify({...f.registry,[name]:{id:'ag_99999999',keyHash:sha}}));
 assert.equal(f.invoke('apply','--approve',b.digest).code,'IDENTITY_MISMATCH');assert.equal(f.read(),newer);
 fs.writeFileSync(path.join(f.data,'agents.json'),JSON.stringify(f.registry));
 fs.writeFileSync(path.join(f.data,hookName),'{broken');assert.equal(f.invoke('plan').code,'HOOKS_CONFIG_INVALID');assert.equal(f.read(),'{broken');
 fs.writeFileSync(path.join(f.data,hookName),JSON.stringify({...f.legacy,other:managed({...f.profile,identityId:f.registry.other.id})}));
 assert.equal(f.invoke('plan').code,'SESSION_ALREADY_BOUND');assert.equal(fs.existsSync(f.marker),false);
});

test('actual Hooks launches the approved unknown CLI with exact argv and payload; suppresses duplicate/running; reports close exit not task success',async t=>{
 assert.equal(typeof probe.runHookProfileCli,'function');
 const f=fixture(t);
 const probeArgs=['--help','--version','--inspect=unique-42'];
 const probes=probeArgs.map(a=>spawnSync(process.execPath,[f.script,a],{cwd:f.work,windowsHide:true,encoding:'utf8'}));
 assert.deepEqual(probes.map(r=>r.status),[0,0,0]);assert.match(probes[0].stdout,/--select=ID selects an existing session/);assert.equal(probes[1].stdout.trim(),'fixture-1');assert.equal(JSON.parse(probes[2].stdout).session,'unique-42');assert.equal(fs.existsSync(f.marker),false);
 const plan=f.invoke('plan');assert.equal(f.invoke('apply','--approve',plan.digest).state,'saved');
 const hooks=new Hooks(f.data);
 const first=f.msg(10,'@alien & | % " ; never shell-expanded');
 assert.deepEqual(hooks.fire(first,null,{kind:'unknown'},f.registry,{blocked:[]}),[name]);
 const child=hooks.running.get(name).child;
 t.after(async()=>{if(child.exitCode===null){try{child.kill()}catch{}}});
 await f.wait(()=>fs.existsSync(f.marker));
 const observed=JSON.parse(fs.readFileSync(f.marker,'utf8').trim());
 assert.deepEqual(observed.argv,f.profile.args.slice(1));assert.equal(observed.cwd,f.work);assert.equal(observed.body,first.body);assert.equal(observed.id,first.id);
 const running={blocked:[]};assert.deepEqual(hooks.fire(f.msg(11),null,{kind:'unknown'},f.registry,running),[]);assert.equal(running.blocked[0].reason,'running');
 fs.writeFileSync(f.release,'go');await f.wait(()=>!hooks.running.has(name));
 const duplicate={blocked:[]};assert.deepEqual(hooks.fire(first,null,{kind:'unknown'},f.registry,duplicate),[]);assert.equal(duplicate.blocked[0].reason,'duplicate');
 assert.equal(fs.readFileSync(f.marker,'utf8').trim().split('\n').length,1);
 const rows=hooks.audit.snapshot('one').events;assert.deepEqual(rows.map(r=>r.phase),['accepted','spawn-observed','close-observed']);assert.equal(rows.at(-1).exitCode,0);
 const failure={...f.profile,args:[...f.profile.args.slice(0,-1),'23']};f.write(failure);
 const next=f.invoke('plan');assert.equal(f.invoke('apply','--approve',next.digest).state,'saved');
 const second=f.msg(12);assert.deepEqual(hooks.fire(second,null,{kind:'unknown'},f.registry,{blocked:[]}),[name]);await f.wait(()=>!hooks.running.has(name));
 const after=hooks.audit.snapshot('one').events;assert.equal(after.at(-1).phase,'close-observed');assert.equal(after.at(-1).exitCode,23);
 assert.equal(fs.readFileSync(f.marker,'utf8').trim().split('\n').length,2);
});

test('first opt-in profile creates only hooks.json; planning alone never creates it',t=>{
 const f=fixture(t);fs.unlinkSync(path.join(f.data,hookName));
 const plan=f.invoke('plan');assert.equal(plan.state,'ready-for-owner');assert.equal(fs.existsSync(path.join(f.data,hookName)),false);
 assert.equal(f.invoke('apply','--approve',plan.digest).state,'saved');
 assert.deepEqual(f.config(),{[name]:managed(f.profile)});assert.equal(fs.existsSync(f.marker),false);
});

test('both actual generated onboarding guides ask only after ordinary access, opt-in test and exact save authorization; commands remain comments',()=>{
 const ui=fs.readFileSync(new URL('../ui/index.html',import.meta.url),'utf8');
 const start=ui.indexOf('function buildGuidePreflight('),end=ui.indexOf('// 用 DOM 填充频道选项',start);
 assert.ok(start>=0&&end>start);
 const globals={};vm.createContext(globals);vm.runInContext(ui.slice(start,end),globals);
 for(const rendered of [globals.buildHowHttpGuide('http://127.0.0.1:7777','one'),globals.buildHowCommand('http://127.0.0.1:7777','one')]){
  assert.match(rendered,/首次普通接入成功后，先问用户是否尝试配置后台自动唤醒/);
  assert.match(rendered,/关闭客户端后仍能由 AC 拉起并准确接续/);
  assert.match(rendered,/拒绝或未回答：保留原接入/);
  assert.match(rendered,/不等于授权执行未知命令或保存配置/);
  assert.match(rendered,/不绕过原 CLI 的授权/);
  assert.ok(rendered.split('\n').filter(l=>l.includes('hook-profile')).every(l=>l.startsWith('#')));
 }
 assert.match(globals.buildHowHttpGuide('http://127.0.0.1:7777','one'),/旧版或探测失败就保留普通手动/);
 assert.match(globals.buildHowCommand('http://127.0.0.1:7777','one'),/hook-profile plan/);
});
