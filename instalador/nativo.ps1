# Windows PowerShell 5.1 x64. Siempre sin elevacion.
param([Parameter(Mandatory)][ValidateSet('iniciar','detener')][string]$Accion)
$ErrorActionPreference = 'Stop'
$file = "$PSScriptRoot\admin\laboratorio.json"
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$subst = "$env:SystemRoot\System32\subst.exe"
$acl = "$env:SystemRoot\System32\icacls.exe"
if (![Environment]::Is64BitProcess -or ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Ejecutar con usuario normal en Windows x64.'
}
Add-Type -LiteralPath "$PSScriptRoot\motor\worker.dll"
$cfg = Get-Content $file -Raw | ConvertFrom-Json
$id = $cfg.session
if ($id -isnot [string] -or $id -cnotmatch '^[a-f0-9]{32}\z' -or $cfg.owner -ne $owner -or
    $cfg.sids.Count -ne 2 -or $cfg.sids[0] -isnot [string] -or $cfg.sids[1] -isnot [string] -or
    ($cfg.sids -join ',') -notmatch '^S-1-15-2-[0-9-]+,S-1-15-2-[0-9-]+\z' -or
    $cfg.profiles.Count -ne 2) { throw 'Identidad incorrecta.' }
$name = "TexmatesNative-$id"
$root = Join-Path $env:LOCALAPPDATA "TexmatesNativeTest\extras-$id"
$motor = "$PSScriptRoot\motor"
$lab = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) $name
function Unmap {
    foreach ($line in (& $subst)) {
        if ($line -match '^([D-Z]:)\\: => (.+)$' -and $Matches[2] -in @($root,$motor)) {
            & $subst $Matches[1] /d | Out-Null
            if ($LASTEXITCODE) { throw 'No se pudo liberar el motor.' }
        }
    }
}
function MapDrive($path) {
    foreach ($letter in 90..68) {
        $drive = "$([char]$letter):"
        if (Test-Path "$drive\") { continue }
        & $subst $drive $path | Out-Null
        if (!$LASTEXITCODE) { return $drive }
    }
    throw 'No hay una letra de unidad disponible.'
}
function StopDisks {
    # El proceso anterior pudo salir mientras un lanzador seguia compilando.
    $deadline = [DateTime]::UtcNow.AddSeconds(80)
    foreach ($i in 0,1) {
        $lock = "$root\$id-$i.lock"
        while ([IO.File]::Exists($lock)) {
            try {
                $lease = [IO.File]::Open($lock,'Open','Read','None')
                $lease.Dispose()
                break
            } catch [IO.IOException] {
                if ([DateTime]::UtcNow -ge $deadline) { throw }
                Start-Sleep -Milliseconds 100
            }
        }
    }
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
function Clean {
    if (Test-Path -LiteralPath $root) {
        if (((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-ChildItem -LiteralPath $root -Recurse -Force -Attributes ReparsePoint)) { throw 'Enlace inesperado.' }
        [IO.Directory]::Delete($root,$true)
    }
    foreach ($i in 0,1) {
        $worker = [Texmates.Lab.Native]::new($cfg.sids[$i])
        try { $worker.RemoveProfile($cfg.profiles[$i]) } finally { $worker.Dispose() }
    }
}
StopDisks
Clean
if ($Accion -eq 'detener') { return }
try {
    New-Item -ItemType Directory -Path "$root\tex" -Force | Out-Null
    foreach ($sid in $cfg.sids) {
        & $acl $root /grant "*${sid}:RX" | Out-Null
        if ($LASTEXITCODE) { throw 'Acceso al motor.' }
        & $acl "$root\tex" /grant "*${sid}:(OI)(CI)RX" | Out-Null
        if ($LASTEXITCODE) { throw 'Acceso a TeX.' }
    }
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
    $drive = MapDrive $motor
    $extras = MapDrive $root
    foreach ($i in 0,1) {
        $parent = "$($units[$i])\job"
        if ((Get-Item -LiteralPath $parent).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Raiz de trabajo invalida.' }
        if (Get-ChildItem -LiteralPath $parent -Force) {
            $result = & "$PSScriptRoot\servidor\compiler\editor-pass.ps1" -Root $drive -Folder $parent -Sid $cfg.sids[$i] -ProfileName $cfg.profiles[$i] -Marker "$id-$i" -Extras $extras
            if ($result -ne 'clean' -or (Get-ChildItem -LiteralPath $parent -Force)) { throw 'Disco sin recuperar.' }
        }
    }
    @{session=$id;sids=$cfg.sids;profiles=$cfg.profiles;units=$units;root=$drive;extras=$extras;pwsh="$PSHOME\powershell.exe"} | ConvertTo-Json -Compress
} catch { StopDisks; Clean; throw }
