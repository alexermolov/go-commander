<#
.SYNOPSIS
    Signs a Windows executable with Authenticode (signtool).

.DESCRIPTION
    Shared by the CI workflow and by the NSIS hooks (!finalize / !uninstfinalize
    in project.nsi), so the application binary, the installer and the uninstaller
    are always signed the same way.

    Signing is skipped with exit code 0 when no certificate is configured, so
    local builds, forks and pull requests keep working without secrets.

    Configuration comes from environment variables:
      CODESIGN_PFX_BASE64     base64-encoded .pfx (preferred for CI secrets)
      CODESIGN_PFX_PATH       path to a .pfx on disk (alternative to base64)
      CODESIGN_PFX_PASSWORD   password for the .pfx
      CODESIGN_THUMBPRINT     SHA1 thumbprint of a certificate in the store
      CODESIGN_TIMESTAMP_URL  RFC3161 timestamp server (optional)

.PARAMETER Path
    Executable to sign.

.PARAMETER TimestampUrl
    Overrides CODESIGN_TIMESTAMP_URL.

.EXAMPLE
    ./build/windows/sign.ps1 build/bin/go-commander.exe
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Path,

    [string]$TimestampUrl = $env:CODESIGN_TIMESTAMP_URL
)

$ErrorActionPreference = 'Stop'

$pfxBase64 = $env:CODESIGN_PFX_BASE64
$pfxPath = $env:CODESIGN_PFX_PATH
$thumbprint = $env:CODESIGN_THUMBPRINT

if (-not $pfxBase64 -and -not $pfxPath -and -not $thumbprint) {
    Write-Host "Code signing is not configured, skipping signature for $Path"
    exit 0
}

if (-not (Test-Path -LiteralPath $Path)) {
    throw "Cannot sign missing file: $Path"
}

$file = (Resolve-Path -LiteralPath $Path).Path

if (-not $TimestampUrl) {
    $TimestampUrl = 'http://timestamp.digicert.com'
}

function Find-SignTool {
    $command = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($command) {
        return $command.Source
    }

    $roots = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'),
        (Join-Path $env:ProgramFiles 'Windows Kits\10\bin')
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

    foreach ($root in $roots) {
        $found = Get-ChildItem -LiteralPath $root -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue |
            Where-Object { $_.FullName -match '\\x64\\' } |
            Sort-Object -Property FullName -Descending |
            Select-Object -First 1
        if ($found) {
            return $found.FullName
        }
    }

    return $null
}

$signtool = Find-SignTool
if (-not $signtool) {
    throw 'signtool.exe was not found. Install the Windows SDK (Windows Kits 10).'
}

Write-Host "Using signtool: $signtool"

$signArgs = @('sign', '/fd', 'SHA256', '/td', 'SHA256', '/tr', $TimestampUrl)
$tempPfx = $null

try {
    if ($pfxBase64) {
        $tempPfx = Join-Path ([IO.Path]::GetTempPath()) ('codesign-{0}.pfx' -f [Guid]::NewGuid().ToString('N'))
        [IO.File]::WriteAllBytes($tempPfx, [Convert]::FromBase64String($pfxBase64))
        $signArgs += @('/f', $tempPfx)
    }
    elseif ($pfxPath) {
        $signArgs += @('/f', (Resolve-Path -LiteralPath $pfxPath).Path)
    }
    else {
        $signArgs += @('/sha1', $thumbprint, '/a')
    }

    if (($pfxBase64 -or $pfxPath) -and $env:CODESIGN_PFX_PASSWORD) {
        $signArgs += @('/p', $env:CODESIGN_PFX_PASSWORD)
    }

    $signArgs += $file

    Write-Host "Signing $file"
    & $signtool @signArgs
    if ($LASTEXITCODE -ne 0) {
        throw "signtool failed with exit code $LASTEXITCODE while signing $file"
    }

    Write-Host "Signed $file"
}
finally {
    if ($tempPfx -and (Test-Path -LiteralPath $tempPfx)) {
        Remove-Item -LiteralPath $tempPfx -Force
    }
}
