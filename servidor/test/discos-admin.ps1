# Auxiliar elevado del laboratorio. Solo recibe identificadores, nunca rutas.
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Id,
    [Parameter(Mandatory)][ValidateSet('crear','retirar')][string]$Action,
    [Parameter(Mandatory)][ValidatePattern('^S-1-5-21-[0-9-]+$')][string]$Owner,
    [Parameter(Mandatory)][ValidatePattern('^S-1-15-2-[0-9-]+$')][string[]]$Profiles
)
$ErrorActionPreference = 'Stop'
$lab = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) "TexmatesLab-$Id"
$acl = "$env:SystemRoot\System32\icacls.exe"
if ($Action -eq 'retirar') {
    if (!(Test-Path -LiteralPath $lab)) { return }
    if ((Get-Item -LiteralPath $lab).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Ruta inválida.' }
    $sizes = @()
    foreach ($i in 0,1) {
        $path = "$lab\slot$i.vhdx"
        if (!(Test-Path -LiteralPath $path)) { continue }
        if ((Get-VHD -Path $path).Attached) { Dismount-VHD -Path $path }
        if ((Get-VHD -Path $path).Attached) { throw 'El disco sigue montado.' }
        $sizes += (Get-Item -LiteralPath $path).Length
        Remove-Item -LiteralPath $path
    }
    foreach ($file in 'unidades.txt','error.txt') {
        if (Test-Path -LiteralPath "$lab\$file") { Remove-Item -LiteralPath "$lab\$file" }
    }
    [IO.Directory]::Delete($lab)
    if ($sizes.Count -eq 2) {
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
    foreach ($i in 0,1) {
        $path = "$lab\slot$i.vhdx"
        $vhd = New-VHD -Path $path -Dynamic -SizeBytes 128MB -BlockSizeBytes 1MB
        $attached = Mount-VHD -Path $vhd.Path -PassThru -NoDriveLetter
        $disk = $attached | Get-Disk
        if (@($disk).Count -ne 1 -or $attached.Path -ne $path -or
            $attached.DiskNumber -ne $disk.Number -or $disk.Size -ne 128MB -or
            $disk.PartitionStyle -ne 'RAW' -or $disk.IsBoot -or $disk.IsSystem -or
            $disk.BusType -ne 'File Backed Virtual') { throw 'Disco inesperado.' }
        $partition = $disk | Initialize-Disk -PartitionStyle MBR -PassThru |
            New-Partition -UseMaximumSize -AssignDriveLetter
        $volume = $partition | Format-Volume -FileSystem NTFS -NewFileSystemLabel "TM$i" -Confirm:$false
        $unit = "$($volume.DriveLetter):"
        if ($unit -notmatch '^[D-Z]:$' -or $volume.Size -gt 128MB) { throw 'Volumen inesperado.' }
        $sid = $Profiles[$i]
        & $acl "$unit\" /grant "*${sid}:RX" | Out-Null
        if ($LASTEXITCODE) { throw 'Falló el acceso al volumen.' }
        New-Item -ItemType Directory "$unit\job" | Out-Null
        & $acl "$unit\job" /inheritance:r /grant:r "*${Owner}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' "*${sid}:(OI)(CI)M" | Out-Null
        if ($LASTEXITCODE) { throw 'Falló el permiso de trabajo.' }
        & $acl "$unit\job" /setintegritylevel '(OI)(CI)L' | Out-Null
        if ($LASTEXITCODE) { throw 'Falló el nivel de integridad.' }
        "$unit,$($vhd.FileSize)" | Add-Content -LiteralPath "$lab\unidades.txt" -Encoding Ascii
    }
} catch {
    $_.Exception.Message | Set-Content -LiteralPath "$lab\error.txt"
    throw
}
