# Desde la raiz del proyecto: .\iniciar.ps1
# Inicia servidor y cliente sin tocar documentos guardados ni procesos ajenos.
param([switch]$Prueba)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$backendPort = 3001
$frontendUrl = 'http://localhost:4173'
$frontendArgs = @('run', 'dev')
$frontendPort = 4173
if ($Prueba) {
    $backendPort = 3002
    $frontendPort = 4174
    $frontendUrl = "http://127.0.0.1:$frontendPort"
    $frontendArgs += @('--', '--mode', 'prueba')
}

foreach ($port in $backendPort, $frontendPort) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        throw "El puerto $port ya esta ocupado. Cerra ese proceso antes de iniciar texmates."
    }
}

if (-not (Test-Path (Join-Path $root 'servidor/node_modules')) -or
    -not (Test-Path (Join-Path $root 'cliente/node_modules'))) {
    throw 'Faltan dependencias. Ejecuta npm install en servidor/ y cliente/ antes de iniciar.'
}
if (-not (Test-Path (Join-Path $root 'cliente/public/core/busytex/busytex_worker.js')) -or
    -not (Test-Path (Join-Path $root 'cliente/public/core/busytex/texlive-basic.data')) -or
    -not (Test-Path (Join-Path $root 'cliente/public/core/busytex/texlive-recommended.data')) -or
    -not (Test-Path (Join-Path $root 'cliente/public/core/busytex/lang/spanish.ldf'))) {
    throw 'Faltan recursos de BusyTeX. Ejecuta npm run preparar:busytex --prefix cliente.'
}

$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$backend = $null

try {
    $previousMode = $env:TEXMATES_LOCAL_TEST
    try {
        $env:TEXMATES_LOCAL_TEST = if ($Prueba) { '1' } else { '0' }
        $backend = Start-Process -FilePath $npm -ArgumentList 'run', 'dev' `
            -WorkingDirectory (Join-Path $root 'servidor') -NoNewWindow -PassThru
    } finally {
        $env:TEXMATES_LOCAL_TEST = $previousMode
    }

    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if ($backend.HasExited) {
            throw "El servidor termino antes de estar disponible (codigo $($backend.ExitCode))."
        }
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:$backendPort/health" -TimeoutSec 1
            if ($health.status -eq 'ok') {
                $ready = $true
                break
            }
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    if (-not $ready) {
        throw "El servidor no respondio en el puerto $backendPort."
    }

    Write-Host "Servidor: http://127.0.0.1:$backendPort"
    Write-Host "Cliente:  $frontendUrl"
    Write-Host 'Para detener ambos, presiona Ctrl+C.'
    Push-Location (Join-Path $root 'cliente')
    try {
        & $npm @frontendArgs
        if ($LASTEXITCODE -ne 0) {
            throw "El cliente termino con codigo $LASTEXITCODE."
        }
    } finally {
        Pop-Location
    }
} finally {
    if ($backend -and -not $backend.HasExited) {
        # Solamente el proceso que inicio este script y sus hijos.
        & taskkill.exe /PID $backend.Id /T /F | Out-Null
    }
}
