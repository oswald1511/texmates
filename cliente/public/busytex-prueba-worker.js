/* El servidor de prueba sirve este puente en la URL del worker de BusyTeX. */
importScripts('busytex-worker-original.js')

const runBusyTeX = self.onmessage
const fetchFromServer = self.fetch.bind(self)
const cacheName = 'texmates-busytex-prueba-v1'
const base = '/core/busytex/'
const catalogs = [`${base}texlive-basic.js`, `${base}texlive-recommended.js`]
const wasm = `${base}busytex.wasm`
const packageData = script => script.replace(/\.js$/, '.data')
const resources = new Set([wasm, ...catalogs.map(packageData)])

// BusyTeX lee los recursos ya preparados desde disco durante su inicialización.
self.fetch = async (input, options) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? input.href, self.location.href)
  if (url.origin === self.location.origin && resources.has(url.pathname)) {
    const cache = await caches.open(cacheName)
    const saved = await cache.match(url.href)
    if (saved) return saved
  }
  return fetchFromServer(input, options)
}

async function saveResource(cache, path, progress) {
  const saved = await cache.match(path)
  const etag = saved?.headers.get('ETag')
  const controller = new AbortController()
  let idleTimer
  function resetTimer() {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => controller.abort(new Error('La descarga dejó de avanzar. Volvé a intentar.')), 60_000)
  }

  resetTimer()
  try {
    const response = await fetchFromServer(path, {
      cache: 'no-store',
      headers: etag ? { 'If-None-Match': etag } : {},
      signal: controller.signal,
    })
    if (response.status === 304 && saved) return
    if (!response.ok || !response.body) {
      throw new Error(`No se pudo descargar ${path.split('/').pop()} (HTTP ${response.status}).`)
    }

    const headers = new Headers(response.headers)
    const total = Number(headers.get('X-Uncompressed-Length') ?? headers.get('Content-Length') ?? 0)
    // fetch ya entregó el contenido descomprimido.
    headers.delete('Content-Encoding')
    headers.delete('X-Uncompressed-Length')
    headers.delete('Vary')
    if (total) headers.set('Content-Length', String(total))
    else headers.delete('Content-Length')

    let loaded = 0
    const stream = response.body.pipeThrough(new TransformStream({
      transform(chunk, output) {
        resetTimer()
        loaded += chunk.byteLength
        progress(loaded, total)
        output.enqueue(chunk)
      },
    }))
    await cache.put(path, new Response(stream, { headers }))
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason
    throw error
  } finally {
    clearTimeout(idleTimer)
  }
}

async function prepare({ files, mainFile }) {
  const resolver = new BusytexDataPackageResolver(catalogs, BusytexPipeline.texmf_system)
  const resolved = Object.values(await resolver.resolve(files, mainFile))
  const useAll = resolved.some(info => info.source === null)
  const packages = catalogs.filter((script, index) => index === 0 || useAll
    || resolved.some(info => info.used && info.source === script))

  const cache = await caches.open(cacheName)
  const progress = new Map()
  let lastReport = 0
  await Promise.all([wasm, ...packages.map(packageData)].map(path => saveResource(cache, path, (loaded, total) => {
    progress.set(path, { loaded, total })
    const now = performance.now()
    if (now - lastReport < 500) return
    lastReport = now
    const downloads = [...progress.values()]
    postMessage({
      loaded: downloads.reduce((sum, file) => sum + file.loaded, 0),
      total: downloads.reduce((sum, file) => sum + file.total, 0),
    })
  })))
}

self.onmessage = async event => {
  if (!event.data.prepare) {
    await runBusyTeX(event)
    return
  }
  try {
    await prepare(event.data)
    postMessage({ ready: true })
  } catch (error) {
    const reason = error?.name === 'QuotaExceededError'
      ? 'El navegador no tiene espacio para guardar los recursos de LaTeX.'
      : error?.message || 'No se pudieron preparar los recursos de LaTeX.'
    postMessage({ error: reason })
  }
}
