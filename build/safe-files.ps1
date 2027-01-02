param(
 [Parameter(Mandatory=$true)][ValidateSet('Manifest','Check','Install','Uninstall')][string]$Mode,
 [Parameter(Mandatory=$true)][string]$Target,
 [Parameter(Mandatory=$true)][string]$Payload
)
$ErrorActionPreference='Stop'
$marker='.agentchat-owned.json'
function Fail($message){throw $message}
function Item($p){Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue}
function VerifyNode($p){
 $it=Item $p
 if($it -and ($it.Attributes -band [IO.FileAttributes]::ReparsePoint)){Fail "Reparse point refused: $p"}
 return $it
}
function Root($p){
 if($p -notmatch '^[A-Za-z]:\\' -or $p.Contains('/') -or $p.Contains('::') -or $p.Substring(3).Contains(':')){Fail 'Only an absolute local Windows install directory is accepted.'}
 $full=[IO.Path]::GetFullPath($p).TrimEnd('\')
 if($full.Length -le 3){Fail 'Drive root refused.'}
 if($full -ne $p.TrimEnd('\')){Fail 'Noncanonical path refused.'}
 $walk=$full
 while($walk -and $walk.Length -gt 2){
  $it=VerifyNode $walk
  if($it -and -not $it.PSIsContainer){Fail "Not a directory: $walk"}
  $next=[IO.Path]::GetDirectoryName($walk)
  if($next -eq $walk){break}
  $walk=$next
 }
 return $full
}
function Relative($r){
 if($r -isnot [string] -or $r.Length -gt 240 -or $r -match '[\\:<>|?*"'']' -or $r -match '[\x00-\x1f]' -or $r.StartsWith('/') -or $r.EndsWith('/')){Fail 'Unsafe manifest path.'}
 foreach($part in $r.Split('/')){
  if(-not $part -or $part -in @('.','..') -or $part.TrimEnd(' ','.') -ne $part -or $part -match '^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)'){Fail "Unsafe manifest segment: $part"}
 }
 if($r -ieq $marker){Fail 'Marker cannot own itself.'}
 return $r
}
function Child($root,$rel){
 $rel=Relative $rel
 $parts=$rel.Split('/')
 $p=$root
 for($i=0;$i -lt $parts.Length;$i++){
  $p=Join-Path $p $parts[$i]
  $it=VerifyNode $p
  if($it -and $i -lt $parts.Length-1 -and -not $it.PSIsContainer){Fail "File collides with directory: $p"}
  if($it -and $i -eq $parts.Length-1 -and $it.PSIsContainer){Fail "Directory collides with file: $p"}
 }
 return $p
}
function Hash($p){ $stream=[IO.File]::OpenRead($p); $sha=[Security.Cryptography.SHA256]::Create(); try { return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() } finally {$sha.Dispose();$stream.Dispose()} }
function ReadManifest($p){
 $it=VerifyNode $p
 if(-not $it -or $it.PSIsContainer){Fail "Ownership manifest missing: $p"}
 $obj=Get-Content -LiteralPath $p -Raw -Encoding UTF8 | ConvertFrom-Json
 if($obj.format -ne 1 -or $null -eq $obj.files -or $obj.files.Count -gt 10000){Fail 'Invalid ownership manifest format.'}
 $index=@{}
 foreach($f in $obj.files){
  $r=Relative $f.path
  if($index.ContainsKey($r) -or $f.sha256 -cnotmatch '^[0-9a-f]{64}$'){Fail "Duplicate path or malformed digest: $r"}
  $index[$r]=[string]$f.sha256
 }
 if(-not $index.ContainsKey('AgentChat.exe')){Fail 'AgentChat.exe missing from ownership manifest.'}
 return $index
}
function SaveManifest($path,$index){
 $files=@(foreach($k in ($index.Keys | Sort-Object)){@{path=$k;sha256=$index[$k]}})
 $json=ConvertTo-Json -InputObject @{format=1;files=$files} -Depth 5
 [IO.File]::WriteAllText($path,$json,[Text.UTF8Encoding]::new($false))
}
function BuildManifest($root){
 $index=@{}
 $stack=[Collections.Generic.Stack[string]]::new(); $stack.Push($root)
 while($stack.Count){
  $dir=$stack.Pop()
  foreach($file in Get-ChildItem -LiteralPath $dir -Force){
   $null=VerifyNode $file.FullName
   if($file.PSIsContainer){$stack.Push($file.FullName);continue}
   $rel=$file.FullName.Substring($root.Length+1).Replace('\','/')
   if($rel -ieq $marker){continue}
   $null=Relative $rel
   if($index.ContainsKey($rel)){Fail "Case-insensitive duplicate: $rel"}
   $index[$rel]=Hash $file.FullName
  }
 }
 if(-not $index.ContainsKey('AgentChat.exe')){Fail 'Missing main executable.'}
 $mp=Join-Path $root $marker
 $null=VerifyNode $mp
 SaveManifest $mp $index
}
function VerifyFile($root,$rel,$sha){
 $p=Child $root $rel
 if(-not (Item $p) -or (Hash $p) -cne $sha){Fail "Owned file missing or changed: $rel"}
}
$journal=[Collections.Generic.List[object]]::new()
function SafeFile($p){
 $parent=[IO.Path]::GetDirectoryName($p)
 $null=Root $parent
 return (VerifyNode $p)
}
function ReplaceFile($from,$to,$expected){
 $parent=[IO.Path]::GetDirectoryName($to)
 $null=Root $parent
 [IO.Directory]::CreateDirectory($parent)|Out-Null
 $tmp=Join-Path $parent ('.acstage-'+[guid]::NewGuid().ToString('N'))
 $newHash=Hash $from
 try{
  [IO.File]::Copy($from,$tmp,$false)
  if((Hash $tmp) -cne $newHash){Fail "Source changed while staging: $from"}
  if($expected){
   $null=SafeFile $to
   if(-not (Item $to) -or (Hash $to) -cne $expected){Fail "File changed during install: $to"}
   $bak=Join-Path $parent ('.acold-'+[guid]::NewGuid().ToString('N'))
   [IO.File]::Replace($tmp,$to,$bak)
   $journal.Add([pscustomobject]@{dest=$to;backup=$bak;old=$expected;new=$newHash})
   if((Hash $bak) -cne $expected){Fail "Old file changed concurrently; retained backup: $bak"}
  } else {
   [IO.File]::Move($tmp,$to)
   $journal.Add([pscustomobject]@{dest=$to;backup=$null;old=$null;new=$newHash})
  }
 } finally {
  try {if((SafeFile $tmp) -and (Hash $tmp) -ceq $newHash){[IO.File]::Delete($tmp)}}catch{Write-Warning "Retained staging file: $tmp"}
 }
}
function Rollback{
 for($i=$journal.Count-1;$i -ge 0;$i--){
  $change=$journal[$i]
  try{
   if(-not (SafeFile $change.dest) -or (Hash $change.dest) -cne $change.new){Fail "Destination was changed again; preserving it and original backup."}
   if($change.backup){
    if(-not (SafeFile $change.backup) -or (Hash $change.backup) -cne $change.old){Fail "Original backup not verified; preserving both files."}
    $rollbackScratch=Join-Path ([IO.Path]::GetDirectoryName($change.dest)) ('.acrollback-'+[guid]::NewGuid().ToString('N'))
    [IO.File]::Replace($change.backup,$change.dest,$rollbackScratch)
    if((Hash $rollbackScratch) -ceq $change.new){[IO.File]::Delete($rollbackScratch)}
   } else {
    [IO.File]::Delete($change.dest)
   }
  } catch {Write-Warning "Rollback preserved $($change.dest), backup $($change.backup): $_"}
 }
}
function Commit{
 foreach($change in $journal){
  try{
   if($change.backup -and (SafeFile $change.dest) -and (Hash $change.dest) -ceq $change.new -and (SafeFile $change.backup) -and (Hash $change.backup) -ceq $change.old){[IO.File]::Delete($change.backup)}
  } catch {Write-Warning "Retained verified rollback backup: $($change.backup)"}
 }
}
try{
 $targetRoot=Root $Target
 if($Mode -eq 'Manifest'){BuildManifest $targetRoot;exit 0}
 $payloadRoot=Root $Payload
 $incoming=ReadManifest (Join-Path $payloadRoot $marker)
 $installedMarker=Join-Path $targetRoot $marker
 if($Mode -eq 'Uninstall'){
  # This manifest comes from the package/uninstaller, not the installed marker.
  # The marker must match that exact release and cannot authorize extra deletion.
  $installed=ReadManifest $installedMarker
  foreach($r in ($incoming.Keys | Sort-Object)){
   if(-not $installed.ContainsKey($r) -or $installed[$r] -cne $incoming[$r]){Fail 'Installed marker does not match this uninstall release.'}
  }
  foreach($r in $installed.Keys){
   if(-not $incoming.ContainsKey($r) -and $r -ine 'AgentChat-uninstall.exe'){Fail 'Unknown ownership entry; uninstall refused.'}
  }
  foreach($r in ($incoming.Keys | Sort-Object)){
   try{
    $p=Child $targetRoot $r
    if((Item $p) -and (Hash $p) -ceq $incoming[$r]){[IO.File]::Delete($p)}
   } catch {Write-Warning "Preserved $r : $_"}
  }
  exit 0
 }
 if($targetRoot -ieq $payloadRoot){Fail 'Payload and install root must be distinct.'}
 $old=@{}; $markerHash=$null
 $mi=VerifyNode $installedMarker
 if($mi){
  $markerHash=Hash $installedMarker
  $old=ReadManifest $installedMarker
  foreach($r in $old.Keys){VerifyFile $targetRoot $r $old[$r]}
 } elseif((Item $targetRoot) -and @(Get-ChildItem -LiteralPath $targetRoot -Force).Count){Fail 'Unknown or legacy installation. Select a new empty folder; existing files will not be touched.'}
 foreach($r in ($incoming.Keys | Sort-Object)){
  VerifyFile $payloadRoot $r $incoming[$r]
  $p=Child $targetRoot $r
  if((Item $p) -and -not $old.ContainsKey($r)){Fail "Unowned destination collision: $r"}
 }
 if($Mode -eq 'Check'){exit 0}
 foreach($r in ($incoming.Keys | Sort-Object)){
  $dest=Child $targetRoot $r
  $from=Child $payloadRoot $r
  ReplaceFile $from $dest $old[$r]
 }
 foreach($r in ($incoming.Keys | Sort-Object)){VerifyFile $targetRoot $r $incoming[$r]}
 # Retire no files on update. Old-only paths are preserved and no longer claimed.
 $null=VerifyNode $installedMarker
 ReplaceFile (Join-Path $payloadRoot $marker) $installedMarker $markerHash
 Commit
 exit 0
} catch { $message=$_.Exception.Message; if($journal.Count){Rollback}; [Console]::Error.WriteLine($message); exit 1 }






