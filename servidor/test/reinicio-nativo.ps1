# No reinicia Windows ni registra tareas de inicio.
param([Parameter(Mandatory)][ValidateSet('preparar','verificar')][string]$Accion)
$ErrorActionPreference = 'Stop'
$app = "$env:ProgramFiles\TexmatesNativeTest"
$base = "$env:LOCALAPPDATA\TexmatesNativeTest"
$record = "$base\control-reinicio.json"
$cfg = Get-Content -LiteralPath "$app\admin\laboratorio.json" -Raw | ConvertFrom-Json
if ($cfg.session -cnotmatch '^[a-f0-9]{32}$' -or $cfg.owner -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
    throw 'El laboratorio no corresponde a esta cuenta.'
}
$service = "TexmatesNative-$($cfg.session)"
$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().Ticks.ToString()
$files = @("$app\admin\laboratorio.json","$app\motor\tex\bin\windows\pdflatex.exe",
    "$app\motor\worker.dll","$base\ensayo-interno\prueba-enlaces-4193-proyectos.json","$base\texlive-cache\current")
function Confirm-Idle {
    if ((Get-Service $service).Status -ne 'Stopped' -or
        (Get-NetTCPConnection -LocalPort 4193 -State Listen -ErrorAction SilentlyContinue)) {
        throw 'Cerrá el laboratorio de 4193 antes de ejecutar el control.'
    }
    if (Test-Path -LiteralPath "$base\extras-$($cfg.session)") { throw 'Quedaron paquetes expandidos.' }
    foreach ($profile in $cfg.profiles) {
        if (Test-Path -LiteralPath "$env:LOCALAPPDATA\Packages\$profile") { throw 'Quedó un perfil activo.' }
    }
}
Confirm-Idle
$hashes = @((Get-FileHash -LiteralPath $files).Hash)
if ($Accion -eq 'preparar') {
    if (Test-Path -LiteralPath $record) { throw 'Ya existe un control pendiente.' }
    @{boot=$boot; hashes=$hashes} | ConvertTo-Json | Set-Content -LiteralPath $record -Encoding ascii
    Write-Host 'Control preparado. Reiniciá Windows cuando hayas guardado tu trabajo.'
    return
}
$previous = Get-Content -LiteralPath $record -Raw | ConvertFrom-Json
if ([long]$previous.boot -ge [long]$boot) { throw 'Todavía no se detectó un nuevo arranque de Windows.' }
if (($previous.hashes -join ',') -cne ($hashes -join ',')) { throw 'Cambió la instalación, el registro de proyectos o el catálogo.' }
& "$app\node.exe" "$PSScriptRoot\nativo-instalado.mjs" --sin-descargas
if ($LASTEXITCODE) { throw 'Falló la prueba posterior al reinicio.' }
Confirm-Idle
Remove-Item -LiteralPath $record
Write-Host 'Nuevo arranque verificado; Chrome y compilación sin descargas correctos.'
