# Runs the CATALOG-ONLY Script A against the live source as the read-only account. Reads no table rows, changes nothing.
# Run from the repository root:   powershell -File database\verification\g2_real_schema_only\run_script_a_live.ps1 -DbHost localhost -DbPort 5432
# psql asks for the password (-W); it is never part of a command, a file or the output.
param([string]$DbHost = 'localhost', [int]$DbPort = 5432, [string]$Account = 'm1s_auditor', [string]$Database = 'ai_call_m1_scratch', [switch]$DryRun)
$ErrorActionPreference = 'Stop'
$vars = node database/verification/g2_real_schema_only/print_script_a_live_command.mjs --json | ConvertFrom-Json
$psqlArgs = @('-X', '-W', '-h', $DbHost, '-p', "$DbPort", '-U', $Account, '-d', $Database, '--csv', '-v', 'ON_ERROR_STOP=1')
foreach ($p in $vars.PSObject.Properties) { $psqlArgs += '-v'; $psqlArgs += ('{0}={1}' -f $p.Name, $p.Value) }
$psqlArgs += @('-f', 'database/verification/uuid_rehearsal/script_a_catalog.sql')
if ($DryRun) { "dry run: psql would receive $($psqlArgs.Count) arguments for $Account@${DbHost}:$DbPort/$Database; variables: $(($vars.PSObject.Properties.Name) -join ', ')"; return }
$out = 'script_a_live_output.csv'
& psql @psqlArgs | Out-File -Encoding utf8 $out
if ($LASTEXITCODE -ne 0) { Write-Host "psql failed (exit $LASTEXITCODE). Send me the error text above; change nothing."; exit $LASTEXITCODE }
Write-Host "Done. Result file: $out (checks only, no row data). Last lines:"; Get-Content $out -Tail 3
