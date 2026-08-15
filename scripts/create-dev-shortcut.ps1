$ErrorActionPreference = 'Stop'

$projectDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'YOINK Test.lnk'
$launcher = Join-Path $projectDir 'scripts\Launch-Yoink.ps1'
$iconSrc = Join-Path $projectDir 'build\icon.ico'

if (-not (Test-Path $launcher)) { throw "Launcher not found: $launcher" }
if (-not (Test-Path $iconSrc)) { throw "Icon not found: $iconSrc" }

# Fresh icon path so Explorer picks up current art (and does not clash with install shortcut cache)
$iconDir = Join-Path $projectDir 'build'
Get-ChildItem -LiteralPath $iconDir -Filter 'yoink-test-desktop-*.ico' -ErrorAction SilentlyContinue |
  Remove-Item -Force -ErrorAction SilentlyContinue
$icon = Join-Path $iconDir ("yoink-test-desktop-{0}.ico" -f (Get-Date -Format 'yyyyMMddHHmmss'))
Copy-Item -LiteralPath $iconSrc -Destination $icon -Force

if (Test-Path $shortcutPath) { Remove-Item -LiteralPath $shortcutPath -Force }

$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($shortcutPath)
$sc.TargetPath = 'powershell.exe'
$sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`""
$sc.WorkingDirectory = $projectDir
$sc.WindowStyle = 7
$sc.Description = 'YOINK (dev) — launches current source for testing via Vite + Electron'
$sc.IconLocation = "$icon,0"
$sc.Save()

try {
  $code = @'
using System;
using System.Runtime.InteropServices;
public class YoinkTestShellRefresh {
  [DllImport("shell32.dll")] public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
  public static void Refresh() { SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero); }
}
'@
  Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue
  [YoinkTestShellRefresh]::Refresh()
} catch {}

Write-Host "Desktop shortcut created:"
Write-Host $shortcutPath
Write-Host "Runs: $launcher"
