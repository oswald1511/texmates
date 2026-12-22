# Windows PowerShell 5.1 x64. Solo el auxiliar de discos solicita elevacion.
param([Parameter(Mandatory)][ValidateSet('iniciar','detener','retirar')][string]$Accion)
$ErrorActionPreference = 'Stop'
$root = "$PSScriptRoot\motor"
$file = "$PSScriptRoot\laboratorio.json"
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$subst = "$env:SystemRoot\System32\subst.exe"
$acl = "$env:SystemRoot\System32\icacls.exe"
if (![Environment]::Is64BitProcess -or ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Ejecutar con usuario normal en Windows x64.'
}
Add-Type -LiteralPath "$root\worker.dll"
function Admin($action) {
    $source = Get-Content "$PSScriptRoot\DiskService.cs" -Raw -Encoding UTF8
    $helper = (Get-Content "$PSScriptRoot\discos-admin.ps1" -Raw -Encoding UTF8).Replace('__DISK_SERVICE_SOURCE__',$source)
    $argsText = "-Id '$id' -Owner '$owner' -Profiles @('$($cfg.sids[0])','$($cfg.sids[1])') -Servicio -Editor"
    $code = "& {`n$helper`n} $argsText -Action $action"
    if ($action -eq 'retirar') { $code += ' -Recuperar' }
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
    $p = Start-Process "$PSHOME\powershell.exe" -Verb RunAs -ArgumentList "-NoProfile -NonInteractive -EncodedCommand $encoded" -PassThru -Wait
    if ($p.ExitCode) { throw "Fallo al $action el servicio." }
}
if (!(Test-Path -LiteralPath $file)) {
    if ($Accion -ne 'iniciar') { return }
    $workers = @()
    try {
        foreach ($i in 0,1) { $workers += [Texmates.Lab.Native]::new() }
        $cfg = @{session=[guid]::NewGuid().ToString('N');sids=$workers.Sid;profiles=$workers.ProfileName;owner=$owner}
        $cfg | ConvertTo-Json -Compress | Set-Content $file -Encoding ascii
    } catch {
        foreach ($worker in $workers) { $worker.Dispose() }
        throw
    }
}
$cfg = Get-Content $file -Raw | ConvertFrom-Json
$id = $cfg.session
if ($id -isnot [string] -or $id -cnotmatch '^[a-f0-9]{32}\z' -or $cfg.owner -ne $owner -or
    $cfg.sids.Count -ne 2 -or $cfg.sids[0] -isnot [string] -or $cfg.sids[1] -isnot [string] -or
    ($cfg.sids -join ',') -notmatch '^S-1-15-2-[0-9-]+,S-1-15-2-[0-9-]+\z' -or
    $cfg.profiles.Count -ne 2) { throw 'Identidad incorrecta.' }
$name = "TexmatesNative-$id"
$lab = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) $name
function Unmap {
    foreach ($line in (& $subst)) {
        if ($line -match '^([D-Z]:)\\: => (.+)$' -and $Matches[2] -eq $root) {
            & $subst $Matches[1] /d | Out-Null
            if ($LASTEXITCODE) { throw 'No se pudo liberar el motor.' }
        }
    }
}
function StopDisks {
    if (Get-Service $name -ErrorAction SilentlyContinue) {
        $settings = Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$name"
        if ($settings.Start -ne 3 -or $settings.ImagePath -ne "`"$lab\DiskService.exe`"") { throw 'Servicio incorrecto.' }
        $svc = New-Object System.ServiceProcess.ServiceController $name
        try {
            if ($svc.Status -ne 'Stopped') {
                & "$env:SystemRoot\System32\sc.exe" stop $name | Out-Null
                $svc.WaitForStatus('Stopped',[TimeSpan]::FromSeconds(20))
            }
        } finally { $svc.Dispose() }
    }
    Unmap
}
StopDisks
if ($Accion -eq 'detener') { return }
if ($Accion -eq 'retirar') {
    if (Test-Path $lab) { Admin retirar }
    foreach ($i in 0,1) {
        $worker = [Texmates.Lab.Native]::new($cfg.sids[$i])
        try { $worker.RemoveProfile($cfg.profiles[$i]) } finally { $worker.Dispose() }
    }
    Remove-Item -LiteralPath $file
    return
}
if (!(Test-Path $lab)) {
    foreach ($sid in $cfg.sids) {
        & $acl $root /grant "*${sid}:RX" | Out-Null
        if ($LASTEXITCODE) { throw 'Acceso al motor.' }
        & $acl "$root\tex" /grant "*${sid}:(OI)(CI)RX" | Out-Null
        if ($LASTEXITCODE) { throw 'Acceso a TeX.' }
    }
    Admin crear
}
try {
    $settings = Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$name"
    if ($settings.Start -ne 3 -or $settings.ImagePath -ne "`"$lab\DiskService.exe`"") { throw 'Servicio incorrecto.' }
    $svc = New-Object System.ServiceProcess.ServiceController $name
    try {
        $svc.Start()
        $svc.WaitForStatus('Running',[TimeSpan]::FromSeconds(20))
    } finally { $svc.Dispose() }
    $units = @()
    foreach ($i in 0,1) {
        $found = @(foreach ($disk in [IO.DriveInfo]::GetDrives()) {
            if ($disk.DriveType -ne 'Fixed' -or !$disk.IsReady -or $disk.Name -notmatch '^[D-Z]:\\$') { continue }
            if ($disk.TotalSize -gt 128MB -or $disk.VolumeLabel -ne "TM$i") { continue }
            $path = "$($disk.Name)texmates.slot"
            if ([IO.File]::Exists($path) -and [IO.File]::ReadAllText($path) -ceq "$id-$i") { $disk.Name.Substring(0,2) }
        })
        if ($found.Count -ne 1) { throw 'Disco no identificado.' }
        $units += $found
    }
    foreach ($letter in 90..68) {
        $drive = "$([char]$letter):"
        if (Test-Path "$drive\") { continue }
        & $subst $drive $root | Out-Null
        if (!$LASTEXITCODE) {
            @{session=$id;sids=$cfg.sids;profiles=$cfg.profiles;units=$units;root=$drive;pwsh="$PSHOME\powershell.exe"} | ConvertTo-Json -Compress
            return
        }
    }
    throw 'No hay letra para el motor.'
} catch { StopDisks; throw }
