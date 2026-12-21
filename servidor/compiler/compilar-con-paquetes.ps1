# Funciones del host. El diagnóstico solo selecciona entradas del catálogo.
function Invoke-CompilationWithPackages {
    param(
        [Parameter(Mandatory)][scriptblock]$Compile,
        [Parameter(Mandatory)][scriptblock]$Install,
        [Parameter(Mandatory)][scriptblock]$ReadDiagnostic
    )
    $attempted = @{}
    while ($true) {
        try { return (& $Compile) }
        catch {
            # El proceso terminó con un error normal de LaTeX. No reintentar
            # cierres inesperados, errores de Windows ni tiempos agotados.
            if ($_.Exception.GetBaseException().Message -cnotmatch '^pdflatex 1 ') { throw }
            $log = & $ReadDiagnostic
            if (!$log -or $log -cnotmatch '(?m)^! LaTeX Error: File `([a-z]+)\.sty'' not found\.\r?$') { throw }
            $packageName = $Matches[1]
            if ($packageName -cnotin @('multirow','enumitem','mathtools','listings','pgfplots') -or
                $attempted.ContainsKey($packageName)) { throw }
            $attempted[$packageName] = $true
            & $Install $packageName | Out-Host
        }
    }
}
