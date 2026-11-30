[CmdletBinding()]
param(
  [string]$ConfirmDatabaseName,
  [string]$ConfirmOrganizationId,
  [switch]$ConfirmG3
)

if (
  $ConfirmDatabaseName -cne 'ai_call_m1_scratch' -or
  $ConfirmOrganizationId -cne 'h2h001' -or
  -not $ConfirmG3
) {
  [Console]::Error.WriteLine('G3_BLOCKED: explicit confirmation is missing or invalid; no process started.')
  exit 2
}

$backendRoot = Split-Path -Parent $PSScriptRoot
$testPath = [System.IO.Path]::GetFullPath((Join-Path $backendRoot 'tests\integration\day4-recordings-visibility.integration.test.ts'))
$vitestPath = Join-Path $backendRoot 'node_modules\vitest\vitest.mjs'
$envFilePath = Join-Path $backendRoot '.env'
$reportPath = Join-Path ([System.IO.Path]::GetTempPath()) ('day4-g3-vitest-' + [guid]::NewGuid().ToString('N') + '.json')
$previousOptIn = [Environment]::GetEnvironmentVariable('AICIP_DAY4_VISIBILITY_TESTS', 'Process')
$locationPushed = $false
$runnerExitCode = $null
$sourceHash = 'unavailable'
$report = $null
$resultStatus = 'G3_INVALID_REPORT'
$resultCategory = 'preflight-incomplete'
$cleanupFailed = $false
$todoCount = 0
$skippedCount = 0

function Get-NonNegativeCount {
  param([object]$Value)

  if (
    $Value -isnot [System.SByte] -and
    $Value -isnot [System.Byte] -and
    $Value -isnot [System.Int16] -and
    $Value -isnot [System.UInt16] -and
    $Value -isnot [System.Int32] -and
    $Value -isnot [System.UInt32] -and
    $Value -isnot [System.Int64] -and
    $Value -isnot [System.UInt64]
  ) {
    return $null
  }

  $parsed = [long]0
  try {
    $parsed = [long]$Value
  } catch {
    return $null
  }
  if ($parsed -ge 0) {
    return $parsed
  }
  return $null
}

function Test-RequiredJsonProperties {
  param(
    [object]$Value,
    [string[]]$PropertyNames
  )

  if ($null -eq $Value -or $Value -isnot [System.Management.Automation.PSCustomObject]) {
    return $false
  }
  foreach ($propertyName in $PropertyNames) {
    if ($null -eq $Value.PSObject.Properties[$propertyName]) {
      return $false
    }
  }
  return $true
}

function Test-ValidVitestJsonReport {
  param([object]$Value)

  $rootProperties = @(
    'success',
    'numTotalTests',
    'numPassedTests',
    'numFailedTests',
    'numPendingTests',
    'testResults'
  )
  if (-not (Test-RequiredJsonProperties $Value $rootProperties)) {
    return $false
  }
  if ($Value.success -isnot [bool]) {
    return $false
  }
  foreach ($countName in @('numTotalTests', 'numPassedTests', 'numFailedTests', 'numPendingTests')) {
    if ($null -eq (Get-NonNegativeCount $Value.$countName)) {
      return $false
    }
  }
  $todoProperty = $Value.PSObject.Properties['numTodoTests']
  if ($null -ne $todoProperty -and $null -eq (Get-NonNegativeCount $todoProperty.Value)) {
    return $false
  }
  if ($Value.testResults -isnot [System.Array]) {
    return $false
  }

  $fileProperties = @('name', 'status', 'assertionResults')
  $assertionStatuses = @('passed', 'failed', 'skipped', 'pending', 'todo')
  foreach ($fileResult in $Value.testResults) {
    if (-not (Test-RequiredJsonProperties $fileResult $fileProperties)) {
      return $false
    }
    if ($fileResult.name -isnot [string] -or [string]::IsNullOrWhiteSpace($fileResult.name)) {
      return $false
    }
    if ($fileResult.status -isnot [string] -or @('passed', 'failed') -cnotcontains $fileResult.status) {
      return $false
    }
    if ($fileResult.assertionResults -isnot [System.Array]) {
      return $false
    }
    foreach ($assertionResult in $fileResult.assertionResults) {
      if (
        -not (Test-RequiredJsonProperties $assertionResult @('status')) -or
        $assertionResult.status -isnot [string] -or
        $assertionStatuses -cnotcontains $assertionResult.status
      ) {
        return $false
      }
    }
  }
  return $true
}

function Get-ResultPath {
  param([object]$Value)

  if ($Value -isnot [string] -or [string]::IsNullOrWhiteSpace($Value)) {
    return $null
  }
  try {
    return [System.IO.Path]::GetFullPath($Value)
  } catch {
    return $null
  }
}

try {
  if (
    -not (Test-Path -LiteralPath $testPath -PathType Leaf) -or
    -not (Test-Path -LiteralPath $vitestPath -PathType Leaf) -or
    -not (Test-Path -LiteralPath $envFilePath -PathType Leaf)
  ) {
    $resultCategory = 'required-local-runner-file-missing'
  } else {
    $null = Get-Command node.exe -ErrorAction Stop
    $sourceHash = (Get-FileHash -LiteralPath $testPath -Algorithm SHA256 -ErrorAction Stop).Hash

    Push-Location -LiteralPath $backendRoot
    $locationPushed = $true
    [Environment]::SetEnvironmentVariable('AICIP_DAY4_VISIBILITY_TESTS', 'h2h001', 'Process')

    $null = & node.exe --env-file=.env .\node_modules\vitest\vitest.mjs run $testPath --reporter=json "--outputFile=$reportPath" 2>&1
    $runnerExitCode = $LASTEXITCODE

    if (-not (Test-Path -LiteralPath $reportPath -PathType Leaf)) {
      $resultCategory = 'report-missing'
    } else {
      $reportText = Get-Content -LiteralPath $reportPath -Raw -ErrorAction Stop
      if ([string]::IsNullOrWhiteSpace($reportText)) {
        $resultCategory = 'report-empty'
      } else {
        $report = ConvertFrom-Json -InputObject $reportText -ErrorAction Stop
        if (-not (Test-ValidVitestJsonReport $report)) {
          $resultCategory = 'report-schema-invalid'
        } else {
          $resultFiles = $report.testResults
          if ($resultFiles.Count -eq 0) {
            $resultStatus = 'G3_NOT_DISCOVERED'
            $resultCategory = 'target-file-not-discovered'
          } else {
            $matchingFiles = @()
            foreach ($resultFile in $resultFiles) {
              $resolvedResultPath = Get-ResultPath $resultFile.name
              if ($null -ne $resolvedResultPath -and $resolvedResultPath -ieq $testPath) {
                $matchingFiles += $resultFile
              }
            }

            if ($matchingFiles.Count -eq 0) {
              $resultStatus = 'G3_NOT_DISCOVERED'
              $resultCategory = 'target-file-not-discovered'
            } elseif ($resultFiles.Count -ne 1 -or $matchingFiles.Count -ne 1) {
              $resultCategory = 'unexpected-test-file-results'
            } else {
              $targetResult = $matchingFiles[0]
              $totalCount = Get-NonNegativeCount $report.numTotalTests
              $passedCount = Get-NonNegativeCount $report.numPassedTests
              $failedCount = Get-NonNegativeCount $report.numFailedTests
              $pendingCount = Get-NonNegativeCount $report.numPendingTests
              $assertions = @($targetResult.assertionResults)
              $assertionStatuses = @(
                foreach ($assertion in $assertions) {
                  if ($null -eq $assertion -or $assertion.status -isnot [string]) {
                    ''
                  } else {
                    [string]$assertion.status
                  }
                }
              )
              $knownStatuses = @('passed', 'failed', 'skipped', 'pending', 'todo')
              $unknownStatusCount = @($assertionStatuses | Where-Object { $knownStatuses -cnotcontains $_ }).Count
              $assertionPassedCount = @($assertionStatuses | Where-Object { $_ -ceq 'passed' }).Count
              $assertionFailedCount = @($assertionStatuses | Where-Object { $_ -ceq 'failed' }).Count
              $assertionPendingCount = @($assertionStatuses | Where-Object { $_ -ceq 'skipped' -or $_ -ceq 'pending' }).Count
              $assertionTodoCount = @($assertionStatuses | Where-Object { $_ -ceq 'todo' }).Count
              $todoCount = $assertionTodoCount
              $skippedCount = @($assertionStatuses | Where-Object { $_ -ceq 'skipped' }).Count
              $todoCountValid = $true
              $todoProperty = $report.PSObject.Properties['numTodoTests']
              if ($null -ne $todoProperty) {
                $reportedTodoCount = Get-NonNegativeCount $todoProperty.Value
                if ($null -eq $reportedTodoCount) {
                  $resultCategory = 'todo-count-invalid'
                  $todoCountValid = $false
                } else {
                  $todoCount = $reportedTodoCount
                  if ($todoCount -ne $assertionTodoCount) {
                    $todoCountValid = $false
                  }
                }
              }

              $successIsTrue = $report.success -is [bool] -and $report.success
              $validCounts = $null -ne $totalCount -and $null -ne $passedCount -and
                $null -ne $failedCount -and $null -ne $pendingCount -and $todoCountValid
              $runnerSucceeded = $runnerExitCode -is [int] -and $runnerExitCode -eq 0
              $failedStatus = [string]$targetResult.status -ceq 'failed'
              $passedFileStatus = [string]$targetResult.status -ceq 'passed'

              if (-not $validCounts) {
                $resultCategory = 'incomplete-or-unknown-test-results'
              } elseif ($failedCount -gt 0 -or $assertionFailedCount -gt 0 -or $failedStatus -or -not $runnerSucceeded) {
                $resultStatus = 'G3_FAIL'
                $resultCategory = 'runner-or-test-failure'
              } elseif ($pendingCount -gt 0 -or $assertionPendingCount -gt 0 -or $todoCount -gt 0 -or $assertionTodoCount -gt 0) {
                $resultStatus = 'G3_SKIPPED_NOT_PASS'
                $resultCategory = 'pending-skipped-or-todo-tests'
              } elseif ($unknownStatusCount -gt 0 -or $assertions.Count -ne 24) {
                $resultCategory = 'incomplete-or-unknown-test-results'
              } elseif (
                $totalCount -eq 24 -and
                $passedCount -eq 24 -and
                $failedCount -eq 0 -and
                $pendingCount -eq 0 -and
                $todoCount -eq 0 -and
                $assertionPassedCount -eq 24 -and
                $assertionFailedCount -eq 0 -and
                $assertionPendingCount -eq 0 -and
                $assertionTodoCount -eq 0 -and
                $passedFileStatus -and
                $successIsTrue
              ) {
                $resultStatus = 'G3_PASS'
                $resultCategory = 'all-strict-result-checks-passed'
              } else {
                $resultCategory = 'result-counts-or-status-disagree'
              }
            }
          }
        }
      }
    }
  }
} catch {
  $resultStatus = 'G3_INVALID_REPORT'
  $resultCategory = 'runner-or-report-processing-error'
} finally {
  try {
    [Environment]::SetEnvironmentVariable('AICIP_DAY4_VISIBILITY_TESTS', $previousOptIn, 'Process')
  } catch {
    $cleanupFailed = $true
  }
  if ($locationPushed) {
    try {
      Pop-Location
    } catch {
      $cleanupFailed = $true
    }
  }
  if (Test-Path -LiteralPath $reportPath -PathType Leaf) {
    try {
      Remove-Item -LiteralPath $reportPath -Force -ErrorAction Stop
    } catch {
      $cleanupFailed = $true
    }
  }
}

if ($cleanupFailed) {
  $resultStatus = 'G3_INVALID_REPORT'
  $resultCategory = 'temporary-report-cleanup-failed'
}

$passedOutput = if ($null -ne $report) { [string](Get-NonNegativeCount $report.numPassedTests) } else { 'unknown' }
$failedOutput = if ($null -ne $report) { [string](Get-NonNegativeCount $report.numFailedTests) } else { 'unknown' }
$pendingOutput = if ($null -ne $report) { [string](Get-NonNegativeCount $report.numPendingTests) } else { 'unknown' }
$totalOutput = if ($null -ne $report) { [string](Get-NonNegativeCount $report.numTotalTests) } else { 'unknown' }
$exitOutput = if ($null -eq $runnerExitCode) { 'unknown' } else { [string]$runnerExitCode }

[Console]::Out.WriteLine("$resultStatus database=ai_call_m1_scratch sourceSHA256=$sourceHash exitCode=$exitOutput total=$totalOutput passed=$passedOutput failed=$failedOutput pending=$pendingOutput skipped=$skippedCount todo=$todoCount category=$resultCategory")

if ($resultStatus -ceq 'G3_PASS' -and -not $cleanupFailed) {
  exit 0
}
if ($resultStatus -ceq 'G3_FAIL') {
  exit 1
}
exit 2
