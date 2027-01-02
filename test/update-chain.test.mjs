// Real updater source, real local bytes; no real HTTP or spawned installer.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { checkForUpdate, downloadUpdate } from '../src/update.mjs';
import {classifyInstallation} from '../electron/update-install-safety.mjs';
const main = fs.readFileSync(new URL('../electron/main.mjs', import.meta.url), 'utf8');
const start = main.indexOf('function createUpdater(');
const end = main.indexOf('\nconst gotLock', start);
assert(start > 0 && end > start);
const factoryCode = main.slice(start, end);
const create = Function('app','fs','path','buildNumber','updateCacheDir','readUpdateSource','checkForUpdate','downloadUpdate','spawn','setTimeout','verifyUpdateFile','installationMode',
  factoryCode + '\nreturn createUpdater;');
const unit = await import('../src/update.mjs');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const officialPrefix = 'https://github.com/shiraijikuu/AgentChat/releases/';
const manifestUrl = 'https://cdn.jsdelivr.net/gh/shiraijikuu/AgentChat@main/update.json';
const source = {url:manifestUrl,downloadPrefix:officialPrefix,origin:'default'};
const dataExe = Buffer.from('MZ synthetic bytes, never executable');
const dataZip = Buffer.from('PK synthetic bytes, never archive');
const publicCurrent = JSON.parse(fs.readFileSync(new URL('../update.json',import.meta.url),'utf8'));
const oldPublic = {version:'1.0.0',build:21,downloads:{
  windows:officialPrefix+'download/v1.0.0/AgentChat-1.0.0-setup.exe',
  windowsZip:officialPrefix+'download/v1.0.0/AgentChat-1.0.0-win.zip'},
  sha256:'0818ebc32c2cc741493131945f884b40101a0ba89f4a4c735713265b5049e0af',size:105735598,
  sha256Zip:'1a3b18ffa61713730bcd50e31c10556a1d3c4fbe82a8325f4bd47d1de57082a0',sizeZip:141463604};
const manifest=(build=38)=>({version:'1.1.0',build,downloads:{
  windows:officialPrefix+'download/V1.1.0/AgentChat-1.1.0-setup.exe',
  windowsZip:officialPrefix+'download/V1.1.0/AgentChat-1.1.0-win.zip'},
  sha256:sha(dataExe),size:dataExe.length,sha256Zip:sha(dataZip),sizeZip:dataZip.length});
const json = x=>new Response(JSON.stringify(x),{status:200,headers:{'content-type':'application/json'}});
const asset = x=>new Response(x,{status:200,headers:{'content-length':String(x.length)}});
const checked = (j,{localVersion='1.1.0',localBuild=37,src=source}={})=>checkForUpdate({localVersion,localBuild,source:src,fetchImpl:async()=>json(j)});
function withTemp(t){
  const p=fs.mkdtempSync(path.join(os.tmpdir(),'ac-update-test-'));
  t.after(()=>fs.rmSync(p,{recursive:true,force:true}));
  return p;
}
function fixture(t,green=false,opts={}){
  const p=withTemp(t),user=path.join(p,"user space O'Brien & 100%"),exeDir=path.join(p,"fake app O'Brien & 100%"),cache=path.join(user,'cache','updates');
  fs.mkdirSync(exeDir,{recursive:true});
  if(!green)fs.writeFileSync(path.join(exeDir,'Uninstall AgentChat.exe'),'synthetic sentinel; never run');
  let man=manifest(),bytes=green?dataZip:dataExe,checkFail=false,downloadFail=false,gate=null;
  const app={isPackaged:opts.packaged??true,getVersion:()=> '1.1.0',getPath:k=>k==='userData'?user:path.join(exeDir,'never-run.exe')};
  let network=0,quitCalls=0,spawnError;const launches=[],timers=[],callbacks=[];
  const f=create(app,fs,path,37,cache,()=>source,
    args=>checkForUpdate({...args,fetchImpl:async()=>{network++;return checkFail?new Response('not found',{status:404}):json(man)}}),
    args=>downloadUpdate({...args,fetchImpl:async()=>{network++;if(gate)await gate;if(downloadFail)throw Error('synthetic download failure');return asset(bytes)}}),
    (program,args,options)=>{launches.push({program,args,options});if(opts.spawnThrows)throw Error('stub synchronous startup failure');return{unref(){},once(event,callback){if(event==='error')spawnError=callback}}},
    (callback,ms)=>{timers.push(ms);callbacks.push(callback);return 1},
    unit.verifyUpdateFile,classifyInstallation({exeDir,isPackaged:app.isPackaged,isPortable:Boolean(process.env.PORTABLE_EXECUTABLE_DIR)}));
  const updater=f({quit:()=>{quitCalls++},backups:opts.backups||{create(){if(opts.backupFails)throw Error('synthetic backup failure');}},confirmBackupDelete:opts.confirmBackupDelete,openBackupFolder:opts.openBackupFolder,ownershipCheck(){if(opts.ownershipFails)throw Error('synthetic layout failure');return {workerGuard:'$null'};}});
  return {updater,cache,launches,timers,get network(){return network;},get quitCalls(){return quitCalls},fireSpawnError:()=>spawnError?.(Error('stub spawn failure')),fireTimers:()=>callbacks.forEach(f=>f()),setManifest:j=>{man=j},setBytes:b=>{bytes=b},failCheck:()=>{checkFail=true},failDownload:()=>{downloadFail=true},gateDownload:p=>{gate=p}};
}
async function success(x){await x.updater.check();await x.updater.download();assert.equal(x.updater.snapshot().phase,'ready');return x.updater.snapshot().file}
function assertBlocked(x){assert.throws(()=>x.updater.install());assert.equal(x.launches.length,0);assert.equal(x.timers.length,0);assert.equal(fs.existsSync(path.join(x.cache,'install-called.txt')),false);}
test('current official manifest same-version rebuild and latest; old semantic version',async()=>{
 assert.equal((await checked(publicCurrent,{localVersion:publicCurrent.version,localBuild:publicCurrent.build-1})).kind,'rebuilt');
 assert.equal((await checked(publicCurrent,{localVersion:publicCurrent.version,localBuild:publicCurrent.build})).kind,'latest');
 assert.equal((await checked(publicCurrent,{localVersion:'1.1.0',localBuild:37})).kind,publicCurrent.version==='1.1.0'?'latest':'newer');
 assert.equal((await checked(publicCurrent,{localVersion:'1.0.0',localBuild:999})).kind,'newer');
 assert.equal((await checked(oldPublic,{localVersion:'1.0.0',localBuild:20})).kind,'rebuilt');
});
for(const [label,hashKey,sizeKey] of [['setup','sha256','size'],['green','sha256Zip','sizeZip']]){
 test(label+' missing/malformed SHA cannot advertise actionable official update',async()=>{
  for(const value of [undefined,'','f00', 'g'.repeat(64)]){
   const j=manifest();j[hashKey]=value;
   assert.equal((await checked(j)).kind,'error');
  }
 });
 test(label+' missing/invalid manifest size fails',async()=>{
  for(const value of [undefined,0,-1,1.5,Infinity,true,'oops']){
   const j=manifest();j[sizeKey]=value;
   assert.equal((await checked(j)).kind,'error');
  }
 });
}
test('floating latest, wrong tag, wrong asset flavor and noncanonical paths rejected',async()=>{
 for(const url of [
  officialPrefix+'latest/download/AgentChat-1.1.0-setup.exe',
  officialPrefix+'download/V1.0.0/AgentChat-1.1.0-setup.exe',
  officialPrefix+'download/V1.1.0/AgentChat-1.1.0-win.zip',
  officialPrefix+'download/V1.1.0/../V1.1.0/AgentChat-1.1.0-setup.exe',
  officialPrefix+'download/V1.1.0/AgentChat-1.1.0-setup.exe?something=1',
  'https://github.com/example/other/releases/download/V1.1.0/AgentChat-1.1.0-setup.exe',
 ]){
  const j=manifest();j.downloads.windows=url;assert.equal((await checked(j)).kind,'error',url);
 }
});
test('invalid full version and noninteger build rejected',async()=>{
 for(const version of ['1.1.0/foo','1.1.0an','1.1','1.1.0..']){const j=manifest();j.version=version;assert.equal((await checked(j)).kind,'error');}
 for(const build of [-1,1.1,Number.MAX_SAFE_INTEGER+1,true]){const j=manifest();j.build=build;assert.equal((await checked(j)).kind,'error');}
});
test('explicit custom mirror path, legacy alias, valid digest/size; no cross-prefix or omission',async()=>{
 const src={url:'https://fixture.invalid/updates/manifest',downloadPrefix:'https://fixture.invalid/updates',origin:'env'};
 const j={version:'1.1.0',build:38,download_url:'https://fixture.invalid/updates/setup?token=synthetic',sha256:sha(dataExe),size:dataExe.length};
 assert.equal((await checked(j,{src})).kind,'rebuilt');
 for(const url of ['https://fixture.invalid.evil/updates/setup','https://fixture.invalid/updates-else/setup','https://fixture.invalid/updates/../setup']){
  assert.equal((await checked({...j,download_url:url},{src})).kind,'error');
 }
 assert.equal((await checked({...j,sha256:''},{src})).kind,'error');
 // Existing configured sources without a prefix retain the GitHub-only fallback.
 const noPrefix={url:'https://fixture.invalid/update.json',origin:'env'};
 assert.equal((await checked(manifest(),{src:noPrefix})).kind,'rebuilt');
 assert.equal((await checked(j,{src:noPrefix})).kind,'error');
});
test('download primitive rejects absent/bad SHA before network; mismatches clean part',async(t)=>{
 const p=withTemp(t),dest=path.join(p,'fixture.bin');let fetches=0;
 for(const expectedSha256 of [undefined,'bad']){
  await assert.rejects(downloadUpdate({url:'https://fixture.invalid/a',dest,expectedSha256,expectedSize:dataExe.length,fetchImpl:async()=>{fetches++;return asset(dataExe)}}));
 }
 assert.equal(fetches,0);
 await assert.rejects(downloadUpdate({url:'https://fixture.invalid/a',dest,expectedSha256:'0'.repeat(64),expectedSize:dataExe.length,fetchImpl:async()=>asset(dataExe)}));
 assert.deepEqual(fs.readdirSync(p),[]);
});
test('matching SHA wrong type and incorrect declared size reject; no final/partial',async(t)=>{
 const p=withTemp(t),dest=path.join(p,'fixture.bin');
 const non=Buffer.from('not expected type');
 await assert.rejects(downloadUpdate({url:'https://fixture.invalid/a',dest,expectedSha256:sha(non),expectedSize:non.length,fetchImpl:async()=>asset(non)}));
 for(const size of [dataExe.length-1,dataExe.length+1]){
  await assert.rejects(downloadUpdate({url:'https://fixture.invalid/a',dest,expectedSha256:sha(dataExe),expectedSize:size,fetchImpl:async()=>asset(dataExe)}));
 }
 assert.deepEqual(fs.readdirSync(p),[]);
});
for(const green of [false,true]){
 const label=green?'green':'setup';
 test(label+' initial bad checksum/size/magic cannot spawn',async(t)=>{
  const f=fixture(t,green),j=manifest();j.sha256='0'.repeat(64);j.sha256Zip='0'.repeat(64);f.setManifest(j);
  await f.updater.check();await assert.rejects(f.updater.download());assertBlocked(f);
  const g=fixture(t,green),k=manifest();k.size=999;k.sizeZip=999;g.setManifest(k);
  await g.updater.check();await assert.rejects(g.updater.download());assertBlocked(g);
 });
 test(label+' failed new checksum after verified prior download clears old file state',async(t)=>{
  const f=fixture(t,green),old=await success(f);
  const j=manifest(39);j.sha256='0'.repeat(64);j.sha256Zip='0'.repeat(64);f.setManifest(j);
  await f.updater.check();await assert.rejects(f.updater.download());
  assert.equal(f.updater.snapshot().phase,'error');assert.equal(f.updater.snapshot().file,'');assertBlocked(f);
  assert.equal(fs.existsSync(old),true,'old cache is not deleted indiscriminately');
 });
 test(label+' new check failure and changed manifest invalidate old ready',async(t)=>{
  const f=fixture(t,green);await success(f);f.failCheck();assert.equal((await f.updater.check()).phase,'error');assertBlocked(f);
  const g=fixture(t,green);await success(g);g.setManifest(manifest(39));assert.equal((await g.updater.check()).file,'');assertBlocked(g);
 });
 test(label+' update no longer available or checksum altered after download never installs',async(t)=>{
  const f=fixture(t,green);await success(f);f.setManifest(manifest(37));await f.updater.check();assertBlocked(f);
  const g=fixture(t,green);const file=await success(g);const altered=fs.readFileSync(file);altered[altered.length-1]^=1;fs.writeFileSync(file,altered);assertBlocked(g);
  const h=fixture(t,green);const file2=await success(h);fs.unlinkSync(file2);assertBlocked(h);
 });
 test(label+' real verified ready respects safe install policy, checks type/size/digest, never duplicate',async(t)=>{
  const f=fixture(t,green);await success(f);
  if(green){assert.equal(f.updater.snapshot().canInstall,false);assertBlocked(f);return;}
  assert.equal(f.updater.install().ok,true);
  assert.equal(f.launches.length,1);assert.deepEqual(f.timers,[3000]);
  assert.throws(()=>f.updater.install());assert.equal(f.launches.length,1);
  const launch=f.launches[0];
  assert.equal(launch.program,'powershell.exe');
  assert.deepEqual(launch.args.slice(0,3),['-NoProfile','-NonInteractive','-EncodedCommand']);
  assert.equal(launch.args.length,4);
  assert.deepEqual(launch.options,{detached:true,stdio:'ignore',windowsHide:true});
  const script=Buffer.from(launch.args[3],'base64').toString('utf16le');
  assert.equal(Buffer.from(script,'utf16le').toString('base64'),launch.args[3]);
  assert(script.includes("O''Brien & 100%"));
  assert(script.includes('ComputeHash($stream)'));
  assert(!script.includes('Expand-Archive'));
  assert(script.includes('ExitCode'));
 });
 test(label+' newer remote cannot race in-progress verified download; duplicate download/install blocked',async(t)=>{
  const f=fixture(t,green);await f.updater.check();
  let release;const gate=new Promise(resolve=>{release=resolve});
  f.gateDownload(gate);const pending=f.updater.download();
  assert.equal(f.updater.snapshot().phase,'downloading');
  f.setManifest(manifest(39));const check=await f.updater.check();
  assert.equal(check.phase,'downloading');assert.equal(check.remote.build,38);
  await assert.rejects(f.updater.download());assertBlocked(f);
  release();await pending;
  assert.equal(f.updater.snapshot().remote.build,38);
  assert.equal(f.updater.snapshot().phase,'ready');
  await f.updater.check();assert.equal(f.updater.snapshot().remote.build,39);assertBlocked(f);
 });
}
test('explicit download failure after prior success invalidates ready without deleting cache',async(t)=>{
 const f=fixture(t);const old=await success(f);f.failDownload();
 await assert.rejects(f.updater.download());assert.equal(f.updater.snapshot().file,'');assertBlocked(f);assert(fs.existsSync(old));
});

test('local actual API respects B-R1 boundary; legitimate install still requires verified ready',async(t)=>{
  const p=withTemp(t);
  process.env.AGENT_CHAT_HOME=path.join(p,'home');
  process.env.AGENT_CHAT_AGENTS_DIR=path.join(p,'agents');
  const {startServer}=await import('../src/server.mjs');
  const f=fixture(t);
  const srv=await startServer({dir:path.join(p,'chat'),port:0,reuse:false,updater:f.updater});
  const root='http://127.0.0.1:'+srv.port;
  const call=(route,method='GET',headers={},body)=>fetch(root+route,{method,headers,body});
  const headers={origin:root,'content-type':'application/json'};
  try{
    const checked=await call('/api/update?check=1');assert.equal(checked.status,200);
    const downloaded=await call('/api/update/download','POST',headers,'{}');assert.equal(downloaded.status,200);
    const j=manifest(39);j.sha256='0'.repeat(64);f.setManifest(j);
    assert.equal((await call('/api/update?check=1')).status,200);
    const bad=await call('/api/update/download','POST',headers,'{}');assert.equal(bad.status,400);
    const state=(await bad.json()).state;assert.equal(state.file,'');assert.equal(state.phase,'error');
    assert.equal((await call('/api/update/install','POST',{...headers,origin:'https://fixture.invalid'},'{}')).status,403);
    assert.equal((await call('/api/update/install','POST',{origin:root,'content-type':'text/plain'},'{}')).status,415);
    assert.equal((await call('/api/update/install','POST',headers,'{}')).status,400);
    assert.equal(f.launches.length,0);
  }finally{await srv.close();}
});
test('packaging manifest generator requires both per-run artifacts, uses matching tag digests and does not modify input',async(t)=>{
  const {buildUpdateManifest}=await import('../scripts/update-manifest.mjs');
  const p=withTemp(t),setup='AgentChat-1.2.0-setup.exe',green='AgentChat-1.2.0-win.zip';
  const old=structuredClone(publicCurrent),before=JSON.stringify(old);
  fs.writeFileSync(path.join(p,setup),dataExe);fs.writeFileSync(path.join(p,green),dataZip);
  const args={manifest:old,releaseDir:p,version:'1.2.0',build:1};
  await assert.rejects(buildUpdateManifest({...args,copied:[setup]})); // stale zip exists but cannot populate manifest
  await assert.rejects(buildUpdateManifest({...args,copied:[green]})); // stale setup
  fs.writeFileSync(path.join(p,green),'bad');
  await assert.rejects(buildUpdateManifest({...args,copied:[setup,green]}));
  fs.writeFileSync(path.join(p,green),dataZip);
  const result=await buildUpdateManifest({...args,copied:[setup,green]});
  assert.equal(result.downloads.windows,officialPrefix+'download/V1.2.0/'+setup);
  assert.equal(result.downloads.windowsZip,officialPrefix+'download/V1.2.0/'+green);
  assert.equal(result.sha256,sha(dataExe));assert.equal(result.sha256Zip,sha(dataZip));
  assert.equal(result.size,dataExe.length);assert.equal(result.sizeZip,dataZip.length);
  assert.equal(JSON.stringify(old),before);
});

test('unsafe install layout prevents installer startup',async(t)=>{const f=fixture(t,false,{ownershipFails:true});await success(f);assertBlocked(f)});
test('backup failure prevents installer startup',async(t)=>{const f=fixture(t,false,{backupFails:true});await success(f);assertBlocked(f)});
test('spawn error does not quit the application or permit stale installation',async(t)=>{
 const f=fixture(t);await success(f);assert.equal(f.updater.install().ok,true);
 f.fireSpawnError();f.fireTimers();assert.equal(f.quitCalls,0);
 assert.equal(f.updater.snapshot().phase,'error');assert.equal(f.updater.snapshot().file,'');
 assert.throws(()=>f.updater.install());assert.equal(f.launches.length,1);
});

test('synchronous worker startup failure clears readiness and schedules no quit',async(t)=>{
 const f=fixture(t,false,{spawnThrows:true});await success(f);
 assert.throws(()=>f.updater.install(),/startup failure/);
 assert.equal(f.launches.length,1);assert.equal(f.updater.snapshot().phase,'error');
 assert.equal(f.updater.snapshot().file,'');assert.equal(f.timers.length,0);
 f.fireTimers();assert.equal(f.quitCalls,0);assert.throws(()=>f.updater.install());
 assert.equal(f.launches.length,1);
});
test('actual backup settings HTTP lists metadata, opens known folder, and requires native confirmation',async t=>{
 const p=withTemp(t),dataDir=path.join(p,'chat'),rootDir=path.join(p,'backups');
 process.env.AGENT_CHAT_HOME=path.join(p,'home');process.env.AGENT_CHAT_AGENTS_DIR=path.join(p,'agents');
 const {createUpdateBackups}=await import('../electron/update-backup.mjs'),{startServer}=await import('../src/server.mjs');
 fs.mkdirSync(dataDir);fs.writeFileSync(path.join(dataDir,'fixture.jsonl'),'test-private-key-never-in-api');
 const b=createUpdateBackups({root:rootDir,dataDir,version:'1.1.0'});
 let approved=false,confirmations=0,opened='';
 const f=fixture(t,false,{backups:b,confirmBackupDelete:async()=>{confirmations++;return approved;},openBackupFolder:async folder=>{opened=folder;}});
 const srv=await startServer({dir:dataDir,port:0,reuse:false,updater:f.updater});
 const root='http://127.0.0.1:'+srv.port, headers={origin:root,'content-type':'application/json'};
 const call=(route,body,override={})=>fetch(root+'/api/update/backups'+route,{method:body===undefined?'GET':'POST',headers:{...headers,...override},...(body===undefined?{}:{body:JSON.stringify(body)})});
 try{
  let r=await call('');assert.equal(r.status,200);assert.equal((await r.json()).items.length,0);
  assert.equal((await call('/create',{}, {origin:'https://fixture.invalid'})).status,403);
  r=await call('/create',{});assert.equal(r.status,200);const id=(await r.json()).id;
  r=await call('');const text=await r.text();assert.ok(!text.includes('test-private-key'));const item=JSON.parse(text).items[0];assert.deepEqual(Object.keys(item).sort(),['date','id','size','version']);
  assert.equal((await call('/open',{id:'../chat'})).status,400);assert.equal(opened,'');
  assert.equal((await call('/open',{id})).status,200);assert.equal(opened,path.join(rootDir,id));
  assert.equal((await call('/delete',{id:'../chat'})).status,400);assert.equal(confirmations,0);
  r=await call('/delete',{id});assert.equal((await r.json()).cancelled,true);assert.ok(fs.existsSync(opened));
  approved=true;r=await call('/delete',{id});assert.equal((await r.json()).ok,true);assert.ok(!fs.existsSync(opened));assert.equal(confirmations,2);
  assert.ok(fs.existsSync(path.join(dataDir,'fixture.jsonl')));
 }finally{await srv.close();}
});
