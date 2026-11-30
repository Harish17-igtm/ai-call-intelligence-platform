# Backend dev launcher.
#   npm run dev          -> -Target staging : the staging environment, read from the ONE root file C:\Ai-call\.env
#                                             (database ai_call_staging, Docker containers aicall-staging-*)
#   npm run dev:source   -> -Target source  : backend\.env (source scratch database ai_call_m1_scratch)
#   -CheckOnly           -> run every check and print what would happen; start and stop NOTHING
# Before the API starts, scripts\preflight.mjs verifies (read-only) that the target database is reachable and has the schema this
# code needs, and that Redis is up. A wrong or outdated target now fails here with a clear message instead of a hidden HTTP 503.
param(
    [ValidateSet('staging', 'source')]
    [string]$Target = 'staging',
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'

$backendRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$tsxCommand = Join-Path $backendRoot 'node_modules\.bin\tsx.cmd'
$tsxCli = Join-Path $backendRoot 'node_modules\tsx\dist\cli.mjs'
$port = 4000

# Which environment file this run uses. Staging reads the single root .env (git-ignored; it holds secrets and is never printed).
# AI_CALL_STAGING_ENV can point at another file for a one-off run.
if ($Target -eq 'staging') {
    $rootEnv = Join-Path ([System.IO.Path]::GetFullPath((Join-Path $backendRoot '..'))) '.env'
    $envFile = if (-not [string]::IsNullOrWhiteSpace($env:AI_CALL_STAGING_ENV)) { $env:AI_CALL_STAGING_ENV } else { $rootEnv }
} else {
    $envFile = Join-Path $backendRoot '.env'
}
if (-not (Test-Path -LiteralPath $envFile)) {
    Write-Error "The environment file for target '$Target' was not found: $envFile"
    exit 1
}

# The Node --env-file option never overrides variables that already exist in the shell, so a stale DB_* or REDIS_* variable in this
# terminal could silently point the API at the wrong database. Clear every variable the chosen file defines (PORT keeps its rule below).
foreach ($line in (Get-Content -LiteralPath $envFile)) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=' -and $Matches[1] -ne 'PORT') {
        [Environment]::SetEnvironmentVariable($Matches[1], $null, 'Process')
    }
}

# Match the port used by the Node --env-file option. An inherited PORT takes precedence.
if (-not [string]::IsNullOrWhiteSpace($env:PORT)) {
    $parsedPort = 0
    if ([int]::TryParse($env:PORT, [ref]$parsedPort) -and $parsedPort -ge 1 -and $parsedPort -le 65535) {
        $port = $parsedPort
    }
} else {
    $portLine = Get-Content -LiteralPath $envFile | Where-Object { $_ -match '^\s*PORT\s*=' } | Select-Object -First 1
    if ($portLine -match '^\s*PORT\s*=\s*["'']?(\d+)["'']?\s*(?:#.*)?$') {
        $parsedPort = 0
        if ([int]::TryParse($Matches[1], [ref]$parsedPort) -and $parsedPort -ge 1 -and $parsedPort -le 65535) {
            $port = $parsedPort
        }
    }
}

Write-Host "Backend target: $Target | env file: $envFile | port: $port"

# --- Docker (staging only): the staging database, Redis and object storage run in containers. Existing containers are only started;
#     nothing is created, removed or recreated.
if ($Target -eq 'staging') {
    $docker = Get-Command docker -ErrorAction SilentlyContinue
    if ($null -eq $docker) {
        Write-Error 'The Docker command was not found. Install or start Docker Desktop, then run this command again.'
        exit 1
    }
    & docker info --format '{{.ServerVersion}}' *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Docker Desktop is not running, so the staging database (container aicall-staging-pg) is unreachable. Start Docker Desktop, wait until it shows 'Engine running', then run this command again."
        exit 1
    }
    foreach ($containerName in 'aicall-staging-pg', 'aicall-staging-redis', 'aicall-staging-rustfs') {
        $containerState = (& docker inspect --format '{{.State.Status}}' $containerName 2>$null)
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "Container $containerName does not exist; this script does not create it."
            continue
        }
        if ($containerState -ne 'running') {
            if ($CheckOnly) {
                Write-Host "[check] container $containerName is '$containerState' (it would be started)"
            } else {
                Write-Host "Starting existing container $containerName ..."
                & docker start $containerName | Out-Null
            }
        }
    }
}

# --- Preflight: database identity and schema, Redis, storage (read-only; exits 1 with a clear message when unsafe).
$nodeCommand = (Get-Command node -ErrorAction Stop).Source
if ($CheckOnly -and $Target -eq 'staging') {
    Write-Host '[check] staging containers are not started in -CheckOnly mode; the preflight below may report them unreachable.'
}
& $nodeCommand (Join-Path $PSScriptRoot 'preflight.mjs') --env-file $envFile --target $Target
if ($LASTEXITCODE -ne 0) {
    Write-Error 'Preflight failed (see the message above). Nothing was stopped or started.'
    exit 1
}
if ($CheckOnly) {
    $owners = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
    Write-Host ("[check] port {0} listener PID(s): {1}" -f $port, $(if ($owners.Count) { $owners -join ', ' } else { 'none (free)' }))
    Write-Host 'CHECK ONLY: nothing was stopped or started.'
    exit 0
}

function Get-PortOwners {
    return @(
        Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty OwningProcess -Unique
    )
}

function Get-ProcessInfo([int]$ProcessId) {
    return Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
}

function Test-ThisCheckoutApi([int]$ProcessId) {
    $process = Get-ProcessInfo -ProcessId $ProcessId
    if ($null -eq $process -or $process.Name -ne 'node.exe' -or [string]::IsNullOrWhiteSpace($process.CommandLine)) {
        return $false
    }

    $commandLine = $process.CommandLine.Replace('/', '\')
    $root = $backendRoot.TrimEnd('\')
    return (
        $commandLine.IndexOf($root, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        $commandLine -match '(?i)node_modules\\tsx\\dist\\loader\.mjs' -and
        $commandLine -match '(?i)(?:^|\s)src\\server\.ts(?:\s|$)'
    )
}

function Get-ThisCheckoutWatcher([int]$ProcessId) {
    $process = Get-ProcessInfo -ProcessId $ProcessId
    if ($null -eq $process) { return $null }
    $parent = Get-ProcessInfo -ProcessId ([int]$process.ParentProcessId)
    if ($null -eq $parent -or $parent.Name -ne 'node.exe' -or [string]::IsNullOrWhiteSpace($parent.CommandLine)) {
        return $null
    }

    $commandLine = $parent.CommandLine.Replace('/', '\')
    $root = $backendRoot.TrimEnd('\')
    if (
        $commandLine.IndexOf($root, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        $commandLine -match '(?i)node_modules\\tsx\\dist\\cli\.mjs' -and
        $commandLine -match '(?i)src\\server\.ts'
    ) {
        return [int]$parent.ProcessId
    }
    return $null
}

foreach ($ownerId in (Get-PortOwners)) {
    if (-not (Test-ThisCheckoutApi -ProcessId $ownerId)) {
        $owner = Get-ProcessInfo -ProcessId $ownerId
        $ownerName = if ($null -eq $owner) { 'unknown process' } else { $owner.Name }
        Write-Error "Port $port is occupied by PID $ownerId ($ownerName), which is not an API server from this backend checkout. No process was stopped. Stop that service or configure PORT, then retry."
        exit 1
    }

    $watcherId = Get-ThisCheckoutWatcher -ProcessId $ownerId
    if ($null -eq $watcherId) {
        Write-Error "Port $port is held by an API process from this checkout, but its watcher could not be verified (PID $ownerId). No process was stopped. If it was started by the staging controller, stop it with: node database\staging\staging-ctl.mjs stop . Otherwise inspect the process (Get-CimInstance Win32_Process -Filter 'ProcessId=$ownerId') and stop it from the terminal that started it."
        exit 1
    }
}

$watcherIds = @(
    foreach ($ownerId in (Get-PortOwners)) {
        Get-ThisCheckoutWatcher -ProcessId $ownerId
    }
) | Select-Object -Unique
$ownerIds = @(Get-PortOwners)

# Stop the watcher first so it cannot restart its child while the listener is being replaced.
foreach ($watcherId in $watcherIds) {
    Stop-Process -Id $watcherId -Force
}
foreach ($ownerId in $ownerIds) {
    if ((Get-PortOwners) -contains $ownerId) {
        $owner = Get-ProcessInfo -ProcessId $ownerId
        # Stopping the verified watcher can also release its child listener before this
        # loop reaches it. A stale TCP row with no corresponding process is safe to skip.
        if ($null -eq $owner) {
            continue
        }
        if (-not (Test-ThisCheckoutApi -ProcessId $ownerId)) {
            Write-Error "Port $port ownership changed during startup. No further process was stopped. Retry after inspecting the listener."
            exit 1
        }
        Stop-Process -Id $ownerId -Force
    }
}

for ($attempt = 0; $attempt -lt 50 -and (Get-PortOwners).Count -gt 0; $attempt++) {
    Start-Sleep -Milliseconds 200
}
if ((Get-PortOwners).Count -gt 0) {
    Write-Error "Port $port did not become available after stopping the duplicate API dev server."
    exit 1
}

if (-not (Test-Path -LiteralPath $tsxCommand)) {
    Write-Error 'tsx is not installed in this backend workspace. Run the project dependency setup, then retry.'
    exit 1
}

# Run Node directly (no tsx.cmd / cmd.exe layers) so Ctrl+C in this terminal reaches the watcher and the API's graceful shutdown.
Set-Location -LiteralPath $backendRoot
Write-Host "Starting API (tsx watch) with target '$Target'. Stop it with Ctrl+C in this terminal."
& $nodeCommand $tsxCli watch "--env-file=$envFile" src/server.ts
exit $LASTEXITCODE
