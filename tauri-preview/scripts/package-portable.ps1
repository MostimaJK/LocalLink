[CmdletBinding()]
param([switch]$RequireSizeTarget, [switch]$DiagnosticPreview)

$ErrorActionPreference = 'Stop'
if (!$DiagnosticPreview) {
    throw 'The current Vue screen is a diagnostic UI. Packaging requires explicit -DiagnosticPreview until the original UI is restored and verified.'
}
Set-Location (Split-Path $PSScriptRoot -Parent)
$limit = 82049836
$fileName = 'LocalLink-1.2.4-Tauri-Preview-Portable.exe'
Copy-Item -LiteralPath 'src-tauri/target/x86_64-pc-windows-msvc/release/locallink-tauri-preview.exe' -Destination (Join-Path '.build' $fileName)
$file = Get-Item -LiteralPath (Join-Path '.build' $fileName)
$hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $($file.Name)" | Set-Content -Encoding ascii .build/SHA256SUMS.txt
$commit = git rev-parse HEAD
if ($LASTEXITCODE -ne 0) { throw 'Could not determine the source commit' }
$components = Get-Content .build/components.json -Raw | ConvertFrom-Json
$manifest = [ordered]@{
    version = '1.2.4'
    commit = $commit
    bytes = $file.Length
    sha256 = $hash
    targetBytes = $limit
    deltaBytes = ($file.Length - $limit)
    estimatedExtractedRuntimeBytes = $components.extractedBytes
}
$manifest | ConvertTo-Json | Set-Content .build/build.json
$manifest | ConvertTo-Json
if ($RequireSizeTarget -and $file.Length -gt $limit) {
    throw "Portable EXE exceeds the $limit-byte limit"
}
