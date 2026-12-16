; Installer finish page tweaks.
;
; The template turns on the "run app" checkbox on the finish page
; (MUI_FINISHPAGE_RUN, checked by default), so every GUI install would
; launch the app unasked. Installation must not start the app by itself,
; so the checkbox is removed and users open the app on their own.
;
; The template defines those macros just above this hook, and MUI_PAGE_FINISH
; is inserted right after it, so undefining here takes effect.

!macro NSIS_HOOK_PREFINISHPAGE
  !undef MUI_FINISHPAGE_RUN
  !undef MUI_FINISHPAGE_RUN_FUNCTION
!macroend

; 卸载时清掉开机自启项。
;
; 自启由应用内写入 HKCU\...\Run\QuickButler（值为安装目录下的 exe），
; 而 NSIS 卸载器只删 $INSTDIR 与它自己建的快捷方式，不会碰这条 HKCU 值。
; 用户开启自启后再卸载，Windows 每次开机都会尝试启动一个已不存在的 exe。
; 放在 POSTUNINSTALL 而不是 PREUNINSTALL：卸载器被取消或中途失败时，
; 自启项应当保持原样，否则会出现「卸载失败但自启被删」的不一致状态。
!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "QuickButler"
!macroend