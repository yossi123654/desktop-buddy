; Extra steps for the Windows installer made by electron-builder (see "build" in package.json).

; "Start with Windows" writes a Run value named after the app id. On uninstall, take it
; away if it starts this installed copy, so Windows does not try to start a missing
; program at sign-in. Not on an update: an update uninstalls the old version first.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "local.desktop-buddy"
    ${if} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "local.desktop-buddy"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "local.desktop-buddy"
    ${endIf}
  ${endIf}
!macroend
