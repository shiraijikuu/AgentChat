' Silent launcher for the Codex permission guard.
' Window mode 0 hides the console. True waits for node to finish so the
' scheduled task records a meaningful result instead of returning instantly.
Option Explicit
Dim sh, cmd
Set sh = CreateObject("WScript.Shell")
cmd = """C:\Program Files\nodejs\node.exe"" ""E:\codex\AgentChat\src\codex-permissions.mjs"" --fix --no-wake-wsl --log ""E:\codex\AgentChat\logs\codex-permissions.log"""
sh.Run cmd, 0, True
