# Desde la raiz del proyecto: .\iniciar.ps1
# Inicia servidor y cliente sin tocar documentos guardados ni procesos ajenos.
param(
    [switch]$Prueba,
    [switch]$Enlaces,
    [string]$OrigenPrueba,
    [ValidateRange(1024, 65535)][int]$PuertoPrueba = 4174
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$backendPort = 3001
$frontendUrl = 'http://localhost:4173'
$frontendPort = 4173
if (-not $Prueba -and ($Enlaces -or $OrigenPrueba -or $PSBoundParameters.ContainsKey('PuertoPrueba'))) {
    throw '-Enlaces, -OrigenPrueba y -PuertoPrueba requieren -Prueba.'
}

$ports = if ($Prueba) { $PuertoPrueba } else { $backendPort, $frontendPort }
foreach ($port in $ports) {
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
foreach ($file in 'styles/booktabs.sty', 'styles/xcolor.sty', 'styles/svgnam.def', 'styles/x11nam.def', 'fonts/cm-super-t1.enc', 'fonts/sfrm1200.pfb') {
    if (-not (Test-Path (Join-Path $root "cliente/public/core/busytex/$file"))) {
        throw "Falta $file. Ejecuta npm run preparar:soporte --prefix cliente."
    }
}

$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$previousMode = $env:TEXMATES_LOCAL_TEST
if ($Prueba) {
    $mode = if ($Enlaces) { 'prueba-enlaces' } else { 'prueba' }
    $buildDir = if ($PuertoPrueba -eq 4174) { "dist-$mode" } else { "dist-$mode-$PuertoPrueba" }
    Write-Host "Generando cliente de prueba en cliente/$buildDir (incluye recursos locales de BusyTeX)."
    & $npm run build --prefix (Join-Path $root 'cliente') -- --mode $mode --outDir $buildDir
    if ($LASTEXITCODE -ne 0) {
        throw "No se pudo compilar el cliente de prueba (codigo $LASTEXITCODE)."
    }

    $previousOrigin = $env:TEXMATES_TEST_ORIGIN
    $previousLinks = $env:TEXMATES_PROJECT_LINKS
    $previousPort = $env:PORT
    try {
        $env:TEXMATES_LOCAL_TEST = '1'
        $env:TEXMATES_TEST_ORIGIN = $OrigenPrueba
        $env:TEXMATES_PROJECT_LINKS = if ($Enlaces) { '1' } else { '0' }
        $env:PORT = "$PuertoPrueba"
        $url = if ($OrigenPrueba) { $OrigenPrueba } else { "http://127.0.0.1:$PuertoPrueba" }
        Write-Host "Cliente de prueba: $url (servidor en 127.0.0.1:$PuertoPrueba)"
        & $npm run dev --prefix (Join-Path $root 'servidor')
        if ($LASTEXITCODE -ne 0) {
            throw "El servidor de prueba termino con codigo $LASTEXITCODE."
        }
    } finally {
        $env:TEXMATES_LOCAL_TEST = $previousMode
        $env:TEXMATES_TEST_ORIGIN = $previousOrigin
        $env:TEXMATES_PROJECT_LINKS = $previousLinks
        $env:PORT = $previousPort
    }
    return
}

$backend = $null

try {
    try {
        $env:TEXMATES_LOCAL_TEST = '0'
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
        & $npm run dev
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
