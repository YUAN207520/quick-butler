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