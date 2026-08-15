$ErrorActionPreference = 'Stop'

$projectDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'YOINK Keygen.lnk'
$launcher = Join-Path $projectDir 'scripts\Launch-License-Keygen.ps1'
$iconSrc = Join-Path $projectDir 'build\icon.ico'

if (-not (Test-Path $launcher)) { throw "Launcher not found: $launcher" }

$wsh = New-Object -ComObject WScript.Shell
if (Test-Path $shortcutPath) { Remove-Item -LiteralPath $shortcutPath -Force }

$sc = $wsh.CreateShortcut($shortcutPath)
$sc.TargetPath = 'powershell.exe'
$sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$launcher`""
$sc.WorkingDirectory = $projectDir
$sc.WindowStyle = 1
$sc.Description = 'YOINK private license keygen — paste install code, get a 1-year key'
if (Test-Path $iconSrc) {
  $sc.IconLocation = "$iconSrc,0"
}
$sc.Save()

Write-Host "Desktop shortcut created:"
Write-Host $shortcutPath
Write-Host "Runs: $launcher"
