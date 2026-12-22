# El host fija perfil y volumen. Ningún argumento viene del texto LaTeX.
param(
    [Parameter(Mandatory)][ValidatePattern('^[D-Z]:$')][string]$Root,
    [Parameter(Mandatory)][ValidatePattern('^[D-Z]:\\job\\tm-[a-zA-Z0-9_-]+$')][string]$Folder,
    [Parameter(Mandatory)][ValidatePattern('^S-1-15-2-[0-9-]+$')][string]$Sid
)
$ErrorActionPreference = 'Stop'
Add-Type -LiteralPath "$Root\worker.dll"
$worker = [Texmates.Lab.Native]::new($Sid)
try {
    for ($pass = 0; $pass -lt 3; $pass++) {
        $worker.EditorPass($Root,$Folder,$false)
        $log = Get-Content -LiteralPath "$Folder\main.log" -Raw
        if (!$pass -and (Test-Path "$Folder\main.aux") -and
            (Select-String -LiteralPath "$Folder\main.aux" -SimpleMatch '\bibdata{')) {
            $worker.EditorPass($Root,$Folder,$true)
        } elseif ($log -notmatch 'Rerun|undefined (references|citations)|Citation .* undefined' -and
            !(!$pass -and (Test-Path "$Folder\main.toc"))) { break }
    }
    'ok'
} catch {
    $message = $_.Exception.GetBaseException().Message
    if ($message -match '^pdflatex 1 ') { 'latex-error' }
    elseif ($message -match '^bibtex [12] ') { 'bib-error' }
    else { throw }
} finally { $worker.Dispose() }
