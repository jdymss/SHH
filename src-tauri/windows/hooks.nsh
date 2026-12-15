; LinuxSSH 安装钩子：更新时先静默卸载旧版（配置在 APPDATA，不受影响），装完自动启动
!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  ${If} $0 != ""
    ExecWait '$0 /S' $1
    ; 卸载器会自拷贝到临时目录异步执行，轮询等待旧主程序真正移除
    ${For} $2 1 60
      ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
        Sleep 250
      ${Else}
        ${Break}
      ${EndIf}
    ${Next}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Exec '"$INSTDIR\${MAINBINARYNAME}.exe"'
!macroend