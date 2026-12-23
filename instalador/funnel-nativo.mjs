import { execFile, fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

const cli = join(process.env.ProgramFiles,'Tailscale','tailscale.exe')
const run = promisify(execFile)
async function status(...args) {
  const {stdout} = await run(cli,[...args,'status','--json'],{windowsHide:true,timeout:15000})
  return JSON.parse(stdout)
}

export async function publicOrigin() {
  let state = await status()
  if (state.BackendState === 'NoState') {
    console.log('[..] Iniciando Tailscale.')
    const desktop = spawn(join(process.env.ProgramFiles,'Tailscale','tailscale-ipn.exe'),[],
      {stdio:'ignore',windowsHide:true})
    await once(desktop,'spawn')
    desktop.unref()
    for (let i=0;i<15 && state.BackendState === 'NoState';i++) {
      await delay(1000)
      state = await status()
    }
  }
  const name = state.Self?.DNSName?.replace(/\.$/,'')
  if (state.BackendState !== 'Running' || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(name)) {
    throw Error('Iniciá sesión en Tailscale antes de compartir.')
  }
  const config = await status('funnel')
  for (const item of [config,...Object.values(config.Foreground ?? {})]) {
    if (item.TCP?.['8443'] || item.Web?.[`${name}:8443`] || item.AllowFunnel?.[`${name}:8443`]) {
      throw Error('El puerto 8443 ya está en uso. No se modificó la conexión existente.')
    }
  }
  return `https://${name}:8443`
}

// Si el anfitrión termina abruptamente, la desconexión IPC cierra solo este Funnel.
if (process.argv[2] === 'vigilar' && process.send) {
  const port = Number(process.argv[3])
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 4193) process.exit(1)
  const child = spawn(cli,['funnel','--https=8443',`http://127.0.0.1:${port}`],
    {windowsHide:true,stdio:['ignore','ignore','ignore']})
  process.on('disconnect',() => child.kill())
  child.once('error',() => process.exit(1))
  child.once('exit',() => process.exit(0))
}

export async function share(server,origin,closed) {
  const {port,address} = server.address()
  if (address !== '127.0.0.1' || port === 4193) throw Error('Dirección de escucha incorrecta.')
  const watcher = fork(new URL(import.meta.url),['vigilar',String(port)],{windowsHide:true})
  const exited = once(watcher,'exit').then(() => 'exit')
  const stop = Promise.race([exited,closed.then(() => 'stop')])
  try {
    const deadline = Date.now()+90000
    while (true) {
      const outcome = await Promise.race([stop,delay(800).then(() => 'check')])
      if (outcome === 'stop') return
      if (outcome === 'exit' || Date.now() >= deadline) throw Error('No se pudo publicar el laboratorio.')
      const health = await fetch(`${origin}/health`,{redirect:'error',signal:AbortSignal.timeout(4000)}).catch(()=>null)
      if (health?.ok && (await health.json()).status === 'ok') break
    }
    console.log(`COMPARTIENDO ${origin}`)
    if (await stop === 'exit') throw Error('Se interrumpió Funnel.')
  } finally {
    if (watcher.connected) watcher.disconnect()
    await exited
  }
}
