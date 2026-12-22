import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const port = 4176
const panel = process.argv[2] === 'panel'
let shutdown = () => process.exit(0)
if (panel) {
  process.stdin.once('end', () => void shutdown())
  process.stdin.resume()
}
const data = join(process.env.LOCALAPPDATA, 'Texmates', 'datos')
const cli = join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe')
const system = join(process.env.SystemRoot, 'System32')
const msi = 'tailscale-setup-1.106.6-amd64.msi'
const digest = '9b7bef47bc3b6eb717118fc591413321eb0737c59b801c5347ec71dd25cab38b'
const ok = text => console.log(`[OK] ${text}`)

async function installTailscale() {
  if (existsSync(cli)) return
  console.log('[..] Descargando Tailscale desde pkgs.tailscale.com…')
  const response = await fetch(`https://pkgs.tailscale.com/stable/${msi}`, {
    signal: AbortSignal.timeout(300_000),
  })
  if (!response.ok) throw new Error(`Descarga de Tailscale: HTTP ${response.status}`)
  const bytes = await response.bytes()
  if (createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw new Error('La descarga de Tailscale no coincide con la versión esperada.')
  }
  const temp = await mkdtemp(join(tmpdir(), 'texmates-'))
  try {
    const file = join(temp, msi)
    await writeFile(file, bytes, { flag: 'wx' })
    console.log('[..] Aceptá el permiso de Windows para instalar Tailscale.')
    const { status } = spawnSync(join(system, 'msiexec.exe'), ['/i', file, '/passive', '/norestart'], { stdio: 'inherit' })
    if (status === 3010) throw new Error('Reiniciá Windows y abrí Iniciar Texmates.')
    if (status !== 0 || !existsSync(cli)) throw new Error(`No se instaló Tailscale (código ${status}). Volvé a ejecutar Instalar.bat.`)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

function status(...args) {
  const result = spawnSync(cli, [...args, 'status', '--json'], { encoding: 'utf8', timeout: 15000, windowsHide: panel })
  // Sin sesión, status puede devolver JSON válido con código distinto de cero.
  if (result.error || !result.stdout || (args.length && result.status !== 0)) {
    throw new Error('No se pudo consultar Tailscale. Abrilo desde Inicio y volvé a intentar.')
  }
  return JSON.parse(result.stdout)
}

async function wakeDesktop(state, read, launch, wait) {
  if (state.BackendState !== 'NoState') return state
  console.log('[..] Esperando que se inicie Tailscale…')
  launch()
  for (let i = 0; i < 15; i++) {
    await wait(1000)
    state = read()
    if (state.BackendState !== 'NoState') return state
  }
  throw new Error('Tailscale sigue sin iniciar. Abrilo desde Inicio y volvé a intentar.')
}

async function connect() {
  await installTailscale()
  ok('Tailscale instalado')
  let state = await wakeDesktop(status(), status, () => {
    const desktop = join(process.env.ProgramFiles, 'Tailscale', 'tailscale-ipn.exe')
    if (!existsSync(desktop)) return
    spawn(desktop, [], { stdio: 'ignore' }).on('error', () => {
      console.log('[..] Abrí Tailscale desde Inicio.')
    }).unref()
  }, delay)
  if (state.BackendState !== 'Running') {
    console.log('[..] Iniciá sesión en Tailscale. Abrí el enlace que aparece abajo si no se abre el navegador.')
    const login = spawn(cli, ['up'], { stdio: panel ? ['ignore','inherit','inherit'] : 'inherit', windowsHide: panel })
    shutdown = () => { login.kill(); process.exit(0) }
    const [code] = await once(login, 'exit')
    shutdown = () => process.exit(0)
    if (code !== 0) throw new Error('No se pudo conectar a Tailscale.')
    state = status()
  }
  const domain = state.Self?.DNSName?.replace(/\.$/, '')
  if (state.BackendState !== 'Running' || !domain || !/^[a-z0-9.-]+\.ts\.net$/i.test(domain)) {
    throw new Error('Revisá tu sesión de Tailscale y que MagicDNS esté habilitado.')
  }
  ok('Tailscale conectado')
  return `https://${domain}`
}

async function start(origin) {
  const config = status('funnel')
  if (Object.keys(config?.Foreground ?? {}).length || Object.keys(config?.TCP ?? {}).length) {
    throw new Error('Ya hay un servicio de Tailscale activo. Revisá si Texmates ya está abierto. No se cambió el túnel existente.')
  }
  console.log('[..] Preparando recursos de LaTeX…')
  Object.assign(process.env, {
    PORT: String(port), TEXMATES_LOCAL_TEST: '1', TEXMATES_PROJECT_LINKS: '1',
    TEXMATES_TEST_ORIGIN: origin, TEXMATES_DATA_DIR: data,
  })
  const { httpServer, repo } = await import('./servidor/dist/index.js')
  if (!httpServer.listening) await once(httpServer, 'listening')
  const local = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) })
  if (!local.ok || (await local.json()).status !== 'ok') throw new Error('El servidor no responde.')
  ok('Servidor listo')
  console.log('[..] Conectando a Internet. Si Tailscale lo pide, abrí su enlace y autorizá Funnel.')
  const tunnel = spawn(cli, ['funnel', String(port)], { stdio: panel ? ['ignore','inherit','inherit'] : 'inherit', windowsHide: panel })
  let stopping = false
  async function stop(code) {
    if (stopping) return
    stopping = true
    if (tunnel.exitCode === null) tunnel.kill()
    httpServer.close()
    try {
      await repo.shutdown()
    } finally {
      process.exit(code)
    }
  }
  process.on('SIGINT', () => void stop(0))
  shutdown = () => stop(0)
  tunnel.on('error', () => {
    console.error('No se pudo iniciar Funnel.')
    void stop(1)
  })
  tunnel.on('exit', code => {
    if (!stopping) {
      console.log('Funnel se detuvo. Si no lo cerraste vos, revisá los permisos de Tailscale.')
      void stop(code === 0 ? 0 : 1)
    }
  })
  // La autorización y la propagación de DNS pueden demorar varios minutos.
  for (let attempt = 0; !stopping; attempt++) {
    try {
      const health = await fetch(`${origin}/health`, { redirect: 'error', signal: AbortSignal.timeout(5000) })
      if (health.ok && (await health.json()).status === 'ok' && !stopping) {
        if (panel) {
          console.log(`ONLINE ${origin}`)
          return
        }
        console.log(`\n[OK] TEXMATES ONLINE\n\n  ${origin}\n\nDejá esta ventana abierta. Ctrl+C para detener Texmates.\n`)
        spawn(join(system, 'rundll32.exe'), ['url.dll,FileProtocolHandler', origin], { stdio: 'ignore' })
          .on('error', () => console.log('Abrí la dirección de arriba en tu navegador.'))
        return
      }
    } catch {
      // Todavía no se publicó el nombre o no se emitió el certificado.
    }
    if (attempt === 9) console.log('[..] Esperando la URL pública. Verificá la autorización de Funnel. Ctrl+C para cancelar.')
    await delay(3000)
  }
}

try {
  const setup = process.argv[2] === 'instalar'
  console.log(`\n  TEXMATES  |  ${setup ? 'Asistente de instalación' : 'Servidor colaborativo'}\n`)
  await mkdir(data, { recursive: true })
  ok('Node.js portable y almacenamiento disponibles')
  const origin = await connect()
  if (setup) {
    console.log('\nInstalación completada. Abrí «Iniciar Texmates» para publicar el servidor.\n')
  } else {
    await start(origin)
  }
} catch (error) {
  console.error('\n[ERROR]', error.code === 'EADDRINUSE' ? `El puerto ${port} ya está ocupado. Revisá si Texmates ya está abierto.` : error.message)
  process.exit(1)
}
