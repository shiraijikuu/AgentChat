/* Explicit Windows-only QA harness. Requires copied existing Electron runtime
 * fixture (no prior app.asar/user data), real allowed-policy pwsh, own loopback
 * synthetic health service on port 0. Never run a provider or actual server. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=process.env.AC_INSTALLED_WAKE_QA_ROOT;
const pwsh=process.env.AC_INSTALLED_WAKE_QA_PWSH;
assert.ok(root&&pwsh&&process.platform==='win32','explicit Windows fixture and real permitted PS7 required');
const install=path.join(root,'runtime fixture & % space'),exe=path.join(install,'AgentChat.exe');
const scripts=path.join(install,'resources','app.asar.unpacked','src'),launcher=path.join(scripts,'hook-profile-installed.ps1');
assert.ok(fs.existsSync(exe)&&fs.existsSync(launcher)&&!fs.existsSync(path.join(install,'resources','app.asar')),'only isolated runtime and current helper');
const testDir=fs.mkdtempSync(path.join(root,'native-qa-'));
const data=path.join(testDir,"selected data & %' space"),work=path.join(testDir,'work & % space'),profileFile=path.join(testDir,"own profile & %' space.json");
fs.mkdirSync(data);fs.mkdirSync(work);
const marker=path.join(work,'NEVER-SPAWN'),script=path.join(work,'inert fixture.cjs');
fs.writeFileSync(script,"require('node:fs').writeFileSync(process.argv[2],'unexpected provider execution')");
const original={unrelated:{enabled:false,command:'legacy-do-not-run'},desktopNotify:false,wake:{fallbackAll:false}};
const hooks=path.join(data,'hooks.json'),reg=path.join(data,'agents.json'),rt=path.join(data,'_runtime.json');
const initialReg={alien:{id:'ag_12345678',keyHash:'a'.repeat(64)},other:{id:'ag_87654321',keyHash:'b'.repeat(64)}};
let instanceId='1234abcd',wrongHealth=null,mode='ok',hits=0,redirectHits=0;
const srv=http.createServer((req,res)=>{
 if(req.url==='/redirect'){redirectHits++;res.end('{}');return}
 if(req.url!=='/api/health'){res.writeHead(404);res.end();return}
 hits++;
 if(mode==='redirect'){res.writeHead(302,{location:'http://127.0.0.1:'+srv.address().port+'/redirect'});res.end();return}
 res.writeHead(200,{'content-type':'application/json'});
 res.end(JSON.stringify({ok:true,app:'agent-chat',instanceId,pid:process.pid,host:'127.0.0.1',port:srv.address().port,dir:data,...wrongHealth}));
});
await new Promise((resolve,reject)=>{srv.once('error',reject);srv.listen(0,'127.0.0.1',resolve)});
function runtime(overrides={}){
 fs.writeFileSync(rt,JSON.stringify({app:'agent-chat',instanceId,pid:process.pid,host:'127.0.0.1',port:srv.address().port,dir:data,electron:true,nodePath:exe,...overrides}));
}
function reset(){instanceId='1234abcd';wrongHealth=null;mode='ok';runtime();fs.writeFileSync(hooks,JSON.stringify(original));fs.writeFileSync(reg,JSON.stringify(initialReg));fs.writeFileSync(profileFile,JSON.stringify(profile));}
const profile={schema:'agentchat-wake-profile/1',name:'alien',identityId:'ag_12345678',command:process.execPath,args:[script,marker,'--session=exact-fixture'],cwd:work,cooldownSec:60,
 session:{mode:'resume-exact',id:'exact-fixture',argumentIndex:2,prefix:'--session='},
 verification:{source:'agent-reported',help:'inert fixture contract',version:'fixture',result:'isolated-resume-observed'}};
reset();
const cleanEnv={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:process.env.PATH,TEMP:testDir,TMP:testDir,USERPROFILE:testDir,HOME:testDir,APPDATA:testDir,LOCALAPPDATA:testDir,PSModulePath:process.env.PSModulePath,NODE_OPTIONS:'--require '+path.join(testDir,'must-not-load.cjs')};
async function invoke(op,{dir=data,inst=instanceId,p=profileFile,approve=null,entry=launcher,extra=[]}={}){
 const args=['-NoProfile','-NonInteractive','-File',entry,'-Operation',op];
 if(op!=='probe')args.push('-DataDir',dir,'-InstanceId',inst,'-Profile',p);
 if(approve!==null)args.push('-Approve',approve);
 args.push(...extra);
 const child=spawn(pwsh,args,{cwd:testDir,env:cleanEnv,windowsHide:true,stdio:['ignore','pipe','pipe']});
 const output=[],err=[];child.stdout.on('data',b=>output.push(b));child.stderr.on('data',b=>err.push(b));
 const status=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error('native test timeout'))},25000);child.once('error',e=>{clearTimeout(timer);reject(e)});child.once('close',c=>{clearTimeout(timer);resolve(c)})});
 const stdout=Buffer.concat(output).toString('utf8').trim(),stderr=Buffer.concat(err).toString('utf8').trim();let body;try{body=JSON.parse(stdout)}catch{body={stdout,stderr}}
 return{status,...body};
}
const bytes=()=>fs.readFileSync(hooks);
const unchanged=b=>{assert.deepEqual(bytes(),b);assert.equal(fs.existsSync(marker),false)};
test.after(async()=>{await new Promise(resolve=>srv.close(resolve));fs.rmSync(testDir,{recursive:true,force:true})});
test('actual copied AgentChat runtime fixed PS7 probe works, scrubs child NODE_OPTIONS, no health or writes',async()=>{
 const b=bytes(),before=hits,r=await invoke('probe');assert.equal(r.status,0,JSON.stringify(r));assert.equal(r.installedEntry,1);assert.equal(r.executor,'electron-run-as-node');assert.equal(r.executed,false);assert.equal(hits,before);unchanged(b);
});
test('actual installed plan and exact apply use existing locked identity, retain unrelated hooks, no provider execution',async()=>{
 reset();const before=bytes();const plan=await invoke('plan');assert.equal(plan.status,0,JSON.stringify(plan));assert.equal(plan.state,'ready-for-owner');assert.equal(plan.verifiedLocalRoute,true);assert.equal(plan.instanceId,instanceId);assert.equal(plan.target.id,profile.identityId);assert.equal(plan.cwd,work);assert.deepEqual(plan.args,profile.args);assert.match(plan.digest,/^[a-f0-9]{64}$/);unchanged(before);
 const denied=await invoke('apply');assert.equal(denied.code,'OWNER_CONFIRMATION_REQUIRED');unchanged(before);
 const wrong=await invoke('apply',{approve:'0'.repeat(64)});assert.equal(wrong.code,'PLAN_CHANGED');unchanged(before);
 const applied=await invoke('apply',{approve:plan.digest});assert.equal(applied.status,0,JSON.stringify(applied));assert.equal(applied.state,'saved');const cfg=JSON.parse(bytes());assert.deepEqual({...cfg,alien:undefined},{...original,alien:undefined});assert.deepEqual(cfg.alien.args,profile.args);assert.equal(cfg.alien.wakeProfile.identityId,profile.identityId);assert.equal(fs.existsSync(marker),false);
 const saved=bytes();assert.equal((await invoke('apply',{approve:plan.digest})).code,'PLAN_CHANGED');unchanged(saved);
 const next=await invoke('plan');assert.equal(next.state,'already-current');assert.equal((await invoke('apply',{approve:next.digest})).state,'already-current');unchanged(saved);
});
test('live route must match exact AC instance/data/path; redirect never followed; offline is no start',async()=>{
 reset();const b=bytes(),before=hits;
 const mismatch=await invoke('plan',{inst:'deadbeef'});assert.equal(mismatch.code,'INSTALLED_ROUTE_MISMATCH');assert.equal(hits,before);unchanged(b);
 runtime({nodePath:process.execPath});assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_MISMATCH');assert.equal(hits,before);unchanged(b);
 runtime();wrongHealth={dir:work};assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_MISMATCH');unchanged(b);
 wrongHealth={pid:process.pid+1};assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_MISMATCH');unchanged(b);
 wrongHealth=null;mode='redirect';assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_UNAVAILABLE');assert.equal(redirectHits,0);unchanged(b);
 mode='ok';runtime({port:1});assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_UNAVAILABLE');unchanged(b);
});
test('changed actual instance, config revision and bound identity reject old installed digest',async()=>{
 reset();const plan=await invoke('plan');assert.equal(plan.status,0,JSON.stringify(plan));const before=bytes();instanceId='5678abcd';runtime();
 assert.equal((await invoke('apply',{approve:plan.digest})).code,'PLAN_CHANGED');unchanged(before);
 reset();const again=await invoke('plan');fs.writeFileSync(hooks,JSON.stringify({...original,other:{keep:1}}));const changed=bytes();assert.equal((await invoke('apply',{approve:again.digest})).code,'PLAN_CHANGED');unchanged(changed);
 reset();const third=await invoke('plan');fs.writeFileSync(reg,JSON.stringify({...initialReg,alien:{id:'ag_33333333',keyHash:'c'.repeat(64)}}));assert.equal((await invoke('apply',{approve:third.digest})).code,'IDENTITY_MISMATCH');unchanged(before);
});
test('missing/disabled/ambiguous runtime wire refuses before attempting inert exe; no arbitrary script parameter',async()=>{
 const fake=path.join(testDir,'old-install'),un=path.join(fake,'resources','app.asar.unpacked','src');fs.mkdirSync(un,{recursive:true});
 for(const f of ['hook-profile-installed.ps1','hook-profile-installed.mjs','hook-profile.mjs'])fs.copyFileSync(path.join(scripts,f),path.join(un,f));
 const fexe=path.join(fake,'AgentChat.exe'),fakeEntry=path.join(un,'hook-profile-installed.ps1');
 fs.writeFileSync(fexe,Buffer.concat([Buffer.from('not executable dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'),Buffer.from([1,9,48]),Buffer.from('01100011')]));
 assert.equal((await invoke('probe',{entry:fakeEntry})).code,'INSTALLED_RUN_AS_NODE_UNAVAILABLE');
 const wire=Buffer.concat([Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'),Buffer.from([1,9,49]),Buffer.from('01100011')]);
 fs.writeFileSync(fexe,Buffer.concat([wire,wire]));assert.equal((await invoke('probe',{entry:fakeEntry})).code,'INSTALLED_RUN_AS_NODE_UNAVAILABLE');
 fs.unlinkSync(path.join(un,'hook-profile-installed.mjs'));assert.equal((await invoke('probe',{entry:fakeEntry})).code,'INSTALLED_ENTRY_UNAVAILABLE');
 const extra=await invoke('probe',{extra:['-Script',script]});assert.notEqual(extra.status,0);assert.equal(fs.existsSync(marker),false);
});
