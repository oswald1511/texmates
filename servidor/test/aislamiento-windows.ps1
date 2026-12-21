# Ejecutar desde probar-windows.ps1 -ProbarAislamiento.
param([string]$Root, [string]$Drive, [string]$Bin)
$ErrorActionPreference = 'Stop'
$profiles = @()
try {
    $setup = [Diagnostics.Stopwatch]::StartNew()
    foreach ($i in 0..9) {
        $profileLab = [Texmates.Lab.Native]::new()
        $profiles += $profileLab
        $dir = "$Drive\prueba$i"
        New-Item -ItemType Directory $dir | Out-Null
        Grant $Root RX $profileLab
        Grant $dir '(OI)(CI)M' $profileLab
        & "$env:SystemRoot\System32\icacls.exe" $dir /setintegritylevel '(OI)(CI)L' | Out-Null
        if ($LASTEXITCODE) { throw 'No se pudo preparar el proyecto.' }
        $ext = if ($i % 2) { 'jpg' } else { 'png' }
        Copy-Item "$Drive\job\base.$ext" $dir
        "Proyecto$i" | Set-Content "$dir\marca.tex"
        @"
\documentclass{article}
\usepackage{graphicx}
\begin{document}
\ifnum\pdfshellescape=0\else\errmessage{Shell activo}\fi
\input{marca}\label{inicio}
\includegraphics[width=3cm]{base.$ext}
\input{parte}
\end{document}
"@ | Set-Content "$dir\main.tex"
        ('\clearpage Pagina~\pageref{inicio}. $E=mc^2$' * 10) | Set-Content "$dir\parte.tex"
    }
    # Propagar los permisos una sola vez sobre los miles de archivos de TeX Live.
    $readers = $profiles | ForEach-Object { "*$($_.Sid):(OI)(CI)RX" }
    & "$env:SystemRoot\System32\icacls.exe" "$Drive\tex" /grant @readers | Out-Null
    if ($LASTEXITCODE) { throw 'No se pudo compartir el motor de solo lectura.' }
    $setup.Stop()
    if (@($profiles.Sid | Sort-Object -Unique).Count -ne 10) { throw 'Perfil compartido.' }
    $probe = "$Drive\prueba0\control"
    New-Item -ItemType Directory $probe | Out-Null
    'local' | Set-Content "$probe\local.tex"
    'privado' | Set-Content "$Root\privado.tex"
    @'
\documentclass{article}
\begin{document}
\newread\entrada
\openin\entrada=local.tex
\ifeof\entrada\errmessage{No se pudo leer el control local}\fi
\closein\entrada
Control.
\end{document}
'@ | Set-Content "$probe\main.tex"
    try {
        $null = $profiles[0].Test($Drive,$probe,1,1).GetAwaiter().GetResult()
        throw 'El límite de 1 ms no se aplicó.'
    } catch {
        if ($_.Exception.GetBaseException() -isnot [TimeoutException]) { throw }
    }
    try { $null = $profiles[0].Test($Drive,$probe,1).GetAwaiter().GetResult() }
    catch { Get-Content "$probe\stdout.txt" -Tail 15; throw }
    foreach ($target in '../../prueba1/marca.tex','../../privado.tex') {
        if (!(Test-Path -LiteralPath "$probe\$target")) { throw 'Falta archivo de control.' }
        @"
\documentclass{article}
\begin{document}
\newread\entrada
\openin\entrada=$target
\ifeof\entrada\typeout{CONTROL BLOQUEADO}\else\typeout{CONTROL LEIDO}\fi
\closein\entrada
Control.
\end{document}
"@ | Set-Content "$probe\main.tex"
        try { $null = $profiles[0].Test($Drive,$probe,1).GetAwaiter().GetResult() }
        catch {
            if ($_.Exception.GetBaseException().Message -notmatch '^pdflatex 1 ') { throw }
        }
        $output = Get-Content "$probe\stdout.txt" -Raw
        if ($output -match 'CONTROL LEIDO' -or $output -notmatch 'CONTROL BLOQUEADO|Permission denied|Not reading from') {
            throw "Resultado de lectura no confirmado: $output"
        }
    }
    Write-Host 'Controles de lectura, corte y recuperación correctos.'
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $times = foreach ($i in 0,2,4,6,8) {
        $a = $profiles[$i].Test($Drive,"$Drive\prueba$i",2)
        $b = $profiles[$i+1].Test($Drive,"$Drive\prueba$($i+1)",2)
        [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($a,$b))
        $a.Result
        $b.Result
    }
    $clock.Stop()
    foreach ($i in 0..9) {
        $pdf = "$Drive\prueba$i\main.pdf"
        $info = & "$Bin\pdfinfo.exe" $pdf
        if ($LASTEXITCODE -or !($info -match '^Pages:\s+11$')) { throw "PDF incompleto: $i" }
        $text = & "$Bin\pdftotext.exe" $pdf -
        $labels = [regex]::Matches(($text -join "`n"),'Proyecto\d+')
        if ($LASTEXITCODE -or $labels.Count -ne 1 -or $labels[0].Value -ne "Proyecto$i" -or
            @($text -match 'Pagina 1\.').Count -ne 10) { throw "Contenido incorrecto: $i" }
    }
    $peak = [math]::Round(($profiles.peak | Measure-Object -Maximum).Maximum / 1MB,1)
    $mean = [math]::Round(($times | Measure-Object -Average).Average)
    Write-Host "Preparación: $($setup.ElapsedMilliseconds) ms. 10 informes: $($clock.ElapsedMilliseconds) ms. Promedio en ejecución: $mean ms. Pico por proceso: $peak MiB."
} finally {
    foreach ($item in $profiles) { $item.Dispose() }
}
