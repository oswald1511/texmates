import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { Project } from './history.js'

const maxBytes = 5_000_000
const imageName = /^[a-f0-9]{32}\.(png|jpg)$/

function format(data: Buffer) {
  if (data.length >= 57 && data.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452'
    && data.subarray(-12).toString('hex') === '0000000049454e44ae426082'
    && data.includes(Buffer.from('IDAT')) && data.readUInt32BE(16) && data.readUInt32BE(20)) return 'png'
  if (data.length > 32 && data.subarray(0, 3).toString('hex') === 'ffd8ff'
    && data.readUInt16BE(data.length - 2) === 0xffd9 && data.includes(Buffer.from([255, 218]))
    && (data.includes(Buffer.from([255, 192])) || data.includes(Buffer.from([255, 194])))) return 'jpg'
}

export function imageIds(doc: Project) {
  return Object.keys(doc).filter(key => key.startsWith('entry:') && imageName.test(key.slice(6))
    && doc[key as `entry:${string}`]?.kind === 'image').map(key => key.slice(6))
}

// Un archivo compartido entre versiones se cuenta una vez. Las subidas aún
// pendientes de sincronización se reservan contra el espacio activo.
export async function checkImages(directory: string, active: string[], archived: Set<string>, extra = 0) {
  const names: string[] = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const current = new Set(active)
  if (active.some(id => !names.includes(id))) return false
  let live = extra, past = 0, count = extra ? 1 : 0
  for (const name of names) {
    const size = (await stat(join(directory, name))).size
    if (archived.has(name) && !current.has(name)) past += size
    else {
      live += size
      count++
    }
  }
  return count <= 250 && live <= 25_000_000 && past <= 50_000_000
}

export async function projectImage(req: IncomingMessage, res: ServerResponse, directory: string,
  active: string[], archived: Set<string>, name?: string, convertFigure?: (pdf: Buffer) => Promise<Buffer>) {
  const end = (status: number) => { res.writeHead(status).end() }
  if (name) {
    if (!imageName.test(name)) return end(404)
    const path = join(directory, name)
    try {
      if (req.method !== 'GET') return end(405)
      const bytes = await readFile(path)
      res.writeHead(200, {
        'Content-Type': name.endsWith('.png') ? 'image/png' : 'image/jpeg',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin',
      }).end(bytes)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      end(404)
    }
    return
  }
  if (req.method !== 'POST') return end(405)
  const size = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes) return end(413)
  await mkdir(directory, { recursive: true })
  const pdf = req.headers['content-type'] === 'application/pdf'
  if (pdf && !convertFigure) return end(415)
  if (!await checkImages(directory, active, archived, pdf ? 1 : size)) return end(413)
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk)
  let bytes: Buffer = Buffer.concat(chunks)
  if (bytes.length !== size) return end(400)
  if (pdf && convertFigure) {
    if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(bytes.subarray(0,10).toString('latin1')) ||
        !bytes.subarray(-1024).includes('%%EOF')) return end(415)
    try { bytes = await convertFigure(bytes) } catch { return end(422) }
    if (bytes.length > maxBytes || !await checkImages(directory,active,archived,bytes.length)) return end(413)
    if (format(bytes) !== 'png' || bytes.readUInt32BE(16) > 3508 || bytes.readUInt32BE(20) > 3508) return end(422)
  }
  const ext = format(bytes)
  if (!ext || (!pdf && req.headers['content-type'] !== (ext === 'png' ? 'image/png' : 'image/jpeg'))) return end(415)
  const id = `${randomBytes(16).toString('hex')}.${ext}`
  await writeFile(join(directory, id), bytes, { flag: 'wx', mode: 0o600 })
  res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }))
}
