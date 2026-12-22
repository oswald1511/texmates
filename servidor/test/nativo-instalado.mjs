// Solo sobre una instalación de prueba sin usuarios conectados.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { verify } from './editor-chrome.mjs'

const dir = join(process.env.ProgramFiles, 'TexmatesNativeTest')
const base = 'http://127.0.0.1:4193'
let child
let offline = false
async function stop() {
  if (!child || child.exitCode !== null) return
  const done = once(child,'exit')
  child.stdin.end()
  assert.equal((await done)[0],0)
}
async function start() {
  await stop()
  child = spawn(join(dir,'node.exe'), ['nativo.mjs','prueba'], {
    cwd:dir, stdio:['pipe','pipe','inherit'],
    env:{...process.env, TEXMATES_OFFLINE:offline ? '1' : '', PATH:join(process.env.SystemRoot,'System32')},
  })
  await new Promise((resolve,reject) => {
    let output = ''
    child.stdout.on('data', chunk => {
      output += chunk
      if (output.includes(`LOCAL ${base}`)) resolve()
    })
    child.once('error',reject)
    child.once('exit',() => reject(Error('No se pudo iniciar el laboratorio instalado.')))
  })
  assert.equal((await fetch(`${base}/health`)).status,200)
}
try {
  await start()
  await verify(base,async () => {
    const done = once(child,'exit')
    assert.ok(child.kill())
    await done
    child = undefined
    offline = true
    await start()
  },true)
} finally { await stop() }
