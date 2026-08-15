# Force Print Screen away from Windows Snipping Tool so YOINK can own it.
$ErrorActionPreference = 'SilentlyContinue'

$path = 'HKCU:\Control Panel\Keyboard'
if (-not (Test-Path $path)) {
  New-Item -Path $path -Force | Out-Null
}

# Official toggle: Settings → Bluetooth & devices → Keyboard →
# “Use the Print screen key to open screen capture”
Set-ItemProperty -Path $path -Name 'PrintScreenKeyForSnippingEnabled' -Type DWord -Value 0 -Force
& reg.exe add 'HKCU\Control Panel\Keyboard' /v PrintScreenKeyForSnippingEnabled /t REG_DWORD /d 0 /f | Out-Null

# Kill any snipping overlay already running / listening for PrtScn
foreach ($name in @('ScreenClippingHost', 'SnippingTool', 'ScreenSketch')) {
  Get-Process -Name $name -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}

$val = (Get-ItemProperty -Path $path -Name 'PrintScreenKeyForSnippingEnabled' -ErrorAction SilentlyContinue).PrintScreenKeyForSnippingEnabled
if ($val -eq 0) {
  Write-Host 'Print Screen claimed for YOINK (Windows snipping hotkey off).'
  exit 0
}
Write-Host 'Warning: could not verify PrintScreenKeyForSnippingEnabled=0'
exit 1
