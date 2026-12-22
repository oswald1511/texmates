import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'

const dir = import.meta.dirname
const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const run = promisify(execFile)
const control = action => run(shell, ['-NoProfile','-NonInteractive','-File',join(dir,'nativo.ps1'),action],
  { windowsHide:true, cwd:dir })
const lock = createServer(socket => socket.destroy())
let owns = false
try {
  lock.listen('\\\\.\\pipe\\TexmatesNativeTest-4193')
  await once(lock,'listening')
  owns = true
  {
    const closed = new Promise(resolve => {
      process.stdin.once('end',resolve)
      process.once('SIGINT',resolve)
      process.stdin.resume()
    })
    console.log('[..] Preparando el motor y los discos de trabajo.')
    const { stdout } = await control('iniciar')
    try {
      const config = JSON.parse(stdout)
      if (process.argv[2] === 'prueba') console.log('DISCOS ' + JSON.stringify(config.units))
      Object.assign(process.env, {
        TEXMATES_NATIVE_TEST:'1', TEXMATES_WINDOWS_LAB:JSON.stringify(config),
        TEXMATES_LOCAL_TEST:'1', TEXMATES_PROJECT_LINKS:'1', PORT:'4193',
        TEXMATES_TEST_ORIGIN:'', TEXMATES_COMPILER_KEY:'',
        TEXMATES_DATA_DIR:join(process.env.LOCALAPPDATA,'TexmatesNativeTest','datos')
      })
      const {httpServer,repo} = await import('./servidor/dist/index.js')
      if (!httpServer.listening) await once(httpServer,'listening')
      console.log('LOCAL http://127.0.0.1:4193')
      await closed
      httpServer.close()
      await repo.shutdown()
    } finally { await control('detener') }
  }
} catch (error) {
  console.error('[ERROR]', !owns ? 'Cerrá la otra instancia de Texmates Nativo.' :
    'Revisá el permiso de Windows, los discos y la disponibilidad del puerto 4193.')
  if (process.argv[2] === 'prueba') console.error(error)
  process.exitCode = 1
} finally {
  if (owns) lock.close()
  process.exit(process.exitCode ?? 0)
}
