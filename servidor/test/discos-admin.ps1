# Auxiliar elevado del laboratorio. Solo recibe identificadores, nunca rutas.
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Id,
    [Parameter(Mandatory)][ValidateSet('crear','retirar')][string]$Action,
    [Parameter(Mandatory)][ValidatePattern('^S-1-5-21-[0-9-]+$')][string]$Owner,
    [Parameter(Mandatory)][ValidatePattern('^S-1-15-2-[0-9-]+$')][string[]]$Profiles,
    [switch]$Servicio,
    [switch]$Editor,
    [switch]$Recuperar,
    [switch]$Instalado
)
$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME\Modules\Storage\Storage.psd1"
if (Get-Module Hyper-V) { throw 'El ensayo requiere una sesión sin el módulo Hyper-V.' }
$name = if ($Instalado) { "TexmatesNative-$Id" } else { "TexmatesLab-$Id" }
$lab = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) $name
$acl = "$env:SystemRoot\System32\icacls.exe"
$sc = "$env:SystemRoot\System32\sc.exe"
$binary = "`"$lab\DiskService.exe`""
if ($Action -eq 'retirar') {
    if (!(Test-Path -LiteralPath $lab)) { return }
    if ((Get-Item -LiteralPath $lab).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Ruta inválida.' }
    if ($Recuperar) {
        $key = "HKLM:\SYSTEM\CurrentControlSet\Services\$name"
        $settings = Get-ItemProperty -LiteralPath $key
        if (!$Servicio -or (Get-Service $name).Status -ne 'Stopped' -or $settings.Start -ne 3 -or
            $settings.ImagePath -ne $binary -or $settings.ObjectName -ne 'LocalSystem') { throw 'Servicio inesperado o activo.' }
        foreach ($child in Get-ChildItem -LiteralPath $lab -Force) {
            if ($child.PSIsContainer -or ($child.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw 'Contenido inesperado.'
            }
        }
        foreach ($i in 0,1) {
            $expected = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGWGXSD;;;$Owner)(A;;GRGWGX;;;$($Profiles[$i]))"
            if ((Get-Content "$lab\slot$i.sddl" -Raw).Trim() -cne $expected -or
                (Get-DiskImage -ImagePath "$lab\slot$i.vhdx").Attached) { throw 'Disco en uso o de otro usuario.' }
        }
    }
    if ($Servicio -and (Get-Service -Name $name -ErrorAction SilentlyContinue)) {
        $key = "HKLM:\SYSTEM\CurrentControlSet\Services\$name"
        if ((Get-ItemProperty -LiteralPath $key).ImagePath -ne $binary) { throw 'Servicio inesperado.' }
        Stop-Service -Name $name
        & $sc delete $name | Out-Null
        if ($LASTEXITCODE) { throw 'No se pudo retirar el servicio.' }
    }
    $sizes = @()
    foreach ($i in 0,1) {
        $path = "$lab\slot$i.vhdx"
        if (!(Test-Path -LiteralPath $path)) { continue }
        if ((Get-DiskImage -ImagePath $path).Attached) {
            Dismount-DiskImage -ImagePath $path | Out-Null
        }
        if ((Get-DiskImage -ImagePath $path).Attached) { throw 'El disco sigue montado.' }
        $sizes += (Get-Item -LiteralPath $path).Length
        Remove-Item -LiteralPath $path
    }
    foreach ($file in 'unidades.txt','error.txt','crear.txt','DiskService.exe','DiskService.cs','slot0.sddl','slot1.sddl','service-error.txt') {
        if (Test-Path -LiteralPath "$lab\$file") { Remove-Item -LiteralPath "$lab\$file" }
    }
    [IO.Directory]::Delete($lab)
    if ($sizes.Count -eq 2 -and !$Recuperar -and !$Instalado) {
        # Crear un archivo nuevo y exclusivo, nunca sobrescribir archivos del usuario.
        $report = Join-Path ([IO.Path]::GetTempPath()) "TexmatesLab-$Id.sizes"
        $stream = [IO.File]::Open($report, 'CreateNew', 'Write')
        try {
            $data = [Text.Encoding]::ASCII.GetBytes(($sizes -join ','))
            $stream.Write($data,0,$data.Length)
        } finally { $stream.Dispose() }
    }
    return
}
New-Item -ItemType Directory -Path $lab | Out-Null
try {
    # DiskPart crea y conecta solo las imágenes nuevas. Los permisos NTFS
    # internos se asignan aparte de los permisos del archivo de respaldo.
    $commands = foreach ($i in 0,1) {
        "create vdisk file=`"$lab\slot$i.vhdx`" maximum=128 type=expandable"
        "select vdisk file=`"$lab\slot$i.vhdx`""
        'attach vdisk'
    }
    Push-Location -LiteralPath $lab
    try {
        if ($lab -match '[^\x20-\x7e]') { throw 'Se requiere una ruta ASCII para DiskPart.' }
        $commands | Set-Content -LiteralPath "$lab\crear.txt" -Encoding Ascii
        $result = & "$env:SystemRoot\System32\diskpart.exe" /s "$lab\crear.txt"
        if ($LASTEXITCODE) { throw "DiskPart ($LASTEXITCODE): $($result -join ' ')" }
    } finally { Pop-Location }
    foreach ($i in 0,1) {
        $path = "$lab\slot$i.vhdx"
        $initial = (Get-Item -LiteralPath $path).Length
        if ($initial -ge 128MB) { throw 'La imagen no tiene crecimiento dinámico.' }
        $attached = Get-DiskImage -ImagePath $path
        $disk = $attached | Get-Disk
        if (@($disk).Count -ne 1 -or !$attached.Attached -or $attached.ImagePath -ne $path -or
            $attached.DevicePath -ne "\\.\PhysicalDrive$($disk.Number)" -or $disk.Size -ne 128MB -or
            $disk.PartitionStyle -ne 'RAW' -or $disk.IsBoot -or $disk.IsSystem -or
            $disk.BusType -ne 'File Backed Virtual') { throw 'Disco inesperado.' }
        $partition = $disk | Initialize-Disk -PartitionStyle MBR -PassThru |
            New-Partition -UseMaximumSize -AssignDriveLetter
        $volume = $partition | Format-Volume -FileSystem NTFS -NewFileSystemLabel "TM$i" -Confirm:$false
        $unit = "$($volume.DriveLetter):"
        if ($unit -notmatch '^[D-Z]:$' -or $volume.Size -gt 128MB) { throw 'Volumen inesperado.' }
        $sid = $Profiles[$i]
        if ($Servicio) {
            "$Id-$i" | Set-Content -LiteralPath "$unit\texmates.slot" -Encoding Ascii -NoNewline
            & $acl "$unit\texmates.slot" /inheritance:r /grant:r "*${Owner}:R" '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
            if ($LASTEXITCODE) { throw 'Falló la identificación del volumen.' }
        }
        & $acl "$unit\" /grant "*${sid}:RX" | Out-Null
        if ($LASTEXITCODE) { throw 'Falló el acceso al volumen.' }
        New-Item -ItemType Directory "$unit\job" | Out-Null
        & $acl "$unit\job" /inheritance:r /grant:r "*${Owner}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' "*${sid}:(OI)(CI)M" | Out-Null
        if ($LASTEXITCODE) { throw 'Falló el permiso de trabajo.' }
        if ($Editor) {
            # El motor solo recibe modificación en los hijos creados por el host.
            & $acl "$unit\job" /grant:r "*${sid}:RX" | Out-Null
            if ($LASTEXITCODE) { throw 'Falló la restricción de la raíz de trabajo.' }
            & $acl "$unit\job" /grant "*${sid}:(OI)(CI)(IO)M" | Out-Null
            if ($LASTEXITCODE) { throw 'Falló la herencia para las compilaciones.' }
        }
        & $acl "$unit\job" /setintegritylevel '(OI)(CI)L' | Out-Null
        if ($LASTEXITCODE) { throw 'Falló el nivel de integridad.' }
        "$unit,$initial" | Add-Content -LiteralPath "$lab\unidades.txt" -Encoding Ascii
        if ($Servicio) {
            "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGWGXSD;;;$Owner)(A;;GRGWGX;;;$sid)" |
                Set-Content -LiteralPath "$lab\slot$i.sddl" -Encoding Ascii
        }
    }
    if ($Servicio) {
        # Mantener ambas letras ocupadas hasta que Windows haya asignado las dos.
        foreach ($i in 0,1) {
            Dismount-DiskImage -ImagePath "$lab\slot$i.vhdx" | Out-Null
        }
        if ($Instalado) {
            Copy-Item -LiteralPath "$PSScriptRoot\DiskService.exe" -Destination "$lab\DiskService.exe"
        } else {
        $source = @'
__DISK_SERVICE_SOURCE__
'@
        $source | Set-Content -LiteralPath "$lab\DiskService.cs" -Encoding UTF8
        Push-Location -LiteralPath $lab
        try {
            & "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /noconfig /platform:x64 /r:System.dll /r:System.ServiceProcess.dll /out:DiskService.exe DiskService.cs
            if ($LASTEXITCODE) { throw 'No se pudo compilar el servicio.' }
        } finally { Pop-Location }
        }
        New-Service -Name $name -BinaryPathName $binary -StartupType Manual | Out-Null
        # Solo consultar el estado, iniciar y detener. Sin cambio de configuración.
        & $sc sdset $name "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;LCRPWP;;;$Owner)" | Out-Null
        if ($LASTEXITCODE) { throw 'No se pudieron restringir los controles del servicio.' }
    }
    if (Get-Module Hyper-V) { throw 'Se cargó el módulo Hyper-V durante la prueba.' }
} catch {
    $_.Exception.Message | Set-Content -LiteralPath "$lab\error.txt"
    throw
}
