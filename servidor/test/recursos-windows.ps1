# Ejecutar mediante probar-windows.ps1 -ProbarRecursos.
param([string]$Drive, [Texmates.Lab.Native]$Worker)
$ErrorActionPreference = 'Stop'
$wd = "$Drive\prueba0"
if (!(Test-NetConnection 1.1.1.1 -Port 443 -InformationLevel Quiet)) {
    throw 'No hay conexión de control desde Windows.'
}
$Worker.CheckResources($Drive,$wd,'Network')
Write-Host 'TCP 1.1.1.1:443: permitido al host y denegado al contenedor.'
$Worker.CheckResources($Drive,$wd,'Write')
if ((Get-Content "$wd\local.txt" -Raw) -ne 'ok') { throw 'Falta la escritura de control.' }
foreach ($path in $Drive,"$Drive\tex","$Drive\prueba1") {
    if (Test-Path "$path\externo.txt") { throw 'Escritura fuera del proyecto.' }
}
Write-Host 'Escritura local correcta; bloqueada en raíz, motor y otro proyecto.'
$Worker.CheckResources($Drive,$wd,'Memory')
$Worker.CheckResources($Drive,$wd,'LimitedMemory')
Write-Host 'Solicitud de 96 MiB aceptada con 512 MiB y rechazada con 64 MiB.'
$disk = "$wd\disco"
New-Item -ItemType Directory $disk | Out-Null
'control' | Set-Content "$disk\main.tex"
try {
    $Worker.CheckResources($Drive,$disk,'Disk')
    throw 'Se esperaba la intervención del supervisor.'
} catch {
    if ($_.Exception.GetBaseException() -isnot [Texmates.Lab.Native+DiskLimitException]) { throw }
}
$size = (Get-Item "$disk\datos\prueba.bin").Length
if ($size -ge 2MB) { throw 'El proceso llegó al final de la prueba de escritura.' }
Write-Host "Umbral de 1024 KiB: escritura interrumpida con $($size / 1KB) KiB de datos."
if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($disk)).AvailableFreeSpace -lt 1GB) { throw 'Espacio insuficiente para el ensayo.' }
Remove-Item -LiteralPath "$disk\datos\prueba.bin"
try {
    $Worker.CheckResources($Drive,$disk,'Folder')
    throw 'El supervisor no detuvo la escritura.'
} catch {
    if ($_.Exception.GetBaseException() -isnot [Texmates.Lab.Native+DiskLimitException]) { throw }
}
$size = (Get-Item "$disk\ensayo.bin").Length
if ($size -ge 160MB) { throw 'Se completo la escritura antes del corte.' }
Write-Host "Umbral de 128 MiB: escritura interrumpida con $($size / 1MB) MiB."
Remove-Item -LiteralPath "$disk\ensayo.bin"
