$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\compiler\compilar-con-paquetes.ps1"

function Test-Case($diagnostics, $expected, $fail, $code = '1') {
    $state = @{ calls = 0; installs = @() }
    $failed = $false
    try {
        $result = Invoke-CompilationWithPackages -Compile {
            $state.calls++
            if ($state.calls -le $diagnostics.Count) { throw "pdflatex $code prueba" }
            return 57
        } -ReadDiagnostic {
            $diagnostics[$state.calls - 1]
        } -Install {
            param($package)
            $state.installs += $package
        }
    } catch {
        if ($_.Exception.Message -ne "pdflatex $code prueba") { throw }
        $failed = $true
    }
    if ($failed -ne $fail -or ($state.installs -join ',') -cne $expected -or
        $state.calls -ne (1 + $state.installs.Count) -or (!$failed -and $result -ne 57)) {
        throw "Resultado inesperado: $expected"
    }
}
$missing = '! LaTeX Error: File `enumitem.sty'' not found.'
Test-Case @() '' $false
Test-Case @("inicio`r`n$missing`r`nfin",$missing.Replace('enumitem','pgfplots')) 'enumitem,pgfplots' $false
Test-Case @($missing,$missing) 'enumitem' $true
Test-Case @($missing) '' $true 'C0000005'
Test-Case @('! Undefined control sequence.') '' $true
foreach ($name in 'otro','../enumitem','--help','enumitem;dir','universidad') {
    Test-Case @($missing.Replace('enumitem',$name)) '' $true
}
Write-Host '10 casos de resolución de paquetes correctos.'
