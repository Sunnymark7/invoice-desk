!include LogicLib.nsh
!include StrFunc.nsh
${StrStr}
Var YsDirectoryInitialized
!define MUI_CUSTOMFUNCTION_GUIINIT YsneuroInitDirectory

; Called after Tauri restores its defaults, before the welcome/directory pages.
; Do not change explicit /D overrides or migrate an existing installation.
Function YsneuroInitDirectory
  StrCpy $YsDirectoryInitialized 1
  Push $0
  Push $1
  Push $2
  Push $3
  System::Call 'kernel32::GetCommandLineW() w.r0'
  ${StrStr} $1 $0 " /D="
  StrCmp $1 "" 0 ys_directory_done

  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\票据台" "InstallLocation"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "Software\Ysneuro\票据台" ""
  ${EndIf}
  StrCmp $0 "" ys_directory_default
  StrCpy $1 $0 1
  ${If} $1 == '$\"'
    StrCpy $0 $0 -1 1
  ${EndIf}
  StrCpy $INSTDIR $0
  Goto ys_directory_done

ys_directory_default:
  ; Only a mounted local fixed drive, not a DVD/network/removable drive.
  System::Call 'kernel32::GetDriveTypeW(w "D:\") i.r2'
  IntCmp $2 3 0 ys_directory_done ys_directory_done
  System::Call 'kernel32::GetVolumeInformationW(w "D:\", p0, i0, p0, p0, *i.r2, p0, i0) i.r3'
  StrCmp $3 0 ys_directory_done
  IntOp $2 $2 & 0x00080000
  IntCmp $2 0 0 ys_directory_done ys_directory_done
  StrCpy $INSTDIR "D:\Ysneuro\InvoiceDesk"

ys_directory_done:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Silent first installs do not run .onGUIInit. Existing/explicit paths still win.
!macro NSIS_HOOK_PREINSTALL
  ${If} $YsDirectoryInitialized != 1
    Call YsneuroInitDirectory
    SetOutPath $INSTDIR
  ${EndIf}
!macroend
