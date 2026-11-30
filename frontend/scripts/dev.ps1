$ErrorActionPreference = 'Stop'

$frontendRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$nextCommand = Join-Path $frontendRoot 'node_modules\.bin\next.cmd'
$port = 3000

function Get-PortOwners {
    $connections = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
    return @($connections | Select-Object -ExpandProperty OwningProcess -Unique)
}

function Test-ThisCheckoutNextDev([int]$ProcessId) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
    if ($null -eq $process -or $process.Name -ne 'node.exe' -or [string]::IsNullOrWhiteSpace($process.CommandLine)) {
        return $false
    }

    $commandLine = $process.CommandLine.Replace('/', '\')
    $root = $frontendRoot.TrimEnd('\')
    $checkoutPattern = [regex]::Escape($root)
    return (
        $commandLine -match $checkoutPattern -and
        $commandLine -match '(?i)node_modules\\next\\' -and
        $commandLine -match '(?i)(?:^|\s)dev(?:\s|$)'
    )
}

foreach ($ownerId in (Get-PortOwners)) {
    if (-not (Test-ThisCheckoutNextDev -ProcessId $ownerId)) {
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerId" -ErrorAction SilentlyContinue
        $ownerName = if ($null -eq $owner) { 'unknown process' } else { $owner.Name }
        Write-Error "Port 3000 is occupied by PID $ownerId ($ownerName), which is not a Next dev server from this frontend checkout. No process was stopped. Stop that service or configure its port, then retry."
        exit 1
    }
}

foreach ($ownerId in (Get-PortOwners)) {
    # Recheck ownership immediately before stopping the process to avoid acting on a reused PID.
    if (-not (Test-ThisCheckoutNextDev -ProcessId $ownerId)) {
        Write-Error "Port 3000 ownership changed during startup. No further process was stopped. Retry after inspecting the listener."
        exit 1
    }
    Stop-Process -Id $ownerId -Force
}

for ($attempt = 0; $attempt -lt 50 -and (Get-PortOwners).Count -gt 0; $attempt++) {
    Start-Sleep -Milliseconds 200
}

if ((Get-PortOwners).Count -gt 0) {
    Write-Error 'Port 3000 did not become available after stopping the duplicate frontend dev server.'
    exit 1
}

if (-not (Test-Path -LiteralPath $nextCommand)) {
    Write-Error 'Next.js is not installed in this frontend workspace. Run the project dependency setup, then retry.'
    exit 1
}

& $nextCommand dev --port $port
exit $LASTEXITCODE
