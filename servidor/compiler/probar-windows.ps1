# Laboratorio local: nunca ejecutar con proyectos recibidos del servidor.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TexLive,
    [ValidateRange(1, 10)][int]$Repeticiones = 3,
    [switch]$ProbarFiguraPdf
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Requiere PowerShell 7 en Windows x64.' }
$source = (Resolve-Path -LiteralPath $TexLive).ProviderPath
foreach ($exe in 'pdflatex','pdftoppm','pdfinfo','pdftotext') {
    if (!(Test-Path -LiteralPath "$source\bin\windows\$exe.exe")) { throw "Falta $exe" }
}
Add-Type -Path "$PSScriptRoot\AppContainerLab.cs"
$root = Join-Path $env:TEMP ('texmates-' + [guid]::NewGuid().ToString('N'))
$subst = "$env:SystemRoot\System32\subst.exe"
$acl = "$env:SystemRoot\System32\icacls.exe"
$drive = $null
function Grant($path, $rights) {
    & $acl $path /grant "*$($worker.Sid):$rights" | Out-Null
    if ($LASTEXITCODE) { throw 'Falló la asignación de permisos.' }
}
function Compile($folder, $passes, $pages) {
    $elapsed = $worker.Test($drive,$folder,$passes).GetAwaiter().GetResult()
    $info = & "$source\bin\windows\pdfinfo.exe" "$folder\main.pdf"
    if ($LASTEXITCODE -or !($info -match "^Pages:\s+$pages$")) { throw 'PDF incompleto.' }
    Write-Host "$pages página(s), $passes pasada(s): $([math]::Round($elapsed)) ms"
}
New-Item -ItemType Directory $root | Out-Null
try {
    if (Get-ChildItem -LiteralPath $source -Recurse -Force -Attributes ReparsePoint) {
        throw 'Usá una instalación portátil sin enlaces.'
    }
    Copy-Item -LiteralPath $source -Destination "$root\tex" -Recurse
    # Kpathsea consulta los directorios superiores. Evitar dar permisos sobre C:\Users.
    foreach ($letter in 90..68) {
        $candidate = "$([char]$letter):"
        if (Test-Path "$candidate\") { continue }
        & $subst $candidate $root | Out-Null
        if (!$LASTEXITCODE) { $drive = $candidate; break }
    }
    if (!$drive) { throw 'No hay letra de unidad disponible.' }
    $worker = [Texmates.Lab.Native]::new()
    try {
        Grant $root RX
        Grant "$drive\tex" '(OI)(CI)RX'
        $job = "$drive\job"
        New-Item -ItemType Directory $job | Out-Null
        Grant $job '(OI)(CI)M'
        & $acl $job /setintegritylevel '(OI)(CI)L' | Out-Null
        if ($LASTEXITCODE) { throw 'Falló el nivel de integridad.' }
        Copy-Item "$PSScriptRoot\universidad.tex" "$job\main.tex"
        Compile $job 2 1
        Copy-Item "$job\main.pdf" "$job\base.pdf"
        & "$source\bin\windows\pdftoppm.exe" -singlefile -png "$job\base.pdf" "$job\base"
        if ($LASTEXITCODE) { throw 'Error al preparar PNG.' }
        $image = [System.Drawing.Image]::FromFile("$job\base.png")
        try { $image.Save("$job\base.jpg", [System.Drawing.Imaging.ImageFormat]::Jpeg) }
        finally { $image.Dispose() }
        $formats = @('png','jpg')
        if ($ProbarFiguraPdf) { $formats += 'pdf' }
        foreach ($ext in $formats) {
            Write-Host "Figura $ext"
            foreach ($i in 1..$Repeticiones) {
                $folder = "$job\$ext$i"
                New-Item -ItemType Directory $folder | Out-Null
                Copy-Item "$job\base.$ext" $folder
                @"
\documentclass{article}
\usepackage{graphicx}
\begin{document}
\section{Ensayo $i}\label{inicio}
\includegraphics[width=3cm]{base.$ext}
\input{parte}
\end{document}
"@ | Set-Content "$folder\main.tex"
                ('\clearpage Ver seccion~\ref{inicio}. $E=mc^2$' * 10) | Set-Content "$folder\parte.tex"
                Compile $folder 2 11
                $text = & "$source\bin\windows\pdftotext.exe" "$folder\main.pdf" -
                if ($LASTEXITCODE -or @($text -match 'Ver seccion 1\.').Count -ne 10) {
                    throw 'No se resolvieron todas las referencias.'
                }
            }
        }
    } finally {
        $worker.Dispose()
    }
} finally {
    if ($drive) { & $subst $drive /d }
    Remove-Item -LiteralPath $root -Force -Recurse
}
