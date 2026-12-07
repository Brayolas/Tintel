!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
  Var DesktopShortcutDialog
  Var DesktopShortcutCheckbox
  Var CreateDesktopShortcutState

  !macro customPageAfterChangeDir
    Page custom DesktopShortcutPageCreate DesktopShortcutPageLeave

    Function DesktopShortcutPageCreate
      !insertmacro MUI_HEADER_TEXT "Opciones adicionales" "Elige si deseas crear un acceso directo en el escritorio."
      nsDialogs::Create 1018
      Pop $DesktopShortcutDialog
      ${If} $DesktopShortcutDialog == error
        Abort
      ${EndIf}

      ${NSD_CreateCheckbox} 0 12u 100% 14u "Crear acceso directo en el escritorio"
      Pop $DesktopShortcutCheckbox

      ${If} $CreateDesktopShortcutState == ""
        StrCpy $CreateDesktopShortcutState ${BST_CHECKED}
      ${EndIf}
      ${NSD_SetState} $DesktopShortcutCheckbox $CreateDesktopShortcutState

      nsDialogs::Show
    FunctionEnd

    Function DesktopShortcutPageLeave
      ${NSD_GetState} $DesktopShortcutCheckbox $CreateDesktopShortcutState
    FunctionEnd
  !macroend

  !macro customInstall
    ${If} $CreateDesktopShortcutState == ${BST_CHECKED}
      CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
    ${EndIf}
  !macroend
!endif

!macro customUnInstall
  Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
!macroend
