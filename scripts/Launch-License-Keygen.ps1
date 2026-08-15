$ErrorActionPreference = 'Stop'

$projectDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$privateKey = Join-Path $projectDir 'scripts\keys\yoink-license-private.pem'
$keygen = Join-Path $projectDir 'scripts\license-keygen.cjs'

Write-Host ''
Write-Host 'YOINK license keygen' -ForegroundColor Cyan
Write-Host 'Private key stays on this machine — do not share the key file.' -ForegroundColor DarkGray
Write-Host ''

if (-not (Test-Path -LiteralPath $privateKey)) {
  Write-Host "Missing private key:" -ForegroundColor Red
  Write-Host "  $privateKey"
  Write-Host 'Restore your backup of yoink-license-private.pem into scripts\keys\'
  Write-Host ''
  Read-Host 'Press Enter to close'
  exit 1
}

if (-not (Test-Path -LiteralPath $keygen)) {
  Write-Host "Missing keygen script: $keygen" -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}

$install = Read-Host 'Paste install code from YOINK About'
$install = ($install | ForEach-Object { $_.Trim() })
if (-not $install) {
  Write-Host 'No install code entered.' -ForegroundColor Yellow
  Read-Host 'Press Enter to close'
  exit 1
}

Write-Host ''
Push-Location $projectDir
try {
  $output = & node $keygen $install 2>&1
  $exit = $LASTEXITCODE
} finally {
  Pop-Location
}

$output | ForEach-Object { Write-Host $_ }

if ($exit -ne 0) {
  Write-Host ''
  Write-Host 'Keygen failed.' -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit $exit
}

# Pull the Y1.… line and copy to clipboard
$keyLine = ($output | Where-Object { $_ -match '^Y1\.' } | Select-Object -First 1)
if ($keyLine) {
  try {
    Set-Clipboard -Value $keyLine
    Write-Host 'Copied security key to clipboard.' -ForegroundColor Green
  } catch {
    Write-Host 'Could not copy to clipboard — copy the Y1. line above manually.' -ForegroundColor Yellow
  }
}

Write-Host ''
Read-Host 'Press Enter to close'
