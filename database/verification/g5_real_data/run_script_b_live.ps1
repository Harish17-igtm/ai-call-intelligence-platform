# G5 (aggregate-only method): runs the READ-ONLY data verification (Script B) directly on the source, so NO DATA LEAVES THE DATABASE.
# The output holds counts and check identifiers only (no row, no personal datum, no password hash).
# It must be run by the DATABASE OWNER with their OWN already-authorized account, which must hold a DIRECT superuser or BYPASSRLS attribute
# (otherwise Script B reports BLOCKED and reads nothing: that is the safe outcome, do not change any privilege to get past it).
# Run from the repository root:
#   powershell -File database\verification\g5_real_data\run_script_b_live.ps1 -Account <your account> -DbHost localhost -DbPort 5432
# psql asks for the password (-W); it is never part of a command, a file or the output.
param([Parameter(Mandatory = $true)][string]$Account, [string]$DbHost = 'localhost', [int]$DbPort = 5432, [string]$Database = 'ai_call_m1_scratch', [string]$OutDir = 'g5_live_output', [switch]$NoPrompt, [switch]$DryRun)   # -NoPrompt: use a pgpass file instead of the password prompt (tests only)
$ErrorActionPreference = 'Stop'
if ($Database -eq 'ai_call_intelligence') { throw 'Refusing: production needs its own separate written authorization.' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$counts = "SELECT (SELECT count(*) FROM public.organizations) AS src_organizations, (SELECT count(*) FROM public.users) AS src_users, (SELECT count(*) FROM public.departments) AS src_departments, (SELECT count(*) FROM public.employees) AS src_employees, (SELECT count(*) FROM public.call_recordings) AS src_recordings"
$scriptB = (Resolve-Path 'database/verification/uuid_rehearsal/script_b_data.sql').Path -replace '\\', '/'
$before = ((Resolve-Path $OutDir).Path -replace '\\', '/') + '/counts_before.csv'
$after = ((Resolve-Path $OutDir).Path -replace '\\', '/') + '/counts_after.csv'
$driver = @"
\set ON_ERROR_STOP on
$counts
\gset
\o $before
$counts ;
\o
\set stage final
\set clone_source 'live:$Database'
\set dump_sha256 0000000000000000000000000000000000000000000000000000000000000000
\i $scriptB
\o $after
$counts ;
\o
"@
$driverFile = Join-Path $OutDir '_driver.sql'
Set-Content -Path $driverFile -Value $driver -Encoding ascii
$pwFlag = if ($NoPrompt) { '-w' } else { '-W' }
$psqlArgs = @('-X', $pwFlag, '-h', $DbHost, '-p', "$DbPort", '-U', $Account, '-d', $Database, '--csv', '-v', 'ON_ERROR_STOP=1', '-f', $driverFile)
if ($DryRun) { "dry run: psql would run the driver ($($psqlArgs.Count) arguments) as $Account@${DbHost}:$DbPort/$Database; outputs go to $OutDir"; Remove-Item $driverFile; return }
& psql @psqlArgs | Out-File -Encoding utf8 (Join-Path $OutDir 'script_b_live_output.csv')
$code = $LASTEXITCODE
Remove-Item $driverFile -Force
if ($code -ne 0) { Write-Host "psql failed (exit $code). Send the error text above; change nothing."; exit $code }
Write-Host "Done. Files in ${OutDir}: script_b_live_output.csv, counts_before.csv, counts_after.csv (counts and check ids only). Last lines:"
Get-Content (Join-Path $OutDir 'script_b_live_output.csv') -Tail 3
