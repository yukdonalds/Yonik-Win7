# Build the Explorer thumbnail COM DLL (no Visual Studio required).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'native\YkThumbnailProvider.cs'
$outDir = Join-Path $root 'native\bin'
$out = Join-Path $outDir 'YkThumbnailProvider.dll'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not (Test-Path $csc)) {
  throw "csc.exe not found at $csc"
}
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
& $csc /nologo /target:library /r:System.Drawing.dll /out:$out $src
if ($LASTEXITCODE -ne 0) { throw "csc failed ($LASTEXITCODE)" }
Write-Host "Built $out"
