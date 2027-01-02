import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const marker='.agentchat-owned.json';
const fail=()=>{throw new Error('Unsafe installation layout; automatic update blocked');};
function safe(file) {
 const st=fs.lstatSync(file);
 if(st.isSymbolicLink()||(!st.isDirectory()&&!st.isFile())||path.relative(path.resolve(file),fs.realpathSync(file)))fail();
 return st;
}
function valid(rel) {
 return typeof rel==='string'&&rel.length<=512&&rel.split('/').every(x=>x&&x!=='.'&&x!=='..'&&!/[<>:"|?*\\\x00-\x1f]/.test(x)&&!/[ .]$/.test(x)&&!/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(x))&&rel.toLowerCase()!==marker;
}
function sha(file){
 const h=createHash('sha256'),fd=fs.openSync(file,'r'),buf=Buffer.allocUnsafe(1024*1024);
 try{let n;while((n=fs.readSync(fd,buf,0,buf.length,null)))h.update(buf.subarray(0,n));}finally{fs.closeSync(fd);}
 return h.digest('hex');
}
/** Startup classification is not permission to update: that still requires the full ownership guard.
 * An incomplete safe-install record must never make the app write portable data into its own tree.
 */
export function classifyInstallation({exeDir,isPackaged,isPortable}) {
 if(!isPackaged)return 'development';
 if(isPortable)return 'portable';
 const root=path.resolve(exeDir), mpath=path.join(root,marker);
 const uninstaller=path.join(root,'AgentChat-uninstall.exe');
 const legacy=path.join(root,'Uninstall AgentChat.exe');
 const present=p=>{try{fs.lstatSync(p);return true;}catch(e){return e?.code!=='ENOENT';}};
 if(present(mpath)||present(uninstaller)){
  try{
   if(!safe(root).isDirectory())return 'uncertain';
   const ms=safe(mpath),us=safe(uninstaller);
   if(!ms.isFile()||ms.nlink!==1||ms.size>8*1024*1024||!us.isFile()||us.nlink!==1)return 'uncertain';
   const m=JSON.parse(fs.readFileSync(mpath,'utf8'));
   if(m?.format!==1||!Array.isArray(m.files)||!m.files.length||m.files.length>30000)return 'uncertain';
   const entries=new Map();
   for(const f of m.files){
    if(!valid(f?.path)||!/^[a-f0-9]{64}$/.test(f.sha256)||entries.has(f.path.toLowerCase())||/^(data|cache|user-data)[/\\]/i.test(f.path))return 'uncertain';
    entries.set(f.path.toLowerCase(),f);
   }
   if(!entries.has('agentchat.exe')||!entries.has('resources/app.asar')||entries.get('agentchat-uninstall.exe')?.sha256!==sha(uninstaller))return 'uncertain';
   return 'safe';
  }catch{return 'uncertain';}
 }
 if(present(legacy)){
  try{return safe(legacy).isFile()?'legacy':'uncertain';}catch{return 'uncertain';}
 }
 return 'green';
}
export function verifyOwnedInstallation(root){
 try {
  root=path.resolve(root); if(!safe(root).isDirectory())fail();
  const mpath=path.join(root,marker), ms=safe(mpath);
  if(!ms.isFile()||ms.nlink!==1||ms.size>8*1024*1024)fail();
  const manifestBytes=fs.readFileSync(mpath), m=JSON.parse(manifestBytes.toString('utf8'));
  if(m?.format!==1||!Array.isArray(m.files)||!m.files.length||m.files.length>30000)fail();
  const owned=new Map(),dirs=new Set();
  for(const f of m.files){
   if(!valid(f.path)||!/^[a-f0-9]{64}$/.test(f.sha256)||owned.has(f.path.toLowerCase())||/^(data|cache|user-data)[/\\]/i.test(f.path))fail();
   owned.set(f.path.toLowerCase(),f);
   const p=f.path.split('/');p.pop();while(p.length){dirs.add(p.join('/').toLowerCase());p.pop();}
  }
  const seen=new Set(),files=[];
  function scan(dir,prefix=''){
   if(!safe(dir).isDirectory())fail();
   for(const name of fs.readdirSync(dir)){
    const file=path.join(dir,name),rel=prefix?prefix+'/'+name:name,lower=rel.toLowerCase(),st=safe(file);
    if(st.isDirectory()){if(!dirs.has(lower))fail();scan(file,rel);continue;}
    if(st.nlink!==1)fail();
    const digest=sha(file);
    if(rel===marker){if(digest!==createHash('sha256').update(manifestBytes).digest('hex'))fail();files.push({path:rel,sha256:digest});continue;}
    const wanted=owned.get(lower);if(!wanted||wanted.path!==rel||wanted.sha256!==digest||seen.has(lower))fail();
    seen.add(lower);files.push(wanted);
   }
  }
  scan(root);if(seen.size!==owned.size)fail();
  return {files:[...owned.values()],verifiedFiles:files,dirs:[...dirs]};
 } catch {fail();}
}
// Worker repeats the exact verified inventory after the app exits, before touching the tree.
// Use encoded JSON to avoid injecting path/filename content into PowerShell code.
export function installOwnershipGuard(root,inventory,zipFile=null) {
 const markerHash=inventory.verifiedFiles.find(f=>f.path===marker)?.sha256;if(!markerHash)fail();
 const payload=Buffer.from(JSON.stringify({root:path.resolve(root),markerHash,zipFile}),'utf8').toString('base64');
 return [
  "$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+payload+"'))|ConvertFrom-Json",
  
  "function acSHA([string]$path){$stream=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);$algo=[Security.Cryptography.SHA256]::Create();try{[BitConverter]::ToString($algo.ComputeHash($stream)).Replace('-','')}finally{$algo.Dispose();$stream.Dispose()}}",
  "$root=Get-Item -LiteralPath $p.root -ErrorAction Stop;if(!$root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'unsafe install root'}",
  "$marker=Join-Path $root.FullName '.agentchat-owned.json';$mi=Get-Item -LiteralPath $marker;if($mi.PSIsContainer -or ($mi.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ((acSHA $marker) -ne $p.markerHash)){throw 'install inventory changed'};$m=Get-Content -LiteralPath $marker -Raw -Encoding UTF8|ConvertFrom-Json",
  "$expected=@{'.agentchat-owned.json'=$p.markerHash};$dirs=@{};foreach($e in $m.files){$expected[$e.path]=$e.sha256;$parts=$e.path.Split('/');for($i=1;$i -lt $parts.Length;$i++){$dirs[($parts[0..($i-1)] -join '/')]=$true}}",
  "$actual=New-Object 'System.Collections.Generic.HashSet[string]'",
  "$queue=New-Object 'System.Collections.Generic.Queue[string]';$queue.Enqueue($root.FullName)",
  "while($queue.Count -gt 0){$folder=$queue.Dequeue();foreach($f in Get-ChildItem -LiteralPath $folder -Force -ErrorAction Stop){if($f.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'install reparse point'};$rel=$f.FullName.Substring($root.FullName.Length+1).Replace('\\','/');if($f.PSIsContainer){if(!$dirs.ContainsKey($rel)){throw 'unknown install directory'};$queue.Enqueue($f.FullName)}else{if(!$expected.ContainsKey($rel) -or ((acSHA $f.FullName) -ne $expected[$rel])){throw 'install files changed'};[void]$actual.Add($rel)}}}",
  "if($actual.Count -ne $expected.Count){throw 'install inventory changed'}",
  "if($p.zipFile){Add-Type -AssemblyName System.IO.Compression;Add-Type -AssemblyName System.IO.Compression.FileSystem;$zip=[IO.Compression.ZipFile]::OpenRead($p.zipFile);try{$seen=@{};$total=0L;foreach($z in $zip.Entries){$rel=$z.FullName.Replace('\\','/');$trim=$rel.TrimEnd('/');if(!$trim -or $trim.StartsWith('/') -or $trim.Contains('//') -or $trim -match '(^|/)(\\.{1,2})(/|$)|[<>:\"|?*]|(^|/)[^/]*[ .](/|$)|(^|/)(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])([./]|$)' -or $trim -match '^(data|cache|user-data)(/|$)' -or $seen.ContainsKey($trim) -or ((($z.ExternalAttributes -shr 16) -band 61440) -eq 40960) -or ($z.ExternalAttributes -band 1024)){throw 'unsafe package entry'};$seen[$trim]=$z;$total+=$z.Length;if($seen.Count -gt 30001 -or $total -gt 8589934592L){throw 'package inventory too large'}};$zm=$seen['.agentchat-owned.json'];if(!$zm -or $zm.Length -gt 8388608){throw 'new package inventory missing'};$reader=New-Object IO.StreamReader($zm.Open());try{$manifest=$reader.ReadToEnd()|ConvertFrom-Json}finally{$reader.Dispose()};if($manifest.format -ne 1 -or !$manifest.files -or $manifest.files.Count -gt 30000){throw 'invalid package inventory'};$want=@{};$wantDirs=@{};foreach($e in $manifest.files){$name=[string]$e.path;if(!$name -or $name -match '[\\\\:]' -or $want.ContainsKey($name) -or $name -eq '.agentchat-owned.json' -or $e.sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'invalid package inventory entry'};$want[$name]=$e.sha256;$parts=$name.Split('/');for($i=1;$i -lt $parts.Length;$i++){$wantDirs[($parts[0..($i-1)] -join '/')]=1}};$count=0;foreach($key in $seen.Keys){if($key -ceq '.agentchat-owned.json'){continue};$ze=$seen[$key];if($ze.FullName.EndsWith('/')){if(!$wantDirs.ContainsKey($key)){throw 'unknown package directory'};continue};if(!$want.ContainsKey($key)){throw 'unowned package file'};$zs=$ze.Open();$alg=[Security.Cryptography.SHA256]::Create();try{$h=[BitConverter]::ToString($alg.ComputeHash($zs)).Replace('-','')}finally{$alg.Dispose();$zs.Dispose()};if($h -ne $want[$key]){throw 'package ownership hash mismatch'};$count++};if($count -ne $want.Count){throw 'incomplete package inventory'}}finally{$zip.Dispose()}}"
 ].join('; ');
}
