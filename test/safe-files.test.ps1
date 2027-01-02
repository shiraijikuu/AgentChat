$ErrorActionPreference='Stop'
$base=Join-Path $env:TEMP ('ac-safe-policy-test-'+[guid]::NewGuid())
New-Item -ItemType Directory $base | Out-Null
$helper=Join-Path $PSScriptRoot '..\build\safe-files.ps1'
function Check($ok,$label){if(-not $ok){throw "FAIL: $label"}; Write-Host "PASS $label"}
function Put($path,$value){[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))|Out-Null; [IO.File]::WriteAllText($path,$value)}
function Run($mode,$target,$payload){ $null = & powershell -NoProfile -ExecutionPolicy Bypass -File $helper -Mode $mode -Target $target -Payload $payload; return $LASTEXITCODE }
$payload="$base\payload"; $target="$base\target"; Put "$payload\AgentChat.exe" 'one'; Put "$payload\resources\app.asar" 'asar1'
Check ((Run Manifest $payload $payload) -eq 0) 'manifest builds'
Check ((Run Install $target $payload) -eq 0) 'clean install'
Check ((Get-Content "$target\AgentChat.exe" -Raw) -eq 'one') 'payload installed'
Put "$target\notes.txt" 'user'
Put "$payload\AgentChat.exe" 'two'; Put "$payload\resources\app.asar" 'asar2'; Check ((Run Manifest $payload $payload) -eq 0) 'new manifest'
Check ((Run Install $target $payload) -eq 0) 'verified update'
Check ((Get-Content "$target\notes.txt" -Raw) -eq 'user') 'extra survives'
Put "$target\AgentChat.exe" 'modified'
Check ((Run Install $target $payload) -ne 0) 'modified refusal'
Check ((Get-Content "$target\AgentChat.exe" -Raw) -eq 'modified') 'modified preserved'
Check ((Run Uninstall $target $payload) -eq 0) 'owned uninstall'
Check ((Get-Content "$target\AgentChat.exe" -Raw) -eq 'modified') 'uninstall preserves changed'
Check ((Test-Path "$target\notes.txt") -and -not (Test-Path "$target\resources\app.asar")) 'only verified file removed'
$legacy="$base\legacy"; Put "$legacy\AgentChat.exe" 'legacy'
Check ((Run Install $legacy $payload) -ne 0) 'legacy refusal'
Check ((Get-Content "$legacy\AgentChat.exe" -Raw) -eq 'legacy') 'legacy preserved'
Check ((Run Install ([IO.Path]::GetPathRoot($base)) $payload) -ne 0) 'drive root refusal'
$collision="$base\collision"; Check ((Run Install $collision $payload) -eq 0) 'second clean fixture'
Put "$collision\extra\new.bin" 'user-owned'; Put "$payload\extra\new.bin" 'incoming'
Check ((Run Manifest $payload $payload) -eq 0) 'collision payload manifest'
Check ((Run Install $collision $payload) -ne 0) 'unowned collision refuses'
Check ((Get-Content "$collision\extra\new.bin" -Raw) -eq 'user-owned') 'collision untouched'
$outside="$base\outside"; Put "$outside\app.asar" 'unrelated'
$junction="$base\junction"; New-Item -ItemType Junction -Path $junction -Target $outside | Out-Null
Check ((Run Install $junction $payload) -ne 0) 'target junction refused'
Check ((Get-Content "$outside\app.asar" -Raw) -eq 'unrelated') 'junction outside untouched'
$bad="$base\bad"; Check ((Run Install $bad $payload) -eq 0) 'third clean fixture'
$badMarker="$bad\.agentchat-owned.json"
$obj=Get-Content $badMarker -Raw | ConvertFrom-Json
$obj.files += @{path='../outside/app.asar';sha256=('0'*64)}
ConvertTo-Json $obj -Depth 6 | Set-Content $badMarker -Encoding UTF8
Check ((Run Install $bad $payload) -ne 0) 'traversal marker refused'
Check ((Run Uninstall $bad $payload) -ne 0) 'traversal uninstall refused'
# Simulate a locked destination that permits hash reads but forbids replacement.
$txPayload="$base\tx-payload"; $txTarget="$base\tx-target"
Put "$txPayload\AgentChat.exe" 'old-app'; Put "$txPayload\resources\app.asar" 'old-asar'
Check ((Run Manifest $txPayload $txPayload) -eq 0) 'transaction old payload'
Check ((Run Install $txTarget $txPayload) -eq 0) 'transaction clean install'
Put "$txPayload\AgentChat.exe" 'new-app'; Put "$txPayload\resources\app.asar" 'new-asar'
Check ((Run Manifest $txPayload $txPayload) -eq 0) 'transaction new payload'
$lock=[IO.File]::Open("$txTarget\.agentchat-owned.json",[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try {
 Check ((Run Install $txTarget $txPayload) -ne 0) 'late write failure occurs'
} finally {$lock.Dispose()}
Check ((Get-Content "$txTarget\AgentChat.exe" -Raw) -eq 'old-app') 'prior write rolled back'
Check ((Get-Content "$txTarget\resources\app.asar" -Raw) -eq 'old-asar') 'locked original preserved'
Check ((Run Install $txTarget $txPayload) -eq 0) 'retry after rollback succeeds'
Check (@(Get-ChildItem $txTarget -Recurse -Force -Filter '.acold-*').Count -eq 0) 'successful transaction cleans verified backups'
# A real second process edits an already replaced file while the updater continues.
$conPayload="$base\con-payload"; $conTarget="$base\con-target"
Put "$conPayload\AgentChat.exe" 'old-app'; Put "$conPayload\resources\app.asar" 'old-asar'
[IO.File]::WriteAllBytes("$conPayload\zzz.bin",[byte[]]::new(64MB))
Check ((Run Manifest $conPayload $conPayload) -eq 0) 'concurrent old payload'
Check ((Run Install $conTarget $conPayload) -eq 0) 'concurrent clean install'
Put "$conPayload\AgentChat.exe" 'new-app'; Put "$conPayload\resources\app.asar" 'new-asar'
$newBytes=[byte[]]::new(64MB); $newBytes[0]=1
[IO.File]::WriteAllBytes("$conPayload\zzz.bin",$newBytes)
Check ((Run Manifest $conPayload $conPayload) -eq 0) 'concurrent new payload'
$watcher="$base\watch-edit.ps1"; $ready="$base\ready"; $edited="$base\edited"
@"
[IO.File]::WriteAllText('$ready','ready')
`$deadline=[DateTime]::UtcNow.AddSeconds(20)
while([DateTime]::UtcNow -lt `$deadline){
 try{
  if([IO.File]::ReadAllText('$conTarget\AgentChat.exe') -eq 'new-app'){
   [IO.File]::WriteAllText('$conTarget\AgentChat.exe','concurrent-user-change')
   [IO.File]::WriteAllText('$edited','edited')
   exit 0
  }
 }catch{}
 Start-Sleep -Milliseconds 10
}
exit 1
"@ | Set-Content $watcher -Encoding UTF8
$worker=Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$watcher`"" -WindowStyle Hidden -PassThru
$waitUntil=[DateTime]::UtcNow.AddSeconds(10)
while(-not (Test-Path $ready) -and [DateTime]::UtcNow -lt $waitUntil){Start-Sleep -Milliseconds 25}
Check (Test-Path $ready) 'concurrent watcher ready'
Check ((Run Install $conTarget $conPayload) -ne 0) 'concurrent edit detected'
$null=$worker.WaitForExit(22000)
Check (Test-Path $edited) 'real concurrent edit happened'
Check ((Get-Content "$conTarget\AgentChat.exe" -Raw) -eq 'concurrent-user-change') 'concurrent changed destination preserved'
Check ((Get-Content "$conTarget\resources\app.asar" -Raw) -eq 'old-asar') 'other replaced file rolled back'
Check (@(Get-ChildItem $conTarget -Recurse -Force -Filter '.acold-*' | Where-Object { (Get-Content $_.FullName -Raw -ErrorAction SilentlyContinue) -eq 'old-app' }).Count -ge 1) 'original backup retained for changed file'
Write-Host "Fixture: $base"







