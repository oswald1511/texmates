// Solo sobre una instalación de prueba sin usuarios conectados.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { readFile, readdir } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { verify } from './editor-chrome.mjs'

const dir = join(process.env.ProgramFiles, 'TexmatesNativeTest')
const base = 'http://127.0.0.1:4193'
let child
let offline = process.argv.includes('--sin-descargas')
let jobs
const config = JSON.parse(await readFile(join(dir,'admin','laboratorio.json'),'utf8'))
async function stop() {
  if (!child || child.exitCode !== null) return
  const done = once(child,'exit')
  child.stdin.end()
  assert.equal((await done)[0],0)
}
async function start() {
  await stop()
  const before = Date.now()
  child = spawn(join(dir,'node.exe'), ['nativo.mjs','prueba'], {
    cwd:dir, stdio:['pipe','pipe','inherit'],
    env:{...process.env, TEXMATES_OFFLINE:offline ? '1' : '', PATH:join(process.env.SystemRoot,'System32')},
  })
  const output = await new Promise((resolve,reject) => {
    let output = ''
    child.stdout.on('data', chunk => {
      output += chunk
      if (output.includes(`LOCAL ${base}`)) resolve(output)
    })
    child.once('error',reject)
    child.once('exit',() => reject(Error('No se pudo iniciar el laboratorio instalado.')))
  })
  const units = JSON.parse(output.match(/^CARPETAS (.+)$/m)[1])
  assert.equal(units.length,2)
  jobs = units.map(unit => `${unit}\\job`)
  for (const [i,unit] of units.entries()) {
    assert.equal(unit,join(process.env.LOCALAPPDATA,'TexmatesNativeTest',`extras-${config.session}`,`slot${i}`))
    assert.equal(await readFile(`${unit}\\texmates.slot`,'ascii'),`${config.session}-${i}`)
    assert.deepEqual(await readdir(jobs[i]),[])
  }
  assert.equal((await fetch(`${base}/health`)).status,200)
  console.log('Servidor listo, carpetas vacías:',Date.now()-before,'ms')
}
try {
  await start()
  await verify(base,async () => {
    const deadline = Date.now()+20000
    let active = false
    while (!active && Date.now()<deadline) {
      for (const parent of jobs) {
        for (const name of await readdir(parent)) {
          const files = await readdir(join(parent,name))
          if (files.includes('main.log') && !files.includes('main.pdf')) active = true
        }
      }
      if (!active) await delay(25)
    }
    assert.ok(active,'No se observó una compilación en curso')
    console.log('Interrupción tras detectar main.log y antes de generar el PDF')
    const done = once(child,'exit')
    assert.ok(child.kill())
    await done
    child = undefined
    offline = true
    await start()
  },true,true)
} finally { await stop() }
