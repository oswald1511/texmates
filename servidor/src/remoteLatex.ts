import type { LatexEngine } from './latexEngine.js'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Project } from './history.js'
import { imageIds } from './projectImages.js'
import { PdfCache } from './pdfCache.js'
import { minuteLimit } from './minuteLimit.js'

// Solo se envía la versión que coincide con el editor al pulsar Compilar.
// El cliente no elige rutas en disco ni provee archivos al motor.
function snapshot(doc: Project, pdfFigures: boolean) {
  const files: Record<string, string | Uint8Array> = Object.create(null)
  const images = imageIds(doc)
  const manifest: string[][] = []
  function add(path: string, kind: string, value: string) {
    if (typeof path !== 'string' || typeof value !== 'string' || path.length > 240 ||
      path.split('/').some(part => !part || part === '.' || part === '..' || part.trim() !== part) ||
      /[\\:*?"<>|\x00-\x1f]/.test(path) || Object.hasOwn(files, path) ||
      !(kind === 'image' ? /\.(png|jpe?g)$/i.test(path) ||
        (pdfFigures && /\.pdf$/i.test(path) && !/^main\.pdf$/i.test(path) && value.endsWith('.png'))
        : /\.(tex|bib|sty|cls|txt|bst|def|cfg)$/i.test(path))) {
      throw new Error('Archivo inválido')
    }
    files[path] = value
    manifest.push([path, kind, value])
  }
  for (const [id, text] of Object.entries(doc.files)) {
    add(id === 'main.tex' ? id : doc[`entry:${id}`]?.path ?? id, 'text', text)
  }
  for (const id of images) add(doc[`entry:${id}`].path, 'image', id)
  manifest.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  const data = JSON.stringify(manifest)
  if (!Object.hasOwn(files, 'main.tex') || manifest.length > 500 || Buffer.byteLength(data) > 5_000_000) {
    throw new Error('Proyecto inválido')
  }
  return { files, manifest, hash: createHash('sha256').update(data).digest('hex') }
}

export function createCompiler(engine: LatexEngine, clock = Date.now) {
  type Output = { body: Buffer; cached: boolean } | { retry: number } | number
  const busy = new Set<string>()
  const limit = minuteLimit(12, clock)
  const projects = new Map<string, { hash: string; result: Promise<Output> }>()
  const cache = new PdfCache()
  let environment = 0
  const waiting: Array<() => void> = []
  let active = 0
  const status = new Map<string,string>()
  async function compile(id: string, hash: string, directory: string, current: () => Project, authorized: () => boolean, browser: string) {
    let acquired = false
    let reserved = false
    try {
      let version
      for (let attempt = 0; attempt < 9; attempt++) {
        if (!authorized()) return 403
        try { version = snapshot(current(), !!engine.convertFigure) } catch { return 422 }
        if (version.hash === hash) break
        // También reservar durante la espera de sincronización: un navegador
        // con versiones atrasadas no debe llenar la cola de proyectos.
        if (!reserved) {
          if (busy.has(browser)) return { retry: 0 }
          busy.add(browser)
          reserved = true
        }
        await delay(150)
      }
      if (!version || version.hash !== hash) return 409
      const cached = cache.get(id, hash)
      if (cached) return { body: cached, cached: true }
      if (!reserved && busy.has(browser)) return { retry: 0 }
      const retry = limit(browser)
      if (retry) return { retry }
      busy.add(browser)
      reserved = true
      if (active >= 2) await new Promise<void>(resume => waiting.push(resume))
      else active++
      acquired = true
      if (!authorized()) return 403
      let size = 0
      for (const [path, kind, image] of version.manifest) {
        if (kind !== 'image') continue
        // imageIds valida el identificador generado por el servidor.
        const bytes = await readFile(join(directory, image))
        size += bytes.length
        if (size > 25_000_000) return 413
        version.files[path] = bytes
      }
      let revision = environment
      const result = await engine(version.files, message => status.set(id, message), () => {
        cache.clear()
        revision = ++environment
      })
      const body = Buffer.from(JSON.stringify(result))
      if (result.success && revision === environment && authorized()) cache.put(id, hash, body)
      return { body, cached: false }
    } catch {
      return 503
    } finally {
      if (reserved) busy.delete(browser)
      if (acquired) {
        const next = waiting.shift()
        if (next) next()
        else active--
      }
    }
  }

  const submit = async (id: string, hash: string, directory: string, current: () => Project,
    authorized: () => boolean, res: ServerResponse, browser = id) => {
    // Varios colaboradores pueden esperar el mismo PDF, nunca el de otro proyecto.
    let job = projects.get(id)
    if (job && job.hash !== hash) return res.writeHead(429).end()
    if (!job) {
      if (projects.size >= 10) return res.writeHead(429).end()
      const result = compile(id, hash, directory, current, authorized, browser).finally(() => {
        projects.delete(id)
        status.delete(id)
      })
      job = { hash, result }
      projects.set(id, job)
    }
    const output = await job.result
    if (res.destroyed) return
    if (!authorized()) return res.writeHead(403).end()
    if (typeof output === 'number') return res.writeHead(output).end()
    if ('retry' in output) return res.writeHead(429, output.retry
      ? { 'Retry-After': output.retry, 'X-Texmates-Limit': 'minute' }
      : { 'X-Texmates-Limit': 'busy' }).end()
    res.writeHead(200, {
      'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff',
      'X-Texmates-Cache': output.cached ? 'HIT' : 'MISS',
    }).end(output.body)
  }
  return Object.assign(submit, {
    forget: (id: string) => cache.delete(id),
    progress: (id: string, hash: string) => projects.get(id)?.hash === hash ? status.get(id) ?? '' : '',
  })
}
