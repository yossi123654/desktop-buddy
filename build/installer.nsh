; Extra steps for the Windows installers made by electron-builder: the full one ("build" in
; package.json) and Lite (build/lite.js). APP_ID is the appId of the one being built.

; "Start with Windows" writes a Run value named after the app id. On uninstall, take it
; away if it starts this installed copy, so Windows does not try to start a missing
; program at sign-in. Not on an update: an update uninstalls the old version first.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    ${if} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    ${endIf}
  ${endIf}
!macroend
