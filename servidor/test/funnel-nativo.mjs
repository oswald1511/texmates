// Prueba explícita de Internet: solo con el panel experimental cerrado.
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { verify } from './editor-chrome.mjs'
import { publicOrigin } from '../../instalador/funnel-nativo.mjs'

const dir = join(process.env.ProgramFiles,'TexmatesNativeTest')
const host = 'http://127.0.0.1:4193'
const guest = await publicOrigin()
const cli = join(process.env.ProgramFiles,'Tailscale','tailscale.exe')
const config = async () => JSON.parse((await promisify(execFile)(cli,['funnel','status','--json'])).stdout)
const before = await config()
let child
async function stop(abrupt = false) {
  if (child && child.exitCode === null && child.signalCode === null) {
    const done = once(child,'exit')
    if (abrupt) child.kill()
    else child.stdin.end()
    const [code] = await done
    if (!abrupt) assert.equal(code,0)
  }
  for (let i=0;i<20;i++) {
    const current = await config()
    if (JSON.stringify(before) === JSON.stringify(current)) return
    await delay(500)
  }
  throw Error('La configuración de Funnel no volvió al estado inicial.')
}
async function start() {
  const args = process.argv.includes('--repositorio') ?
    [join(import.meta.dirname,'../../instalador/nativo.mjs'),'compartir','--repositorio'] : ['nativo.mjs','compartir']
  child = spawn(join(dir,'node.exe'),args,{cwd:dir,stdio:['pipe','pipe','inherit']})
  await new Promise((resolve,reject) => {
    let text = ''
    child.stdout.on('data',chunk => {
      text += chunk
      if (text.includes(`COMPARTIENDO ${guest}`)) resolve()
    })
    child.once('error',reject)
    child.once('exit',()=>reject(Error('No se abrió el túnel experimental.')))
  })
  assert.equal((await fetch(host)).status,200)
  assert.equal((await fetch(guest)).status,403)
  for (const [target,origin] of [[guest,guest],[guest,host],[host,guest]]) {
    const response = await fetch(`${target}/proyectos`,{method:'POST',headers:{origin},body:'Control'})
    assert.equal(response.status,403)
  }
  console.log('Creación pública y orígenes cruzados rechazados.')
}
try {
  await start()
  await verify(host,async () => {
    await stop(true)
    console.log('Túnel retirado tras interrumpir el anfitrión.')
    await start()
  },true,false,guest)
} finally { await stop() }
