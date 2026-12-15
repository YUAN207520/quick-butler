; Launch the app after installation.
;
; Background: the official Tauri NSIS template starts the app with
; nsis_tauri_utils::RunAsUser. On some machines that plugin fails silently:
; a non-elevated installer gets return value 1 for ANY program (verified with
; notepad.exe), while ExecShell / Exec from the same script work fine.
; The template never checks the return value, so "restart after silent update"
; and "run app checkbox on the finish page" both end up doing nothing.
;
; This file takes over both launch paths and adds a fallback chain:
;   RunAsUser    (correct semantics when elevated)
;     -> ExecShell (same as double-clicking)
;     -> Exec      (plain CreateProcess)
;
; This file is included BEFORE the template defines MAINBINARYNAME, so
; ${MAINBINARYNAME} must not be referenced at function-definition time (it
; would expand to an empty string and the launcher would target "$INSTDIR\.exe").
; The exe path is captured in NSIS_HOOK_POSTINSTALL, which runs after the
; defines exist.
;
; State lives in dedicated variables rather than $R0-$R9 so nothing clashes
; with registers the template or MUI pages may be holding.

!include LogicLib.nsh

Var QBExePath
Var QBArgs
Var QBRet
Var QBName

; Launch the app. Set $QBExePath / $QBArgs before calling.
; Returns immediately when the app is already running.
Function QBLaunchApp
  ${GetFileName} "$QBExePath" $QBName
  nsis_tauri_utils::FindProcess "$QBName"
  Pop $QBRet
  ${If} $QBRet == 0
    Return
  ${EndIf}

  nsis_tauri_utils::RunAsUser "$QBExePath" "$QBArgs"
  Pop $QBRet
  ${If} $QBRet == 0
    Return
  ${EndIf}

  ClearErrors
  ExecShell "open" "$QBExePath" "$QBArgs"
  ${IfNot} ${Errors}
    Return
  ${EndIf}

  ${If} $QBArgs == ""
    Exec '"$QBExePath"'
  ${Else}
    Exec '"$QBExePath" $QBArgs'
  ${EndIf}
FunctionEnd

; Finish page "run app" checkbox handler
Function QBRunMainBinary
  StrCpy $QBArgs ""
  Call QBLaunchApp
FunctionEnd

; Point the finish page RUN action at the fallback-aware launcher
!macro NSIS_HOOK_PREFINISHPAGE
  !undef MUI_FINISHPAGE_RUN_FUNCTION
  !define MUI_FINISHPAGE_RUN_FUNCTION QBRunMainBinary
!macroend

; End of Section Install: MAINBINARYNAME is defined by now.
; Record the exe path for the finish page, and in silent/passive mode launch
; right away instead of trusting the template's unchecked RunAsUser call.
!macro NSIS_HOOK_POSTINSTALL
  StrCpy $QBExePath "$INSTDIR\${MAINBINARYNAME}.exe"

  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ClearErrors
    ${GetOptions} $CMDLINE "/R" $QBRet
    ${IfNot} ${Errors}
      ; /ARGS carries arguments forwarded to the app itself
      StrCpy $QBArgs ""
      ClearErrors
      ${GetOptions} $CMDLINE "/ARGS" $QBRet
      ${IfNot} ${Errors}
        StrCpy $QBArgs $QBRet
      ${EndIf}
      Call QBLaunchApp
    ${EndIf}
  ${EndIf}
!macroend