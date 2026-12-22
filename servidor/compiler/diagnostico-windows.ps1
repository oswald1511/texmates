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
    return
}
if ($Retirar) { throw 'No hay un laboratorio propio verificable con ese identificador.' }
