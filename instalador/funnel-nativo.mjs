import { execFile, fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { SetupError } from './instalar-tailscale.mjs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

const cli = join(process.env.ProgramFiles,'Tailscale','tailscale.exe')
const run = promisify(execFile)
async function status(...args) {
  const {stdout} = await run(cli,[...args,'status','--json'],{windowsHide:true,timeout:15000})
    .catch(error => {
      if (!args.length && error.stdout && typeof error.code === 'number') return error
      throw error
    })
  return JSON.parse(stdout)
}

export function authorization(line) {
  return line.trim().match(/^https:\/\/(?:login|controlplane)\.tailscale\.com\/[a-zA-Z0-9./?=_&%-]+$/)?.[0]
}

function forward(child,stage) {
  for (const input of [child.stdout,child.stderr]) {
    createInterface({input}).on('line',line => {
      const url = authorization(line)
      if (url) console.log(`AUTORIZAR ${stage} ${url}`)
    })
  }
}

async function login(signal) {
  console.log('[..] Iniciá sesión en Tailscale para compartir.')
  const child = spawn(cli,['up'],{windowsHide:true,signal})
  forward(child,'SESION')
  const [code] = await once(child,'close')
  if (code !== 0) throw new SetupError('No se pudo conectar a Tailscale. Revisá tu sesión.')
  console.log('CONECTADO')
}

export async function publicOrigin(signal,read=status,connect=login) {
  let state = await read()
  if (state.BackendState === 'NoState') {
    console.log('[..] Iniciando Tailscale.')
    const desktop = spawn(join(process.env.ProgramFiles,'Tailscale','tailscale-ipn.exe'),[],
      {stdio:'ignore',windowsHide:true})
    await once(desktop,'spawn')
    desktop.unref()
    for (let i=0;i<15 && state.BackendState === 'NoState';i++) {
      await delay(1000,undefined,{signal})
      state = await read()
    }
  }
  if (signal && state.BackendState !== 'Running') {
    signal.throwIfAborted()
    await connect(signal)
    state = await read()
  }
  const name = state.Self?.DNSName?.replace(/\.$/,'')
  if (state.BackendState !== 'Running' || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(name)) {
    throw Error('Iniciá sesión en Tailscale antes de compartir.')
  }
  const config = await read('funnel') ?? {}
  for (const item of [config,...Object.values(config.Foreground ?? {})]) {
    if (item.TCP?.['8443'] || item.Web?.[`${name}:8443`] || item.AllowFunnel?.[`${name}:8443`]) {
      throw new SetupError('El puerto 8443 ya está en uso. No se modificó la conexión existente.')
    }
  }
  return `https://${name}:8443`
}

// Si el anfitrión termina abruptamente, la desconexión IPC cierra solo este Funnel.
if (process.argv[2] === 'vigilar' && process.send) {
  const port = Number(process.argv[3])
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 4193) process.exit(1)
  const child = spawn(cli,['funnel','--https=8443',`http://127.0.0.1:${port}`],
    {windowsHide:true,stdio:['ignore','pipe','pipe']})
  forward(child,'FUNNEL')
  process.on('disconnect',() => child.kill())
  child.once('error',() => process.exit(1))
  child.once('exit',() => process.exit(0))
}

async function publish(server,origin,closed,ready) {
  const {port,address} = server.address()
  if (address !== '127.0.0.1' || port === 4193) throw Error('Dirección de escucha incorrecta.')
  const watcher = fork(new URL(import.meta.url),['vigilar',String(port)],{windowsHide:true})
  const exited = once(watcher,'exit').then(() => 'exit')
  const stop = Promise.race([exited,closed.then(() => 'stop')])
  try {
    const deadline = Date.now()+300000
    while (true) {
      const outcome = await Promise.race([stop,delay(800).then(() => 'check')])
      if (outcome === 'stop') return
      if (outcome === 'exit' || Date.now() >= deadline) throw Error('No se pudo publicar el laboratorio.')
      const health = await fetch(`${origin}/health`,{redirect:'error',signal:AbortSignal.timeout(4000)}).catch(()=>null)
      if (health?.ok && (await health.json()).status === 'ok') break
    }
    ready()
    if (await stop === 'exit') throw Error('Se interrumpió Funnel.')
  } finally {
    if (watcher.connected) watcher.disconnect()
    await exited
  }
}

// Mantener el servidor y su puerto mientras vuelve la red. Nunca publicar
// en otra cuenta ni sustituir una configuración que ocupó el puerto.
export async function share(server,origin,closed,launch=publish,resolveOrigin=publicOrigin,pause=delay) {
  const controller = new AbortController()
  const {signal} = controller
  closed.then(() => controller.abort())
  let started = false
  let retry = 2000
  while (!signal.aborted) {
    try {
      if (started) {
        await pause(retry,undefined,{signal})
        retry = Math.min(30000,retry*2)
        if (await resolveOrigin() !== origin || signal.aborted) continue
      }
      await launch(server,origin,closed,() => {
        console.log(started ? 'RECONECTADO' : `COMPARTIENDO ${origin}`)
        started = true
        retry = 2000
      })
      return
    } catch (error) {
      if (signal.aborted) return
      if (!started) throw error
      console.log('RECONECTANDO')
    }
  }
}
