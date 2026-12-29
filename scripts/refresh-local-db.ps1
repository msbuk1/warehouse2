<#
.SYNOPSIS
    Pull the latest main from GitHub, reset the local database, migrate to head
    and seed the demo dataset.

.DESCRIPTION
    Full local refresh of the warehouse2 checkout (default: the checkout that
    contains this script). Nothing uses containers.

    What it does, in order:
      1. Checks the checkout, backend, frontend and backend\.env exist.
      2. Pulls the latest main from GitHub with "git pull --ff-only origin main".
         Requires a clean tracked tree and that main is checked out. It never
         stashes, resets or checks out anything; it aborts instead.
      3. Stops the servers on the API/frontend ports and any app.worker process.
      4. Snapshots the database with pg_dump into backend\data\backups\.
      5. Drops and recreates the public schema (destructive refresh).
      6. Installs backend dependencies, runs "alembic upgrade head" and the
         identity seed (creates the administrator; needs a password).
      7. Installs frontend dependencies, starts uvicorn, the worker and Vite.
      8. Waits for /api/v1/ready, then runs scripts\seed_demo.py to seed the
         Demo Distribution Ltd dataset.

    The password for the administrator is taken from -AdminPassword, then
    WAREHOUSE2_SEED_ADMIN_PASSWORD, otherwise prompted for. It is never printed.

.EXAMPLE
    .\scripts\refresh-local-db.ps1
    Pull main, snapshot and reset the database, migrate, seed and start the app.

.EXAMPLE
    .\scripts\refresh-local-db.ps1 -AdminPassword "replace-with-a-strong-password"
    Non-interactive run supplying the initial administrator password.

.EXAMPLE
    .\scripts\refresh-local-db.ps1 -SkipPull -SkipInstall
    Refresh and seed the code and database already on disk without pulling or
    installing dependencies.
#>
[CmdletBinding()]
param(
    [string]$RepoPath,
    [string]$PythonPath,
    [string]$AdminLogin = 'admin',
    [string]$AdminPassword,
    [int]$ApiPort = 8000,
    [int]$FrontendPort = 5173,
    [switch]$SkipPull,
    [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $RepoPath) { $RepoPath = Split-Path -Parent $ScriptDir }
$BackendDir = Join-Path $RepoPath 'backend'
$FrontendDir = Join-Path $RepoPath 'frontend'
$SeedScript = Join-Path $ScriptDir 'seed_demo.py'
$ApiBase = "http://127.0.0.1:$ApiPort"
$FrontendUrl = "http://127.0.0.1:$FrontendPort"

function Write-Step([string]$Message) {
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Write-Warn2([string]$Message) {
    Write-Host "WARNING: $Message" -ForegroundColor Yellow
}

function Invoke-Native {
    param([string]$FilePath, [string[]]$Arguments, [string]$WorkingDirectory)
    $pushed = $false
    if ($WorkingDirectory) { Push-Location $WorkingDirectory; $pushed = $true }
    try {
        & $FilePath @Arguments | Out-Host
        return $LASTEXITCODE
    } finally {
        if ($pushed) { Pop-Location }
    }
}

function Invoke-NativeOrThrow {
    param([string]$FilePath, [string[]]$Arguments, [string]$WorkingDirectory, [string]$What)
    $code = Invoke-Native -FilePath $FilePath -Arguments $Arguments -WorkingDirectory $WorkingDirectory
    if ($code -ne 0) { throw "$What failed with exit code $code." }
}

function Resolve-Tool {
    param([string[]]$Names, [string[]]$FallbackPaths)
    foreach ($name in $Names) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd) { return $cmd.Source }
    }
    foreach ($path in $FallbackPaths) {
        if ($path -and (Test-Path $path)) { return $path }
    }
    return $null
}

function Join-IfSet {
    param([string]$Base, [string]$Child)
    if (-not $Base) { return $null }
    return (Join-Path $Base $Child)
}

function Get-ListenerPid([int]$Port) {
    try {
        $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop |
            Select-Object -First 1
        if ($conn) { return [int]$conn.OwningProcess }
    } catch {
        $lines = netstat -ano -p TCP 2>$null
        foreach ($line in $lines) {
            if ($line -match "^\s*TCP\s+\S+:$Port\s+\S+\s+LISTENING\s+(\d+)") {
                return [int]$Matches[1]
            }
        }
    }
    return $null
}

function Stop-ProcessTree([int]$ProcessId, [string]$What) {
    try {
        & taskkill.exe /PID $ProcessId /T /F 2>$null | Out-Null
        Write-Host "Stopped $What (PID $ProcessId)."
    } catch {
        Write-Warn2 "Could not stop $What (PID $ProcessId): $($_.Exception.Message)"
    }
}

function Get-WorkerPids {
    $pids = @()
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" -ErrorAction Stop
        foreach ($proc in $procs) {
            if ($proc.CommandLine -and $proc.CommandLine -match 'app\.worker') {
                $pids += [int]$proc.ProcessId
            }
        }
    } catch {
        Write-Warn2 "Could not list python processes to find the worker: $($_.Exception.Message)"
    }
    return $pids
}

function Stop-AppProcesses {
    $apiPid = Get-ListenerPid $ApiPort
    if ($apiPid) { Stop-ProcessTree $apiPid "API listener on port $ApiPort" }
    $vitePid = Get-ListenerPid $FrontendPort
    if ($vitePid) { Stop-ProcessTree $vitePid "frontend listener on port $FrontendPort" }
    foreach ($workerPid in @(Get-WorkerPids)) {
        Stop-ProcessTree $workerPid 'worker (app.worker)'
    }
    Start-Sleep -Seconds 2
}

function Get-DatabaseSettings {
    $envFile = Join-Path $BackendDir '.env'
    $url = $null
    foreach ($line in (Get-Content $envFile)) {
        if ($line -match '^\s*WAREHOUSE2_DATABASE_URL\s*=\s*(.+?)\s*$') {
            $url = $Matches[1].Trim().Trim('"').Trim("'")
        }
    }
    if (-not $url) {
        throw "WAREHOUSE2_DATABASE_URL was not found in backend\.env, so the database cannot be located."
    }
    $uriText = $url -replace '^postgresql\+psycopg://', 'postgresql://'
    $uri = [Uri]$uriText
    $user = $null; $password = $null
    if ($uri.UserInfo) {
        $parts = $uri.UserInfo -split ':', 2
        $user = [Uri]::UnescapeDataString($parts[0])
        if ($parts.Count -gt 1) { $password = [Uri]::UnescapeDataString($parts[1]) }
    }
    $port = $uri.Port
    if ($port -lt 0) { $port = 5432 }
    return @{
        Host = $uri.Host
        Port = $port
        Database = $uri.AbsolutePath.TrimStart('/')
        User = $user
        Password = $password
    }
}

function Resolve-PgTool([string]$Name) {
    $found = Resolve-Tool -Names @("$Name.exe", $Name) -FallbackPaths @()
    if ($found) { return $found }
    if (-not $env:ProgramFiles) { return $null }
    $candidates = Get-ChildItem -Path (Join-Path $env:ProgramFiles 'PostgreSQL') `
        -Directory -ErrorAction SilentlyContinue |
        Sort-Object { if ($_.Name -match '^(\d+)') { [int]$Matches[1] } else { 0 } } -Descending
    foreach ($dir in $candidates) {
        $exe = Join-Path $dir.FullName "bin\$Name.exe"
        if (Test-Path $exe) { return $exe }
    }
    return $null
}

function Invoke-DatabaseSnapshot {
    $pgDump = Resolve-PgTool 'pg_dump'
    if (-not $pgDump) {
        throw "pg_dump was not found on PATH or under $env:ProgramFiles\PostgreSQL\*\bin, so no snapshot can be taken."
    }
    $db = Get-DatabaseSettings
    $backupDir = Join-Path $BackendDir 'data\backups'
    if (-not (Test-Path $backupDir)) { New-Item -ItemType Directory -Path $backupDir -Force | Out-Null }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $file = Join-Path $backupDir "warehouse2-$stamp.dump"
    Write-Step "Snapshotting database '$($db.Database)' on $($db.Host):$($db.Port) to $file"
    $oldPassword = $env:PGPASSWORD
    try {
        if ($db.Password) { $env:PGPASSWORD = $db.Password }
        # Feature 48 (AST-13): the snapshot keeps the assistant table
        # definitions and audit metadata but never assistant transcript
        # content, so a restored system starts with no assistant history.
        # Both pg_dump argument lists below therefore carry the two
        # --exclude-table-data flags.
        $args = @('-h', $db.Host, '-p', "$($db.Port)", '-d', $db.Database, '-Fc', '-f', $file, '--exclude-table-data=public.assistant_conversation', '--exclude-table-data=public.assistant_message')
        if ($db.User) { $args = @('-h', $db.Host, '-p', "$($db.Port)", '-U', $db.User, '-d', $db.Database, '-Fc', '-f', $file, '--exclude-table-data=public.assistant_conversation', '--exclude-table-data=public.assistant_message') }
        Invoke-NativeOrThrow -FilePath $pgDump -Arguments $args -What 'pg_dump snapshot'
    } finally {
        $env:PGPASSWORD = $oldPassword
    }
    if (-not (Test-Path $file) -or (Get-Item $file).Length -eq 0) {
        throw "pg_dump reported success but $file is missing or empty; treating the snapshot as failed."
    }
    Write-Host "Snapshot written: $file ($([math]::Round((Get-Item $file).Length / 1MB, 2)) MB)."
    Write-Host "Restore with: pg_restore -h $($db.Host) -p $($db.Port) -U $($db.User) -d $($db.Database) --clean --if-exists `"$file`""
    return $file
}

function Invoke-DatabaseReset {
    $psql = Resolve-PgTool 'psql'
    if (-not $psql) {
        throw "psql was not found on PATH or under $env:ProgramFiles\PostgreSQL\*\bin, so the reset cannot run."
    }
    $db = Get-DatabaseSettings
    Write-Step "Resetting database '$($db.Database)' (DROP SCHEMA public CASCADE; CREATE SCHEMA public)"
    $oldPassword = $env:PGPASSWORD
    try {
        if ($db.Password) { $env:PGPASSWORD = $db.Password }
        $args = @('-h', $db.Host, '-p', "$($db.Port)", '-d', $db.Database,
                  '-v', 'ON_ERROR_STOP=1',
                  '-c', 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
        if ($db.User) {
            $args = @('-h', $db.Host, '-p', "$($db.Port)", '-U', $db.User, '-d', $db.Database,
                      '-v', 'ON_ERROR_STOP=1',
                      '-c', 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
        }
        Invoke-NativeOrThrow -FilePath $psql -Arguments $args -What 'database reset'
    } finally {
        $env:PGPASSWORD = $oldPassword
    }
    Write-Host "Schema recreated empty."
}

function Start-LoggedProcess {
    param([string]$CommandLine, [string]$WorkingDirectory, [string]$Label)
    # Start detached via ShellExecute (hidden): background processes keep their
    # own log-file handles and never hold the caller's stdout open.
    $proc = Start-Process -FilePath $env:ComSpec -ArgumentList @('/c', ('"' + $CommandLine + '"')) -WorkingDirectory $WorkingDirectory -WindowStyle Hidden -PassThru
    Write-Host "Started $Label (PID $($proc.Id))."
    return $proc.Id
}

function Test-ApiReady {
    try {
        $resp = Invoke-RestMethod -Uri "$ApiBase/api/v1/ready" -TimeoutSec 2
        return ($resp.status -eq 'ok')
    } catch {
        return $false
    }
}

function Wait-ApiReady([int]$TimeoutSeconds = 60) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-ApiReady) { return $true }
        Start-Sleep -Seconds 1
    }
    return $false
}

# ---------------------------------------------------------------------------
# Validate checkout
# ---------------------------------------------------------------------------
Write-Step "Checking the checkout at $RepoPath"
foreach ($path in @($RepoPath, $BackendDir, $FrontendDir)) {
    if (-not (Test-Path $path)) { throw "Expected folder not found: $path (use -RepoPath if the checkout moved)." }
}
if (-not (Test-Path (Join-Path $BackendDir 'pyproject.toml'))) {
    throw "backend\pyproject.toml not found under $RepoPath; this does not look like the warehouse2 checkout."
}
if (-not (Test-Path (Join-Path $FrontendDir 'package.json'))) {
    throw "frontend\package.json not found under $RepoPath; this does not look like the warehouse2 checkout."
}
$envFile = Join-Path $BackendDir '.env'
if (-not (Test-Path $envFile)) {
    throw "backend\.env not found. This script never creates or prints it."
}
if (-not (Test-Path $SeedScript)) {
    throw "scripts\seed_demo.py not found next to this script ($SeedScript)."
}

# Choose Python: explicit, backend venv, then PATH.
$Python = $null
if ($PythonPath) {
    if (-not (Test-Path $PythonPath)) { throw "-PythonPath was given but not found: $PythonPath" }
    $Python = $PythonPath
} elseif (Test-Path (Join-Path $BackendDir '.venv\Scripts\python.exe')) {
    $Python = Join-Path $BackendDir '.venv\Scripts\python.exe'
} else {
    $Python = Resolve-Tool -Names @('python.exe', 'python') -FallbackPaths @(
        (Join-IfSet $env:LOCALAPPDATA 'Programs\Python\Python313\python.exe'))
}
if (-not $Python) { throw "No Python interpreter found (looked for backend\.venv\Scripts\python.exe and python on PATH). Use -PythonPath." }
Write-Host "Python: $Python"

$Git = Resolve-Tool -Names @('git.exe', 'git') -FallbackPaths @(
    (Join-IfSet $env:ProgramFiles 'Git\cmd\git.exe'))
$Npm = Resolve-Tool -Names @('npm.cmd', 'npm') -FallbackPaths @(
    (Join-IfSet $env:ProgramFiles 'nodejs\npm.cmd'))

# ---------------------------------------------------------------------------
# Pull latest main (clean tracked tree only)
# ---------------------------------------------------------------------------
if ($SkipPull) {
    Write-Step "Skipping git pull (-SkipPull)"
} else {
    if (-not $Git) { throw "git was not found, so main cannot be pulled. Install git or use -SkipPull." }
    Write-Step "Pulling the latest main from origin"
    & $Git -C $RepoPath diff --cached --quiet
    if ($LASTEXITCODE -ne 0) {
        throw "The working tree has staged changes. Commit or stash them, then re-run (nothing was changed)."
    }
    $statusOut = & $Git -C $RepoPath status --porcelain --untracked-files=no 2>$null
    if ($LASTEXITCODE -ne 0) { throw "git status failed in $RepoPath." }
    $dirty = @()
    $lineEndingOnly = @()
    foreach ($line in @($statusOut)) {
        if (-not $line -or -not $line.Trim()) { continue }
        $path = $line.Substring(3).Trim()
        if ($path -match ' -> ') { $path = ($path -split ' -> ')[-1] }
        $path = $path.Trim('"')
        & $Git -C $RepoPath diff --ignore-cr-at-eol --quiet -- $path
        if ($LASTEXITCODE -ne 0) { $dirty += $path } else { $lineEndingOnly += $path }
    }
    if ($dirty.Count -gt 0) {
        throw "The working tree has uncommitted changes to tracked files ($($dirty -join ', ')). Commit or stash them, then re-run (nothing was changed)."
    }
    if ($lineEndingOnly.Count -gt 0) {
        Write-Warn2 "Restoring line-ending-only changes before pull: $($lineEndingOnly -join ', ')"
        & $Git -C $RepoPath checkout -- @lineEndingOnly 2>$null | Out-Null
    }
    $branch = (& $Git -C $RepoPath branch --show-current 2>$null) -join ''
    $branch = $branch.Trim()
    if ($branch -ne 'main') {
        throw "Current branch is '$branch'. Switch to main before running this script (nothing was changed)."
    }
    Invoke-NativeOrThrow -FilePath $Git -Arguments @('-C', $RepoPath, 'pull', '--ff-only', 'origin', 'main') -What 'git pull --ff-only origin main'
    $head = (& $Git -C $RepoPath log -1 --oneline 2>$null) -join ''
    Write-Host "Now at: $head"
}

# ---------------------------------------------------------------------------
# Stop servers, snapshot, reset
# ---------------------------------------------------------------------------
Write-Step "Stopping running app processes"
Stop-AppProcesses

Invoke-DatabaseSnapshot | Out-Null
Invoke-DatabaseReset

# ---------------------------------------------------------------------------
# Dependencies, migrate, identity seed
# ---------------------------------------------------------------------------
if ($SkipInstall) {
    Write-Step "Skipping dependency installs (-SkipInstall)"
} else {
    Write-Step "Installing backend dependencies (pip install -e .)"
    Invoke-NativeOrThrow -FilePath $Python -Arguments @('-m', 'pip', 'install', '-e', '.') -WorkingDirectory $BackendDir -What 'backend dependency install'
}

Write-Step "Running database migrations (alembic upgrade head)"
Invoke-NativeOrThrow -FilePath $Python -Arguments @('-m', 'alembic', 'upgrade', 'head') -WorkingDirectory $BackendDir -What 'alembic upgrade head'

Write-Step "Running the identity seed (permissions, roles; admin '$AdminLogin')"
$seedPassword = $AdminPassword
if (-not $seedPassword) { $seedPassword = $env:WAREHOUSE2_SEED_ADMIN_PASSWORD }
if (-not $seedPassword) {
    $secure = Read-Host "Initial administrator password for '$AdminLogin'" -AsSecureString
    $seedPassword = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
        [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}
if (-not $seedPassword) { throw "An administrator password is required after the reset. Pass -AdminPassword or set WAREHOUSE2_SEED_ADMIN_PASSWORD." }
$oldSeedPassword = $env:WAREHOUSE2_SEED_ADMIN_PASSWORD
try {
    $env:WAREHOUSE2_SEED_ADMIN_PASSWORD = $seedPassword
    Invoke-NativeOrThrow -FilePath $Python -Arguments @('-m', 'app.domains.identity.seed', '--admin-login', $AdminLogin) -WorkingDirectory $BackendDir -What 'identity seed'
} finally {
    $env:WAREHOUSE2_SEED_ADMIN_PASSWORD = $oldSeedPassword
    $seedPassword = $null
}

if (-not $SkipInstall) {
    if (-not $Npm) { throw "npm.cmd was not found, so frontend dependencies cannot be installed. Install Node.js or use -SkipInstall." }
    Write-Step "Installing frontend dependencies (npm install)"
    Invoke-NativeOrThrow -FilePath $Npm -Arguments @('install', '--no-fund', '--no-audit') -WorkingDirectory $FrontendDir -What 'npm install'
}

# ---------------------------------------------------------------------------
# Start servers, wait for API, seed demo data
# ---------------------------------------------------------------------------
Write-Step "Starting API, worker and frontend"
$cmd = '"' + $Python + '" -m uvicorn app.main:app --host 127.0.0.1 --port ' + $ApiPort +
       ' >> "uvicorn.out.log" 2>> "uvicorn.err.log"'
Start-LoggedProcess -CommandLine $cmd -WorkingDirectory $BackendDir -Label "uvicorn on port $ApiPort" | Out-Null
$cmd = '"' + $Python + '" -m app.worker >> "worker.out.log" 2>> "worker.err.log"'
Start-LoggedProcess -CommandLine $cmd -WorkingDirectory $BackendDir -Label 'worker (python -m app.worker)' | Out-Null
if ($Npm) {
    $cmd = '"' + $Npm + '" run dev -- --host 127.0.0.1 --port ' + $FrontendPort +
           ' --strictPort >> "vite.out.log" 2>> "vite.err.log"'
    Start-LoggedProcess -CommandLine $cmd -WorkingDirectory $FrontendDir -Label "Vite on port $FrontendPort" | Out-Null
} else {
    Write-Warn2 "npm.cmd was not found, so the frontend was not started."
}

Write-Step "Waiting for the API to be ready at $ApiBase/api/v1/ready"
if (-not (Wait-ApiReady 60)) {
    throw "The API did not become ready within 60 seconds. Check backend\uvicorn.err.log."
}
Write-Host "API is ready."

Write-Step "Seeding sample data (Demo Distribution Ltd)"
$seedCode = Invoke-Native -FilePath $Python -Arguments @(
    $SeedScript, '--base-url', $ApiBase,
    '--bootstrap', 'local',
    '--backend-dir', $BackendDir,
    '--python', $Python)
if ($seedCode -eq 3) {
    Write-Warn2 "Demo data already exists; seed left it untouched (exit code 3)."
} elseif ($seedCode -ne 0) {
    throw "Demo seed failed with exit code $seedCode. Check backend\uvicorn.err.log and the output above."
}

Write-Step "Done"
Write-Host "Frontend:   $FrontendUrl"
Write-Host "API:        $ApiBase  (ready check: $ApiBase/api/v1/ready)"
Write-Host "Demo login: demo / Warehouse2Demo!  (created by the seed)"
Write-Host "Admin login: $AdminLogin (password set above / -AdminPassword)"
Write-Host "Backups:    $(Join-Path $BackendDir 'data\backups')"
Write-Host "Logs:       backend\uvicorn.out.log, backend\worker.out.log, frontend\vite.out.log"
