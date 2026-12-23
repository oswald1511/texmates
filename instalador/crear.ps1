# Para mantenedores: generar el instalador desde la raíz del repositorio.
param([string]$Compilador = 'ISCC.exe', [string]$TexLiveExperimental)
$ErrorActionPreference = 'Stop'
$iscc = (Get-Command $Compilador -ErrorAction SilentlyContinue).Source
if (!$iscc -and $Compilador -eq 'ISCC.exe') {
    $local = "$env:LOCALAPPDATA\Programs\Inno Setup 7\ISCC.exe"
    if (Test-Path -LiteralPath $local -PathType Leaf) { $iscc = $local }
}
if (!$iscc) { throw 'No se encontró Inno Setup. Indicá la ruta a ISCC.exe con -Compilador.' }
$root = Split-Path $PSScriptRoot -Parent
$output = Join-Path $root 'distribucion'
$stage = Join-Path $output ([guid]::NewGuid().ToString('N'))
$server = Join-Path $stage 'servidor'
$port = if ($TexLiveExperimental) {4193} else {4176}
$client = Join-Path $stage "cliente/dist-prueba-enlaces-$port"
$node = 'node-v22.24.0-win-x64'
$zip = Join-Path $output "$node.zip"
$sha256 = '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'

function Run-Npm {
    & npm.cmd @args
    if ($LASTEXITCODE) { throw "Falló npm $args" }
}

Push-Location $root
try {
    New-Item -ItemType Directory -Path $server -Force | Out-Null
    $define = if ($TexLiveExperimental) {'/define:LOCAL'} else {'/define:PUBLIC'}
    & "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /codepage:65001 /r:System.Web.Extensions.dll $define "/out:$stage\Texmates.exe" "$PSScriptRoot\Panel.cs" "$PSScriptRoot\Administracion.cs"
    if ($LASTEXITCODE) { throw 'No se pudo compilar el panel de Texmates.' }
    if (-not (Test-Path $zip)) {
        Invoke-WebRequest "https://nodejs.org/dist/v22.24.0/$node.zip" -OutFile $zip
    }
    if ((Get-FileHash $zip).Hash -ne $sha256) { throw "SHA-256 incorrecto: $zip" }
    # Extraer solamente el runtime y sus licencias; el anfitrión no necesita npm.
    & tar -xf $zip -C $stage --strip-components 1 "$node/node.exe" "$node/LICENSE"
    if ($LASTEXITCODE) { throw 'No se pudo extraer Node.js.' }
    Rename-Item "$stage/LICENSE" 'LICENSE-node.txt'

    Run-Npm run preparar:soporte --prefix cliente
    Run-Npm run build --prefix cliente '--' --mode prueba-enlaces --outDir $client
    if ($TexLiveExperimental) {
        Remove-Item -LiteralPath "$client/core/busytex","$client/busytex-prueba-worker.js" -Recurse -Force
        & "$PSScriptRoot/preparar-nativo.ps1" $stage $TexLiveExperimental
        $recipe = 'nativo.iss'
        $filename = 'Texmates-Nativo-Lab.exe'
    } else {
      foreach ($file in 'busytex.wasm','texlive-basic.data','texlive-recommended.data','busytex_worker.js') {
        if (-not (Test-Path "$client/core/busytex/$file")) { throw 'Falta ejecutar npm run preparar:busytex --prefix cliente' }
    }
    # El catálogo extra no está habilitado en Texmates.
    Get-ChildItem "$client/core/busytex" -Filter 'texlive-extra.*' -File | Remove-Item
      $recipe = 'texmates.iss'
      $filename = 'Texmates-Setup.exe'
    }
    Run-Npm run build --prefix servidor '--' --outDir "$server/dist"
    Copy-Item 'servidor/package.json','servidor/package-lock.json' $server
    Run-Npm ci --prefix $server --omit=dev --ignore-scripts --no-audit --no-fund
    # El cliente se entrega como un bundle, sin las carpetas npm originales.
    $packages = (Get-Content 'cliente/package-lock.json' -Raw | ConvertFrom-Json -AsHashtable).packages
    foreach ($name in $packages.Keys) {
        if (-not $name -or $packages[$name].dev) { continue }
        $source = Join-Path 'cliente' $name
        if (-not (Test-Path $source)) { continue }
        $licenses = Get-ChildItem $source -File | Where-Object Name -Match '^(licen[sc]e|notice|copying)(\.|$)'
        if ($licenses) {
            $dest = Join-Path "$stage/licencias" ($name -replace 'node_modules/', '')
            New-Item -ItemType Directory -Path $dest -Force | Out-Null
            $licenses | Copy-Item -Destination $dest
        }
    }
    $env:TEXMATES_STAGE = $stage
    & $iscc /Qp "$PSScriptRoot/$recipe"
    if ($LASTEXITCODE) { throw 'Inno Setup no pudo generar el instalador.' }
    $hash = (Get-FileHash "$output/$filename").Hash.ToLowerInvariant()
    "$hash  $filename" | Set-Content "$output/$filename.sha256" -Encoding ascii
    Write-Host "Instalador: $output\$filename"
} finally {
    Remove-Item Env:TEXMATES_STAGE -ErrorAction SilentlyContinue
    if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    Pop-Location
}
