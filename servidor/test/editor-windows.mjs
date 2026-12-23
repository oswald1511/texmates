// El entorno del laboratorio se limita a este proceso y sus dos carpetas.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline/promises'

const origin = 'http://127.0.0.1:4192'
if (!process.env.TEXMATES_WINDOWS_LAB) throw new Error('Usá probar-windows.ps1 -EditorLocal')
if (process.argv[2] === 'server' && process.send) {
  const { httpServer } = await import('../dist/index.js')
  if (!httpServer.listening) await once(httpServer, 'listening')
  process.on('disconnect', () => process.exit())
  process.send('ready')
} else {
  const data = await mkdtemp(join(tmpdir(), 'texmates-editor-'))
  let server
  async function stop() {
    if (server?.exitCode === null && server.signalCode === null) {
      const done = once(server, 'exit')
      server.kill()
      await done
    }
  }
  async function start() {
    await stop()
    server = fork(new URL(import.meta.url), ['server'], {
      env: { ...process.env, PORT: '4192', TEXMATES_PROJECT_LINKS: '1', TEXMATES_LOCAL_TEST: '1',
        TEXMATES_DATA_DIR: data, TEXMATES_COMPILER_KEY: '', TEXMATES_TEST_ORIGIN: '' },
    })
    const [status] = await Promise.race([once(server, 'message'), once(server, 'exit')])
    if (status !== 'ready') throw new Error('No se pudo iniciar la instancia local')
    console.log('Laboratorio AppContainer:', origin)
  }
  try {
    await start()
    if (process.argv[2] === 'Chrome') {
      const { verify } = await import('./editor-chrome.mjs')
      await verify(origin, start)
    } else {
      const input = createInterface({ input: process.stdin, output: process.stdout })
      try { await input.question('Solo documentos sintéticos. Enter para cerrar y borrar el ensayo. ') }
      finally { input.close() }
    }
  } finally {
    await stop()
    await rm(data, { recursive: true, force: true, maxRetries: 3 })
  }
}
