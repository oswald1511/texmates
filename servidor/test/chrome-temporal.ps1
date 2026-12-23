# Prueba automática con datos sintéticos. Nunca usar para alojar proyectos.
param([string]$Drive, [string]$Root, [object[]]$Profiles)
$ErrorActionPreference = 'Stop'
$session = [guid]::NewGuid().ToString('N')
$units = @()
$old = $env:TEXMATES_WINDOWS_LAB
try {
    foreach ($i in 0,1) {
        $dir = New-Item -ItemType Directory -Path "$Root\slot$i"
        $sid = $Profiles[$i].Sid
        & $acl $dir.FullName /grant "*${sid}:RX" | Out-Null
        if ($LASTEXITCODE) { throw 'No se pudo preparar la raíz.' }
        "$session-$i" | Set-Content "$dir\texmates.slot" -Encoding ascii -NoNewline
        $job = New-Item -ItemType Directory -Path "$dir\job"
        & $acl $job.FullName /grant "*${sid}:RX" "*${sid}:(OI)(CI)(IO)M" | Out-Null
        if ($LASTEXITCODE) { throw 'No se pudo preparar el directorio temporal.' }
        & $acl $job.FullName /setintegritylevel '(OI)(CI)L' | Out-Null
        if ($LASTEXITCODE) { throw 'No se pudo establecer integridad baja.' }
        $units += $dir.FullName
    }
    $env:TEXMATES_WINDOWS_LAB = @{
        root = $Drive; units = $units; sids = $Profiles.Sid; session = $session
        profiles = $Profiles.ProfileName; pwsh = "$PSHOME\pwsh.exe"
    } | ConvertTo-Json -Compress
    if ($EditorLocal -eq 'Estabilidad') { & node "$PSScriptRoot\estabilidad-windows.mjs" }
    else { & node "$PSScriptRoot\editor-windows.mjs" $(if ($EditorLocal -eq 'Manual') {'Manual'} else {'Chrome'}) }
    if ($LASTEXITCODE) { throw 'Falló la prueba temporal en Chrome.' }
} finally {
    $env:TEXMATES_WINDOWS_LAB = $old
}
