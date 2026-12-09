import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.ldf': 'text/plain; charset=utf-8',
  '.sty': 'text/plain; charset=utf-8',
}

type Asset = { path: string; size: number; etag: string }

async function indexAssets(directory: string, assets: Map<string, Asset>, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = join(directory, entry.name)
    const url = `${prefix}/${encodeURIComponent(entry.name)}`
    if (entry.isDirectory()) await indexAssets(path, assets, url)
    else if (entry.isFile()) {
      const info = await stat(path)
      assets.set(url, { path, size: info.size, etag: `"${info.size}-${info.mtimeMs}"` })
    }
  }
}

export async function createTestFrontend(directory: string, hasSession: (request: IncomingMessage) => boolean) {
  const assets = new Map<string, Asset>()
  await indexAssets(directory, assets)
  const index = assets.get('/index.html')
  if (!index) throw new Error('Falta el cliente de prueba compilado. Ejecutá .\\iniciar.ps1 -Prueba.')

  return async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false
    const path = (request.url ?? '').split('?', 1)[0]
    const isDocument = /^\/doc\/[A-Za-z0-9_-]+$/.test(path)
    const asset = path === '/' || isDocument ? index : assets.get(path)
    if (!asset) return false
    if (path.startsWith('/core/busytex/') && !hasSession(request)) {
      response.writeHead(403, { 'Cache-Control': 'no-store' }).end()
      return true
    }

    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'private, no-cache')
    response.setHeader('ETag', asset.etag)
    if (request.headers['if-none-match'] === asset.etag) {
      response.writeHead(304).end()
      return true
    }
    response.writeHead(200, {
      'Content-Type': contentTypes[extname(asset.path)] ?? 'application/octet-stream',
      'Content-Length': asset.size,
    })
    if (request.method === 'HEAD') response.end()
    else await pipeline(createReadStream(asset.path), response)
    return true
  }
}
