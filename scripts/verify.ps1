param(
    [int]$HealthTimeoutSeconds = 45
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"
$E2ESuiteDir = Join-Path $RepoRoot "e2e_suite"
$PytestExe = Join-Path $BackendDir ".venv\Scripts\pytest.exe"
$UvicornExe = Join-Path $BackendDir ".venv\Scripts\uvicorn.exe"

if (-not (Test-Path $PytestExe)) {
    throw "Backend virtualenv pytest not found at: $PytestExe"
}
if (-not (Test-Path $UvicornExe)) {
    throw "Backend virtualenv uvicorn not found at: $UvicornExe"
}
if (-not (Test-Path (Join-Path $FrontendDir "package.json"))) {
    throw "Frontend package.json not found at: $FrontendDir"
}
if (-not (Test-Path (Join-Path $E2ESuiteDir "package.json"))) {
    throw "E2E suite package.json not found at: $E2ESuiteDir"
}

function Ensure-NodeModules {
    param([string]$TargetDir, [string]$Label)
    $NodeModules = Join-Path $TargetDir "node_modules"
    if (-not (Test-Path $NodeModules)) {
        Write-Host "[Verify] Installing $Label dependencies..." -ForegroundColor Cyan
        Push-Location $TargetDir
        try {
            & npm.cmd install
            if ($LASTEXITCODE -ne 0) {
                throw "npm.cmd install in $TargetDir failed with exit code $LASTEXITCODE"
            }
        }
        finally {
            Pop-Location
        }
    }
}

Ensure-NodeModules -TargetDir $FrontendDir -Label "frontend"
Ensure-NodeModules -TargetDir $E2ESuiteDir -Label "e2e_suite"

$OccupiedPorts = Get-NetTCPConnection -LocalPort 8000,3000 -State Listen -ErrorAction SilentlyContinue
if ($OccupiedPorts) {
    $Details = ($OccupiedPorts | ForEach-Object { "port $($_.LocalPort) (PID $($_.OwningProcess))" }) -join ", "
    throw "Required ports are already in use: $Details. Stop existing servers before running verify.ps1."
}

Write-Host "[Verify] Step 1/5: Running backend pytest suite..." -ForegroundColor Cyan
& $PytestExe (Join-Path $BackendDir "tests") -v
if ($LASTEXITCODE -ne 0) {
    throw "Backend pytest failed with exit code $LASTEXITCODE"
}

Write-Host "[Verify] Step 2/5: Running frontend TypeScript check and Next.js production build..." -ForegroundColor Cyan
Push-Location $FrontendDir
try {
    & npx.cmd tsc --noEmit
    if ($LASTEXITCODE -ne 0) {
        throw "Frontend tsc --noEmit failed with exit code $LASTEXITCODE"
    }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) {
        throw "Frontend npm.cmd run build failed with exit code $LASTEXITCODE"
    }
}
finally {
    Pop-Location
}

Write-Host "[Verify] Step 3/5: Running E2E suite typecheck and test registration check..." -ForegroundColor Cyan
Push-Location $E2ESuiteDir
try {
    & npm.cmd run typecheck
    if ($LASTEXITCODE -ne 0) {
        throw "E2E suite typecheck failed with exit code $LASTEXITCODE"
    }
    & npm.cmd run test:list
    if ($LASTEXITCODE -ne 0) {
        throw "E2E suite test:list failed with exit code $LASTEXITCODE"
    }
}
finally {
    Pop-Location
}

$VerifyTmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("equilibra_verify_" + [guid]::NewGuid().ToString("N").Substring(0, 12))
New-Item -ItemType Directory -Path $VerifyTmpDir -Force | Out-Null
$DbFile = Join-Path $VerifyTmpDir "equilibra_verify.db"

$EnvNames = @(
    "DATABASE_URL",
    "EQUILIBRA_AUTO_SEED",
    "BACKEND_URL",
    "E2E_BASE_URL",
    "E2E_API_URL",
    "E2E_PHASE"
)
$SavedEnv = @{}
foreach ($Name in $EnvNames) {
    $SavedEnv[$Name] = [Environment]::GetEnvironmentVariable($Name, "Process")
}

$env:DATABASE_URL = "sqlite:///$($DbFile -replace '\\','/')"
$env:EQUILIBRA_AUTO_SEED = "true"
$env:BACKEND_URL = "http://127.0.0.1:8000"
$env:E2E_BASE_URL = "http://127.0.0.1:3000"
$env:E2E_API_URL = "http://127.0.0.1:8000"
Remove-Item Env:E2E_PHASE -ErrorAction SilentlyContinue

$BackendProc = $null
$FrontendProc = $null

function Stop-ProcessTree {
    param([System.Diagnostics.Process]$Process)
    if ($null -eq $Process) { return }
    try {
        if (-not $Process.HasExited) {
            & taskkill.exe /PID $Process.Id /T /F *> $null
            $Process.WaitForExit(3000) | Out-Null
        }
    }
    catch {
        try {
            if (-not $Process.HasExited) {
                $Process.Kill()
                $Process.WaitForExit(3000) | Out-Null
            }
        }
        catch {
            # Ignore cleanup errors if process already exited
        }
    }
}

function Print-LogTails {
    param([string]$Label, [string]$OutLog, [string]$ErrLog)
    foreach ($Path in @($OutLog, $ErrLog)) {
        if (Test-Path $Path) {
            Write-Host "--- $Label log ($Path) ---" -ForegroundColor Yellow
            Get-Content -Path $Path -Tail 40 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_ }
        }
    }
}

function Wait-HttpOk {
    param(
        [string]$Url,
        [System.Diagnostics.Process]$Process,
        [string]$Label,
        [string]$OutLog,
        [string]$ErrLog,
        [int]$TimeoutSeconds
    )
    $Deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $Deadline) {
        if ($Process.HasExited) {
            Print-LogTails -Label $Label -OutLog $OutLog -ErrLog $ErrLog
            throw "$Label exited prematurely with code $($Process.ExitCode)."
        }
        try {
            $Resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
            if ($Resp.StatusCode -eq 200) {
                return
            }
        }
        catch {
            Start-Sleep -Milliseconds 500
        }
    }
    Print-LogTails -Label $Label -OutLog $OutLog -ErrLog $ErrLog
    throw "$Label failed to respond with 200 OK at $Url within $TimeoutSeconds seconds."
}

function Wait-PortFree {
    param([int]$Port, [int]$TimeoutSeconds = 10)
    $Deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $Deadline) {
        $Conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if (-not $Conn) {
            return
        }
        Start-Sleep -Milliseconds 250
    }
    throw "Port $Port remained in Listen state after $TimeoutSeconds seconds."
}

function Start-BackendServer {
    param([int]$Generation = 0)
    $OutLog = Join-Path $VerifyTmpDir "backend_$Generation.out.log"
    $ErrLog = Join-Path $VerifyTmpDir "backend_$Generation.err.log"
    Write-Host "[Verify] Starting FastAPI backend on http://127.0.0.1:8000 (boot #$Generation)..." -ForegroundColor Cyan
    $Proc = Start-Process `
        -FilePath $UvicornExe `
        -ArgumentList @("app.main:app", "--host", "127.0.0.1", "--port", "8000") `
        -WorkingDirectory $BackendDir `
        -RedirectStandardOutput $OutLog `
        -RedirectStandardError $ErrLog `
        -PassThru `
        -NoNewWindow
    Wait-HttpOk -Url "http://127.0.0.1:8000/api/health" -Process $Proc -Label "Backend" -OutLog $OutLog -ErrLog $ErrLog -TimeoutSeconds $HealthTimeoutSeconds
    return $Proc
}

function Start-FrontendServer {
    $OutLog = Join-Path $VerifyTmpDir "frontend.out.log"
    $ErrLog = Join-Path $VerifyTmpDir "frontend.err.log"
    Write-Host "[Verify] Starting Next.js production frontend on http://127.0.0.1:3000 ..." -ForegroundColor Cyan
    $Proc = Start-Process `
        -FilePath "npx.cmd" `
        -ArgumentList @("next", "start", "-H", "127.0.0.1", "-p", "3000") `
        -WorkingDirectory $FrontendDir `
        -RedirectStandardOutput $OutLog `
        -RedirectStandardError $ErrLog `
        -PassThru `
        -NoNewWindow
    Wait-HttpOk -Url "http://127.0.0.1:3000/" -Process $Proc -Label "Frontend" -OutLog $OutLog -ErrLog $ErrLog -TimeoutSeconds $HealthTimeoutSeconds
    return $Proc
}

try {
    $BackendProc = Start-BackendServer -Generation 0
    $FrontendProc = Start-FrontendServer

    Push-Location $E2ESuiteDir
    try {
        Write-Host "[Verify] Step 4/5: Running Playwright E2E Tiers 1-5..." -ForegroundColor Cyan
        & npx.cmd playwright test tests/tier1_features.spec.ts tests/tier2_boundaries.spec.ts tests/tier3_cross_feature.spec.ts tests/tier4_real_world.spec.ts tests/tier5_adversarial.spec.ts --reporter=list
        if ($LASTEXITCODE -ne 0) {
            throw "Playwright Tiers 1-5 failed with exit code $LASTEXITCODE"
        }

        Write-Host "[Verify] Step 5/5 (Phase 1): Running restart_persistence.spec.ts write phase..." -ForegroundColor Cyan
        $env:E2E_PHASE = "write"
        & npx.cmd playwright test tests/restart_persistence.spec.ts --reporter=list
        if ($LASTEXITCODE -ne 0) {
            throw "Playwright restart_persistence write phase failed with exit code $LASTEXITCODE"
        }

        Write-Host "[Verify] Step 5/5 (Restart): Stopping backend :8000 while keeping frontend :3000 and temp SQLite DB..." -ForegroundColor Yellow
        Stop-ProcessTree -Process $BackendProc
        $BackendProc = $null
        Wait-PortFree -Port 8000 -TimeoutSeconds 10
        if ($FrontendProc.HasExited) {
            throw "Frontend process exited unexpectedly during backend restart."
        }

        $BackendProc = Start-BackendServer -Generation 1

        Write-Host "[Verify] Step 5/5 (Phase 2): Running restart_persistence.spec.ts verify phase..." -ForegroundColor Cyan
        $env:E2E_PHASE = "verify"
        & npx.cmd playwright test tests/restart_persistence.spec.ts --reporter=list
        if ($LASTEXITCODE -ne 0) {
            throw "Playwright restart_persistence verify phase failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Pop-Location
    }

    Write-Host "[Verify] ALL VERIFICATION GATES PASSED (pytest + tsc + next build + Tiers 1-5 + 2-phase restart persistence)." -ForegroundColor Green
}
finally {
    Write-Host "[Verify] Cleaning up servers, temp DB, and environment..." -ForegroundColor Yellow
    Stop-ProcessTree -Process $FrontendProc
    Stop-ProcessTree -Process $BackendProc

    $WaitDeadline = (Get-Date).AddSeconds(5)
    while ((Get-Date) -lt $WaitDeadline) {
        $StillOpen = Get-NetTCPConnection -LocalPort 8000,3000 -State Listen -ErrorAction SilentlyContinue
        if (-not $StillOpen) { break }
        Start-Sleep -Milliseconds 200
    }

    $E2EStateDir = Join-Path $E2ESuiteDir ".e2e_state"
    if (Test-Path $E2EStateDir) {
        Remove-Item -Path $E2EStateDir -Recurse -Force -ErrorAction SilentlyContinue
    }

    if (Test-Path $VerifyTmpDir) {
        for ($Attempt = 0; $Attempt -lt 10; $Attempt++) {
            try {
                Remove-Item -Path $VerifyTmpDir -Recurse -Force -ErrorAction Stop
                break
            }
            catch {
                Start-Sleep -Milliseconds 250
            }
        }
    }

    foreach ($Name in $EnvNames) {
        $Orig = $SavedEnv[$Name]
        if ($null -eq $Orig) {
            Remove-Item -Path "Env:$Name" -ErrorAction SilentlyContinue
        }
        else {
            Set-Item -Path "Env:$Name" -Value $Orig
        }
    }

    $RemainingPorts = Get-NetTCPConnection -LocalPort 8000,3000 -State Listen -ErrorAction SilentlyContinue
    if ($RemainingPorts) {
        $PortList = ($RemainingPorts | ForEach-Object { "port $($_.LocalPort) (PID $($_.OwningProcess))" }) -join ", "
        throw "Ports still listening after teardown: $PortList"
    }
}
