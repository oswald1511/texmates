import type { CompileResult } from 'texlyre-busytex'
import { isTestClient } from './webSocketUrl'

type Compiler = import('texlyre-busytex').PdfLatex
type DownloadProgress = { loaded: number; total: number }
type CompileOptions = {
  onCompilerReady?: () => void
  onDownload?: (progress: DownloadProgress) => void
  signal?: AbortSignal
}

let compilerPromise: Promise<Compiler> | null = null
let runner: import('texlyre-busytex').BusyTexRunner | undefined
let reportProgress: CompileOptions['onDownload']
let spanishSupport: Promise<{ path: string; content: string }[]> | undefined

async function getCompiler(files: Record<string, string>, mainFile: string, options: CompileOptions): Promise<Compiler> {
  if (!compilerPromise) {
    compilerPromise = (async () => {
      // Cargar el motor y sus recursos solo al pulsar Compilar por primera vez.
      const { BusyTexRunner, PdfLatex } = await import('texlyre-busytex')
      const packages = isTestClient
        ? await resolvePackages(Object.entries(files).map(([path, contents]) => ({ path, contents })), mainFile, options)
        : ['/core/busytex/texlive-basic.js']
      options.signal?.throwIfAborted()
      runner = new BusyTexRunner({
        busytexBasePath: '/core/busytex',
        preloadDataPackages: packages,
        onDownloadProgress: ({ loaded, total }) => {
          if (total > 1) reportProgress?.({ loaded, total })
        },
        catalogDataPackages: [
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
  files: { path: string; contents: string }[],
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
  files: Record<string, string>,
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
  files: Record<string, string>,
  mainFile: string,
  options: CompileOptions,
): Promise<CompileResult> {
  const input = files[mainFile] ?? ''
  const additionalFiles = Object.entries(files)
    .filter(([path]) => path !== mainFile)
    .map(([path, content]) => ({ path, content }))

  const spanishBabel = /\\usepackage\s*\[([^\]]*)\]\s*\{babel\}/g
  if (
    !files['spanish.ldf']
    && [...(files[mainFile] ?? '').matchAll(spanishBabel)]
      .some(([, options]) => options.split(',').some(option => option.trim() === 'spanish'))
  ) {
    spanishSupport ??= Promise.all(['spanish.ldf', 'romanidx.sty'].map(async file => {
      const response = await fetch(`/core/busytex/lang/${file}`)
      if (!response.ok) {
        throw new Error('Falta el soporte de español. Ejecutá npm run preparar:busytex --prefix cliente.')
      }
      return { path: file, content: await response.text() }
    })).catch(error => {
      spanishSupport = undefined
      throw error
    })
    const support = await spanishSupport
    additionalFiles.push(...support.filter(({ path }) => !files[path]))
  }

  options.signal?.throwIfAborted()
  const compiler = await getCompiler(files, mainFile, options)
  options.signal?.throwIfAborted()
  options.onCompilerReady?.()

  return compiler.compile({
    input,
    mainTexPath: mainFile,
    additionalFiles,
    bibtex: /\\bibliography\s*\{/.test(files[mainFile] ?? '')
      && Object.keys(files).some(path => path.endsWith('.bib')),
    rerun: true,
  }).catch(error => {
    // Un worker que falló al agregar un paquete no se puede reutilizar.
    runner?.terminate()
    runner = undefined
    compilerPromise = null
    throw error
  })
}
