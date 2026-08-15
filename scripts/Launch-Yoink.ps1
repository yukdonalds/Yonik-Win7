$ErrorActionPreference = 'Stop'
$projectDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$logFile = Join-Path $PSScriptRoot 'launch.log'
$port = 5173
$viteJs = Join-Path $projectDir 'node_modules\vite\bin\vite.js'
$electronExe = Join-Path $projectDir 'node_modules\electron\dist\electron.exe'
$devExe = Join-Path $projectDir 'node_modules\electron\dist\YOINK-dev.exe'
$wantCapture = $args -contains '--capture'

function Write-Log([string]$msg) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $logFile -Value $line -Encoding UTF8
}

function Show-Error([string]$msg) {
  Write-Log "ERROR: $msg"
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  [System.Windows.Forms.MessageBox]::Show(
    $msg,
    'YOINK',
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Error
  ) | Out-Null
}

function Test-PortOpen([int]$p) {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect('127.0.0.1', $p, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(400)
    if ($ok -and $client.Connected) {
      $client.Close()
      return $true
    }
    $client.Close()
  } catch {}
  return $false
}

function Stop-DevElectron {
  $stopped = $false
  foreach ($name in @('YOINK-dev', 'electron')) {
    $procs = @(Get-Process -Name $name -ErrorAction SilentlyContinue)
    if ($procs.Count -eq 0) { continue }
    $procs | Stop-Process -Force -ErrorAction SilentlyContinue
    $stopped = $true
  }
  return $stopped
}

function Resolve-LaunchExe {
  # Prefer stamped YOINK-dev.exe (hides "Electron" in the taskbar jump list).
  # Never block launch if stamping fails - fall back to electron.exe.
  $stamp = Join-Path $projectDir 'scripts\stamp-dev-electron.cjs'
  if (Test-Path $stamp) {
    Write-Log 'Ensuring stamped YOINK-dev.exe beside Electron DLLs'
    try {
      & $node.Source $stamp 2>&1 | ForEach-Object { Write-Log "stamp: $_" }
    } catch {
      Write-Log ("stamp threw: " + $_.Exception.Message)
    }
  }
  if ((Test-Path -LiteralPath $devExe)) {
    return $devExe
  }
  Write-Log 'Using electron.exe (YOINK-dev.exe not available)'
  return $electronExe
}

try {
  Set-Content -Path $logFile -Value '' -Encoding UTF8
  Write-Log "Launch requested. Project: $projectDir capture=$wantCapture"
  Set-Location -LiteralPath $projectDir

  foreach ($d in @("$env:ProgramFiles\nodejs", "$env:LOCALAPPDATA\Programs\nodejs")) {
    if (Test-Path $d) { $env:Path = "$d;$env:Path" }
  }

  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    Show-Error "Node.js was not found.`nInstall Node.js LTS from https://nodejs.org then try again."
    exit 1
  }

  if (-not (Test-Path $electronExe) -or -not (Test-Path $viteJs)) {
    Write-Log 'Installing npm dependencies...'
    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npm) {
      Show-Error 'npm was not found. Reinstall Node.js.'
      exit 1
    }
    & npm.cmd install --prefix $projectDir
    if ($LASTEXITCODE -ne 0) {
      Show-Error "npm install failed. See scripts\launch.log"
      exit 1
    }
  }

  if (-not (Test-Path $electronExe)) {
    Show-Error "Electron binary missing:`n$electronExe"
    exit 1
  }

  $installed = Get-Process -Name YOINK -ErrorAction SilentlyContinue
  if ($installed) {
    Write-Log "Closing installed YOINK.exe for dev test ($(($installed | Measure-Object).Count) process(es))"
    $installed | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 200
  }

  if (Stop-DevElectron) {
    Write-Log 'Stopped previous dev Electron'
    Start-Sleep -Milliseconds 400
  }

  $launchExe = Resolve-LaunchExe
  if (-not (Test-Path -LiteralPath $launchExe)) {
    Show-Error "Launch binary missing:`n$launchExe"
    exit 1
  }

  $viteReady = Test-PortOpen $port
  if (-not $viteReady) {
    Write-Log "Starting Vite: $viteJs"
    $viteProc = Start-Process -FilePath $node.Source `
      -ArgumentList "`"$viteJs`" --host 127.0.0.1 --port $port --strictPort" `
      -WorkingDirectory $projectDir `
      -WindowStyle Hidden `
      -PassThru

    for ($i = 0; $i -lt 80; $i++) {
      if (Test-PortOpen $port) { $viteReady = $true; break }
      if ($viteProc.HasExited) {
        $code = $viteProc.ExitCode
        Show-Error "Vite exited early (code $code)."
        exit 1
      }
      Start-Sleep -Milliseconds 150
    }

    if (-not $viteReady) {
      Show-Error "Vite did not open port $port."
      exit 1
    }
  } else {
    Write-Log "Vite already listening on $port - reusing"
  }

  $elArgs = @('.', '--yoink-dev')
  if ($wantCapture) { $elArgs = @('.', '--yoink-dev', '--capture') }

  $env:YOINK_DEV = '1'

  Write-Log "Starting YOINK: $launchExe $($elArgs -join ' ')"
  $el = Start-Process -FilePath $launchExe `
    -ArgumentList $elArgs `
    -WorkingDirectory $projectDir `
    -PassThru

  Start-Sleep -Milliseconds 800
  if ($el.HasExited) {
    $code = $el.ExitCode
    Show-Error "YOINK exited immediately (code $code)."
    exit 1
  }

  Write-Log 'Launch OK'
  exit 0
}
catch {
  Show-Error $_.Exception.Message
  exit 1
}
