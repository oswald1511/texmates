# Ejecutar con probar-windows.ps1 -ProbarDiscos desde una sesión sin elevar.
param([string]$Drive, [object[]]$Profiles, [string]$Bin, [switch]$Servicio, [string]$EditorLocal)
$ErrorActionPreference = 'Stop'
$id = [guid]::NewGuid().ToString('N')
$lab = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) "TexmatesLab-$id"
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$helper = Get-Content "$PSScriptRoot\discos-admin.ps1" -Raw -Encoding utf8
if ($Servicio) {
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'La prueba de inicio manual requiere una sesión sin elevar.'
    }
    $helper = $helper.Replace('__DISK_SERVICE_SOURCE__',(Get-Content "$PSScriptRoot\DiskService.cs" -Raw -Encoding utf8))
}
function Invoke-DiskAdmin([ValidateSet('crear','retirar')]$action) {
    $sids = $Profiles.Sid -join "','"
    if ($sids -notmatch "^S-1-15-2-[0-9-]+','S-1-15-2-[0-9-]+$") { throw 'Perfiles inválidos.' }
    $code = "& {`n$helper`n} -Id '$id' -Action '$action' -Owner '$owner' -Profiles @('$sids')"
    if ($Servicio) { $code += ' -Servicio' }
    if ($EditorLocal) { $code += ' -Editor' }
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
    $p = Start-Process "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Verb RunAs `
        -ArgumentList "-NoProfile -NonInteractive -EncodedCommand $encoded" -Wait -PassThru
    if ($p.ExitCode) {
        if (Test-Path "$lab\error.txt") { Get-Content "$lab\error.txt" | Write-Warning }
        throw "Error al $action los discos del laboratorio: $lab"
    }
}
$name = "TexmatesLab-$id"
$service = $null
function Start-Lab {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    try {
        $service.Start()
        $service.WaitForStatus('Running',[TimeSpan]::FromSeconds(15))
    } catch {
        if (Test-Path "$lab\service-error.txt") { Get-Content "$lab\service-error.txt" | Write-Warning }
        throw
    }
    foreach ($unit in $units) {
        if (!(Test-Path "$unit\job")) { throw "No se montó la unidad $unit" }
    }
    Write-Host "Inicio sin elevar: $($watch.ElapsedMilliseconds) ms."
}
function Stop-Lab {
    $processId = (Get-Process -Name DiskService -ErrorAction Stop).Id
    & "$env:SystemRoot\System32\sc.exe" stop $name | Out-Null
    if ($LASTEXITCODE) { throw 'Falló la detención desde la sesión normal.' }
    $service.WaitForStatus('Stopped',[TimeSpan]::FromSeconds(15))
    # La cuenta normal no tiene por qué poder abrir un handle al proceso SYSTEM.
    if (![Threading.SpinWait]::SpinUntil({
        $processId -notin [Diagnostics.Process]::GetProcessesByName('DiskService').Id
    },10000)) { throw 'El proceso sigue activo.' }
    foreach ($unit in $units) {
        if (Test-Path "$unit\job") { throw 'El volumen sigue conectado.' }
    }
    Write-Host 'Detenido sin elevar; proceso cerrado y discos retirados.'
}
try {
    Invoke-DiskAdmin crear
    $records = @(Import-Csv -LiteralPath "$lab\unidades.txt" -Header Unit,Initial)
    $units = @($records.Unit)
    if ($units.Count -ne 2 -or $units[0] -eq $units[1]) { throw 'Faltan unidades.' }
    if ($Servicio) {
        $service = [ServiceProcess.ServiceController]::new($name)
        if ($service.Status -ne 'Stopped' -or (Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$name").Start -ne 3) {
            throw 'El servicio debe iniciar detenido y bajo demanda.'
        }
        Start-Lab
        if (!$EditorLocal) {
            Stop-Lab
            Start-Lab
        }
    }
    if ($EditorLocal) {
        foreach ($i in 0,1) {
            $volume = [IO.DriveInfo]::new($units[$i])
            if ($volume.TotalSize -gt 128MB -or $volume.VolumeLabel -ne "TM$i" -or
                [IO.File]::ReadAllText("$($units[$i])\texmates.slot") -cne "$id-$i") { throw 'Volumen incorrecto.' }
        }
        $config = @{
            root = $Drive; units = $units; sids = $Profiles.Sid
            session = $id; profiles = $Profiles.ProfileName
            pwsh = "$PSHOME\pwsh.exe"
        } | ConvertTo-Json -Compress
        $old = $env:TEXMATES_WINDOWS_LAB
        try {
            $env:TEXMATES_WINDOWS_LAB = $config
            if ($EditorLocal -eq 'Estabilidad') {
                & node "$PSScriptRoot\estabilidad-windows.mjs"
            } else {
                & node "$PSScriptRoot\editor-windows.mjs" $EditorLocal
            }
            if ($LASTEXITCODE) { throw 'Falló el ensayo del editor local.' }
        } finally {
            $env:TEXMATES_WINDOWS_LAB = $old
            Stop-Lab
        }
        return
    }
    foreach ($i in 0,1) {
        $unit = $units[$i]
        if ($unit -notmatch '^[D-Z]:$') { throw 'Unidad inválida.' }
        $volume = [IO.DriveInfo]::new($unit)
        if ($volume.TotalSize -gt 128MB -or $volume.VolumeLabel -ne "TM$i") { throw 'Volumen inválido.' }
        $wd = "$unit\job"
        $units[1-$i] | Set-Content "$wd\vecino.txt"
        $ext = if ($i) { 'jpg' } else { 'png' }
        Copy-Item "$Drive\job\base.$ext" $wd
        @"
\documentclass{article}
\usepackage{graphicx}
\begin{document}
\section{Disco $i}\label{inicio}
\includegraphics[width=3cm]{base.$ext}
\input{parte}
\end{document}
"@ | Set-Content "$wd\main.tex"
        ('\clearpage Pagina~\pageref{inicio}. $E=mc^2$' * 10) | Set-Content "$wd\parte.tex"
        try { $Profiles[$i].CheckResources($Drive,$wd,'Volume') }
        catch { Get-Content -LiteralPath "$wd\stdout.txt" -Tail 12; throw }
        $bytes = (Get-Item "$wd\llenado.bin").Length
        if ($bytes -lt 1MB -or $bytes -gt 128MB -or $volume.AvailableFreeSpace -gt 1MB) { throw 'Llenado no confirmado.' }
        Write-Host "Disco $i, ERROR_DISK_FULL a $($bytes / 1MB) MiB."
        Remove-Item -LiteralPath "$wd\llenado.bin"
        if (![Threading.SpinWait]::SpinUntil({ $volume.AvailableFreeSpace -gt 32MB },10000)) {
            throw 'El volumen no recuperó el espacio libre.'
        }
    }
    $tasks = foreach ($i in 0,1) { $Profiles[$i].Test($Drive,"$($units[$i])\job",2) }
    try { [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]$tasks) }
    catch {
        foreach ($i in 0,1) {
            if ($tasks[$i].IsFaulted) { Get-Content "$($units[$i])\job\stdout.txt" -Tail 16 }
        }
        throw
    }
    foreach ($unit in $units) {
        $info = & "$Bin\pdfinfo.exe" "$unit\job\main.pdf"
        if ($LASTEXITCODE -or !($info -match '^Pages:\s+11$')) { throw 'PDF incompleto.' }
        $text = & "$Bin\pdftotext.exe" "$unit\job\main.pdf" -
        if ($LASTEXITCODE -or @($text -match 'Pagina 1\.').Count -ne 10) { throw 'Referencias incompletas.' }
        if ((Test-Path "$unit\job\externo.txt") -or (Test-Path "$unit\externo.txt")) { throw 'Escritura externa.' }
    }
    Write-Host 'Compilación simultánea recuperada en los dos discos.'
    # Conservar el último llenado hasta el desmontaje para medir el respaldo.
    foreach ($i in 0,1) {
        $Profiles[$i].CheckResources($Drive,"$($units[$i])\job",'Volume')
    }
    if ($Servicio) { Stop-Lab }
} finally {
    if ($service) { $service.Dispose() }
    if (Test-Path -LiteralPath $lab) { Invoke-DiskAdmin retirar }
    $report = Join-Path ([IO.Path]::GetTempPath()) "TexmatesLab-$id.sizes"
    if (Test-Path -LiteralPath $report) {
        try {
            $sizes = (Get-Content -LiteralPath $report -Raw).Split(',')
            foreach ($i in 0,1) {
                Write-Host "VHDX $i (MiB), recién creado: $([long]$records[$i].Initial / 1MB), desmontado: $([long]$sizes[$i] / 1MB)"
            }
        } finally { Remove-Item -LiteralPath $report }
    }
}
