import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Project } from './history.js'
import { imageIds } from './projectImages.js'

// Solo se envía la versión que coincide con el editor al pulsar Compilar.
// El cliente no elige rutas en disco ni provee archivos al proceso SSH.
function snapshot(doc: Project) {
  const files: Record<string, string> = Object.create(null)
  const images = imageIds(doc)
  const manifest: string[][] = []
  function add(path: string, kind: string, value: string) {
    if (typeof path !== 'string' || typeof value !== 'string' || path.length > 240 ||
      path.split('/').some(part => !part || part === '.' || part === '..' || part.trim() !== part) ||
      /[\\:*?"<>|\x00-\x1f]/.test(path) || Object.hasOwn(files, path) ||
      !(kind === 'image' ? /\.(png|jpe?g)$/i : /\.(tex|bib|sty|cls|txt|bst|def|cfg)$/i).test(path)) {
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

function run(key: string, files: Record<string, string>) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile('ssh.exe', [
      '-F', 'none', '-T', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5',
      '-o', `UserKnownHostsFile="${key.replaceAll('\\', '/')}.hosts"`,
      '-i', key, 'compiler@192.168.247.2',
    ], { windowsHide: true, timeout: 36_000, maxBuffer: 40_000_000 }, (error, stdout) => {
      if (error) return reject(error)
      try {
        const result = JSON.parse(stdout)
        if (typeof result.success !== 'boolean' || typeof result.log !== 'string' ||
          (result.success && (typeof result.pdf !== 'string' || !result.pdf.startsWith('JVBERi0')))) {
          throw new Error('Respuesta inválida')
        }
        resolve(stdout)
      } catch (err) { reject(err) }
    })
    child.stdin!.on('error', () => child.kill())
    child.stdin!.end(JSON.stringify(files))
  })
}

export function createCompiler(key: string) {
  const projects = new Map<string, { hash: string; result: Promise<string | number> }>()
  const waiting: Array<() => void> = []
  let active = 0
  async function compile(hash: string, directory: string, current: () => Project, authorized: () => boolean) {
    let acquired = false
    try {
      let version
      for (let attempt = 0; attempt < 9; attempt++) {
        if (!authorized()) return 403
        try { version = snapshot(current()) } catch { return 422 }
        if (version.hash === hash) break
        await delay(150)
      }
      if (!version || version.hash !== hash) return 409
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
        version.files[path] = bytes.toString('base64')
      }
      return await run(key, version.files)
    } catch {
      return 503
    } finally {
      if (acquired) {
        const next = waiting.shift()
        if (next) next()
        else active--
      }
    }
  }

  return async (id: string, hash: string, directory: string, current: () => Project,
    authorized: () => boolean, res: ServerResponse) => {
    // Varios colaboradores pueden esperar el mismo PDF, nunca el de otro proyecto.
    let job = projects.get(id)
    if (job && job.hash !== hash) return res.writeHead(429).end()
    if (!job) {
      if (projects.size >= 10) return res.writeHead(429).end()
      const result = compile(hash, directory, current, authorized).finally(() => projects.delete(id))
      job = { hash, result }
      projects.set(id, job)
    }
    const output = await job.result
    if (res.destroyed) return
    if (!authorized()) return res.writeHead(403).end()
    if (typeof output === 'number') return res.writeHead(output).end()
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' }).end(output)
  }
}
