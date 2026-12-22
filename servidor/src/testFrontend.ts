import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { constants, createBrotliCompress } from 'node:zlib'

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.ldf': 'text/plain; charset=utf-8',
  '.sty': 'text/plain; charset=utf-8',
}

type Representation = { path: string; size: number; etag: string }
type Asset = Representation & { brotli?: Representation }
const busyTeXPath = '/core/busytex/'
const compressedFiles = [
  'busytex.wasm', 'busytex.js', 'texlive-pdf.data', 'texlive-pdf.js',
  'texlive-basic.data', 'texlive-basic.js', 'texlive-recommended.data', 'texlive-recommended.js',
]

async function indexAssets(directory: string, assets: Map<string, Asset>, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name.endsWith('.br')) continue
    const path = join(directory, entry.name)
    const url = `${prefix}/${encodeURIComponent(entry.name)}`
    if (entry.isDirectory()) await indexAssets(path, assets, url)
    else if (entry.isFile()) {
      const info = await stat(path)
      assets.set(url, { path, size: info.size, etag: `"${info.size}-${info.mtimeMs}"` })
    }
  }
}

async function compress(asset: Asset) {
  const prepared = `${asset.path}.pre.br`
  const info = await stat(prepared).catch(() => undefined)
  if (info?.isFile() && info.size > 0) {
    const id = createHash('sha256').update(await readFile(asset.path)).digest('hex')
    asset.etag = `"${id}"`
    asset.brotli = { path: prepared, size: info.size, etag: `"${id}-pre-br"` }
    return
  }
  const path = `${asset.path}.br`
  const hash = createHash('sha256')
  const checksum = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk)
      done(null, chunk)
    },
  })
  await pipeline(
    createReadStream(asset.path),
    checksum,
    createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
    createWriteStream(path),
  )
  const id = hash.digest('hex')
  asset.etag = `"${id}"`
  asset.brotli = { path, size: (await stat(path)).size, etag: `"${id}-br"` }
}

function acceptsBrotli(header = '') {
  return header.split(',').some(item => {
    const [encoding, ...parameters] = item.trim().toLowerCase().split(';')
    return encoding.trim() === 'br' && !parameters.some(value => /^q\s*=\s*0(?:\.0*)?$/.test(value.trim()))
  })
}

async function prepareBusyTex(assets: Map<string,Asset>) {
  const worker = assets.get(`${busyTeXPath}busytex_worker.js`)
  const pdfPipeline = assets.get(`${busyTeXPath}busytex_pipeline_pdf.js`)
  if (pdfPipeline) assets.set(`${busyTeXPath}busytex_pipeline.js`, pdfPipeline)
  const downloadWorker = assets.get('/busytex-prueba-worker.js')
  if (!worker || !downloadWorker) throw new Error('Faltan los workers de BusyTeX en el cliente de prueba')
  assets.set(`${busyTeXPath}busytex-worker-original.js`, worker)
  assets.set(`${busyTeXPath}busytex_worker.js`, downloadWorker)
  assets.delete('/busytex-prueba-worker.js')

  if (!process.env.TEXMATES_DATA_DIR) console.log('Preparando recursos comprimidos de BusyTeX para la instancia de prueba...')
  await Promise.all(compressedFiles.map(name => {
    const asset = assets.get(`${busyTeXPath}${name}`)
    if (!asset) throw new Error(`Falta el recurso de BusyTeX ${name}`)
    return compress(asset)
  }))
}

export async function createTestFrontend(directory: string, hasSession: (request: IncomingMessage) => boolean) {
  const assets = new Map<string, Asset>()
  await indexAssets(directory, assets)
  const index = assets.get('/index.html')
  if (!index) throw new Error('Falta el cliente de prueba compilado. Ejecutá .\\iniciar.ps1 -Prueba.')
  if (!(process.env.TEXMATES_WINDOWS_LAB && process.env.TEXMATES_NATIVE_TEST === '1')) {
    await prepareBusyTex(assets)
    await Promise.all([...assets.entries()]
      .filter(([url, asset]) => url.startsWith('/assets/') && asset.size > 32_768 && /\.(m?js|wasm)$/.test(url))
      .map(([, asset]) => compress(asset)))
  }

  return async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false
    const path = (request.url ?? '').split('?', 1)[0]
    const isDocument = /^\/doc\/[A-Za-z0-9_-]+$/.test(path)
    const asset = path === '/' || isDocument ? index : assets.get(path)
    if (!asset) return false
    if (path.startsWith(busyTeXPath) && !hasSession(request)) {
      response.writeHead(403, { 'Cache-Control': 'no-store' }).end()
      return true
    }

    response.setHeader('X-Content-Type-Options', 'nosniff')
    // Los archivos generados por Vite llevan el hash en la URL.
    response.setHeader('Cache-Control', /^\/assets\/[^/]+[.-][\w-]{8}\.(?:m?js|css|wasm)$/.test(path)
      ? 'private, max-age=31536000, immutable'
      : 'private, no-cache')
    const compressed = acceptsBrotli(request.headers['accept-encoding']) ? asset.brotli : undefined
    const representation = compressed ?? asset
    if (asset.brotli) response.setHeader('Vary', 'Accept-Encoding')
    response.setHeader('ETag', representation.etag)
    if (request.headers['if-none-match'] === representation.etag) {
      response.writeHead(304).end()
      return true
    }
    if (compressed) {
      response.setHeader('Content-Encoding', 'br')
      response.setHeader('X-Uncompressed-Length', asset.size)
    }
    response.writeHead(200, {
      'Content-Type': contentTypes[extname(asset.path)] ?? 'application/octet-stream',
      'Content-Length': representation.size,
    })
    if (request.method === 'HEAD') response.end()
    else await pipeline(createReadStream(representation.path), response)
    return true
  }
}
