# Generates a self-signed code signing certificate and prints the values for
# GitHub Actions secrets. Uses .NET APIs so the Cert: provider is not required.
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Security

$password = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })

$rsa = [Security.Cryptography.RSA]::Create(4096)
$request = New-Object Security.Cryptography.X509Certificates.CertificateRequest(
    'CN=Go Commander, O=Aleksei Ermolov',
    $rsa,
    [Security.Cryptography.HashAlgorithmName]::SHA256,
    [Security.Cryptography.RSASignaturePadding]::Pkcs1)

$ekuOids = New-Object Security.Cryptography.OidCollection
[void]$ekuOids.Add((New-Object Security.Cryptography.Oid('1.3.6.1.5.5.7.3.3', 'Code Signing')))
$request.CertificateExtensions.Add(
    (New-Object Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension($ekuOids, $false)))
$request.CertificateExtensions.Add(
    (New-Object Security.Cryptography.X509Certificates.X509KeyUsageExtension(
        [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $true)))

$cert = $request.CreateSelfSigned(
    [DateTimeOffset]::Now.AddDays(-1),
    [DateTimeOffset]::Now.AddYears(3))

$pfxBytes = $cert.Export(
    [Security.Cryptography.X509Certificates.X509ContentType]::Pfx,
    $password)

$base64 = [Convert]::ToBase64String($pfxBytes)
$outputPath = Join-Path $env:TEMP 'go-commander-codesign-secret.txt'

$content = 'WINDOWS_CODESIGN_PFX_BASE64=' + $base64 + [Environment]::NewLine +
    'WINDOWS_CODESIGN_PASSWORD=' + $password + [Environment]::NewLine
[IO.File]::WriteAllText($outputPath, $content, (New-Object Text.UTF8Encoding($false)))

# Keep the pfx next to the values so the generated pair can be tested right away.
$pfxPath = Join-Path $env:TEMP 'go-commander-codesign.pfx'
[IO.File]::WriteAllBytes($pfxPath, $pfxBytes)

'thumbprint=' + $cert.Thumbprint
'notAfter=' + $cert.NotAfter.ToString('yyyy-MM-dd')
'base64 length=' + $base64.Length
'values file=' + $outputPath
'pfx file=' + $pfxPath
