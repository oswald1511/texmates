/* El servidor de prueba sirve este puente en la URL del worker de BusyTeX. */
importScripts('busytex-worker-original.js')

const runBusyTeX = self.onmessage
const fetchFromServer = self.fetch.bind(self)
const cacheName = 'texmates-busytex-prueba-v1'
const base = '/core/busytex/'
const catalogs = [`${base}texlive-basic.js`, `${base}texlive-recommended.js`]
const wasm = `${base}busytex.wasm`
const packageData = script => script.replace(/\.js$/, '.data')
const resources = new Set([wasm, `${base}texlive-pdf.data`, ...catalogs.map(packageData)])

// El resolver de BusyTeX divide por coma sin quitar espacios. Usar una copia
// solo para la detección, tanto al precargar como al resolver cada compilación.
const resolvePackages = BusytexDataPackageResolver.prototype.resolve
BusytexDataPackageResolver.prototype.resolve = function (files, mainFile, ...args) {
  const sources = files.map(file => {
    if (file.path !== mainFile || typeof file.contents !== 'string') return file
    const contents = file.contents.replace(
      /(\\usepackage(?:\[[^\]\n]*\])?\{)([^}\n]+)\}/g,
      (_, start, names) => `${start}${names.split(',').map(name => name.trim()).join(',')}}`,
    )
    return { ...file, contents }
  })
  return resolvePackages.call(this, sources, mainFile, ...args)
}

// El mismo worker que compila consume el recurso, incluso sin Cache Storage.
// Serializar los binarios evita tres descargas grandes en memoria a la vez.
let queue = Promise.resolve()
self.fetch = (input, options) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? input.href, self.location.href)
  if (url.origin === self.location.origin && resources.has(url.pathname)) {
    const pending = queue.then(() => loadResource(url.pathname))
    queue = pending.catch(error => postMessage({ exception: error.message }))
    return pending
  }
  return fetchFromServer(input, options)
}

async function loadResource(path) {
  let cache, saved
  try {
    cache = await caches.open(cacheName)
    saved = await cache.match(path)
  } catch {
    // Chrome puede bloquear el almacenamiento en modo privado.
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await download(cache, saved, path)
    } catch (error) {
      if (attempt) throw new Error(`No se pudo cargar ${path.split('/').pop()}: ${error.message}`)
    }
  }
}

async function download(cache, saved, path) {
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
    if (response.status === 304 && saved) return saved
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

    let loaded = 0, lastReport = 0
    const stream = response.body.pipeThrough(new TransformStream({
      transform(chunk, output) {
        resetTimer()
        loaded += chunk.byteLength
        const now = performance.now()
        if (now - lastReport >= 500 || loaded === total) {
          lastReport = now
          postMessage({ print: `Downloading data... (${loaded}/${total})` })
        }
        output.enqueue(chunk)
      },
    }))
    const blob = await new Response(stream).blob()
    clearTimeout(idleTimer)
    if (total && blob.size !== total) throw new Error('La descarga quedó incompleta.')
    if (cache) {
      try {
        await cache.put(path, new Response(blob, { headers }))
      } catch {
        // El binario ya está completo. No volver a pedirlo si falla el guardado.
      }
    }
    return new Response(blob, { headers })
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

  return packages
}

self.onmessage = async event => {
  if (!event.data.prepare) {
    await runBusyTeX(event)
    return
  }
  try {
    postMessage({ packages: await prepare(event.data) })
  } catch (error) {
    postMessage({ error: error?.message || 'No se pudo leer el catálogo de LaTeX.' })
  }
}
