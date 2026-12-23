# El host fija perfil y volumen. Ningún argumento viene del texto LaTeX.
param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][string]$Folder,
    [Parameter(Mandatory)][ValidatePattern('^S-1-15-2-[0-9-]+$')][string]$Sid,
    [Parameter(Mandatory)][ValidatePattern('^Texmates\.Lab\.[a-f0-9]{32}$')][string]$ProfileName,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}-[01]$')][string]$Marker,
    [switch]$Figure,
    [string]$Extras
)
$ErrorActionPreference = 'Stop'
$base = if ($Extras) { $Extras } else { $Root }
$unit = "$base\slot$($Marker[-1])"
if ($Folder -notmatch ('^'+[regex]::Escape($unit)+'\\job(\\tm-[a-zA-Z0-9_-]{6})?\z')) { throw 'Ruta incorrecta.' }
$recovery = $Folder -eq "$unit\job"
if ([IO.File]::ReadAllText("$unit\texmates.slot") -cne $Marker) { throw 'Disco incorrecto.' }
if (!('Texmates.Lab.Native' -as [type])) { Add-Type -LiteralPath "$Root\worker.dll" }
$worker = [Texmates.Lab.Native]::new($Sid)
$lockRoot = $Root
if ($Extras) {
    $lockRoot = $Extras
    $worker.SetExtras($Extras)
}
$deadline = [DateTime]::UtcNow.AddSeconds(65)
do {
    try { $lease = [IO.File]::Open("$lockRoot\$Marker.lock",'OpenOrCreate','ReadWrite','None'); break }
    catch [IO.IOException] {
        if (!$recovery -or [DateTime]::UtcNow -ge $deadline) { throw }
        Start-Sleep -Milliseconds 100
    }
} while ($true)
try {
    $worker.ResetProfile($ProfileName)
    # Solo residuos del disco de esta sesión, bajo exclusión mutua.
    foreach ($entry in Get-ChildItem -LiteralPath "$unit\job" -Force) {
        if (!$entry.PSIsContainer -or $entry.Name -cnotmatch '^tm-[a-zA-Z0-9_-]{6}$' -or
            ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Contenido inesperado en el disco.' }
        if ($recovery) { [IO.Directory]::Delete($entry.FullName,$true) }
        elseif ($entry.FullName -ne $Folder) { throw 'Disco ocupado.' }
    }
    if ($recovery) { 'clean'; return }
    if ($Figure) {
        $worker.ConvertFigure($Root,$Folder)
        'png'
        return
    }
    for ($pass = 0; $pass -lt 3; $pass++) {
        $worker.EditorPass($Root,$Folder,$false)
        $log = Get-Content -LiteralPath "$Folder\main.log" -Raw
        if (!$pass -and (Test-Path "$Folder\main.aux") -and
            (Select-String -LiteralPath "$Folder\main.aux" -SimpleMatch '\bibdata{')) {
            $worker.EditorPass($Root,$Folder,$true)
        } elseif ($log -notmatch 'Rerun|undefined (references|citations)|Citation .* undefined' -and
            !(!$pass -and (Test-Path "$Folder\main.toc"))) { break }
    }
    if ($env:TEXMATES_LAB_METRICS -eq '1') {
        [Console]::Error.WriteLine("metrics $($worker.cpuTicks) $($worker.peak)")
    }
    'ok'
} catch {
    $message = $_.Exception.GetBaseException().Message
    if ($message -match '^pdflatex 1 ') { 'latex-error' }
    elseif ($message -match '^bibtex [12] ') { 'bib-error' }
    else { throw }
} finally {
    try { $worker.ResetProfile($ProfileName) }
    finally { $worker.Dispose(); $lease.Dispose() }
}
