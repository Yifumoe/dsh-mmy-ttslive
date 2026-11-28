# Idempotent launcher for the caption overlay (server + WPF window).
# Safe to call repeatedly: only starts what is missing.
# Paths are relative to this script; override node.exe with TTSLIVE_NODE.
$root = $PSScriptRoot
$log  = Join-Path $root '.cache\launch.log'

function Log([string]$m) {
  try {
    $dir = Split-Path $log
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    ('{0} {1}' -f (Get-Date -Format 'HH:mm:ss'), $m) | Add-Content -Path $log -Encoding UTF8
  } catch {}
}

# node.exe: TTSLIVE_NODE first, then PATH, then the usual per-user / machine install dirs.
$node = $env:TTSLIVE_NODE
if (-not $node -or -not (Test-Path $node)) {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { $node = $cmd.Source }
}
if (-not $node -or -not (Test-Path $node)) {
  $pf   = $env:ProgramFiles
  $pf86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  $lad  = $env:LOCALAPPDATA
  $candidates = @()
  if ($pf)   { $candidates += (Join-Path $pf 'nodejs\node.exe') }
  if ($pf86) { $candidates += (Join-Path $pf86 'nodejs\node.exe') }
  if ($lad)  { $candidates += (Join-Path $lad 'Programs\nodejs\node.exe') }
  foreach ($c in $candidates) {
    if (Test-Path $c) { $node = $c; break }
  }
}
if (-not $node) {
  Log 'node.exe not found; set TTSLIVE_NODE or put node in PATH'
  exit 1
}

$pwsh7 = Join-Path $env:LOCALAPPDATA 'Microsoft\PowerShell\7\pwsh.exe'
$ps = 'powershell.exe'
if (Test-Path $pwsh7) { $ps = $pwsh7 }

# Probe the port the server wrote last time, then fall back to 7788.
$port = 7788
$portFile = Join-Path $root '.cache\ttslive-port.txt'
if (Test-Path $portFile) {
  $raw = ([IO.File]::ReadAllText($portFile)).Trim()
  if ($raw -match '^\d+$') { $port = [int]$raw }
}

$health = $false
try {
  $r = Invoke-WebRequest -Uri ('http://127.0.0.1:' + $port + '/health') -TimeoutSec 1 -UseBasicParsing
  if ($r.StatusCode -eq 200) { $health = $true }
} catch {}

$ui = Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'ttslive\.ps1' -and $_.CommandLine -notmatch 'launch\.ps1|Get-CimInstance' }

$enableLook = $env:TTSLIVE_ENABLE_LOOK -eq '1'
Remove-Item Env:TTSLIVE_LOOK_WINDOW_TOKEN, Env:TTSLIVE_LOOK_WINDOW_PORT -ErrorAction SilentlyContinue
if ($enableLook -and ($health -or $ui)) {
  Log 'look setup requires starting both the server and window together; stop both, then retry'
  exit 1
}

try {
  if ($enableLook) {
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
      $bytes = [byte[]]::new(32)
      $rng.GetBytes($bytes)
      $env:TTSLIVE_LOOK_WINDOW_TOKEN = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    } finally { $rng.Dispose() }
  }

  if (-not $health) {
    $server = Start-Process -FilePath $node -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden -PassThru -ErrorAction Stop
    Log 'started server.js'
    if ($enableLook) {
      # Pass credentials only after confirming the new child owns the published listener.
      $until = [DateTime]::UtcNow.AddSeconds(5)
      do {
        Start-Sleep -Milliseconds 125
        $server.Refresh()
        if ($server.HasExited) { throw 'caption server exited before ready' }
        $published = 0
        try { [void][int]::TryParse(([IO.File]::ReadAllText($portFile)).Trim(), [ref]$published) } catch {}
        if ($published -gt 0 -and $published -le 65535) {
          $listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $published -State Listen -OwningProcess $server.Id -ErrorAction SilentlyContinue
          if ($listener) { $env:TTSLIVE_LOOK_WINDOW_PORT = [string]$published; break }
        }
      } while ([DateTime]::UtcNow -lt $until)
      if (-not $env:TTSLIVE_LOOK_WINDOW_PORT) { throw 'could not verify the caption listener for look' }
    } else { Start-Sleep -Milliseconds 700 }
  } else { Log 'server already up' }

  if (-not $ui) {
    $windowPath = '"' + (Join-Path $root 'ttslive.ps1') + '"'
    Start-Process -FilePath $ps -WindowStyle Hidden -ArgumentList @(
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $windowPath
    ) -ErrorAction Stop
    Log ('started ttslive.ps1 via ' + $ps)
  } else { Log ('window already up pid=' + ($ui | Select-Object -First 1).ProcessId) }
} catch {
  Log ('startup failed: ' + $_.Exception.Message)
  exit 1
} finally {
  Remove-Item Env:TTSLIVE_LOOK_WINDOW_TOKEN, Env:TTSLIVE_LOOK_WINDOW_PORT -ErrorAction SilentlyContinue
}
