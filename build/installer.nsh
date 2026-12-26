; Installing over a running Atuwa: electron-builder's own check ends the app's process, which would
; drop the last second of typing. This asks its windows to close first (the app saves and exits),
; waits up to 15 seconds, and only then hands over to the usual check.
!include "getProcessInfo.nsh"
Var pid

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
  ${if} $R0 == 0
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK askToClose
    Quit
    askToClose:
    DetailPrint "$(appClosing)"
    nsExec::Exec `"$CmdPath" /C taskkill /IM "${APP_EXECUTABLE_FILENAME}" /FI "USERNAME eq %USERNAME%"`
    Pop $R0
    StrCpy $R1 0
    ${do}
      ${if} $R1 > 14
        ${exitdo}
      ${endIf}
      Sleep 1000
      IntOp $R1 $R1 + 1
      !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    ${loopuntil} $R0 != 0
  ${endIf}
  !insertmacro _CHECK_APP_RUNNING
!macroend
