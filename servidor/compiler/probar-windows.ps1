# Laboratorio local: nunca ejecutar con proyectos recibidos del servidor.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TexLive,
    [ValidateRange(1, 10)][int]$Repeticiones = 3,
    [switch]$ProbarFiguraPdf,
    [switch]$ProbarPaquetes,
    [switch]$ProbarRecuperacionLocal,
    [switch]$ProbarAislamiento
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Requiere PowerShell 7 en Windows x64.' }
$source = (Resolve-Path -LiteralPath $TexLive).ProviderPath
if ($ProbarRecuperacionLocal -and !$ProbarPaquetes) { throw 'Se requiere -ProbarPaquetes.' }
foreach ($exe in 'pdflatex','pdftoppm','pdfinfo','pdftotext') {
    if (!(Test-Path -LiteralPath "$source\bin\windows\$exe.exe")) { throw "Falta $exe" }
}
Add-Type -Path "$PSScriptRoot\AppContainerLab.cs"
. "$PSScriptRoot\compilar-con-paquetes.ps1"
$root = Join-Path $env:TEMP ('texmates-' + [guid]::NewGuid().ToString('N'))
$subst = "$env:SystemRoot\System32\subst.exe"
$acl = "$env:SystemRoot\System32\icacls.exe"
$drive = $null
function Grant($path, $rights, $identity = $worker) {
    & $acl $path /grant "*$($identity.Sid):$rights" | Out-Null
    if ($LASTEXITCODE) { throw 'Falló la asignación de permisos.' }
}
function Compile($folder, $passes, $pages) {
    $elapsed = Invoke-CompilationWithPackages -Compile {
        $worker.Test($drive,$folder,$passes).GetAwaiter().GetResult()
    } -ReadDiagnostic {
        if ($ProbarPaquetes) {
            Get-Content -LiteralPath "$folder\stdout.txt" -Raw
        }
    } -Install {
        param($package)
        & "$PSScriptRoot\paquetes.ps1" -TexLive $source -Perfil $package
        # Solo el host actualiza la copia de lectura, con pdfLaTeX detenido.
        & "$env:SystemRoot\System32\robocopy.exe" "$source\texmf-dist" "$drive\tex\texmf-dist" /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw 'Falló la copia de los paquetes instalados.' }
    }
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
    if ($ProbarRecuperacionLocal) {
        # Simular una copia desactualizada sin tocar la instalación del host.
        Remove-Item -LiteralPath "$root\tex\texmf-dist\tex\latex\enumitem\enumitem.sty"
    }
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
        if ($ProbarPaquetes) {
            foreach ($n in 1,2) {
                $sample = "$job\paquetes$n"
                New-Item -ItemType Directory $sample | Out-Null
                '\documentclass{article}\input{extras}\begin{document}\begin{enumerate}[nosep]\item Prueba\end{enumerate}\end{document}' |
                    Set-Content "$sample\main.tex"
                '\usepackage{multirow,enumitem,mathtools,listings,pgfplots}' | Set-Content "$sample\extras.tex"
                Compile $sample 1 1
            }
        }
        Copy-Item "$PSScriptRoot\universidad.tex" "$job\main.tex"
        Compile $job 2 1
        Copy-Item "$job\main.pdf" "$job\base.pdf"
        & "$source\bin\windows\pdftoppm.exe" -singlefile -png "$job\base.pdf" "$job\base"
        if ($LASTEXITCODE) { throw 'Error al preparar PNG.' }
        $image = [System.Drawing.Image]::FromFile("$job\base.png")
        try { $image.Save("$job\base.jpg", [System.Drawing.Imaging.ImageFormat]::Jpeg) }
        finally { $image.Dispose() }
        if ($ProbarAislamiento) {
            & "$PSScriptRoot\..\test\aislamiento-windows.ps1" -Root $root -Drive $drive -Bin "$source\bin\windows"
        }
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
