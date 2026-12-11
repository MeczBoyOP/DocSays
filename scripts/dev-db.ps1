<#
  Private PostgreSQL cluster for local development on Windows without Docker.

  It reuses the binaries of an installed PostgreSQL (default: version 18 from the
  EDB installer) but keeps its own data directory, port and passwords, so it never
  touches the system service or its databases. No administrator rights needed.

  Usage:  powershell -File scripts/dev-db.ps1 [start|stop|status|reset]

  Reads DEV_DB_PORT and DEV_DB_SUPERUSER_PASSWORD from the repo's .env file.
  If you have Docker, ignore this script and use `docker compose up` instead.
#>
param(
  [ValidateSet('start', 'stop', 'status', 'reset')]
  [string]$Command = 'start'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $repoRoot '.env'

function Read-DotEnv([string]$path) {
  $map = @{}
  if (-not (Test-Path -LiteralPath $path)) { return $map }
  foreach ($line in Get-Content -LiteralPath $path) {
    if ($line -match '^\s*#' -or $line -notmatch '=') { continue }
    $idx = $line.IndexOf('=')
    $map[$line.Substring(0, $idx).Trim()] = $line.Substring($idx + 1).Trim()
  }
  return $map
}

$cfg = Read-DotEnv $envFile
$port = if ($cfg['DEV_DB_PORT']) { $cfg['DEV_DB_PORT'] } else { '54329' }
$password = $cfg['DEV_DB_SUPERUSER_PASSWORD']
$pgBin = if ($env:PG_BIN) { $env:PG_BIN } else { 'C:\Program Files\PostgreSQL\18\bin' }
$base = if ($env:DOCSAYS_PG_HOME) { $env:DOCSAYS_PG_HOME } else { Join-Path $env:LOCALAPPDATA 'docsays-pg' }
$dataDir = Join-Path $base 'data'
$logFile = Join-Path $base 'postgres.log'
$extDir = Join-Path $base 'extensions'

if (-not (Test-Path -LiteralPath (Join-Path $pgBin 'pg_ctl.exe'))) {
  throw "PostgreSQL binaries not found in '$pgBin'. Set PG_BIN to your PostgreSQL bin folder."
}

function Test-Running {
  & (Join-Path $pgBin 'pg_ctl.exe') -D $dataDir status *> $null
  return ($LASTEXITCODE -eq 0)
}

function Initialize-Cluster {
  if (Test-Path -LiteralPath (Join-Path $dataDir 'PG_VERSION')) { return }
  if (-not $password) { throw "DEV_DB_SUPERUSER_PASSWORD is missing from $envFile (copy .env.example to .env first)." }
  New-Item -ItemType Directory -Force $base | Out-Null
  New-Item -ItemType Directory -Force $extDir | Out-Null
  $pwFile = Join-Path $base 'pwfile.tmp'
  [IO.File]::WriteAllText($pwFile, $password, (New-Object Text.UTF8Encoding($false)))
  try {
    & (Join-Path $pgBin 'initdb.exe') -D $dataDir -U postgres --auth=scram-sha-256 "--pwfile=$pwFile" -E UTF8 --locale=C | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'initdb failed' }
  }
  finally {
    Remove-Item -LiteralPath $pwFile -Force -ErrorAction SilentlyContinue
  }
  $extPosix = $extDir -replace '\\', '/'
  $conf = @(
    '',
    '# --- docsays private dev cluster ---',
    "port = $port",
    "listen_addresses = '127.0.0.1'",
    'max_connections = 50',
    'shared_buffers = 128MB',
    "# Extensions (pgvector) can be dropped into the user-writable folder below.",
    "extension_control_path = '$extPosix;`$system'",
    "dynamic_library_path = '$extPosix;`$libdir'"
  )
  Add-Content -LiteralPath (Join-Path $dataDir 'postgresql.conf') -Value $conf -Encoding ascii
  Write-Host "Initialised private cluster in $dataDir (port $port)."
}

function Invoke-Psql([string]$db, [string]$sql) {
  $env:PGPASSWORD = $password
  try {
    $out = & (Join-Path $pgBin 'psql.exe') -h 127.0.0.1 -p $port -U postgres -d $db -v ON_ERROR_STOP=1 -At -c $sql
    if ($LASTEXITCODE -ne 0) { throw "psql failed: $sql" }
    return $out
  }
  finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  }
}

switch ($Command) {
  'start' {
    Initialize-Cluster
    if (-not (Test-Running)) {
      # Start-Process (not a pipeline) so the server does not inherit this shell's
      # output handles; otherwise the calling shell waits on the server forever.
      $pgCtlArgs = @('-D', "`"$dataDir`"", '-l', "`"$logFile`"", '-w', '-t', '60', 'start')
      $proc = Start-Process -FilePath (Join-Path $pgBin 'pg_ctl.exe') -ArgumentList $pgCtlArgs -WindowStyle Hidden -PassThru
      $proc.WaitForExit()
      if ($proc.ExitCode -ne 0) { throw "PostgreSQL failed to start. See $logFile" }
    }
    $exists = Invoke-Psql 'postgres' "SELECT 1 FROM pg_database WHERE datname = 'docsays'"
    if ($exists -ne '1') { Invoke-Psql 'postgres' 'CREATE DATABASE docsays' | Out-Null }
    Write-Host "Dev database is running on 127.0.0.1:$port (database 'docsays')."
  }
  'stop' {
    if (Test-Running) {
      & (Join-Path $pgBin 'pg_ctl.exe') -D $dataDir -m fast -w stop | Out-Null
      Write-Host 'Dev database stopped.'
    }
    else { Write-Host 'Dev database is not running.' }
  }
  'status' {
    if (Test-Running) { Write-Host "Running on 127.0.0.1:$port, data in $dataDir" }
    else { Write-Host 'Not running.' }
  }
  'reset' {
    if (Test-Running) { & (Join-Path $pgBin 'pg_ctl.exe') -D $dataDir -m fast -w stop | Out-Null }
    if (Test-Path -LiteralPath $dataDir) { Remove-Item -LiteralPath $dataDir -Recurse -Force }
    Write-Host 'Dev database data removed. Run "start" to create a fresh cluster.'
  }
}
