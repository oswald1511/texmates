# Solo el instalador elevado. No ejecutar contenido de los directorios de usuario.
param([Parameter(Mandatory)][ValidateSet('crear','retirar')][string]$Accion)
$ErrorActionPreference = 'Stop'
$app = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'TexmatesNativeTest'
if ($PSScriptRoot -ne "$app\admin" -or ![Environment]::Is64BitProcess -or
    !([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Ubicacion o permisos incorrectos.'
}
foreach ($path in $app,"$app\admin","$app\motor","$app\motor\worker.dll","$app\admin\DiskService.exe","$app\admin\discos-admin.ps1") {
    if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Enlace inesperado.' }
}
$file = "$app\admin\laboratorio.json"
trap {
    Write-Error -ErrorAction Continue "Servicio: $($_.Exception.Message)"
    if ($PSScriptRoot -eq "$app\admin" -and !(Test-Path "$app\admin\fallo.txt")) {
        $stream = [IO.File]::Open("$app\admin\fallo.txt",'CreateNew','Write')
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes("$($_.Exception.Message)`n$($_.ScriptStackTrace)")
            $stream.Write($bytes,0,$bytes.Length)
        } finally { $stream.Dispose() }
    }
    exit 1
}
Add-Type -LiteralPath "$app\motor\worker.dll"
if ($Accion -eq 'crear') {
    if (Test-Path -LiteralPath $file) { throw 'Desinstalar la version anterior.' }
    # El motor se descarga solo en una instalacion nueva y protegida.
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = "$app\node.exe"
    $start.WorkingDirectory = $PSScriptRoot
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.EnvironmentVariables.Clear()
    $start.EnvironmentVariables['SystemRoot'] = $env:SystemRoot
    $start.EnvironmentVariables['PATH'] = "$env:SystemRoot\System32"
    $start.EnvironmentVariables['TEMP'] = $PSScriptRoot
    $start.EnvironmentVariables['TMP'] = $PSScriptRoot
    $start.Arguments = 'motor-web.mjs "..\motor" paquetes.json'
    $child = [Diagnostics.Process]::Start($start)
    $child.WaitForExit()
    if ($child.ExitCode -ne 0) { throw 'Error al preparar el motor de TeX Live.' }
    # La cuenta interactiva puede diferir de la que autoriza el instalador.
    $sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $shell = @(Get-CimInstance Win32_Process -Filter "Name='explorer.exe' AND SessionId=$sessionId" |
        Where-Object ExecutablePath -eq "$env:SystemRoot\explorer.exe")
    $owners = @($shell | ForEach-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid } | Sort-Object -Unique)
    if ($owners.Count -ne 1 -or $owners[0] -notmatch '^S-1-5-21-[0-9-]+$') { throw 'No se pudo identificar al usuario.' }
    $profiles = @(foreach ($i in 0,1) { 'Texmates.Lab.'+[guid]::NewGuid().ToString('N') })
    $sids = @($profiles | ForEach-Object { [Texmates.Lab.Native]::ProfileSid($_) })
    $cfg = @{session=[guid]::NewGuid().ToString('N');sids=$sids;profiles=$profiles;owner=$owners[0]}
} else {
    if (!(Test-Path -LiteralPath $file)) { return }
    if ((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Configuracion inesperada.' }
    $cfg = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
}
$params = @{Id=$cfg.session;Owner=$cfg.owner;Profiles=$cfg.sids;Servicio=$true;Editor=$true;Instalado=$true}
$lab = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) "TexmatesNative-$($cfg.session)"
if ($Accion -eq 'crear') {
    if (Test-Path $lab) { throw 'Directorio ocupado.' }
    try {
        # La cuenta del motor solo necesita leer y ejecutar el arbol protegido.
        foreach ($sid in $cfg.sids) {
            & "$env:SystemRoot\System32\icacls.exe" "$app\motor" /grant "*${sid}:RX" | Out-Null
            if ($LASTEXITCODE) { throw 'Acceso a la raiz del motor.' }
            & "$env:SystemRoot\System32\icacls.exe" "$app\motor\tex" /grant "*${sid}:(OI)(CI)RX" | Out-Null
            if ($LASTEXITCODE) { throw 'Acceso al motor de TeX.' }
        }
        & "$PSScriptRoot\discos-admin.ps1" @params -Action crear
        $cfg | ConvertTo-Json -Compress | Set-Content -LiteralPath $file -Encoding ascii
    } catch {
        if (Test-Path $lab) { & "$PSScriptRoot\discos-admin.ps1" @params -Action retirar }
        throw
    }
} else {
    & "$PSScriptRoot\discos-admin.ps1" @params -Action retirar -Recuperar
    Remove-Item -LiteralPath $file
}
