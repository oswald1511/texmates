# Laboratorio local: nunca ejecutar con proyectos recibidos del servidor.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TexLive,
    [ValidateRange(1, 10)][int]$Repeticiones = 3,
    [switch]$ProbarFiguraPdf,
    [switch]$ProbarPaquetes,
    [switch]$ProbarRecuperacionLocal,
    [switch]$ProbarAislamiento,
    [switch]$ProbarRecursos,
    [switch]$ProbarDiscos,
    [switch]$ProbarServicio,
    [ValidateSet('Manual','Chrome','Estabilidad','ChromeTemporal')][string]$EditorLocal
)
$ErrorActionPreference = 'Stop'
if ($EditorLocal -eq 'ChromeTemporal') { $ProbarAislamiento = $true }
elseif ($EditorLocal) { $ProbarServicio = $true }
if ($ProbarServicio) { $ProbarDiscos = $true }
if ($ProbarRecursos -or $ProbarDiscos) { $ProbarAislamiento = $true }
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Requiere PowerShell 7 en Windows x64.' }
$source = (Resolve-Path -LiteralPath $TexLive).ProviderPath
if ($ProbarRecuperacionLocal -and !$ProbarPaquetes) { throw 'Se requiere -ProbarPaquetes.' }
foreach ($exe in 'pdflatex','pdftoppm','pdfinfo','pdftotext') {
    if (!(Test-Path -LiteralPath "$source\bin\windows\$exe.exe")) { throw "Falta $exe" }
}
if (!$EditorLocal) { Add-Type -Path "$PSScriptRoot\AppContainerLab.cs" }
. "$PSScriptRoot\compilar-con-paquetes.ps1"
$root = Join-Path $env:TEMP ('texmates-' + [guid]::NewGuid().ToString('N'))
$subst = "$env:SystemRoot\System32\subst.exe"
$acl = "$env:SystemRoot\System32\icacls.exe"
$drive = $null
$profiles = @()
function Grant($path, $rights, $identity = $worker) {
    & $acl $path /grant "*$($identity.Sid):$rights" | Out-Null
    if ($LASTEXITCODE) { throw 'Falló la asignación de permisos.' }
}
function Assert-EngineAccess($path) {
    $rules = (Get-Acl -LiteralPath $path).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    $read = [Security.AccessControl.FileSystemRights]::ReadAndExecute
    $allowed = $read -bor [Security.AccessControl.FileSystemRights]::Synchronize
    foreach ($identity in $identities) {
        $rights = 0
        foreach ($rule in $rules) {
            if ($rule.IdentityReference.Value -eq $identity.Sid -and $rule.AccessControlType -eq 'Allow') {
                $rights = $rights -bor $rule.FileSystemRights
            }
        }
        if (($rights -band $read) -ne $read -or ($rights -band (-bnot [int]$allowed))) {
            throw "Permisos inesperados sobre $path"
        }
    }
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
    if ($EditorLocal) {
        # Compilar el lanzador una vez. La carga desde memoria evita bloquear
        # la DLL durante la eliminación de la carpeta temporal.
        Add-Type -Path "$PSScriptRoot\AppContainerLab.cs" -OutputAssembly "$root\worker.dll"
        [void][Reflection.Assembly]::Load([IO.File]::ReadAllBytes("$root\worker.dll"))
    }
    if (Get-ChildItem -LiteralPath $source -Recurse -Force -Attributes ReparsePoint) {
        throw 'Usá una instalación portátil sin enlaces.'
    }
    if ($root.StartsWith($source.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'El directorio temporal debe estar fuera de TeX Live.'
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
        $setup = [Diagnostics.Stopwatch]::StartNew()
        if ($ProbarAislamiento) {
            foreach ($i in 0..9) { $profiles += [Texmates.Lab.Native]::new() }
        }
        # Aplicar las ACL antes de poblar el árbol. La raíz no propaga permisos
        # a las carpetas de trabajo; solo el motor comparte lectura y ejecución.
        $identities = @($worker) + $profiles
        $traverse = @($identities | ForEach-Object { "*$($_.Sid):RX" })
        $readers = @($identities | ForEach-Object { "*$($_.Sid):(OI)(CI)RX" })
        & $acl $root /grant @traverse | Out-Null
        if ($LASTEXITCODE) { throw 'Falló el acceso a la raíz.' }
        New-Item -ItemType Directory "$root\tex" | Out-Null
        & $acl "$root\tex" /grant @readers | Out-Null
        if ($LASTEXITCODE) { throw 'Falló el acceso al motor.' }
        $setup.Stop()
        $copy = [Diagnostics.Stopwatch]::StartNew()
        & "$env:SystemRoot\System32\robocopy.exe" $source "$root\tex" /E /COPY:DAT /MT:8 /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw 'Falló la copia de TeX Live.' }
        $copy.Stop()
        Assert-EngineAccess "$root\tex\bin\windows\pdflatex.exe"
        Write-Host "Perfiles y permisos comunes: $($setup.ElapsedMilliseconds) ms. Copia: $($copy.ElapsedMilliseconds) ms."
        if ($EditorLocal -eq 'ChromeTemporal') {
            & "$PSScriptRoot\..\test\chrome-temporal.ps1" -Drive $drive -Root $root -Profiles $profiles[0,1]
            return
        }
        if ($ProbarRecuperacionLocal) {
            # Simular una copia desactualizada sin tocar la instalación del host.
            Remove-Item -LiteralPath "$root\tex\texmf-dist\tex\latex\enumitem\enumitem.sty"
        }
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
                Assert-EngineAccess "$root\tex\texmf-dist\tex\latex\enumitem\enumitem.sty"
            }
        }
        if ($ProbarServicio -and !$ProbarPaquetes) {
            # La prueba del servicio solo necesita una figura para los informes.
            '\documentclass{article}\begin{document}Texmates $E=mc^2$\end{document}' |
                Set-Content "$job\main.tex"
        } else {
            Copy-Item "$PSScriptRoot\universidad.tex" "$job\main.tex"
        }
        Compile $job 2 1
        Copy-Item "$job\main.pdf" "$job\base.pdf"
        & "$source\bin\windows\pdftoppm.exe" -singlefile -png "$job\base.pdf" "$job\base"
        if ($LASTEXITCODE) { throw 'Error al preparar PNG.' }
        $image = [System.Drawing.Image]::FromFile("$job\base.png")
        try { $image.Save("$job\base.jpg", [System.Drawing.Imaging.ImageFormat]::Jpeg) }
        finally { $image.Dispose() }
        if ($ProbarAislamiento) {
            if ($ProbarDiscos -or $ProbarRecursos) {
                $exe = "$drive\tex\bin\windows\ResourceProbe.exe"
                if (Test-Path -LiteralPath $exe) { throw 'Ya existe el ejecutable de prueba.' }
                & "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /platform:x64 "/out:$exe" "$PSScriptRoot\..\test\ResourceProbe.cs"
                if ($LASTEXITCODE) { throw 'No se pudo preparar la prueba de recursos.' }
            }
            if ($ProbarDiscos) {
                & "$PSScriptRoot\..\test\discos-windows.ps1" -Drive $drive -Profiles $profiles[0,1] -Bin "$source\bin\windows" -Servicio:$ProbarServicio -EditorLocal $EditorLocal
                if ($EditorLocal) { return }
            }
            & "$PSScriptRoot\..\test\aislamiento-windows.ps1" -Root $root -Drive $drive -Bin "$source\bin\windows" -Profiles $profiles -CommonMs $setup.ElapsedMilliseconds -Resources:$ProbarRecursos
        }
        $formats = @('png','jpg')
        if ($ProbarFiguraPdf) { $formats += 'pdf' }
        foreach ($ext in $formats) {
            Write-Host "Figura $ext"
            foreach ($i in 1..$Repeticiones) {
                $folder = "$job\$ext$i"
                New-Item -ItemType Directory $folder | Out-Null
                if ($ext -eq 'pdf') {
                    Copy-Item "$job\base.pdf" "$folder\figure.pdf"
                    New-Item -ItemType File "$folder\main.tex" | Out-Null
                    $worker.ConvertFigure($drive,$folder)
                    Remove-Item -LiteralPath "$folder\figure.pdf"
                    Move-Item "$folder\figure.png" "$folder\base.pdf"
                } else { Copy-Item "$job\base.$ext" $folder }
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
                if ($ext -eq 'pdf' -and !(Select-String -LiteralPath "$folder\main.log" -SimpleMatch 'PNG copy')) {
                    throw 'No se confirmó la inclusión como PNG.'
                }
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
    try {
        foreach ($item in $profiles) { $item.Dispose() }
    } finally {
        if ($drive) { & $subst $drive /d }
        Remove-Item -LiteralPath $root -Force -Recurse
    }
}
