param([string]$Stage,[string]$TexLive)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $TexLive).ProviderPath
if (Get-ChildItem $source -Recurse -Force -Attributes ReparsePoint) { throw 'El motor no debe contener enlaces.' }
$motor = "$Stage\motor"
$compiler = "$Stage\servidor\compiler"
New-Item -ItemType Directory -Force -Path $motor,$compiler | Out-Null
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:library /codepage:65001 "/out:$motor\worker.dll" "$PSScriptRoot\..\servidor\compiler\AppContainerLab.cs"
if ($LASTEXITCODE) { throw 'No se pudo compilar el lanzador.' }
Copy-Item "$PSScriptRoot\..\servidor\compiler\editor-pass.ps1" $compiler
$admin = New-Item -ItemType Directory "$Stage\admin"
& node "$PSScriptRoot\catalogo-inicial.mjs" $source "$admin\paquetes.json"
if ($LASTEXITCODE) { throw 'No se pudo comprobar el catalogo inicial.' }
Copy-Item "$PSScriptRoot\motor-web.mjs" $admin.FullName
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /noconfig /platform:x64 /codepage:65001 /r:System.dll /r:System.ServiceProcess.dll "/out:$admin\DiskService.exe" "$PSScriptRoot\..\servidor\test\DiskService.cs"
if ($LASTEXITCODE) { throw 'No se pudo compilar el servicio.' }
Copy-Item "$PSScriptRoot\..\servidor\test\discos-admin.ps1","$PSScriptRoot\servicio.ps1" $admin.FullName
Copy-Item "$PSScriptRoot\nativo.ps1","$PSScriptRoot\nativo.mjs","$PSScriptRoot\funnel-nativo.mjs" $Stage
Copy-Item "$PSScriptRoot\instalar-tailscale.mjs" $Stage
