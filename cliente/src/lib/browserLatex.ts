import type { CompileResult } from 'texlyre-busytex'
import { isTestClient } from './webSocketUrl'

type Compiler = import('texlyre-busytex').PdfLatex
type ProjectFile = { path: string; content: string | Uint8Array }
type DownloadProgress = { loaded: number; total: number }
type CompileOptions = {
  onCompilerReady?: () => void
  onDownload?: (progress: DownloadProgress) => void
  signal?: AbortSignal
}

let compilerPromise: Promise<Compiler> | null = null
let compact = isTestClient
let runner: import('texlyre-busytex').BusyTexRunner | undefined
let reportProgress: CompileOptions['onDownload']
const supportFiles = new Map<string, Promise<Uint8Array>>()

function loadSupport(resource: string) {
  const cached = supportFiles.get(resource)
  if (cached) return cached
  const request = fetch(`/core/busytex/${resource}`).then(async response => {
    if (!response.ok) throw new Error(`No se pudo cargar ${resource} (HTTP ${response.status}).`)
    // El resolver de BusyTeX reconoce los .sty binarios por el nombre del archivo.
    return new Uint8Array(await response.arrayBuffer())
  }).catch(error => {
    supportFiles.delete(resource)
    throw error
  })
  supportFiles.set(resource, request)
  return request
}

async function getCompiler(files: ProjectFile[], mainFile: string, options: CompileOptions): Promise<Compiler> {
  if (!compilerPromise) {
    compilerPromise = (async () => {
      // Cargar el motor y sus recursos solo al pulsar Compilar por primera vez.
      const { BusyTexRunner, PdfLatex } = await import('texlyre-busytex')
      const pdfPackage = ['/core/busytex/texlive-pdf.js']
      let packages = pdfPackage
      if (!compact) {
        packages = isTestClient
          ? await resolvePackages(files.map(({ path, content }) => ({ path, contents: content })), mainFile, options)
          : ['/core/busytex/texlive-basic.js']
      }
      options.signal?.throwIfAborted()
      runner = new BusyTexRunner({
        busytexBasePath: '/core/busytex',
        preloadDataPackages: packages,
        onDownloadProgress: ({ loaded, total }) => {
          if (total > 1) reportProgress?.({ loaded, total })
        },
        catalogDataPackages: compact ? pdfPackage : [
          '/core/busytex/texlive-basic.js',
          '/core/busytex/texlive-recommended.js',
        ],
      })
      try {
        await runner.initialize(true)
        return new PdfLatex(runner)
      } catch (error) {
        runner.terminate()
        runner = undefined
        throw error
      }
    })()
  }

  try {
    return await compilerPromise
  } catch (error) {
    compilerPromise = null
    throw error
  }
}

function resolvePackages(
  files: { path: string; contents: string | Uint8Array }[],
  mainFile: string,
  { onDownload, signal }: CompileOptions,
) {
  signal?.throwIfAborted()
  return new Promise<string[]>((resolve, reject) => {
    const worker = new Worker('/core/busytex/busytex_worker.js')
    const stop = () => {
      worker.terminate()
      signal?.removeEventListener('abort', abort)
    }
    const abort = () => {
      stop()
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
    worker.onmessage = ({ data }) => {
      if (data.error) {
        stop()
        reject(new Error(data.error))
      } else if (data.packages) {
        stop()
        resolve(data.packages)
      }
    }
    worker.onerror = () => {
      stop()
      reject(new Error('No se pudo iniciar la descarga de los recursos de LaTeX.'))
    }
    onDownload?.({ loaded: 0, total: 0 })
    worker.postMessage({ prepare: true, mainFile, files })
  })
}

export async function compileProject(
  files: Record<string, string | Uint8Array>,
  mainFile: string,
  options: CompileOptions = {},
): Promise<CompileResult> {
  reportProgress = options.onDownload
  try {
    return await runCompiler(files, mainFile, options)
  } finally {
    reportProgress = undefined
  }
}

async function runCompiler(
  files: Record<string, string | Uint8Array>,
  mainFile: string,
  options: CompileOptions,
): Promise<CompileResult> {
  const input = files[mainFile]
  if (typeof input !== 'string') throw new Error('Falta el archivo principal main.tex.')
  const additionalFiles: ProjectFile[] = Object.entries(files)
    .filter(([path]) => path !== mainFile)
    .map(([path, content]) => ({ path, content }))

  const resources = new Set<string>()
  const sources = Object.values(files).filter(file => typeof file === 'string').join('\n')
  for (const [, opts = '', names] of sources.matchAll(/\\usepackage\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/g)) {
    const packages = names.split(',').map(name => name.trim())
    if (packages.includes('babel') && opts.split(',').some(option => option.trim() === 'spanish')) {
      resources.add('lang/spanish.ldf')
      resources.add('lang/romanidx.sty')
    }
    if (packages.includes('booktabs')) resources.add('styles/booktabs.sty')
    if (packages.includes('fontenc') && opts.split(',').some(option => option.trim() === 'T1')) {
      resources.add('fonts/cm-super-t1.enc')
      resources.add('fonts/cm-super-ts1.enc')
      // Texto, títulos, negritas y cursivas de las clases estándar.
      for (const face of ['sfrm', 'sfbx', 'sfti']) {
        for (const size of ['0900', '1000', '1095', '1200', '1440', '1728', '2074']) {
          resources.add(`fonts/${face}${size}.pfb`)
        }
      }
    }
    if (packages.includes('xcolor')) {
      resources.add('styles/xcolor.sty')
      resources.add('styles/svgnam.def')
      resources.add('styles/x11nam.def')
    }
  }
  options.signal?.throwIfAborted()
  // El paquete compacto es fijo; solo el resolver completo necesita leer
  // los archivos de soporte antes de elegir qué descargar.
  const earlyCompiler = compact ? getCompiler([], mainFile, options) : undefined
  const support = Promise.all([...resources].map(async resource => {
    const path = resource.split('/')[1]
    if (!(path in files)) additionalFiles.push({ path, content: await loadSupport(resource) })
  }))

  const [ready] = await Promise.all([earlyCompiler, support])
  options.signal?.throwIfAborted()
  const compiler = ready ?? await getCompiler([{ path: mainFile, content: input }, ...additionalFiles], mainFile, options)
  options.signal?.throwIfAborted()
  options.onCompilerReady?.()

  const compile = () => compiler.compile({
    input,
    mainTexPath: mainFile,
    additionalFiles,
    bibtex: /\\bibliography\s*\{/.test(sources)
      && Object.keys(files).some(path => path.endsWith('.bib')),
    rerun: true,
  })
  try {
    let result = await compile()
    // Las variantes menos frecuentes se cargan solo si pdfTeX las pide.
    for (let retry = 0; !result.success && retry < 8; retry++) {
      const font = result.log.match(/\(file (sf[a-z]+\d{4}\.pfb)\): cannot open/i)?.[1]
      if (!font || additionalFiles.some(file => file.path === font)) break
      additionalFiles.push({ path: font, content: await loadSupport(`fonts/${font}`) })
      result = await compile()
    }
    // Si faltan archivos, reintentar una sola vez con los catálogos completos.
    // Los errores de sintaxis de LaTeX no deben provocar otra descarga.
    if (compact && !result.success && /File [`'][^'\n]+['`] not found|cannot open (?:type 1 font|encoding) file|Font .*? not loadable/i.test(result.log)) {
      options.signal?.throwIfAborted()
      runner?.terminate()
      runner = undefined
      compilerPromise = null
      compact = false
      return runCompiler(files, mainFile, options)
    }
    return result
  } catch (error) {
    // Un worker que falló al agregar un paquete no se puede reutilizar.
    runner?.terminate()
    runner = undefined
    compilerPromise = null
    throw error
  }
}
