# Ejecutar con Windows PowerShell 5.1 -STA. Sin conexión ni proyectos reales.
param([switch]$Nativo)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$dir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP "texmates-panel-$([guid]::NewGuid().ToString('N'))")
function Field($name) { $form.GetType().GetField($name,'Instance,NonPublic').GetValue($form) }
function Until($check) {
    $end = (Get-Date).AddSeconds(12)
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $check) { return }
        Start-Sleep -Milliseconds 25
    } while ((Get-Date) -lt $end)
    throw 'El panel no llego al estado esperado.'
}
try {
    $define = if ($Nativo) { '/define:LOCAL' } else { '/define:STANDARD' }
    & "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /codepage:65001 $define "/out:$dir\Texmates.exe" "$PSScriptRoot\Panel.cs"
    if ($LASTEXITCODE) { throw 'Error al compilar el panel.' }
    Copy-Item (Get-Command node.exe).Source $dir.FullName
    @'
import fs from 'node:fs'
const native = process.argv[2] === 'compartir'
console.log((native ? 'AUTORIZAR SESION ' : '')+'https://login.tailscale.com/a/demo')
let next = false
const timer = setInterval(() => {
  if (fs.existsSync('authorized')) {
    if (native && !next) {
      next = true
      console.log('CONECTADO')
      console.log('AUTORIZAR FUNNEL https://login.tailscale.com/f/demo')
    }
    if (native && !fs.existsSync('funnel')) return
    clearInterval(timer)
    console.log(native ? 'COMPARTIENDO https://demo.example.ts.net:8443' : 'ONLINE https://demo.example.ts.net')
  }
}, 50)
process.stdin.resume().once('end', () => {
  clearInterval(timer)
  fs.writeFileSync('stopped','ok')
})
'@ | Set-Content "$dir\texmates.mjs" -Encoding ascii
    if ($Nativo) { Copy-Item "$dir\texmates.mjs" "$dir\nativo.mjs" }
    $asm = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes("$dir\Texmates.exe"))
    $form = [Activator]::CreateInstance($asm.GetType('PanelTexmates'),$true)
    $form.GetType().GetField('dir','Instance,NonPublic').SetValue($form,$dir.FullName)
    $opened = New-Object 'Collections.Generic.List[string]'
    $form.GetType().GetField('launchBrowser','Instance,NonPublic').SetValue($form,[Action[string]]{param($url) $opened.Add($url)})
    $form.Show()
    Until { (Field 'open').Enabled }
    (Field 'open').PerformClick()
    if ($opened[0] -ne 'https://login.tailscale.com/a/demo') { throw 'Autorizacion incorrecta.' }
    New-Item -ItemType File "$dir\authorized" | Out-Null
    if ($Nativo) {
        Until { (Field 'open').Text -eq 'Autorizar Funnel' }
        (Field 'open').PerformClick()
        if ($opened[1] -ne 'https://login.tailscale.com/f/demo') { throw 'Funnel incorrecto.' }
        $opened.RemoveAt(1)
        New-Item -ItemType File "$dir\funnel" | Out-Null
    }
    Until { (Field 'state').Text -eq 'Compartiendo' }
    $expected = if ($Nativo) { 'https://demo.example.ts.net:8443' } else { 'https://demo.example.ts.net' }
    if ($opened[1] -ne $expected -or !(Field 'tray').Visible -or (Field 'authorization')) { throw 'Inicio incorrecto.' }
    $form.Close()
    if ($form.Visible -or (Field 'server').HasExited) { throw 'Se interrumpio el servidor.' }
    (Field 'editor').PerformClick()
    if ($opened[2] -ne $opened[1]) { throw 'No se reabrio el editor.' }
    (Field 'tray').ContextMenuStrip.Items[0].PerformClick()
    if (!$form.Visible) { throw 'No se restauro el panel.' }
    (Field 'stop').PerformClick()
    Until { $form.IsDisposed }
    if (!(Test-Path "$dir\stopped")) { throw 'Fallo el cierre.' }
    'OK: autorizar, abrir, ocultar, reabrir, restaurar y detener.'
} finally {
    if ($form -and !$form.IsDisposed) {
        (Field 'stop').PerformClick()
        Until { $form.IsDisposed }
    }
    Remove-Item -LiteralPath $dir.FullName -Recurse -Force
}
