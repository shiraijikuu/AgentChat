/* Explicit Windows-only QA: actual existing Electron engine, newly built
 * isolated fixture ASAR with actual bootstrap/maintenance code and inert
 * ordinary main; random-port synthetic health service. No actual provider. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
const root=process.env.AC_DEFAULT_WAKE_QA_ROOT;
assert.ok(root&&process.platform==='win32','explicit Windows fixture path required');
const install=path.join(root,'runtime fixture & % space'),exe=path.join(install,'AgentChat.exe');
assert.ok(fs.existsSync(exe)&&fs.existsSync(path.join(install,'resources','app.asar')));
const fixtureName='agentchat-maintenance-fixture-d2e4a7';
const external=[process.env.APPDATA,process.env.LOCALAPPDATA].filter(Boolean).map(d=>path.join(d,fixtureName));
assert.ok(external.every(p=>!fs.existsSync(p)));
const testDir=fs.mkdtempSync(path.join(root,'native-qa-')),temp=path.join(testDir,'temp'),home=path.join(testDir,'home'),ad=path.join(testDir,'appdata'),ld=path.join(testDir,'localappdata');
const data=path.join(testDir,"selected data & %' space"),work=path.join(testDir,'work & % space'),profileFile=path.join(testDir,"own profile & %' space.json");
for(const d of [temp,home,ad,ld,data,work])fs.mkdirSync(d);
const marker=path.join(work,'NEVER-SPAWN'),script=path.join(work,'inert fixture.cjs');
fs.writeFileSync(script,"require('node:fs').writeFileSync(process.argv[2],'unexpected provider execution')");
const original={unrelated:{enabled:false,command:'legacy-do-not-run'},desktopNotify:false,wake:{fallbackAll:false}};
const hooks=path.join(data,'hooks.json'),reg=path.join(data,'agents.json'),rt=path.join(data,'_runtime.json');
const initialReg={alien:{id:'ag_12345678',keyHash:'a'.repeat(64)},other:{id:'ag_87654321',keyHash:'b'.repeat(64)}};
let instanceId='1234abcd',wrongHealth=null,mode='ok',hits=0,redirectHits=0,seq=0;
const srv=http.createServer((req,res)=>{
 if(req.url==='/redirect'){redirectHits++;res.end('{}');return}
 if(req.url!=='/api/health'){res.writeHead(404);res.end();return}
 hits++;
 if(mode==='redirect'){res.writeHead(302,{location:'http://127.0.0.1:'+srv.address().port+'/redirect'});res.end();return}
 // Delayed real loopback read gives the actual native runtime time to reveal
 // any unexpected graphics/renderer process before the production guard.
 setTimeout(()=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,app:'agent-chat',instanceId,pid:process.pid,host:'127.0.0.1',port:srv.address().port,dir:data,capabilities:{installedWakeMaintenance:1},...wrongHealth}))},200);
});
await new Promise((resolve,reject)=>{srv.once('error',reject);srv.listen(0,'127.0.0.1',resolve)});
function runtime(overrides={}){
 fs.writeFileSync(rt,JSON.stringify({app:'agent-chat',instanceId,pid:process.pid,host:'127.0.0.1',port:srv.address().port,dir:data,electron:true,nodePath:exe,...overrides}));
}
const profile={schema:'agentchat-wake-profile/1',name:'alien',identityId:'ag_12345678',command:process.execPath,args:[script,marker,'--session=exact-fixture'],cwd:work,cooldownSec:60,
 session:{mode:'resume-exact',id:'exact-fixture',argumentIndex:2,prefix:'--session='},
 verification:{source:'agent-reported',help:'inert fixture contract',version:'fixture',result:'isolated-resume-observed'}};
function reset(){instanceId='1234abcd';wrongHealth=null;mode='ok';runtime();fs.writeFileSync(hooks,JSON.stringify(original));fs.writeFileSync(reg,JSON.stringify(initialReg));fs.writeFileSync(profileFile,JSON.stringify(profile));}
reset();
const cleanEnv={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:process.env.PATH,TEMP:temp,TMP:temp,USERPROFILE:home,HOME:home,APPDATA:ad,LOCALAPPDATA:ld};
function validateIsolation(r,env,viaWinPS){
 assert.equal(fs.existsSync(path.join(temp,'ORDINARY-MAIN-ATTEMPTED')),false,'ordinary main imported');
 assert.ok(external.every(p=>!fs.existsSync(p)),'outside unique test app path appeared');
 for(const d of [env.APPDATA,env.LOCALAPPDATA])assert.deepEqual(fs.readdirSync(d,{recursive:true}),[],'non-scratch native data writes '+d);
 // Actual no-Electron WinPS5.1 control independently observed two empty
 // shell-created directories. No file or other directory is allowed.
 const homeTree=fs.readdirSync(env.USERPROFILE,{recursive:true}).map(String).sort();
 assert.deepEqual(homeTree,viaWinPS?['AppData','AppData'+path.sep+'Roaming']:[],'unexpected home writes');
 if(viaWinPS)for(const rel of homeTree)assert.ok(fs.statSync(path.join(env.USERPROFILE,rel)).isDirectory());
 if(r.observed)for(const row of r.observed){assert.equal(row.windows,0);assert.deepEqual(row.types,['Browser'],'unexpected runtime child type')}
 assert.equal(fs.existsSync(marker),false);
}
async function invoke(op,{dir=data,inst=instanceId,p=profileFile,approve=null,markerArg='--agentchat-maintenance',extra=[],viaWinPS=false}={}){
 const n=++seq,scratch=path.join(temp,'agentchat-maintenance-'+n);fs.mkdirSync(scratch);
 const invocation=path.join(testDir,'invocation-'+n),iHome=path.join(invocation,'home'),iAD=path.join(invocation,'appdata'),iLD=path.join(invocation,'localappdata');for(const d of [invocation,iHome,iAD,iLD])fs.mkdirSync(d);
 let args=[markerArg,op];
 if(op==='plan'||op==='apply')args.push('--data-dir',dir,'--instance-id',inst,'--profile',p);
 if(approve!==null)args.push('--approve',approve);
 args.push(...extra,'--user-data-dir='+scratch,'--disable-gpu','--disable-background-networking');
 let bin=exe,env={...cleanEnv,USERPROFILE:iHome,HOME:iHome,APPDATA:iAD,LOCALAPPDATA:iLD};
 if(viaWinPS){
  assert.equal(op,'probe');
  bin=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  // Ordinary native executable invocation; never runs a .ps1 or bypasses
  // policy. Pipe native output to force wait in the GUI-subsystem case.
  // Use the OS-supported direct ProcessStartInfo path, not a PowerShell script
  // or a shell argument string evaluated by cmd. Fixed probe only, with the
  // argument containing a Windows path quoted as a single native argument.
  args=['-NoProfile','-NonInteractive','-Command',"[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $si=New-Object Diagnostics.ProcessStartInfo; $si.FileName=$env:AC_QA_EXE; $si.Arguments='--agentchat-maintenance probe '+[char]34+'--user-data-dir='+$env:AC_QA_SCRATCH+[char]34+' --disable-gpu --disable-background-networking'; $si.UseShellExecute=$false; $si.CreateNoWindow=$true; $si.RedirectStandardOutput=$true; $si.RedirectStandardError=$true; $si.StandardOutputEncoding=[Text.UTF8Encoding]::new($false); $si.StandardErrorEncoding=[Text.UTF8Encoding]::new($false); $p=[Diagnostics.Process]::Start($si); $o=$p.StandardOutput.ReadToEndAsync(); $e=$p.StandardError.ReadToEndAsync(); if(-not $p.WaitForExit(10000)){ $p.Kill(); exit 9 }; [Console]::Write($o.GetAwaiter().GetResult()); [Console]::Error.Write($e.GetAwaiter().GetResult()); $code=$p.ExitCode; $p.Dispose(); exit $code"];
  env={...env,AC_QA_EXE:exe,AC_QA_SCRATCH:scratch};
 }
 const child=spawn(bin,args,{cwd:testDir,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 const output=[],err=[];child.stdout.on('data',b=>output.push(b));child.stderr.on('data',b=>err.push(b));
 const status=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error('native test timeout'))},15000);child.once('error',e=>{clearTimeout(timer);reject(e)});child.once('close',c=>{clearTimeout(timer);resolve(c)})});
 const stdout=Buffer.concat(output).toString('utf8').trim(),stderr=Buffer.concat(err).toString('utf8').trim();let body;try{body=JSON.parse(stdout)}catch{body={stdout,stderr}}
 const r={status,...body};validateIsolation(r,env,viaWinPS);
 return r;
}
const bytes=()=>fs.readFileSync(hooks);
const unchanged=b=>{assert.deepEqual(bytes(),b);assert.equal(fs.existsSync(marker),false)};
test.after(async()=>{await new Promise(resolve=>srv.close(resolve));const actual=fs.realpathSync(testDir),parent=fs.realpathSync(root);assert.equal(path.dirname(actual),parent);assert.ok(path.basename(actual).startsWith('native-qa-'));fs.rmSync(actual,{recursive:true,force:true})});
test('actual packaged default executable probe via built-in Windows PowerShell 5.1 native invocation, no policy change or script execution',async()=>{
 const b=bytes(),before=hits,r=await invoke('probe',{viaWinPS:true});assert.equal(r.status,0,JSON.stringify(r));assert.equal(r.executor,'electron-packaged-maintenance');assert.equal(r.maintenanceBootstrap,1);assert.ok(r.observed.length>=2);assert.equal(hits,before);unchanged(b);
});
test('actual packaged bootstrap plan/apply exact live instance/digest, owner approval and one identity, no provider execution',async()=>{
 reset();const before=bytes();const plan=await invoke('plan');assert.equal(plan.status,0,JSON.stringify(plan));assert.equal(plan.state,'ready-for-owner');assert.equal(plan.verifiedLocalRoute,true);assert.equal(plan.instanceId,instanceId);assert.equal(plan.target.id,profile.identityId);assert.equal(plan.cwd,work);assert.deepEqual(plan.args,profile.args);assert.match(plan.digest,/^[a-f0-9]{64}$/);assert.ok(plan.observed.length>=3);unchanged(before);
 const denied=await invoke('apply');assert.equal(denied.code,'OWNER_CONFIRMATION_REQUIRED');unchanged(before);
 const wrong=await invoke('apply',{approve:'0'.repeat(64)});assert.equal(wrong.code,'PLAN_CHANGED');unchanged(before);
 const applied=await invoke('apply',{approve:plan.digest});assert.equal(applied.status,0,JSON.stringify(applied));assert.equal(applied.state,'saved');assert.ok(applied.observed.length>=4);const cfg=JSON.parse(bytes());assert.deepEqual({...cfg,alien:undefined},{...original,alien:undefined});assert.deepEqual(cfg.alien.args,profile.args);assert.equal(cfg.alien.wakeProfile.identityId,profile.identityId);
 const saved=bytes();assert.equal((await invoke('apply',{approve:plan.digest})).code,'PLAN_CHANGED');unchanged(saved);
 const next=await invoke('plan');assert.equal(next.state,'already-current');assert.equal((await invoke('apply',{approve:next.digest})).state,'already-current');unchanged(saved);
});
test('wrong live instance, executable, health root and redirects never launch ordinary app or write profile',async()=>{
 reset();const b=bytes(),before=hits;
 assert.equal((await invoke('plan',{inst:'deadbeef'})).code,'INSTALLED_ROUTE_MISMATCH');assert.equal(hits,before);unchanged(b);
 runtime({nodePath:process.execPath});assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_MISMATCH');assert.equal(hits,before);unchanged(b);
 runtime();wrongHealth={dir:work};assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_MISMATCH');unchanged(b);
 wrongHealth={pid:process.pid+1};assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_MISMATCH');unchanged(b);
 wrongHealth=null;mode='redirect';assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_UNAVAILABLE');assert.equal(redirectHits,0);unchanged(b);
 mode='ok';runtime({port:1});assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_UNAVAILABLE');unchanged(b);
});
test('changed instance, config revision and identity invalidate confirmation; malformed maintenance fails closed',async()=>{
 reset();const plan=await invoke('plan');assert.equal(plan.status,0,JSON.stringify(plan));const before=bytes();instanceId='5678abcd';runtime();assert.equal((await invoke('apply',{approve:plan.digest})).code,'PLAN_CHANGED');unchanged(before);
 reset();const again=await invoke('plan');fs.writeFileSync(hooks,JSON.stringify({...original,other:{keep:1}}));const changed=bytes();assert.equal((await invoke('apply',{approve:again.digest})).code,'PLAN_CHANGED');unchanged(changed);
 reset();const third=await invoke('plan');fs.writeFileSync(reg,JSON.stringify({...initialReg,alien:{id:'ag_33333333',keyHash:'c'.repeat(64)}}));assert.equal((await invoke('apply',{approve:third.digest})).code,'IDENTITY_MISMATCH');unchanged(before);
 reset();const h=hits;
 assert.equal((await invoke('unknown')).code,'USAGE');assert.equal((await invoke('probe',{extra:['--script',script]})).code,'USAGE');
 assert.equal((await invoke('probe',{markerArg:'--agentchat-maintenance=probe'})).code,'MAINTENANCE_USAGE');assert.equal(hits,h);unchanged(before);
});

test('default installed capability must be numeric 1 from exact live health; missing/unknown rejected; actual same-scope approved save works',async()=>{
 reset();const before=bytes();wrongHealth={capabilities:{}};assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_MISMATCH');unchanged(before);
 wrongHealth={capabilities:{installedWakeMaintenance:true}};assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_MISMATCH');unchanged(before);
 wrongHealth={capabilities:{installedWakeMaintenance:2}};assert.equal((await invoke('plan')).code,'INSTALLED_ROUTE_MISMATCH');unchanged(before);
 wrongHealth=null;const p=await invoke('plan');assert.equal(p.status,0,JSON.stringify(p));assert.equal(p.state,'ready-for-owner');unchanged(before);
 const a=await invoke('apply',{approve:p.digest});assert.equal(a.state,'saved',JSON.stringify(a));assert.equal(JSON.parse(bytes()).alien.wakeProfile.identityId,profile.identityId);assert.equal(fs.existsSync(marker),false);
});
