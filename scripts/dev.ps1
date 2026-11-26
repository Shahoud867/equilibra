param(
    [switch]$Prod,
    [switch]$SkipBuild,
    [int]$HealthTimeoutSeconds = 30
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"
$UvicornExe = Join-Path $BackendDir ".venv\Scripts\uvicorn.exe"

if (-not (Test-Path $UvicornExe)) {
    throw "Backend virtualenv uvicorn not found at: $UvicornExe. Create backend\.venv and install backend dependencies first."
}

if (-not (Test-Path (Join-Path $FrontendDir "package.json"))) {
    throw "Frontend package.json not found at: $FrontendDir"
}

$FrontendNodeModules = Join-Path $FrontendDir "node_modules"
if (-not (Test-Path $FrontendNodeModules)) {
    Write-Host "[Equilibra] Installing frontend dependencies..." -ForegroundColor Cyan
    Push-Location $FrontendDir
    try {
        & npm.cmd install
        if ($LASTEXITCODE -ne 0) {
            throw "npm.cmd install failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Pop-Location
    }
}

$OccupiedPorts = Get-NetTCPConnection -LocalPort 8000,3000 -State Listen -ErrorAction SilentlyContinue
if ($OccupiedPorts) {
    $Details = ($OccupiedPorts | ForEach-Object { "port $($_.LocalPort) (PID $($_.OwningProcess))" }) -join ", "
    throw "Required ports are already in use: $Details. Stop existing servers before running dev.ps1."
}

$BackendProc = $null
$FrontendProc = $null

function Stop-ProcessTree {
    param([System.Diagnostics.Process]$Process)
    if ($null -eq $Process) { return }
    try {
        if (-not $Process.HasExited) {
            & taskkill.exe /PID $Process.Id /T /F *> $null
        }
    }
    catch {
        try {
            if (-not $Process.HasExited) {
                $Process.Kill()
            }
        }
        catch {
            # Ignore cleanup errors if process already exited
        }
    }
}

try {
    Write-Host "[Equilibra] Starting FastAPI backend on http://127.0.0.1:8000 ..." -ForegroundColor Cyan
    $BackendProc = Start-Process `
        -FilePath $UvicornExe `
        -ArgumentList @("app.main:app", "--host", "127.0.0.1", "--port", "8000") `
        -WorkingDirectory $BackendDir `
        -PassThru `
        -NoNewWindow

    $HealthUrl = "http://127.0.0.1:8000/api/health"
    $Deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
    $Healthy = $false

    while ((Get-Date) -lt $Deadline) {
        if ($BackendProc.HasExited) {
            throw "Backend exited prematurely with code $($BackendProc.ExitCode)."
        }
        try {
            $Resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 2
            if ($Resp.StatusCode -eq 200) {
                $Healthy = $true
                break
            }
        }
        catch {
            Start-Sleep -Milliseconds 500
        }
    }

    if (-not $Healthy) {
        throw "Backend failed to respond with 200 OK at $HealthUrl within $HealthTimeoutSeconds seconds."
    }

    Write-Host "[Equilibra] Backend healthy at $HealthUrl" -ForegroundColor Green

    $env:BACKEND_URL = "http://127.0.0.1:8000"
    $NpmScript = if ($Prod) { "start" } else { "dev" }

    $DotNextExists = Test-Path (Join-Path $FrontendDir ".next")
    if ($Prod -and (-not $SkipBuild -or -not $DotNextExists)) {
        Write-Host "[Equilibra] Building Next.js production bundle..." -ForegroundColor Cyan
        Push-Location $FrontendDir
        try {
            & npm.cmd run build
            if ($LASTEXITCODE -ne 0) {
                throw "npm.cmd run build failed with exit code $LASTEXITCODE"
            }
        }
        finally {
            Pop-Location
        }
    }

    Write-Host "[Equilibra] Starting Next.js frontend ($NpmScript) on http://127.0.0.1:3000 ..." -ForegroundColor Cyan
    $FrontendProc = Start-Process `
        -FilePath "npm.cmd" `
        -ArgumentList @("run", $NpmScript) `
        -WorkingDirectory $FrontendDir `
        -PassThru `
        -NoNewWindow

    $FrontendUrl = "http://127.0.0.1:3000/"
    $FrontendDeadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
    $FrontendReady = $false

    while ((Get-Date) -lt $FrontendDeadline) {
        if ($FrontendProc.HasExited) {
            throw "Frontend exited prematurely with code $($FrontendProc.ExitCode)."
        }
        try {
            $Resp = Invoke-WebRequest -Uri $FrontendUrl -UseBasicParsing -TimeoutSec 2
            if ($Resp.StatusCode -eq 200) {
                $FrontendReady = $true
                break
            }
        }
        catch {
            Start-Sleep -Milliseconds 500
        }
    }

    if (-not $FrontendReady) {
        throw "Frontend failed to respond with 200 OK at $FrontendUrl within $HealthTimeoutSeconds seconds."
    }

    Write-Host "[Equilibra] War-Room ready at http://127.0.0.1:3000 (Press Ctrl+C to stop)" -ForegroundColor Green

    while (-not $FrontendProc.HasExited -and -not $BackendProc.HasExited) {
        Start-Sleep -Milliseconds 500
    }
}
finally {
    Write-Host "`n[Equilibra] Shutting down backend and frontend processes..." -ForegroundColor Yellow
    Stop-ProcessTree -Process $FrontendProc
    Stop-ProcessTree -Process $BackendProc
}
