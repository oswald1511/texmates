// Solo con dos volúmenes descartables creados por probar-windows.ps1.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { open, readFile, readdir, writeFile, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createWindowsLab } from '../dist/windowsLab.js'

const config = process.env.TEXMATES_WINDOWS_LAB
const { units, profiles, session } = JSON.parse(config)
const origin = 'http://127.0.0.1:4192'
process.env.TEXMATES_DATA_DIR = 'ensayo-sin-servidor'
process.env.TEXMATES_COMPILER_KEY = ''
process.env.TEXMATES_OFFLINE = '1'
process.env.TEXMATES_LAB_METRICS = '1'
let ticks = 0, maxMemory = 0, count = 0
const engine = createWindowsLab(config,origin,(cpu,memory) => {
  ticks += cpu
  maxMemory = Math.max(maxMemory,memory)
  count++
})
const source = label => ({
  'main.tex': String.raw`\documentclass{article}
\begin{document}
\IfFileExists{anterior.tex}{\errmessage{Residuo del trabajo previo}}{}
\typeout{MARCA:${label}}
\input{parte}
\end{document}`,
  'parte.tex': `${label} $E=mc^2$`,
})

if (process.send) {
  // El padre termina únicamente este host descartable cuando ya escribió los archivos.
  const files = source('interrumpido')
  files['anterior.tex'] = 'control'
  files['main.tex'] = String.raw`\documentclass{article}\begin{document}
    \newcount\n \loop\advance\n by1\ifnum\n<20000000\repeat Fin.\end{document}`
  await engine(files)
} else {
  const dirs = units.map(unit => `${unit}\\job`)
  const marks = profiles.map(name => join(process.env.LOCALAPPDATA,'Packages',name,'AC','control.txt'))
  for (const [i,unit] of units.entries()) {
    assert.equal(await readFile(`${unit}\\texmates.slot`,'ascii'),`${session}-${i}`)
    assert.deepEqual(await readdir(dirs[i]),[])
  }
  const host = fork(new URL(import.meta.url))
  const exit = once(host,'exit')
  try {
    const deadline = Date.now()+15000
    let found = false
    while (host.exitCode === null && Date.now() < deadline) {
      const [dir] = await readdir(dirs[1])
      if (dir && (await readdir(join(dirs[1],dir))).includes('main.log')) { found = true; break }
      await delay(25)
    }
    assert.ok(found, 'El trabajo no llegó a LaTeX')
  } finally {
    if (host.exitCode === null) host.kill()
    await exit
  }
  // Esperar la liberación del lanzador y su Job Object, sin matar procesos ajenos.
  const { root } = JSON.parse(config)
  const deadline = Date.now() + 25000
  for (;;) {
    try { await (await open(`${root}\\${session}-1.lock`,'r')).close(); break }
    catch (error) {
      if (Date.now() > deadline || !['EBUSY','EPERM','EACCES'].includes(error.code)) throw error
      await delay(100)
    }
  }
  const remnants = await readdir(dirs[1])
  assert.equal(remnants.length,1)
  assert.match(remnants[0],/^tm-[a-zA-Z0-9_-]{6}$/)
  const used = async path => {
    const disk = await statfs(path)
    return (disk.blocks-disk.bfree)*disk.bsize
  }
  const before = await Promise.all(dirs.map(used))
  const volume = await statfs(dirs[1])
  assert.ok(volume.blocks * volume.bsize <= 128 * 2**20)
  const filler = await open(join(dirs[1],remnants[0],'llenado.bin'),'wx')
  try {
    const chunk = Buffer.alloc(64*1024,1)
    await assert.rejects(async () => {
      for(let i=0;i<2049;i++) await filler.write(chunk)
    },{code:'ENOSPC'})
  } finally { await filler.close() }
  for (const path of marks) await writeFile(path,'control',{flag:'wx'})
  const start = Date.now()
  const samples = []
  let peak = 0
  const initial = process.memoryUsage().rss
  for (let round=0;round<60;round++) {
    await Promise.all([0,1].map(async i => {
      const label = `R${round}P${i}`
      const time = Date.now()
      const result = await engine(source(label))
      assert.ok(result.success && result.pdf.startsWith('JVBERi0'))
      assert.deepEqual(result.log.match(/MARCA:R\d+P\d/g),[`MARCA:${label}`])
      samples.push(Date.now()-time)
    }))
    peak = Math.max(peak,process.memoryUsage().rss)
    for (const dir of dirs) assert.deepEqual(await readdir(dir),[])
    if (!round) {
      for (const path of marks) await assert.rejects(stat(path),{code:'ENOENT'})
      console.log('Tras interrumpir el host y llenar un disco: ambos recuperados y perfiles sin marcas previas.')
    }
  }
  samples.sort((a,b)=>a-b)
  const after = await Promise.all(dirs.map(used))
  assert.equal(count,samples.length)
  console.log({ trabajos:samples.length, segundos:(Date.now()-start)/1000,
    cpuMotorMsPorTrabajo:Math.round(ticks/10000/count), picoMotorMiB:Math.round(maxMemory/2**20),
    medianaMs:samples[60], p95Ms:samples[113], rssInicialMiB:Math.round(initial/2**20),
    rssMaxHostMiB:Math.round(peak/2**20), rssFinalMiB:Math.round(process.memoryUsage().rss/2**20),
    cambioKiB:after.map((n,i)=>(n-before[i])/1024) })
}
