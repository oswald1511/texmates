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

async function getCompiler(): Promise<Compiler> {
  if (!compilerPromise) {
    compilerPromise = (async () => {
      // Cargar el motor y sus recursos solo al pulsar Compilar por primera vez.
      const { BusyTexRunner, PdfLatex } = await import('texlyre-busytex')
      const runner = new BusyTexRunner({
        busytexBasePath: '/core/busytex',
        preloadDataPackages: ['/core/busytex/texlive-basic.js'],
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

function prepareDownloads(
  files: { path: string; contents: string }[],
  mainFile: string,
  { onDownload, signal }: CompileOptions,
) {
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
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
      } else if (data.ready) {
        stop()
        resolve()
      } else if (typeof data.loaded === 'number' && typeof data.total === 'number') {
        onDownload?.({ loaded: data.loaded, total: data.total })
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
    const support = await Promise.all(['spanish.ldf', 'romanidx.sty'].map(async file => {
      const response = await fetch(`/core/busytex/lang/${file}`)
      if (!response.ok) {
        throw new Error('Falta el soporte de español. Ejecutá npm run preparar:busytex --prefix cliente.')
      }
      return { path: file, content: await response.text() }
    }))
    additionalFiles.push(...support.filter(({ path }) => !files[path]))
  }

  if (isTestClient) {
    const sources = [{ path: mainFile, contents: input }, ...additionalFiles.map(({ path, content }) => ({
      path, contents: content,
    }))]
    await prepareDownloads(sources, mainFile, options)
  }
  options.signal?.throwIfAborted()
  const compiler = await getCompiler()
  options.signal?.throwIfAborted()
  options.onCompilerReady?.()

  return compiler.compile({
    input,
    mainTexPath: mainFile,
    additionalFiles,
    bibtex: /\\bibliography\s*\{/.test(files[mainFile] ?? '')
      && Object.keys(files).some(path => path.endsWith('.bib')),
    rerun: true,
  })
}
