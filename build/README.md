# Build Directory

The build directory is used to house all the build files and assets for your application. 

The structure is:

* bin - Output directory
* darwin - macOS specific files
* windows - Windows specific files

## Mac

The `darwin` directory holds files specific to Mac builds.
These may be customised and used as part of the build. To return these files to the default state, simply delete them
and
build with `wails build`.

The directory contains the following files:

- `Info.plist` - the main plist file used for Mac builds. It is used when building using `wails build`.
- `Info.dev.plist` - same as the main plist file but used when building using `wails dev`.

## Windows

The `windows` directory contains the manifest and rc files used when building with `wails build`.
These may be customised for your application. To return these files to the default state, simply delete them and
build with `wails build`.

- `icon.ico` - The icon used for the application. This is used when building using `wails build`. If you wish to
  use a different icon, simply replace this file with your own. If it is missing, a new `icon.ico` file
  will be created using the `appicon.png` file in the build directory.
- `installer/*` - The files used to create the Windows installer. These are used when building using `wails build`.
- `info.json` - Application details used for Windows builds. The data here will be used by the Windows installer,
  as well as the application itself (right click the exe -> properties -> details)
- `wails.exe.manifest` - The main application manifest file.
- `sign.ps1` - Authenticode signing helper used by the installer and by CI (see below).
- `new-codesign-cert.ps1` - generates a throwaway self-signed code signing
  certificate and writes ready-to-use secret values into `%TEMP%` (see below).

## Code signing (Windows)

Three artifacts are signed with Authenticode: the application binary
`build/bin/go-commander.exe`, the installer and the embedded uninstaller.

The application binary is packaged *into* the installer, so it must be signed
**before** `makensis` runs. The installer and uninstaller are signed by the
`!finalize` / `!uninstfinalize` hooks in `installer/project.nsi`, which call
`sign.ps1`.

`sign.ps1` reads the certificate from environment variables and exits with code
0 without signing when none is set, so local builds and forks work unchanged:

| Variable | Meaning |
| --- | --- |
| `CODESIGN_PFX_BASE64` | base64-encoded `.pfx` (used in CI) |
| `CODESIGN_PFX_PATH` | path to a `.pfx` on disk |
| `CODESIGN_PFX_PASSWORD` | password of the `.pfx` |
| `CODESIGN_THUMBPRINT` | SHA1 thumbprint of a certificate in the store |
| `CODESIGN_TIMESTAMP_URL` | RFC3161 timestamp server, defaults to `http://timestamp.digicert.com` |

CI reads the `.pfx` from repository secrets. Add them under
Settings → Secrets and variables → Actions:

- `WINDOWS_CODESIGN_PFX_BASE64` — base64 of the `.pfx`, e.g.
  `[Convert]::ToBase64String([IO.File]::ReadAllBytes('codesign.pfx'))`
- `WINDOWS_CODESIGN_PASSWORD` — the `.pfx` password

### Self-signed certificate

For a personal project without a CA certificate, `new-codesign-cert.ps1`
generates a throwaway self-signed code signing certificate and writes both
secret values to `%TEMP%\go-commander-codesign-secret.txt`:

```powershell
.\build\windows\new-codesign-cert.ps1
Get-Content (Join-Path $env:TEMP 'go-commander-codesign-secret.txt')
```

Such a certificate produces a real Authenticode signature with a verified
timestamp, but Windows still shows an unknown publisher, because the root is
not trusted by anyone else. Only an OV/EV certificate or a cloud signing
service (for example Azure Trusted Signing) removes that warning.

To keep a `.pfx` for local signing, decode it from the secret value:

```powershell
$base64 = (Get-Content (Join-Path $env:TEMP 'go-commander-codesign-secret.txt') |
    Where-Object { $_ -like 'WINDOWS_CODESIGN_PFX_BASE64=*' }) -replace '^WINDOWS_CODESIGN_PFX_BASE64=', ''
[IO.File]::WriteAllBytes('C:\certs\codesign.pfx', [Convert]::FromBase64String($base64))
```

Local build with signing:

```powershell
$env:CODESIGN_PFX_PATH = 'C:\certs\codesign.pfx'
$env:CODESIGN_PFX_PASSWORD = '...'

wails build -clean -nsis -platform windows/amd64
.\build\windows\sign.ps1 build\bin\go-commander.exe

Push-Location build\windows\installer
makensis "-DARG_WAILS_AMD64_BINARY=..\..\bin\go-commander.exe" project.nsi
Pop-Location
```

Verify the result with `signtool verify /pa /v <file>`; for a self-signed
certificate `signtool` reports an untrusted root and
`Get-AuthenticodeSignature` returns `UnknownError`, which still means the file
was signed (check `SignerCertificate`). With a CA certificate the status must
be `Valid`.

Note that signing changes the binary, so sign before the installer is packed;
otherwise the installed application keeps an unsigned (or broken) signature.