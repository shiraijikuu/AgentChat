Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
Name "AgentChat"
OutFile "${OUTPUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\AgentChat"
InstallDirRegKey HKCU "Software\AgentChatSafeInstall" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Section
  ReadRegStr $1 HKCU "Software\AgentChatSafeInstall" "InstallLocation"
  ${If} $1 != ""
  ${AndIf} $1 != $INSTDIR
    SetErrorLevel 1
    IfSilent +2
    MessageBox MB_ICONSTOP "Another AgentChat installation is already registered. Use that installation directory."
    Quit
  ${EndIf}
  ; Refuse unexpectedly changed dedicated registration instead of overwriting it.
  ReadRegStr $2 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "InstallLocation"
  ReadRegStr $3 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "UninstallString"
  ReadRegStr $4 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "DisplayName"
  ${If} $1 != ""
  ${OrIf} $2 != ""
  ${OrIf} $3 != ""
  ${OrIf} $4 != ""
    ${If} $1 != $INSTDIR
    ${OrIf} $2 != $INSTDIR
    ${OrIf} $3 != '"$INSTDIR\AgentChat-uninstall.exe"'
    ${OrIf} $4 != "AgentChat"
      SetErrorLevel 1
      IfSilent +2
      MessageBox MB_ICONSTOP "Installation registration has been changed. Nothing was overwritten."
      Quit
    ${EndIf}
  ${EndIf}
  InitPluginsDir
  ; The only recursively extracted files are the package's own files into a private temp directory.
  SetOutPath "$PLUGINSDIR\ac-payload"
  File /r "${PAYLOAD_DIR}\*"
  SetOutPath "$PLUGINSDIR"
  File /oname=safe-files.ps1 "${HELPER_FILE}"
  ; No old uninstaller invocation, recursive delete, arbitrary registry uninstall string or default builder extraction.
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\safe-files.ps1" -Mode Install -Target "$INSTDIR" -Payload "$PLUGINSDIR\ac-payload"' $0
  ${If} $0 != 0
    SetErrorLevel 1
    IfSilent +2
    MessageBox MB_ICONSTOP "Installation stopped. Existing files have been preserved. For a legacy or changed installation, choose a new empty directory."
    Quit
  ${EndIf}
  ; A new, dedicated key is used; it never overwrites the legacy builder registration.
  WriteRegStr HKCU "Software\AgentChatSafeInstall" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "DisplayName" "AgentChat"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "UninstallString" '"$INSTDIR\AgentChat-uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentChatSafeInstall" "NoRepair" 1
SectionEnd



