param([string]$Stage,[string]$TexLive)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $TexLive).ProviderPath
if (Get-ChildItem $source -Recurse -Force -Attributes ReparsePoint) { throw 'El motor no debe contener enlaces.' }
$motor = "$Stage\motor"
$tex = "$motor\tex"
$bin = "$tex\bin\windows"
$verify = "$motor\verify\usr\bin"
$compiler = "$Stage\servidor\compiler"
New-Item -ItemType Directory -Force -Path $bin,$verify,$compiler,"$tex\tlpkg\gpg","$tex\texmf-local" | Out-Null
foreach ($dir in 'texmf-dist','texmf-var','texmf-config') {
    & robocopy.exe "$source\$dir" "$tex\$dir" /E /COPY:DAT /XJ /MT:8 /R:1 /W:1 /NFL /NDL /NJH /NJS /NP /XF '*.log' | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Error copiando $dir" }
}
foreach ($file in 'texmf.cnf','LICENSE.CTAN','LICENSE.TL','release-texlive.txt','tlpkg\texlive.tlpdb','tlpkg\gpg\pubring.gpg') {
    Copy-Item -LiteralPath "$source\$file" "$tex\$file"
}
foreach ($file in '*.dll','pdftex.exe','pdflatex.exe','bibtex.exe','pdftoppm.exe') {
    Copy-Item "$source\bin\windows\$file" $bin
}
foreach ($file in 'gpgv.exe','msys-assuan-0.dll','msys-gpg-error-0.dll','msys-intl-8.dll','msys-iconv-2.dll',
    'msys-2.0.dll','msys-bz2-1.dll','msys-gcrypt-20.dll','msys-npth-0.dll','msys-z.dll') {
    Copy-Item -LiteralPath "$env:ProgramFiles\Git\usr\bin\$file" $verify
}
Copy-Item "$env:ProgramFiles\Git\LICENSE.txt" "$motor\verify\LICENSE.txt"
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:library /codepage:65001 "/out:$motor\worker.dll" "$PSScriptRoot\..\servidor\compiler\AppContainerLab.cs"
if ($LASTEXITCODE) { throw 'No se pudo compilar el lanzador.' }
Copy-Item "$PSScriptRoot\..\servidor\compiler\editor-pass.ps1" $compiler
$admin = New-Item -ItemType Directory "$Stage\admin"
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /noconfig /platform:x64 /codepage:65001 /r:System.dll /r:System.ServiceProcess.dll "/out:$admin\DiskService.exe" "$PSScriptRoot\..\servidor\test\DiskService.cs"
if ($LASTEXITCODE) { throw 'No se pudo compilar el servicio.' }
Copy-Item "$PSScriptRoot\..\servidor\test\discos-admin.ps1","$PSScriptRoot\servicio.ps1" $admin.FullName
Copy-Item "$PSScriptRoot\nativo.ps1","$PSScriptRoot\nativo.mjs","$PSScriptRoot\funnel-nativo.mjs" $Stage
Copy-Item "$PSScriptRoot\instalar-tailscale.mjs" $Stage
