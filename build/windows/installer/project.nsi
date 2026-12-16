Unicode true

####
## Please note: Template replacements don't work in this file. They are provided with default defines like
## mentioned underneath.
## If the keyword is not defined, "wails_tools.nsh" will populate them with the values from ProjectInfo.
## If they are defined here, "wails_tools.nsh" will not touch them. This allows to use this project.nsi manually
## from outside of Wails for debugging and development of the installer.
##
## For development first make a wails nsis build to populate the "wails_tools.nsh":
## > wails build --target windows/amd64 --nsis
## Then you can call makensis on this file with specifying the path to your binary:
## For a AMD64 only installer:
## > makensis -DARG_WAILS_AMD64_BINARY=..\..\bin\app.exe
## For a ARM64 only installer:
## > makensis -DARG_WAILS_ARM64_BINARY=..\..\bin\app.exe
## For a installer with both architectures:
## > makensis -DARG_WAILS_AMD64_BINARY=..\..\bin\app-amd64.exe -DARG_WAILS_ARM64_BINARY=..\..\bin\app-arm64.exe
####
## The following information is taken from the ProjectInfo file, but they can be overwritten here.
####
## !define INFO_PROJECTNAME    "MyProject" # Default "{{.Name}}"
## !define INFO_COMPANYNAME    "MyCompany" # Default "{{.Info.CompanyName}}"
## !define INFO_PRODUCTNAME    "MyProduct" # Default "{{.Info.ProductName}}"
## !define INFO_PRODUCTVERSION "1.0.0"     # Default "{{.Info.ProductVersion}}"
## !define INFO_COPYRIGHT      "Copyright" # Default "{{.Info.Copyright}}"
###
## !define PRODUCT_EXECUTABLE  "Application.exe"      # Default "${INFO_PROJECTNAME}.exe"
## !define UNINST_KEY_NAME     "UninstKeyInRegistry"  # Default "${INFO_COMPANYNAME}${INFO_PRODUCTNAME}"
####
####
## Installation scope.
##
## "user"    - installs into %LOCALAPPDATA%\Programs, registers the uninstall
##             entry in HKCU and asks for no elevation (no UAC prompt).
## "machine" - installs into Program Files, registers the uninstall entry in
##             HKLM and requests administrator rights through UAC.
##
## "user" is the default. Override it when repacking:
##   makensis -DARG_WAILS_AMD64_BINARY=..\..\bin\go-commander.exe -DINSTALL_SCOPE=machine project.nsi
####
!ifndef INSTALL_SCOPE
  !define INSTALL_SCOPE "user"
!endif

!if "${INSTALL_SCOPE}" == "machine"
  ## All-users installation: Program Files + HKLM + UAC elevation.
  !define WAILS_INSTALL_SCOPE "machine"
  !ifndef REQUEST_EXECUTION_LEVEL
    !define REQUEST_EXECUTION_LEVEL "admin"
  !endif
  !ifndef INSTALLER_NAME_SUFFIX
    !define INSTALLER_NAME_SUFFIX "-machine"
  !endif
!else
  !if "${INSTALL_SCOPE}" != "user"
    !error "Unknown INSTALL_SCOPE '${INSTALL_SCOPE}': expected 'user' or 'machine'"
  !endif
  ## Per-user installation: %LOCALAPPDATA% + HKCU + no elevation.
  !define WAILS_INSTALL_SCOPE "user"
  !ifndef REQUEST_EXECUTION_LEVEL
    !define REQUEST_EXECUTION_LEVEL "user"
  !endif
  !ifndef INSTALLER_NAME_SUFFIX
    !define INSTALLER_NAME_SUFFIX ""
  !endif
!endif
####
## Include the wails tools
####
!include "wails_tools.nsh"

# The version information for this two must consist of 4 parts
VIProductVersion "${INFO_PRODUCTVERSION}.0"
VIFileVersion    "${INFO_PRODUCTVERSION}.0"

VIAddVersionKey "CompanyName"     "${INFO_COMPANYNAME}"
VIAddVersionKey "FileDescription" "${INFO_PRODUCTNAME} Installer"
VIAddVersionKey "ProductVersion"  "${INFO_PRODUCTVERSION}"
VIAddVersionKey "FileVersion"     "${INFO_PRODUCTVERSION}"
VIAddVersionKey "LegalCopyright"  "${INFO_COPYRIGHT}"
VIAddVersionKey "ProductName"     "${INFO_PRODUCTNAME}"

# Enable HiDPI support. https://nsis.sourceforge.io/Reference/ManifestDPIAware
ManifestDPIAware true

!include "MUI.nsh"

!define MUI_ICON "..\icon.ico"
!define MUI_UNICON "..\icon.ico"
# !define MUI_WELCOMEFINISHPAGE_BITMAP "resources\leftimage.bmp" #Include this to add a bitmap on the left side of the Welcome Page. Must be a size of 164x314
!define MUI_FINISHPAGE_NOAUTOCLOSE # Wait on the INSTFILES page so the user can take a look into the details of the installation steps
!define MUI_ABORTWARNING # This will warn the user if they exit from the installer.

!insertmacro MUI_PAGE_WELCOME # Welcome to the installer page.
# !insertmacro MUI_PAGE_LICENSE "resources\eula.txt" # Adds a EULA page to the installer
!insertmacro MUI_PAGE_DIRECTORY # In which folder install page.
!insertmacro MUI_PAGE_INSTFILES # Installing page.
!insertmacro MUI_PAGE_FINISH # Finished installation page.

!insertmacro MUI_UNPAGE_INSTFILES # Uinstalling page

!insertmacro MUI_LANGUAGE "English" # Set the Language of the installer

## Sign the installer and the uninstaller with Authenticode.
## The path to the freshly written binary is provided in %1; sign.ps1 skips signing
## (exit code 0) when no certificate is configured, and fails otherwise. The "= 0"
## comparison makes makensis abort when signing fails.
!define CODESIGN_SCRIPT "${__FILEDIR__}..\..\sign.ps1"
!uninstfinalize 'powershell -NoProfile -ExecutionPolicy Bypass -File "${CODESIGN_SCRIPT}" "%1"' = 0
!finalize 'powershell -NoProfile -ExecutionPolicy Bypass -File "${CODESIGN_SCRIPT}" "%1"' = 0

Name "${INFO_PRODUCTNAME}"
OutFile "..\..\bin\${INFO_PROJECTNAME}-${ARCH}-installer${INSTALLER_NAME_SUFFIX}.exe" # Name of the installer's file.
!if "${INSTALL_SCOPE}" == "user"
  InstallDir "$LOCALAPPDATA\Programs\${INFO_PRODUCTNAME}"
!else
  InstallDir "$PROGRAMFILES64\${INFO_COMPANYNAME}\${INFO_PRODUCTNAME}"
!endif # Default installing folder ($PROGRAMFILES is Program Files folder).
ShowInstDetails show # This will always show the installation details.

Function .onInit
   !insertmacro wails.checkArchitecture

   !if "${INSTALL_SCOPE}" == "user"
     ## Releases up to 0.3.0 installed machine-wide and left an HKLM uninstall
     ## entry, which would make the product appear twice in "Apps & features".
     ## A per-user installer runs unelevated and cannot delete that key, so it
     ## only warns the user to remove the old installation first.
     SetRegView 64
     ReadRegStr $0 HKLM "${UNINST_KEY}" "UninstallString"
     ${If} $0 != ""
       DeleteRegKey HKLM "${UNINST_KEY}" # succeeds only when the installer is elevated
       ReadRegStr $0 HKLM "${UNINST_KEY}" "UninstallString"
       ${If} $0 != ""
         ${IfNot} ${Silent}
           MessageBox MB_OK|MB_ICONINFORMATION "An older machine-wide installation of ${INFO_PRODUCTNAME} was found. Removing it requires administrator rights.$\r$\n$\r$\nPlease uninstall it from Settings > Apps, then run this installer again."
         ${EndIf}
       ${EndIf}
     ${EndIf}
   !endif
FunctionEnd

Section
    !insertmacro wails.setShellContext

    !insertmacro wails.webview2runtime

    SetOutPath $INSTDIR

    !insertmacro wails.files

    CreateShortcut "$SMPROGRAMS\${INFO_PRODUCTNAME}.lnk" "$INSTDIR\${PRODUCT_EXECUTABLE}"
    CreateShortCut "$DESKTOP\${INFO_PRODUCTNAME}.lnk" "$INSTDIR\${PRODUCT_EXECUTABLE}"

    !insertmacro wails.associateFiles
    !insertmacro wails.associateCustomProtocols

    !insertmacro wails.writeUninstaller
SectionEnd

Section "uninstall"
    !insertmacro wails.setShellContext

    RMDir /r "$AppData\${PRODUCT_EXECUTABLE}" # Remove the WebView2 DataPath

    RMDir /r $INSTDIR

    Delete "$SMPROGRAMS\${INFO_PRODUCTNAME}.lnk"
    Delete "$DESKTOP\${INFO_PRODUCTNAME}.lnk"

    !insertmacro wails.unassociateFiles
    !insertmacro wails.unassociateCustomProtocols

    !insertmacro wails.deleteUninstaller
SectionEnd
