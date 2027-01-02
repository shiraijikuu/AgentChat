# Fixed Windows maintenance launcher. Do not relax ExecutionPolicy or modify fuses.
[CmdletBinding(PositionalBinding=$false)]
param(
 [Parameter(Mandatory=$true)][ValidateSet('probe','plan','apply')][string]$Operation,
 [string]$DataDir,
 [string]$InstanceId,
 [string]$Profile,
 [string]$Approve
)
$ErrorActionPreference='Stop'
function Stop-Entry([string]$Code,[string]$Message){
 [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
 [Console]::WriteLine((@{ok=$false;code=$Code;message=$Message;executed=$false}|ConvertTo-Json -Compress))
 exit 1
}
function NormalFile([string]$Path){
 $fi=Get-Item -LiteralPath $Path -ErrorAction Stop
 if($fi.PSIsContainer -or ($fi.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'unexpected file'}
 return $fi.FullName
}
function HasRunAsNode([string]$File){
 # Known Electron v1 fuse wire with nine items; first is RunAsNode.
 # Scan read-only, require exactly one sentinel, never flip or patch a fuse.
 $sentinel='dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
 $found=New-Object 'System.Collections.Generic.HashSet[long]'
 $buffer=New-Object byte[] (1024*1024)
 $carry=''; [long]$pos=0
 $ip=[IO.File]::Open($File,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{
  while(($n=$ip.Read($buffer,0,$buffer.Length)) -gt 0){
   $str=$carry+[Text.Encoding]::ASCII.GetString($buffer,0,$n)
   $from=0
   while(($idx=$str.IndexOf($sentinel,$from,[StringComparison]::Ordinal)) -ge 0){
    $null=$found.Add($pos-$carry.Length+$idx+$sentinel.Length)
    $from=$idx+$sentinel.Length
   }
   $pos+=$n
   $carry=$str.Substring([Math]::Max(0,$str.Length-64))
  }
  if($found.Count -ne 1){return $false}
  foreach($offset in $found){$ip.Position=$offset}
  $version=$ip.ReadByte();$count=$ip.ReadByte();$first=$ip.ReadByte()
  if($version -ne 1 -or $count -ne 9 -or $first -ne 49){return $false}
  for($i=1;$i -lt $count;$i++){if($ip.ReadByte() -lt 0){return $false}}
  return $true
 }finally{$ip.Dispose()}
}
function Quote-WinArg([string]$Value){
 # Windows CreateProcess argument quoting for PowerShell 5.1; newer runtimes
 # use ProcessStartInfo.ArgumentList directly. Never pass argv through cmd.
 $out='"';$slashes=0
 foreach($c in $Value.ToCharArray()){
  if($c -eq '\'){$slashes++;continue}
  if($c -eq '"'){$out+=('\'*(2*$slashes+1))+'"'}
  else{$out+=('\'*$slashes)+$c}
  $slashes=0
 }
 return $out+('\'*(2*$slashes))+'"'
}
try{
 $install=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
 $expected=Join-Path $install 'resources\app.asar.unpacked\src\hook-profile-installed.ps1'
 if(-not [string]::Equals((NormalFile $PSCommandPath),(NormalFile $expected),[StringComparison]::OrdinalIgnoreCase)){throw 'wrong installed entry'}
 $exe=NormalFile (Join-Path $install 'AgentChat.exe')
 $entry=NormalFile (Join-Path $PSScriptRoot 'hook-profile-installed.mjs')
 $null=NormalFile (Join-Path $PSScriptRoot 'hook-profile.mjs')
}catch{Stop-Entry 'INSTALLED_ENTRY_UNAVAILABLE' 'Fixed installed executable or bundled helper is unavailable.'}
if($Operation -eq 'probe'){
 if($PSBoundParameters.ContainsKey('DataDir') -or $PSBoundParameters.ContainsKey('InstanceId') -or $PSBoundParameters.ContainsKey('Profile') -or $PSBoundParameters.ContainsKey('Approve')){Stop-Entry 'USAGE' 'Probe accepts no data or approval.'}
 $argv=@($entry,'probe')
}else{
 if(-not $DataDir -or -not $InstanceId -or -not $Profile -or $InstanceId -cnotmatch '^[a-f0-9]{8}$'){Stop-Entry 'USAGE' 'Plan/apply require the selected data directory, instance and profile.'}
 foreach($v in @($DataDir,$Profile)){if($v.Length -gt 8192 -or $v -match '[\x00\r\n]'){Stop-Entry 'USAGE' 'Invalid argument.'}}
 if($Operation -eq 'plan' -and $PSBoundParameters.ContainsKey('Approve')){Stop-Entry 'USAGE' 'Plan never accepts approval.'}
 if($Operation -eq 'apply' -and $Approve -cnotmatch '^[a-f0-9]{64}$'){Stop-Entry 'OWNER_CONFIRMATION_REQUIRED' 'Exact confirmed plan digest is required.'}
 $argv=@($entry,$Operation,'--data-dir',$DataDir,'--instance-id',$InstanceId,'--profile',$Profile)
 if($Operation -eq 'apply'){$argv+=@('--approve',$Approve)}
}
try{if(-not (HasRunAsNode $exe)){Stop-Entry 'INSTALLED_RUN_AS_NODE_UNAVAILABLE' 'Unknown or disabled Electron RunAsNode fuse; not launching the client.'}}
catch{Stop-Entry 'INSTALLED_RUN_AS_NODE_UNAVAILABLE' 'Unable to verify the existing RunAsNode fuse; not launching the client.'}
try{
 $si=New-Object Diagnostics.ProcessStartInfo
 $si.FileName=$exe; $si.WorkingDirectory=$install; $si.UseShellExecute=$false; $si.CreateNoWindow=$true
 $si.RedirectStandardOutput=$true; $si.RedirectStandardError=$true
 $si.StandardOutputEncoding=[Text.UTF8Encoding]::new($false);$si.StandardErrorEncoding=[Text.UTF8Encoding]::new($false)
 $si.EnvironmentVariables['ELECTRON_RUN_AS_NODE']='1'
 $si.EnvironmentVariables.Remove('NODE_OPTIONS');$si.EnvironmentVariables.Remove('NODE_PATH')
 if($si.PSObject.Properties.Name -contains 'ArgumentList'){foreach($v in $argv){$si.ArgumentList.Add($v)}}
 else{$si.Arguments=($argv|ForEach-Object {Quote-WinArg $_}) -join ' '}
 $child=[Diagnostics.Process]::Start($si)
 try{
  $o=$child.StandardOutput.ReadToEndAsync();$e=$child.StandardError.ReadToEndAsync()
  if(-not $child.WaitForExit(15000)){try{$child.Kill()}catch{};Stop-Entry 'INSTALLED_ENTRY_TIMEOUT' 'Fixed maintenance process timed out.'}
  $stdout=$o.GetAwaiter().GetResult();$stderr=$e.GetAwaiter().GetResult();$code=$child.ExitCode
  if(-not $stdout -or $stdout.Length -gt 262144){Stop-Entry 'INSTALLED_ENTRY_FAILED' 'Maintenance response absent or invalid.'}
  try{$result=ConvertFrom-Json -InputObject $stdout -ErrorAction Stop}catch{Stop-Entry 'INSTALLED_ENTRY_FAILED' 'Maintenance response is not JSON.'}
  if(($code -eq 0 -and $result.ok -ne $true) -or ($code -ne 0 -and $result.ok -ne $false)){Stop-Entry 'INSTALLED_ENTRY_FAILED' 'Maintenance response and exit status do not match.'}
  [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Console]::Write($stdout);exit $code
 }finally{$child.Dispose()}
}catch{Stop-Entry 'INSTALLED_ENTRY_FAILED' 'Unable to run the fixed local maintenance entry.'}
