# Ejecutar con probar-windows.ps1 -ProbarDiscos desde una sesión sin elevar.
param([string]$Drive, [object[]]$Profiles, [string]$Bin)
$ErrorActionPreference = 'Stop'
$id = [guid]::NewGuid().ToString('N')
$lab = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) "TexmatesLab-$id"
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$helper = Get-Content "$PSScriptRoot\discos-admin.ps1" -Raw -Encoding utf8
function Invoke-DiskAdmin([ValidateSet('crear','retirar')]$action) {
    $sids = $Profiles.Sid -join "','"
    if ($sids -notmatch "^S-1-15-2-[0-9-]+','S-1-15-2-[0-9-]+$") { throw 'Perfiles inválidos.' }
    $code = "& {`n$helper`n} -Id '$id' -Action '$action' -Owner '$owner' -Profiles @('$sids')"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
    $p = Start-Process "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Verb RunAs `
        -ArgumentList "-NoProfile -NonInteractive -EncodedCommand $encoded" -Wait -PassThru
    if ($p.ExitCode) {
        if (Test-Path "$lab\error.txt") { Get-Content "$lab\error.txt" | Write-Warning }
        throw "Error al $action los discos del laboratorio: $lab"
    }
}
try {
    Invoke-DiskAdmin crear
    $records = @(Import-Csv -LiteralPath "$lab\unidades.txt" -Header Unit,Initial)
    $units = @($records.Unit)
    if ($units.Count -ne 2 -or $units[0] -eq $units[1]) { throw 'Faltan unidades.' }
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
        $Profiles[$i].CheckResources($Drive,$wd,'Volume')
        $bytes = (Get-Item "$wd\llenado.bin").Length
        if ($bytes -lt 1MB -or $bytes -gt 128MB -or $volume.AvailableFreeSpace -gt 1MB) { throw 'Llenado no confirmado.' }
        Write-Host "Disco $i, ERROR_DISK_FULL a $($bytes / 1MB) MiB."
        Remove-Item -LiteralPath "$wd\llenado.bin"
    }
    $tasks = foreach ($i in 0,1) { $Profiles[$i].Test($Drive,"$($units[$i])\job",2) }
    [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]$tasks)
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
} finally {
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
