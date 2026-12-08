# Desde la raiz del proyecto: .\iniciar.ps1
# Inicia servidor y cliente sin tocar documentos guardados ni procesos ajenos.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

foreach ($port in 3001, 4173) {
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
    $backend = Start-Process -FilePath $npm -ArgumentList 'run', 'dev' `
        -WorkingDirectory (Join-Path $root 'servidor') -NoNewWindow -PassThru

    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if ($backend.HasExited) {
            throw "El servidor termino antes de estar disponible (codigo $($backend.ExitCode))."
        }
        try {
            $health = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/health' -TimeoutSec 1
            if ($health.status -eq 'ok') {
                $ready = $true
                break
            }
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    if (-not $ready) {
        throw 'El servidor no respondio en el puerto 3001.'
    }

    Write-Host 'Servidor: http://localhost:3001'
    Write-Host 'Cliente:  http://localhost:4173'
    Write-Host 'Para detener ambos, presiona Ctrl+C.'
    Push-Location (Join-Path $root 'cliente')
    try {
        & $npm run dev
    } finally {
        Pop-Location
    }
} finally {
    if ($backend -and -not $backend.HasExited) {
        # Solamente el proceso que inicio este script y sus hijos.
        & taskkill.exe /PID $backend.Id /T /F | Out-Null
    }
}
