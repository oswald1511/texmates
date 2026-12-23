import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { publicOrigin, share } from './funnel-nativo.mjs'
import { installTailscale, SetupError } from './instalar-tailscale.mjs'
import { createInterface } from 'node:readline'

// El panel es el padre del servidor. Solo sus tuberías transportan estos datos.
function administration(panel) {
  const input = createInterface({input:process.stdin})
  let pending = Promise.resolve()
  input.on('line', line => {
    pending = pending.then(async () => {
      const remove = /^DELETE ([1-9A-HJ-NP-Za-km-z]{10,64}) ([A-Za-z0-9+/=]{1,512})$/.exec(line)
      if (remove) {
        const ok = await panel.remove(remove[1],Buffer.from(remove[2],'base64').toString('utf8'))
        if (!ok) { console.log('PANEL CONFLICT'); return }
      } else if (line !== 'LIST') return
      console.log('PANEL '+Buffer.from(JSON.stringify(await panel.summary())).toString('base64'))
    }).catch(() => console.log('PANEL ERROR'))
  })
  return () => { input.close(); return pending }
}

const development = process.argv[3] === '--repositorio'
const dir = development ? join(process.env.ProgramFiles,'TexmatesNativeTest') : import.meta.dirname
const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const run = promisify(execFile)
const control = action => run(shell, ['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',join(import.meta.dirname,'nativo.ps1'),action,dir],
  { windowsHide:true, cwd:dir })
const lock = createServer(socket => socket.destroy())
let owns = false
try {
  lock.listen('\\\\.\\pipe\\TexmatesNativeTest-4193')
  await once(lock,'listening')
  owns = true
  {
    const sharing = process.argv[2] !== 'prueba'
    if (sharing && process.argv[2] !== 'compartir') throw new SetupError('Abrí Texmates desde Inicio.')
    const setup = new AbortController()
    const closed = new Promise(resolve => {
      process.stdin.once('end',resolve)
      process.once('SIGINT',resolve)
      process.stdin.resume()
    })
    closed.then(() => setup.abort())
    if (sharing) await installTailscale(setup.signal)
    const origin = sharing ? await publicOrigin(setup.signal) : ''
    setup.signal.throwIfAborted()
    console.log('[..] Preparando el motor y las carpetas de trabajo.')
    const { stdout } = await control('iniciar')
    try {
      const config = JSON.parse(stdout)
      if (process.argv[2] === 'prueba') console.log('CARPETAS ' + JSON.stringify(config.units))
      Object.assign(process.env, {
        TEXMATES_NATIVE_TEST:'1', TEXMATES_WINDOWS_LAB:JSON.stringify(config),
        TEXMATES_LOCAL_TEST:'1', TEXMATES_PROJECT_LINKS:'1', PORT:'4193',
        TEXMATES_TEST_ORIGIN:origin, TEXMATES_COMPILER_KEY:'', TEXMATES_NATIVE_SHARE:sharing ? '1' : '',
        TEXMATES_DATA_DIR:join(process.env.LOCALAPPDATA,'TexmatesNativeTest',!sharing ?
          (development ? 'ensayo-administracion' : 'ensayo-interno') : development ? 'ensayo-funnel' : 'compartidos')
      })
      const {httpServer,repo,hostPanel} = development ? await import('../servidor/dist/index.js') : await import('./servidor/dist/index.js')
      const finishPanel = administration(hostPanel)
      try {
        if (!httpServer.listening) await once(httpServer,'listening')
        if (sharing) {
          console.log('[..] Verificando el enlace de Tailscale…')
          await share(httpServer,origin,closed)
        } else {
          console.log('LOCAL http://127.0.0.1:4193')
          await closed
        }
      } finally {
        httpServer.close()
        await finishPanel()
        await repo.shutdown()
      }
    } finally { await control('detener') }
  }
} catch (error) {
  console.error('[ERROR]', !owns ? 'Cerrá la otra instancia de Texmates Nativo.' :
    error instanceof SetupError ? error.message :
    process.argv[2] === 'compartir' ? 'Revisá Tailscale, la autorización de Funnel y los puertos 4193 y 8443.' :
      'Revisá el permiso de Windows, las carpetas y la disponibilidad del puerto 4193.')
  if (process.argv[2] === 'prueba') console.error(error)
  process.exitCode = 1
} finally {
  if (owns) lock.close()
  process.exit(process.exitCode ?? 0)
}
