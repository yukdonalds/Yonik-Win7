# Install YkThumbnailProvider.dll under %LOCALAPPDATA%\YOINK (no spaces) and
# register HKCU COM + .yk ShellEx / IconHandler so Explorer shows real .yk previews.
param(
  [string]$SourceDll = ''
)

$ErrorActionPreference = 'Stop'
$clsid = '{E8B7C2A1-4D5E-4F6A-9B0C-1D2E3F4A5B6C}'
$thumbEx = '{e357fccd-a995-4576-b01f-234630154e96}'
$progId = 'Yoink.yk'
$className = 'YoinkThumb.YkThumbnailProvider'
$asmName = 'YkThumbnailProvider, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null'

if (-not $SourceDll) {
  $root = Split-Path -Parent $PSScriptRoot
  $SourceDll = Join-Path $root 'native\bin\YkThumbnailProvider.dll'
}
if (-not (Test-Path $SourceDll)) {
  throw "Thumbnail DLL not found: $SourceDll"
}

$destDir = Join-Path $env:LOCALAPPDATA 'YOINK'
New-Item -ItemType Directory -Force -Path $destDir | Out-Null
$dest = Join-Path $destDir 'YkThumbnailProvider.dll'
try {
  Copy-Item -LiteralPath $SourceDll -Destination $dest -Force
} catch {
  if (-not (Test-Path $dest)) { throw }
  Write-Host "DLL in use; keeping existing $dest"
}
$codeBase = ([Uri]$dest).AbsoluteUri

function Ensure-Key([string]$p) {
  if (-not (Test-Path $p)) { New-Item -Path $p -Force | Out-Null }
}

function Set-InProc([string]$inproc) {
  Ensure-Key $inproc
  Set-ItemProperty $inproc -Name '(default)' -Value 'mscoree.dll'
  New-ItemProperty $inproc -Name 'ThreadingModel' -Value 'Both' -PropertyType String -Force | Out-Null
  New-ItemProperty $inproc -Name 'Class' -Value $className -PropertyType String -Force | Out-Null
  New-ItemProperty $inproc -Name 'Assembly' -Value $asmName -PropertyType String -Force | Out-Null
  New-ItemProperty $inproc -Name 'RuntimeVersion' -Value 'v4.0.30319' -PropertyType String -Force | Out-Null
  New-ItemProperty $inproc -Name 'CodeBase' -Value $codeBase -PropertyType String -Force | Out-Null

  $ver = Join-Path $inproc '1.0.0.0'
  Ensure-Key $ver
  New-ItemProperty $ver -Name 'Class' -Value $className -PropertyType String -Force | Out-Null
  New-ItemProperty $ver -Name 'Assembly' -Value $asmName -PropertyType String -Force | Out-Null
  New-ItemProperty $ver -Name 'RuntimeVersion' -Value 'v4.0.30319' -PropertyType String -Force | Out-Null
  New-ItemProperty $ver -Name 'CodeBase' -Value $codeBase -PropertyType String -Force | Out-Null
}

Ensure-Key "HKCU:\Software\Classes\CLSID\$clsid"
Set-ItemProperty "HKCU:\Software\Classes\CLSID\$clsid" -Name '(default)' -Value 'YOINK YK Thumbnail Provider'
# Load in Explorer.exe — isolated dllhost often fails to host managed shell extensions
New-ItemProperty "HKCU:\Software\Classes\CLSID\$clsid" -Name 'DisableProcessIsolation' -Value 1 -PropertyType DWord -Force | Out-Null
Remove-ItemProperty "HKCU:\Software\Classes\CLSID\$clsid" -Name 'AppID' -ErrorAction SilentlyContinue
Set-InProc "HKCU:\Software\Classes\CLSID\$clsid\InProcServer32"
Remove-Item "HKCU:\Software\Classes\AppID\$clsid" -Recurse -Force -ErrorAction SilentlyContinue

Ensure-Key 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved'
New-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved' -Name $clsid -Value 'YOINK YK Thumbnail Provider' -PropertyType String -Force | Out-Null

Ensure-Key 'HKCU:\Software\Classes\.yk'
Set-ItemProperty 'HKCU:\Software\Classes\.yk' -Name '(default)' -Value $progId
New-ItemProperty 'HKCU:\Software\Classes\.yk' -Name 'PerceivedType' -Value 'image' -PropertyType String -Force | Out-Null
New-ItemProperty 'HKCU:\Software\Classes\.yk' -Name 'Content Type' -Value 'image/png' -PropertyType String -Force | Out-Null

Ensure-Key "HKCU:\Software\Classes\.yk\ShellEx\$thumbEx"
Set-ItemProperty "HKCU:\Software\Classes\.yk\ShellEx\$thumbEx" -Name '(default)' -Value $clsid
Ensure-Key "HKCU:\Software\Classes\SystemFileAssociations\.yk\ShellEx\$thumbEx"
Set-ItemProperty "HKCU:\Software\Classes\SystemFileAssociations\.yk\ShellEx\$thumbEx" -Name '(default)' -Value $clsid
Ensure-Key "HKCU:\Software\Classes\$progId\ShellEx\$thumbEx"
Set-ItemProperty "HKCU:\Software\Classes\$progId\ShellEx\$thumbEx" -Name '(default)' -Value $clsid

# Icon handler — stops Explorer using electron.exe / YOINK.exe as the .yk icon
Ensure-Key "HKCU:\Software\Classes\.yk\ShellEx\IconHandler"
Set-ItemProperty "HKCU:\Software\Classes\.yk\ShellEx\IconHandler" -Name '(default)' -Value $clsid
Ensure-Key "HKCU:\Software\Classes\$progId\ShellEx\IconHandler"
Set-ItemProperty "HKCU:\Software\Classes\$progId\ShellEx\IconHandler" -Name '(default)' -Value $clsid

Ensure-Key 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\KindMap'
New-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\KindMap' -Name '.yk' -Value 'Picture' -PropertyType String -Force | Out-Null

Ensure-Key "HKCU:\Software\Classes\.yk\DefaultIcon"
Set-ItemProperty "HKCU:\Software\Classes\.yk\DefaultIcon" -Name '(default)' -Value '%SystemRoot%\System32\imageres.dll,-71'
Ensure-Key "HKCU:\Software\Classes\$progId\DefaultIcon"
Set-ItemProperty "HKCU:\Software\Classes\$progId\DefaultIcon" -Name '(default)' -Value '%SystemRoot%\System32\imageres.dll,-71'

Add-Type -Namespace Native -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int w, uint f, IntPtr a, IntPtr b);' -ErrorAction SilentlyContinue
[Native.Shell]::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Host "Registered YK thumbnail provider -> $dest"
