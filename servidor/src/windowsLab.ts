import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, open, lstat, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { LatexEngine } from './latexEngine.js'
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

// Solo para el laboratorio local con dos VHDX ya montados.
export function createWindowsLab(config: string, origin: string): LatexEngine {
  const { root, pwsh, units, sids } = JSON.parse(config)
  if (process.platform !== 'win32' || !['http://127.0.0.1:4192','http://127.0.0.1:4193'].includes(origin) ||
      !process.env.TEXMATES_DATA_DIR || process.env.TEXMATES_COMPILER_KEY ||
      !Array.isArray(units) || !Array.isArray(sids) || units.length !== 2 || sids.length !== 2 ||
      new Set([root, ...units]).size !== 3 || new Set(sids).size !== 2 ||
      ![root, ...units].every(d => /^[D-Z]:$/.test(d)) || !sids.every(s => /^S-1-15-2-[0-9-]+$/.test(s)) ||
      typeof pwsh !== 'string' || !/^[a-z]:\\.*\\pwsh\.exe$/i.test(pwsh)) {
    throw new Error('Configuración del laboratorio inválida')
  }
  const free = [0, 1]
  return withPackages(root, pwsh, async files => {
    if (!validWindowsPaths(Object.keys(files))) return { success: false, log: 'Ruta no admitida en Windows.' }
    const slot = free.pop()
    if (slot === undefined) throw new Error('Sin disco disponible')
    let folder
    try {
      folder = await mkdtemp(`${units[slot]}\\job\\tm-`)
      for (const [name, data] of Object.entries(files)) {
        const target = join(folder, name)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, data, { flag: 'wx' })
      }
      const { stdout } = await run(pwsh, ['-NoProfile', '-NonInteractive', '-File', script,
        root, folder, sids[slot]], { windowsHide: true, timeout: 70_000 })
      const status = stdout.trim()
      if (!['ok','latex-error','bib-error'].includes(status)) throw new Error('Respuesta inesperada')
      const log = (await output(join(folder, status === 'bib-error' ? 'main.blg' : 'main.log'), 1_000_000)).toString()
      if (status !== 'ok') return { success: false, log }
      const pdf = await output(join(folder, 'main.pdf'), 25_000_001)
      if (pdf.length > 25_000_000 || pdf.toString('ascii', 0, 5) !== '%PDF-') {
        return { success: false, log: 'PDF inválido o demasiado grande.' }
      }
      return { success: true, log, pdf: pdf.toString('base64') }
    } finally {
      if (folder) await rm(folder, { recursive: true, force: true, maxRetries: 3 })
      free.push(slot)
    }
  })
}
