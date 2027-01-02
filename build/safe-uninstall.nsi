Unicode true
!include "LogicLib.nsh"
Name "AgentChat Uninstall"
OutFile "${OUTPUT_FILE}"
RequestExecutionLevel user
SilentInstall normal
SetCompressor /SOLID lzma
Section
  IfSilent +3
  MessageBox MB_ICONQUESTION|MB_YESNO "Remove verified AgentChat program files? Changed files and user data will be retained." IDYES +2
  Quit
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=safe-files.ps1 "${HELPER_FILE}"
  File /oname=.agentchat-owned.json "${MANIFEST_FILE}"
  ; The embedded release manifest is authoritative, never the installation's mutable marker.
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\safe-files.ps1" -Mode Uninstall -Target "$EXEDIR" -Payload "$PLUGINSDIR"' $0
  ${If} $0 != 0
    SetErrorLevel 1
    Quit
  ${EndIf}
  ; Delete only exact dedicated registration values, not other values or other app keys.
  ReadRegStr $1 HKCU "Software\AgentChatSafeInstall" "InstallLocation"
  ${If} $1 == $EXEDIR
    ReadRegStr $2 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "InstallLocation"
    ReadRegStr $3 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "UninstallString"
    ${If} $2 == $EXEDIR
    ${AndIf} $3 == '"$EXEDIR\AgentChat-uninstall.exe"'
      ReadRegStr $4 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "DisplayName"
      ${If} $4 == "AgentChat"
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "DisplayName"
      ${EndIf}
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "InstallLocation"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "UninstallString"
      ReadRegDWORD $4 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "NoModify"
      ${If} $4 == 1
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "NoModify"
      ${EndIf}
      ReadRegDWORD $4 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "NoRepair"
      ${If} $4 == 1
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "NoRepair"
      ${EndIf}
      DeleteRegKey /ifempty HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall"
      DeleteRegValue HKCU "Software\AgentChatSafeInstall" "InstallLocation"
      DeleteRegKey /ifempty HKCU "Software\AgentChatSafeInstall"
    ${EndIf}
  ${EndIf}
  IfSilent +2
  MessageBox MB_OK "Verified files removed. Changed files, user data, ownership record and the uninstall executable are retained."
SectionEnd

