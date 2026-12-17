; AgentChat 自定义 NSIS 钩子（electron-builder nsis.include）。
;
; 唯一要解决的问题：旧版本（build25 及以前）把聊天记录和 Agent 身份放在安装目录旁的
; data\chat 下，而 electron-builder 覆盖安装时会先静默调用旧卸载器，旧卸载器默认
; `RMDir /r $INSTDIR` 清空整个安装目录；`/KEEP_APP_DATA` 只保护系统 AppData，保护不到
; 这里。结果是覆盖升级会删掉聊天与身份。
;
; 本钩子在新安装器 .onInit（customInit）阶段、旧卸载器运行之前，把旧 data\chat 复制到
; 当前用户的 %APPDATA%\AgentChat\chat（新版安装版的用户数据目录）。只复制不移动，
; 旧目录随后仍由卸载流程清理；目标已经有数据时绝不覆盖，改放到 migration-backup 供找回。
; 应用首次启动时 src/paths.mjs 的 migrateLegacyChatDir 还会对绿色覆盖/残留目录做一次
; 同样的复制兜底，两条路径互不覆盖。

!macro acBackupChat
  ; 目标已存在内容：递增一个不冲突的备份目录，完整快照旧 chat。
  StrCpy $R8 0
  acChatBackupLoop:
    IntOp $R8 $R8 + 1
    StrCpy $R9 "$APPDATA\AgentChat\migration-backup\exe-chat-$R8"
    ${If} ${FileExists} "$R9\*"
      Goto acChatBackupLoop
    ${EndIf}
  CreateDirectory "$R9"
  CopyFiles /SILENT "$INSTDIR\data\chat\*" "$R9\"
!macroend

!macro acBackupRootJson
  ; 旧 data 根下的设置/更新源等 json 单独留一份备份，不覆盖当前 AppData 设置。
  StrCpy $R8 0
  acRootBackupLoop:
    IntOp $R8 $R8 + 1
    StrCpy $R9 "$APPDATA\AgentChat\migration-backup\exe-root-$R8"
    ${If} ${FileExists} "$R9\*"
      Goto acRootBackupLoop
    ${EndIf}
  CreateDirectory "$R9"
  CopyFiles /SILENT "$INSTDIR\data\*.json" "$R9\"
!macroend

!macro customInit
  SetShellVarContext current

  ; $INSTDIR 已由 initMultiUser 从注册表旧 InstallLocation 校正，/D 也已生效。
  ${If} ${FileExists} "$INSTDIR\data\chat\*"
    CreateDirectory "$APPDATA\AgentChat"

    ${If} ${FileExists} "$APPDATA\AgentChat\chat\*"
      ; 新用户目录里已有聊天数据：不能覆盖，旧目录整体进备份。
      !insertmacro acBackupChat
    ${Else}
      ; 目标为空或尚未创建：直接复制为新版默认 chat 目录。
      CreateDirectory "$APPDATA\AgentChat\chat"
      CopyFiles /SILENT "$INSTDIR\data\chat\*" "$APPDATA\AgentChat\chat\"
    ${EndIf}

    ${If} ${FileExists} "$INSTDIR\data\*.json"
      !insertmacro acBackupRootJson
    ${EndIf}
  ${EndIf}
!macroend
