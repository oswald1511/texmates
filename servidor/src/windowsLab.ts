import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, open, lstat, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { LatexEngine, LatexFiles } from './latexEngine.js'
import { withPackages } from './texCatalog.js'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../compiler/editor-pass.ps1', import.meta.url))

export function validWindowsPaths(paths: string[]) {
  const names = new Set<string>()
  for (const path of paths) {
    const key = path.toLowerCase()
    if (names.has(key) || path.length > 220 || path.split('/').some(part =>
      !/^[\p{L}\p{N}_ .()-]+$/u.test(part) || /^[ .]|[ .]$/.test(part) ||
      /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(part))) return false
    names.add(key)
  }
  return paths.every(path => {
    const parts = path.toLowerCase().split('/')
    parts.pop()
    while (parts.length) {
      if (names.has(parts.join('/'))) return false
      parts.pop()
    }
    return true
  })
}

async function output(path: string, limit: number) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Salida inválida')
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(Math.min(limit, stat.size))
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) throw new Error('Salida incompleta')
      offset += bytesRead
    }
    return buffer
  } finally { await file.close() }
}

// Dos carpetas exclusivas, cada una con su propio AppContainer.
export function createWindowsLab(config: string, origin: string,
  metrics?: (cpuTicks: number, peak: number) => void): LatexEngine {
  const { root, pwsh, units, sids, profiles, session, extras } = JSON.parse(config)
  if (process.platform !== 'win32' || !['http://127.0.0.1:4192','http://127.0.0.1:4193'].includes(origin) ||
      !process.env.TEXMATES_DATA_DIR || process.env.TEXMATES_COMPILER_KEY ||
      !Array.isArray(units) || !Array.isArray(sids) || units.length !== 2 || sids.length !== 2 ||
      (extras !== undefined && (typeof extras !== 'string' || !/^[A-Z]:\\/i.test(extras) || [root,...units].includes(extras))) ||
      (process.env.TEXMATES_NATIVE_TEST === '1' && !extras) ||
      !/^[a-f0-9]{32}$/.test(session) || !Array.isArray(profiles) || profiles.length !== 2 ||
      new Set(profiles).size !== 2 || !profiles.every(n => /^Texmates\.Lab\.[a-f0-9]{32}$/.test(n)) ||
      new Set([root, ...units]).size !== 3 || new Set(sids).size !== 2 ||
      typeof root !== 'string' || !/^[A-Z]:\\/i.test(root) ||
      !units.every((d,i) => d === join(extras ?? root,`slot${i}`)) || !sids.every(s => /^S-1-15-2-[0-9-]+$/.test(s)) ||
      typeof pwsh !== 'string' || (!/^[a-z]:\\.*\\pwsh\.exe$/i.test(pwsh) &&
        pwsh.toLowerCase() !== join(process.env.SystemRoot!, 'System32','WindowsPowerShell','v1.0','powershell.exe').toLowerCase())) {
    throw new Error('Configuración del laboratorio inválida')
  }
  const free = [0, 1]
  const waiting: Array<(slot: number) => void> = []
  async function work<T>(files: LatexFiles, figure: boolean,
    collect: (folder: string, status: string) => Promise<T>): Promise<T> {
    if (waiting.length >= 4) throw new Error('Sin disco disponible')
    const slot = free.pop() ?? await new Promise<number>(resolve => waiting.push(resolve))
    let folder
    const unit = units[slot]
    const marker = `${session}-${slot}`
    const parent = `${unit}\\job`
    const launch = (path: string) => run(pwsh, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', script,
      root, path, sids[slot], profiles[slot], marker, ...(extras ? ['-Extras',extras] : []),
      ...(figure && path !== parent ? ['-Figure'] : [])],
    { windowsHide: true, timeout: 75_000 })
    async function checkDisk() {
      if (!(await lstat(unit)).isDirectory() || (await readFile(`${unit}\\texmates.slot`, 'ascii')) !== marker ||
          !(await lstat(parent)).isDirectory()) throw new Error('Disco de trabajo incorrecto')
    }
    try {
      await checkDisk()
      // Tras una interrupción, recuperar incluso un volumen que ya no permite
      // crear carpetas. Nunca copiar el proyecto nuevo junto a uno abandonado.
      if ((await readdir(parent)).length) {
        const recovery = await launch(parent)
        await checkDisk()
        if (recovery.stdout.trim() !== 'clean' || (await readdir(parent)).length) {
          throw new Error('No se pudo recuperar el disco')
        }
      }
      folder = await mkdtemp(join(parent,'tm-'))
      for (const [name, data] of Object.entries(files)) {
        const target = join(folder, name)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, data, { flag: 'wx' })
      }
      const { stdout, stderr } = await launch(folder)
      const status = stdout.trim()
      const sample = /^metrics (\d+) (\d+)$/m.exec(stderr)
      if (sample && metrics) metrics(Number(sample[1]),Number(sample[2]))
      return await collect(folder,status)
    } finally {
      try {
        if (folder) {
          await checkDisk()
          await rm(folder, { recursive: true, force: true, maxRetries: 3 })
        }
      } finally {
        const next = waiting.shift()
        if (next) next(slot)
        else free.push(slot)
      }
    }
  }
  const compile = withPackages(root, pwsh, async files => {
    if (!validWindowsPaths(Object.keys(files))) return { success: false, log: 'Ruta no admitida en Windows.' }
    return work(files,false,async (folder,status) => {
      if (!['ok','latex-error','bib-error'].includes(status)) throw new Error('Respuesta inesperada')
      const log = (await output(join(folder, status === 'bib-error' ? 'main.blg' : 'main.log'), 1_000_000)).toString()
      if (status !== 'ok') return { success: false, log }
      const pdf = await output(join(folder, 'main.pdf'), 25_000_001)
      if (pdf.length > 25_000_000 || pdf.toString('ascii', 0, 5) !== '%PDF-') {
        return { success: false, log: 'PDF inválido o demasiado grande.' }
      }
      return { success: true, log, pdf: pdf.toString('base64') }
    })
  }, extras)
  compile.convertFigure = pdf => work({ 'main.tex':'', 'figure.pdf':pdf },true,async (folder,status) => {
    if (status !== 'png') throw new Error('No se pudo convertir la figura')
    return output(join(folder,'figure.png'),5_000_001)
  })
  return compile
}
