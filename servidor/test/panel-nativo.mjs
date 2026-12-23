// Laboratorio descartable. No usa Funnel ni la carpeta de los proyectos compartidos.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const dir = join(process.env.LOCALAPPDATA,'TexmatesNativeTest','ensayo-administracion')
const origin = 'http://127.0.0.1:4193'
let host, messages
async function waitFor(prefix) {
  for (;;) {
    const {value,done} = await messages.next()
    if (done) throw Error('Se cerró el servidor de prueba')
    if (value.startsWith(prefix)) return value.slice(prefix.length)
  }
}
async function start() {
  host = spawn(process.execPath,[join(import.meta.dirname,'../../instalador/nativo.mjs'),'prueba','--repositorio'],
    {stdio:['pipe','pipe','inherit'],env:{...process.env,TEXMATES_OFFLINE:'1'}})
  messages = createInterface({input:host.stdout})[Symbol.asyncIterator]()
  await waitFor('LOCAL '+origin)
}
async function stop() {
  if (!host || host.exitCode !== null) return
  const exit = once(host,'exit')
  host.stdin.end()
  assert.equal((await exit)[0],0)
}
async function panel(line='LIST') {
  host.stdin.write(line+'\n')
  const answer = await waitFor('PANEL ')
  if (answer==='CONFLICT') return answer
  assert.notEqual(answer,'ERROR')
  return JSON.parse(Buffer.from(answer,'base64').toString())
}
const create = body => fetch(origin+'/proyectos',{method:'POST',headers:{origin},body})
const name = 'Ensayo ñ'
await mkdir(dir) // Si ya existe, no tocarla.
try {
  await start()
  assert.equal((await create(name)).status,201)
  assert.equal((await create('Conservar')).status,201)
  const before = await panel()
  assert.equal(before.projects.length,2)
  const project = before.projects.find(p=>p.name===name)
  assert.ok(project.documents>0 && before.packages.limit>0)
  assert.doesNotMatch(JSON.stringify(before),/editHash|#|view"/)
  for (const route of ['/admin','/panel','/proyectos']) {
    const response = await fetch(origin+route)
    assert.ok([403,404].includes(response.status))
  }
  await stop()
  const id = project.id
  const padding = await open(join(dir,'prueba-enlaces-4193',id.slice(0,2),id.slice(2),'relleno'),'wx')
  try { await padding.truncate(before.storage.limit) } finally { await padding.close() }
  await start()
  assert.equal((await panel()).storage.failure,'quota')
  assert.equal((await create('Bloqueado')).status,507)
  const remove = text=>panel(`DELETE ${id} ${Buffer.from(text).toString('base64')}`)
  assert.equal(await remove('Ensayo'),'CONFLICT')
  const after = await remove(name)
  assert.equal(after.storage.failure,null)
  assert.deepEqual(after.projects.map(p=>p.name),['Conservar'])
  assert.equal((await create('Recuperado')).status,201)
  await stop()
  await start()
  assert.deepEqual((await panel()).projects.map(p=>p.name).sort(),['Conservar','Recuperado'])
  console.log('OK: canal privado, cuota real, confirmación, recuperación sin reiniciar y persistencia.')
} finally {
  await stop()
  await rm(dir,{recursive:true,force:true})
}
