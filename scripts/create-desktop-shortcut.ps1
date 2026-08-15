$ErrorActionPreference = 'Stop'

$projectDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'YOINK.lnk'
$launcher = Join-Path $projectDir 'scripts\Launch-Yoink.ps1'
$iconSrc = Join-Path $projectDir 'build\icon.ico'
$claim = Join-Path $projectDir 'scripts\claim-print-screen.ps1'

if (-not (Test-Path $launcher)) { throw "Launcher not found: $launcher" }
if (-not (Test-Path $iconSrc)) { throw "Icon not found: $iconSrc" }

if (Test-Path $claim) {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $claim | Out-Null
}

# Windows caches .lnk icons by path — use a fresh copy name so Explorer shows the new art
$iconDir = Join-Path $projectDir 'build'
Get-ChildItem -LiteralPath $iconDir -Filter 'yoink-desktop-*.ico' -ErrorAction SilentlyContinue |
  Remove-Item -Force -ErrorAction SilentlyContinue
$icon = Join-Path $iconDir ("yoink-desktop-{0}.ico" -f (Get-Date -Format 'yyyyMMddHHmmss'))
Copy-Item -LiteralPath $iconSrc -Destination $icon -Force

foreach ($oldName in @('ANCA Grabit.lnk', 'Cherni Grab.lnk', 'ANCA Grab It.lnk', 'YOINK.lnk')) {
  $old = Join-Path $desktop $oldName
  if (Test-Path $old) { Remove-Item -LiteralPath $old -Force }
}

$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($shortcutPath)
$sc.TargetPath = 'powershell.exe'
$sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`""
$sc.WorkingDirectory = $projectDir
$sc.WindowStyle = 7
$sc.Description = 'YOINK — screen capture and annotate'
$sc.IconLocation = "$icon,0"
$sc.Save()

# Ask Explorer to refresh icons
try {
  $code = @'
using System;
using System.Runtime.InteropServices;
public class YoinkShellRefresh {
  [DllImport("shell32.dll")] public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
  public static void Refresh() { SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero); }
}
'@
  Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue
  [YoinkShellRefresh]::Refresh()
} catch {}
try { & ie4uinit.exe -show } catch {}

Write-Host "Desktop shortcut created:"
Write-Host $shortcutPath
Write-Host "Icon: $icon"
