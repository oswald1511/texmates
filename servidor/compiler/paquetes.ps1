# Preparación de TeX Live portátil para Windows. Solo se ejecuta desde el host.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TexLive,
    [ValidateSet('universidad','multirow','enumitem','mathtools','listings','pgfplots')]
    [string]$Perfil = 'universidad'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $TexLive).ProviderPath
$bin = Join-Path $root 'bin\windows'
$manager = Join-Path $bin 'tlmgr.bat'
if (!(Test-Path -LiteralPath $manager -PathType Leaf)) { throw 'Falta TeX Live para Windows.' }

# El documento no puede especificar un repositorio ni argumentos de instalación.
# graphicx pertenece a graphics, TikZ a pgf y el idioma español a babel-spanish.
$profiles = @{
    universidad = @{
        # Las métricas EC por sí solas no permiten incrustar la cursiva T1
        # en AppContainer, donde pdfTeX no puede lanzar un generador de fuentes.
        packages = 'amsmath','graphics','geometry','babel','babel-spanish','hyperref','booktabs','siunitx','pgf','float','cm-super'
        files = 'amsmath.sty','graphicx.sty','geometry.sty','babel.sty','spanish.ldf','hyperref.sty','booktabs.sty','siunitx.sty','tikz.sty','float.sty','cm-super-t1.enc','sfti1200.pfb'
    }
    multirow = @{ packages = 'multirow'; files = 'multirow.sty' }
    enumitem = @{ packages = 'enumitem'; files = 'enumitem.sty' }
    mathtools = @{ packages = 'mathtools'; files = 'mathtools.sty' }
    listings = @{ packages = 'listings'; files = 'listings.sty' }
    pgfplots = @{ packages = 'pgfplots'; files = 'pgfplots.sty' }
}
$selection = $profiles[$Perfil]
function MissingFiles {
    foreach ($file in $selection.files) {
        $path = & "$bin\kpsewhich.exe" $file
        if ($LASTEXITCODE -ne 0 -or !$path -or
            ![IO.Path]::GetFullPath($path).StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase)) {
            $file
        }
    }
}
$oldPath = $env:Path
Push-Location -LiteralPath $root
try {
    $env:Path = "$bin;$oldPath"
    if (!(MissingFiles)) {
        Write-Output "Perfil disponible localmente: $Perfil"
        return
    }
    $packages = @($selection.packages)
    & $manager --repository https://mirrors.ctan.org/systems/texlive/tlnet --verify-repo=all install @packages
    if ($LASTEXITCODE) { throw "No se pudo verificar o instalar el perfil $Perfil." }
    $missing = MissingFiles
    if ($missing) { throw "Faltan archivos del perfil: $missing" }
    Write-Output "Perfil instalado: $Perfil"
} finally {
    Pop-Location
    $env:Path = $oldPath
}
