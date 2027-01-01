param([switch]$CheckOnly)

$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$backendPath = Join-Path $projectRoot 'backend'
$frontendPath = Join-Path $projectRoot 'frontend'
$pythonPath = Join-Path $backendPath '.venv\Scripts\python.exe'
$vitePath = Join-Path $frontendPath 'node_modules\vite\bin\vite.js'
$nodePath = (Get-Command node -ErrorAction Stop).Source
$runtimePath = Join-Path $projectRoot '.runtime'

foreach ($requiredPath in @($pythonPath, $vitePath)) {
    if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) {
        throw "Missing installed dependency: $requiredPath. This script does not install software."
    }
}

function Get-ProjectListener([int]$Port, [string]$Directory, [string]$Program) {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
    foreach ($listener in $listeners) {
        $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)"
        $commandLine = [string]$processInfo.CommandLine
        # uvicorn's command line normally omits its working directory; the venv's
        # absolute Python path identifies this project instead.
        $belongs = if ($Program -eq 'uvicorn') {
            $commandLine.IndexOf($pythonPath, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $commandLine -match 'uvicorn\s+app\.main:app'
        } else {
            $commandLine.IndexOf($Directory, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $commandLine -match '[\\/]vite[\\/]bin[\\/]vite\.js'
        }
        if (-not $belongs) {
            throw "Port $Port is already used by another process (PID $($listener.OwningProcess)). Nothing was stopped."
        }
    }
    return $listeners.Count -gt 0
}

# Check both ports before starting either service. Never stop an unrelated process.
$backendRunning = Get-ProjectListener 8000 $backendPath 'uvicorn'
$frontendRunning = Get-ProjectListener 5173 $frontendPath 'vite'

if (-not $CheckOnly) {
    New-Item -ItemType Directory -Path $runtimePath -Force | Out-Null
    if (-not $backendRunning) {
        Start-Process -FilePath $pythonPath -ArgumentList @('-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000') -WorkingDirectory $backendPath -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimePath 'backend.out.log') -RedirectStandardError (Join-Path $runtimePath 'backend.err.log') | Out-Null
    }
    if (-not $frontendRunning) {
        Start-Process -FilePath $nodePath -ArgumentList @(('"{0}"' -f $vitePath), '--host', '127.0.0.1', '--port', '5173', '--strictPort') -WorkingDirectory $frontendPath -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimePath 'frontend.out.log') -RedirectStandardError (Join-Path $runtimePath 'frontend.err.log') | Out-Null
    }
}

foreach ($endpoint in @('http://127.0.0.1:8000/health', 'http://127.0.0.1:5173/')) {
    $ready = $false
    $attempts = if ($CheckOnly) { 1 } else { 30 }
    for ($attempt = 0; $attempt -lt $attempts; $attempt++) {
        try {
            $response = Invoke-WebRequest -Uri $endpoint -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200 -and ($endpoint -notlike '*/health' -or ($response.Content | ConvertFrom-Json).status -eq 'ok')) {
                $ready = $true
                break
            }
        } catch { }
        if ($attempt + 1 -lt $attempts) { Start-Sleep -Milliseconds 500 }
    }
    if (-not $ready) { throw "Not ready: $endpoint. See logs in $runtimePath. No software was installed." }
    Write-Output "Ready: $endpoint"
}
Write-Output "Project: $projectRoot"
Write-Output "Logs from services started by this script: $runtimePath"
Write-Output 'The servers stay running after this terminal closes. Run this command again after a restart.'
