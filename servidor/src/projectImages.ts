import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'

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

const writing = new Set<string>()

export async function projectImage(req: IncomingMessage, res: ServerResponse, directory: string, name?: string) {
  const end = (status: number) => { res.writeHead(status).end() }
  if (name) {
    if (!imageName.test(name)) return end(404)
    const path = join(directory, name)
    try {
      if (req.method === 'DELETE') {
        await unlink(path)
        return end(204)
      }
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
  if (writing.has(directory)) return end(409)
  writing.add(directory)
  try {
    await mkdir(directory, { recursive: true })
    const names = await readdir(directory)
    const sizes = await Promise.all(names.map(async file => (await stat(join(directory, file))).size))
    if (names.length >= 250 || sizes.reduce((sum, n) => sum + n, size) > 25_000_000) return end(413)
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    const ext = format(bytes)
    if (!ext || req.headers['content-type'] !== (ext === 'png' ? 'image/png' : 'image/jpeg')) return end(415)
    const id = `${randomBytes(16).toString('hex')}.${ext}`
    await writeFile(join(directory, id), bytes, { flag: 'wx', mode: 0o600 })
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }))
  } finally {
    writing.delete(directory)
  }
}
