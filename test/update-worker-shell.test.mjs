// Windows-only standalone test: real PowerShell guard and exit handling, but every install/relaunch
// function is an explicitly verified in-process stub. No real installer, child application, or data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { checkForUpdate, downloadUpdate, verifyUpdateFile } from '../src/update.mjs';
if (process.platform !== 'win32') throw new Error('Windows PowerShell required; run this standalone on Windows');
delete process.env.AGENT_CHAT_NO_UPDATE;
delete process.env.PORTABLE_EXECUTABLE_DIR;
const main=fs.readFileSync(new URL('../electron/main.mjs',import.meta.url),'utf8');
const begin=main.indexOf('function createUpdater('),end=main.indexOf('\nconst gotLock',begin);
assert(begin>0&&end>begin);
const factory=Function('app','fs','path','buildNumber','updateCacheDir','readUpdateSource','checkForUpdate','downloadUpdate','spawn','setTimeout','verifyUpdateFile','installationMode',main.slice(begin,end)+'\nreturn createUpdater;');
const q=s=>String(s).replace(/'/g,"''");
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
async function scenario(t,{green=false,exitCode=0,alter=false}={}){
  const d=fs.mkdtempSync(path.join(os.tmpdir(),"ac worker O'Brien & 100%-"));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  const fakeDir=path.join(d,'app'),exe=path.join(fakeDir,'NeverExecute.exe'),cache=path.join(d,'cache');
  fs.mkdirSync(fakeDir);
  if(!green)fs.writeFileSync(path.join(fakeDir,'Uninstall AgentChat.exe'),'not executable');
  const setup=Buffer.from('MZ synthetic; no executable'),zip=Buffer.from('PK synthetic; no archive');
  const prefix='https://github.com/shiraijikuu/AgentChat/releases/';
  const manifest={version:'1.1.0',build:38,downloads:{
    windows:prefix+'download/V1.1.0/AgentChat-1.1.0-setup.exe',
    windowsZip:prefix+'download/V1.1.0/AgentChat-1.1.0-win.zip'},
    sha256:sha(setup),size:setup.length,sha256Zip:sha(zip),sizeZip:zip.length};
  const source={url:'https://fixture.invalid/update.json',downloadPrefix:prefix,origin:'env'};
  const launched=[];
  const create=factory({isPackaged:true,getVersion:()=> '1.1.0',getPath:k=>k==='exe'?exe:d},fs,path,37,cache,()=>source,
    x=>checkForUpdate({...x,fetchImpl:async()=>new Response(JSON.stringify(manifest),{status:200})}),
    x=>downloadUpdate({...x,fetchImpl:async()=>new Response(green?zip:setup,{status:200})}),
    (name,args,options)=>{launched.push({name,args,options});return{unref(){}}},
    ()=>1,verifyUpdateFile,green?'green':'legacy');
  const updater=create({quit:()=>{throw Error('not actually quit')}});
  await updater.check();await updater.download();
  const file=updater.snapshot().file;
  assert(updater.install().ok);assert.equal(launched.length,1);
  const launch=launched[0];assert.equal(launch.name,'powershell.exe');
  assert.deepEqual(launch.args.slice(0,3),['-NoProfile','-NonInteractive','-EncodedCommand']);
  assert.equal(launch.args.length,4);assert.deepEqual(launch.options,{detached:true,stdio:'ignore',windowsHide:true});
  const decoded=Buffer.from(launch.args[3],'base64').toString('utf16le');
  assert.equal(Buffer.from(decoded,'utf16le').toString('base64'),launch.args[3]);
  assert(decoded.includes("O''Brien & 100%"));
  // Decode the exact production argument; run its body only inside the safety stubs below.
  const worker=path.join(d,'worker.txt');fs.writeFileSync(worker,decoded,'utf8');
  if(alter){const bytes=fs.readFileSync(file);bytes[bytes.length-1]^=1;fs.writeFileSync(file,bytes);}
  const ps=`
$ErrorActionPreference='Stop'
$script:calls = New-Object 'System.Collections.Generic.List[string]'
$script:fixtureFile = '${q(file)}'
$script:fixtureExe = '${q(exe)}'
$script:fixtureDir = '${q(fakeDir)}'
$script:fixtureExit = ${exitCode}
function Start-Process {
  [CmdletBinding()] param([string]$FilePath,[string[]]$ArgumentList,[switch]$Wait,[switch]$PassThru)
  if ($FilePath -eq $script:fixtureFile) {
    if (!$Wait -or !$PassThru -or $ArgumentList -notcontains '/S') { throw 'unexpected installer options' }
    $script:calls.Add('installer')
    return [pscustomobject]@{ ExitCode=$script:fixtureExit }
  }
  if ($FilePath -eq $script:fixtureExe) { $script:calls.Add('relaunch'); return }
  throw 'blocked unknown process'
}
function Expand-Archive {
  [CmdletBinding()] param([string]$LiteralPath,[string]$DestinationPath,[switch]$Force)
  if ($LiteralPath -ne $script:fixtureFile -or $DestinationPath -ne $script:fixtureDir -or !$Force) { throw 'unexpected extraction' }
  $script:calls.Add('expand')
}
function Get-Process { [CmdletBinding()] param([int]$Id) return }
function Wait-Process { [CmdletBinding()] param([int]$Id,[int]$Timeout) throw 'unexpected wait' }
function Start-Sleep { [CmdletBinding()] param([int]$Seconds) return }
foreach ($name in @('Start-Process','Expand-Archive','Get-Process','Wait-Process','Start-Sleep')) {
  if ((Get-Command $name).CommandType -ne 'Function') { throw 'missing safety stub' }
}
$hashAlg=[Security.Cryptography.SHA256]::Create(); try { if ([BitConverter]::ToString($hashAlg.ComputeHash([byte[]]@(97))).Replace('-','').ToLowerInvariant() -ne 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb') {throw 'actual SHA256 unavailable'} } finally {$hashAlg.Dispose()}
# Run the exact generated worker only with every action above shadowed.
& ([ScriptBlock]::Create([IO.File]::ReadAllText('${q(worker)}',[Text.Encoding]::UTF8)))
[pscustomobject]@{calls=@($script:calls.ToArray());log=[IO.File]::ReadAllText('${q(path.join(cache,'install.log'))}') } | ConvertTo-Json -Compress
`;
  const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(ps,'utf16le').toString('base64')],{windowsHide:true,encoding:'utf8',timeout:15000});
  assert.equal(r.status,0,r.stderr||r.stdout);return JSON.parse(r.stdout.trim());
}
test('real Windows worker success (stub install/relaunch)',async(t)=>{
  const setup=await scenario(t);assert.deepEqual(setup.calls,['installer','relaunch']);assert.match(setup.log,/ok/);
  const green=await scenario(t,{green:true});assert.deepEqual(green.calls,['expand','relaunch']);assert.match(green.log,/ok/);
});
test('real Windows worker nonzero NSIS exit never relaunches',async(t)=>{
  const out=await scenario(t,{exitCode:17});assert.deepEqual(out.calls,['installer']);assert.match(out.log,/fail: installer exit 17/);
});
test('real Windows worker rehash catches same-size replacement, both types no install or expand',async(t)=>{
  for(const green of [false,true]){
    const out=await scenario(t,{green,alter:true});assert.deepEqual(out.calls,[]);assert.match(out.log,/fail: update SHA256 changed/);
  }
});
