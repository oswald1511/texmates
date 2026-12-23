# Windows PowerShell 5.1 x64. Siempre sin elevacion.
param([Parameter(Mandatory)][ValidateSet('iniciar','detener')][string]$Accion,[string]$App=$PSScriptRoot)
$ErrorActionPreference = 'Stop'
$file = "$App\admin\laboratorio.json"
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$acl = "$env:SystemRoot\System32\icacls.exe"
if (![Environment]::Is64BitProcess -or ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Ejecutar con usuario normal en Windows x64.'
}
Add-Type -LiteralPath "$App\motor\worker.dll"
if (![Enum]::IsDefined([Texmates.Lab.Native+Probe],'Folder')) { throw 'Motor anterior sin soporte para carpetas.' }
$cfg = Get-Content $file -Raw | ConvertFrom-Json
$id = $cfg.session
if ($id -isnot [string] -or $id -cnotmatch '^[a-f0-9]{32}\z' -or $cfg.owner -ne $owner -or
    $cfg.sids.Count -ne 2 -or $cfg.sids[0] -isnot [string] -or $cfg.sids[1] -isnot [string] -or
    ($cfg.sids -join ',') -notmatch '^S-1-15-2-[0-9-]+,S-1-15-2-[0-9-]+\z' -or
    $cfg.profiles.Count -ne 2) { throw 'Identidad incorrecta.' }
$root = Join-Path $env:LOCALAPPDATA "TexmatesNativeTest\extras-$id"
$motor = "$App\motor"
function WaitJobs {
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
WaitJobs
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
    $units = foreach ($i in 0,1) {
        $slot = New-Item -ItemType Directory -Path "$root\slot$i"
        $sid = $cfg.sids[$i]
        & $acl $slot.FullName /grant "*${sid}:RX" | Out-Null
        if ($LASTEXITCODE) { throw 'Acceso a la carpeta.' }
        "$id-$i" | Set-Content "$slot\texmates.slot" -Encoding ascii -NoNewline
        $job = New-Item -ItemType Directory -Path "$slot\job"
        & $acl $job.FullName /grant "*${sid}:RX" "*${sid}:(OI)(CI)(IO)M" | Out-Null
        if ($LASTEXITCODE) { throw 'Permisos de trabajo.' }
        & $acl $job.FullName /setintegritylevel '(OI)(CI)L' | Out-Null
        if ($LASTEXITCODE) { throw 'Integridad de trabajo.' }
        $slot.FullName
    }
    @{session=$id;sids=$cfg.sids;profiles=$cfg.profiles;units=$units;root=$motor;extras=$root;pwsh="$PSHOME\powershell.exe"} | ConvertTo-Json -Compress
} catch { WaitJobs; Clean; throw }
