<#
  Private PostgreSQL cluster for local development on Windows without Docker.

  `install` downloads micromamba (checksum-verified) and uses it to put PostgreSQL 16
  and pgvector from conda-forge into a private folder. No administrator rights, no
  compiler, and the system PostgreSQL service and its databases are never touched.

  Usage:  powershell -File scripts/dev-db.ps1 [install|start|stop|status|reset]

  Reads DEV_DB_PORT and DEV_DB_SUPERUSER_PASSWORD from the repo's .env file.
  Override locations with DOCSAYS_PG_HOME (everything) or PG_BIN (other binaries;
  they must have pgvector installed).
  If you have Docker, ignore this script and use `docker compose up` instead.
#>
param(
  [ValidateSet('install', 'start', 'stop', 'status', 'reset')]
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
$base = if ($env:DOCSAYS_PG_HOME) { $env:DOCSAYS_PG_HOME } else { Join-Path $env:LOCALAPPDATA 'docsays-pg' }
$envDir = Join-Path $base 'pg16'
$bundledBin = Join-Path $envDir 'Library\bin'
$pgBin = if ($env:PG_BIN) { $env:PG_BIN } else { $bundledBin }
$logFile = Join-Path $base 'postgres.log'

function Install-Postgres {
  if (Test-Path -LiteralPath (Join-Path $bundledBin 'pg_ctl.exe')) {
    Write-Host "PostgreSQL 16 + pgvector already installed in $envDir."
    return
  }
  $tools = Join-Path $base 'tools'
  New-Item -ItemType Directory -Force $tools | Out-Null
  $exe = Join-Path $tools 'micromamba.exe'
  $url = 'https://github.com/mamba-org/micromamba-releases/releases/latest/download/micromamba-win-64'
  $ProgressPreference = 'SilentlyContinue'
  if (-not (Test-Path -LiteralPath $exe)) {
    Write-Host 'Downloading micromamba...'
    Invoke-WebRequest -Uri $url -OutFile $exe -UseBasicParsing
  }
  $expected = (Invoke-WebRequest -Uri "$url.sha256" -UseBasicParsing).Content
  if ($expected -is [byte[]]) { $expected = [Text.Encoding]::ASCII.GetString($expected) }
  $actual = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $expected.Trim().ToLower()) {
    Remove-Item -LiteralPath $exe -Force
    throw 'micromamba checksum mismatch; the download was deleted.'
  }
  $env:MAMBA_ROOT_PREFIX = Join-Path $base 'mamba'
  Write-Host 'Installing PostgreSQL 16 and pgvector from conda-forge (a few minutes)...'
  & $exe create -y -p $envDir -c conda-forge --override-channels 'postgresql=16' 'pgvector' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'micromamba could not install PostgreSQL 16 + pgvector.' }
  Write-Host "Installed into $envDir."
}

function Assert-Binaries {
  if (Test-Path -LiteralPath (Join-Path $pgBin 'pg_ctl.exe')) { return }
  if ($pgBin -eq $bundledBin) { Install-Postgres; return }
  throw "PostgreSQL binaries not found in '$pgBin'. Unset PG_BIN to use the bundled install."
}

function Get-DataDir {
  # One data folder per major version: a cluster can only be opened by its own major.
  $versionText = & (Join-Path $pgBin 'pg_ctl.exe') --version
  if ($versionText -notmatch '(\d+)\.') { throw "Could not read the PostgreSQL version from '$versionText'." }
  return Join-Path $base "data-pg$($Matches[1])"
}

function Test-Running {
  if (-not (Test-Path -LiteralPath (Join-Path $script:dataDir 'PG_VERSION'))) { return $false }
  # Under 'Stop', Windows PowerShell turns a native program's stderr into an exception.
  try { & (Join-Path $pgBin 'pg_ctl.exe') -D $script:dataDir status *> $null } catch { return $false }
  return ($LASTEXITCODE -eq 0)
}

function Initialize-Cluster {
  if (Test-Path -LiteralPath (Join-Path $script:dataDir 'PG_VERSION')) { return }
  if (-not $password) { throw "DEV_DB_SUPERUSER_PASSWORD is missing from $envFile (copy .env.example to .env first)." }
  New-Item -ItemType Directory -Force $base | Out-Null
  $pwFile = Join-Path $base 'pwfile.tmp'
  [IO.File]::WriteAllText($pwFile, $password, (New-Object Text.UTF8Encoding($false)))
  try {
    & (Join-Path $pgBin 'initdb.exe') -D $script:dataDir -U postgres --auth=scram-sha-256 "--pwfile=$pwFile" -E UTF8 --locale=C | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'initdb failed' }
  }
  finally {
    Remove-Item -LiteralPath $pwFile -Force -ErrorAction SilentlyContinue
  }
  $conf = @(
    '',
    '# --- docsays private dev cluster ---',
    "port = $port",
    "listen_addresses = '127.0.0.1'",
    'max_connections = 50',
    'shared_buffers = 128MB'
  )
  Add-Content -LiteralPath (Join-Path $script:dataDir 'postgresql.conf') -Value $conf -Encoding ascii
  Write-Host "Initialised private cluster in $($script:dataDir) (port $port)."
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

if ($Command -eq 'install') { Install-Postgres; return }

Assert-Binaries
$script:dataDir = Get-DataDir

switch ($Command) {
  'start' {
    Initialize-Cluster
    if (-not (Test-Running)) {
      # Start-Process (not a pipeline) so the server does not inherit this shell's
      # output handles; otherwise the calling shell waits on the server forever.
      $pgCtlArgs = @('-D', "`"$($script:dataDir)`"", '-l', "`"$logFile`"", '-w', '-t', '60', 'start')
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
      & (Join-Path $pgBin 'pg_ctl.exe') -D $script:dataDir -m fast -w stop | Out-Null
      Write-Host 'Dev database stopped.'
    }
    else { Write-Host 'Dev database is not running.' }
  }
  'status' {
    if (Test-Running) { Write-Host "Running on 127.0.0.1:$port, data in $($script:dataDir)" }
    else { Write-Host 'Not running.' }
  }
  'reset' {
    if (Test-Running) { & (Join-Path $pgBin 'pg_ctl.exe') -D $script:dataDir -m fast -w stop | Out-Null }
    if (Test-Path -LiteralPath $script:dataDir) { Remove-Item -LiteralPath $script:dataDir -Recurse -Force }
    Write-Host 'Dev database data removed. Run "start" to create a fresh cluster.'
  }
}
