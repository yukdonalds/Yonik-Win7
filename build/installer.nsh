!include "WinVer.nsh"

!macro customInit
  ${IfNot} ${AtLeastWin7}
    MessageBox MB_OK|MB_ICONSTOP "YOINK Win7 requires Windows 7 or later."
    Abort
  ${EndIf}
!macroend
