# Ejecutar como administrador con la VM Debian apagada, antes de habilitar la API.
param([string]$PublicKey, [string]$Source = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
$vm = 'Texmates-Compiler'
$dir = 'D:\TexmatesVM'
$switch = 'Texmates-Internal'
$seed = "$dir\network-seed.vhdx"
function EncodeFile($file) {
    $s = [IO.File]::ReadAllText("$Source\$file").Replace("`r`n","`n")
    [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s))
}
try {
    if ((Get-VM $vm).State -ne 'Off') { throw 'Apagá la VM antes de prepararla.' }
    if ($PublicKey -notmatch '^ssh-ed25519 [A-Za-z0-9+/=]+ texmates$') { throw 'Clave inválida.' }
    if (!(Get-VMSwitch -Name $switch -ErrorAction SilentlyContinue)) {
        New-VMSwitch -Name $switch -SwitchType Internal | Out-Null
    }
    if ((Get-VMSwitch -Name $switch).SwitchType -ne 'Internal') { throw 'Switch no interno.' }
    $alias = "vEthernet ($switch)"
    if (!(Get-NetIPAddress -InterfaceAlias $alias -IPAddress 192.168.247.1 -ErrorAction SilentlyContinue)) {
        New-NetIPAddress -InterfaceAlias $alias -IPAddress 192.168.247.1 -PrefixLength 30 | Out-Null
    }
    Set-NetIPInterface -InterfaceAlias $alias -Forwarding Disabled
    if (!(Get-VMNetworkAdapter -VMName $vm)) {
        Add-VMNetworkAdapter -VMName $vm -SwitchName $switch -Name Compiler -StaticMacAddress '00155DFA7402'
    }
    $nic = @(Get-VMNetworkAdapter -VMName $vm)
    if ($nic.Count -ne 1 -or $nic[0].SwitchName -ne $switch) { throw 'Revisar red.' }
    if (!(Test-Path $seed)) {
        New-VHD -Path $seed -SizeBytes 128MB -Dynamic | Out-Null
    }
    $disk = Mount-VHD $seed -PassThru | Get-Disk
    try {
        if ($disk.Size -ne 128MB) { throw 'Disco de configuración inesperado.' }
        if ($disk.PartitionStyle -eq 'RAW') {
            $partition = $disk | Initialize-Disk -PartitionStyle MBR -PassThru | New-Partition -UseMaximumSize -AssignDriveLetter
            $partition | Format-Volume -FileSystem FAT32 -NewFileSystemLabel CIDATA -Confirm:$false | Out-Null
        }
        $vol = $disk | Get-Partition | Get-Volume | Where-Object FileSystemLabel -eq 'CIDATA'
        if (!$vol.DriveLetter) { throw 'No se montó CIDATA.' }
        $drive = "$($vol.DriveLetter):"
        $config = [IO.File]::ReadAllText("$Source\cloud-config.yaml").Replace("`r`n","`n")
        $config = $config.Replace('PUBLIC_KEY',$PublicKey).Replace('JOB_BASE64',(EncodeFile 'run-job')).Replace('PYTHON_BASE64',(EncodeFile 'compile.py'))
        [IO.File]::WriteAllText("$drive\user-data",$config)
        [IO.File]::WriteAllText("$drive\meta-data","instance-id: texmates-$([guid]::NewGuid())`n")
        [IO.File]::WriteAllText("$drive\network-config",@"
version: 1
config:
  - type: physical
    name: eth0
    mac_address: '00:15:5d:fa:74:02'
    subnets:
      - type: static
        address: 192.168.247.2/30
"@)
    } finally { Dismount-VHD $seed }
    if (!(Get-VMHardDiskDrive $vm | Where-Object Path -eq $seed)) {
        Add-VMHardDiskDrive -VMName $vm -Path $seed
    }
    Start-VM $vm
    $limit = (Get-Date).AddMinutes(3)
    while ((Get-VM $vm).State -ne 'Off') {
        if ((Get-Date) -gt $limit) { throw 'Tiempo de configuración agotado.' }
        Start-Sleep 2
    }
    $disk = Mount-VHD $seed -ReadOnly -PassThru | Get-Disk
    try {
        $vol = $disk | Get-Partition | Get-Volume | Where-Object FileSystemLabel -eq 'CIDATA'
        if (!$vol.DriveLetter) { throw 'CIDATA no disponible.' }
        $drive = "$($vol.DriveLetter):"
        Copy-Item "$drive\setup.log" "$dir\network.log" -Force
        if (!(Select-String '^READY' "$dir\network.log")) { throw 'Falló la prueba de compilación.' }
        Copy-Item "$drive\host.pub" "$dir\host.pub" -Force
    } finally { Dismount-VHD $seed }
    Get-VMHardDiskDrive $vm | Where-Object Path -eq $seed | Remove-VMHardDiskDrive
    Set-VM $vm -AutomaticStartAction StartIfRunning -AutomaticStopAction ShutDown
    Start-VM $vm
    'OK' | Out-File "$dir\provision.log"
} catch {
    ($_.Exception.Message + $_.InvocationInfo.PositionMessage) | Out-File "$dir\provision.log"
    exit 1
}
