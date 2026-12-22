# Comprobación de solo lectura. La limpieza es explícita y limitada al laboratorio.
[CmdletBinding()]
param([ValidatePattern('^[a-f0-9]{32}$')][string]$Retirar)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Se requiere PowerShell 7 x64 para Windows.' }
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$programs = [Environment]::GetFolderPath('ProgramFiles')
$edition = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID
$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
Write-Host "Windows $edition, compilación $([Environment]::OSVersion.Version.Build). Último arranque: $boot"
foreach ($tool in 'System32\diskpart.exe','System32\virtdisk.dll','System32\userenv.dll',
    'System32\WindowsPowerShell\v1.0\Modules\Storage\Storage.psd1','Microsoft.NET\Framework64\v4.0.30319\csc.exe') {
    if (!(Test-Path -LiteralPath "$env:SystemRoot\$tool" -PathType Leaf)) { throw "Falta $tool" }
}
Write-Host 'Componentes de discos y aislamiento presentes. Falta verificar el montaje real con -ProbarServicio.'
foreach ($service in Get-Service 'TexmatesLab-*') {
    if ($service.Name -cnotmatch '^TexmatesLab-([a-f0-9]{32})$') { continue }
    $id = $Matches[1]
    $lab = Join-Path $programs $service.Name
    $settings = Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$($service.Name)"
    if ($settings.ImagePath -ne "`"$lab\DiskService.exe`"" -or $settings.Start -ne 3 -or
        (Get-Item -LiteralPath $lab).Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
    $profiles = @(foreach ($i in 0,1) {
        $sd = (Get-Content -LiteralPath "$lab\slot$i.sddl" -Raw).Trim()
        $prefix = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGWGXSD;;;$owner)(A;;GRGWGX;;;"
        if ($sd.StartsWith($prefix) -and $sd.Substring($prefix.Length) -cmatch '^(S-1-15-2-[0-9-]+)\)$') { $Matches[1] }
    })
    if ($profiles.Count -ne 2) { continue }
    $prior = (Get-Item -LiteralPath $lab).CreationTime -lt $boot
    Write-Host "Laboratorio $id. Estado: $($service.Status). Anterior al arranque: $prior."
    if ($Retirar -cne $id) { continue }
    if ($service.Status -ne 'Stopped') { throw 'El laboratorio sigue activo.' }
    # Identificar la copia del motor por ambos SID del servicio anterior al arranque.
    $roots = @(if ($prior) {
        foreach ($dir in Get-ChildItem -LiteralPath $env:TEMP -Directory -Filter 'texmates-*') {
            if ($dir.Name -cnotmatch '^texmates-[a-f0-9]{32}$' -or $dir.CreationTime -ge $boot -or
                ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
            $rules = (Get-Acl -LiteralPath $dir.FullName).GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier])
            $ids = @($rules.IdentityReference.Value | Where-Object { $_ -like 'S-1-15-2-*' })
            if ($ids.Count -eq 11 -and $ids -contains $profiles[0] -and $ids -contains $profiles[1]) {
                [pscustomobject]@{ Path=$dir.FullName; Sids=$ids }
            }
        }
    })
    if ($roots.Count -eq 1) {
        $root = $roots[0].Path
        if (!(Test-Path "$root\worker.dll" -PathType Leaf) -or
            !(Test-Path "$root\tex\bin\windows\pdflatex.exe" -PathType Leaf) -or
            (Get-ChildItem -LiteralPath $root -Recurse -Force -Attributes ReparsePoint)) { throw 'Motor temporal inesperado.' }
        $mapping = 'HKCU:\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings'
        $names = foreach ($sid in $roots[0].Sids) {
            $moniker = (Get-ItemProperty -LiteralPath "$mapping\$sid").Moniker
            if ($moniker -notmatch '^texmates\.lab\.([a-f0-9]{32})$') { throw 'Perfil inesperado.' }
            "Texmates.Lab.$($Matches[1].ToLowerInvariant())"
        }
        Add-Type -Path "$PSScriptRoot\AppContainerLab.cs"
    }
    $helper = Get-Content "$PSScriptRoot\..\test\discos-admin.ps1" -Raw -Encoding utf8
    $code = "& {`n$helper`n} -Id '$id' -Action retirar -Owner '$owner' -Profiles @('$($profiles[0])','$($profiles[1])') -Servicio -Recuperar"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
    $p = Start-Process "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Verb RunAs `
        -ArgumentList "-NoProfile -NonInteractive -EncodedCommand $encoded" -Wait -PassThru
    $service.Dispose()
    if ($p.ExitCode -or (Test-Path -LiteralPath $lab) -or (Get-Service "TexmatesLab-$id" -ErrorAction SilentlyContinue)) {
        throw 'No se pudo confirmar la limpieza del laboratorio.'
    }
    Write-Host 'Servicio temporal y discos retirados.'
    if ($roots.Count -eq 1) {
        for ($i=0; $i -lt $names.Count; $i++) {
            $worker = [Texmates.Lab.Native]::new($roots[0].Sids[$i])
            try { $worker.RemoveProfile($names[$i]) } finally { $worker.Dispose() }
        }
        Remove-Item -LiteralPath $root -Force -Recurse
        Write-Host 'Se retiraron los 11 perfiles y la copia temporal del motor.'
    }
    return
}
if ($Retirar) { throw 'No hay un laboratorio propio verificable con ese identificador.' }
