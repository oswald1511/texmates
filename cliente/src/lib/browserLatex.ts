import type { CompileResult } from 'texlyre-busytex'

type Compiler = import('texlyre-busytex').PdfLatex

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

export async function compileProject(
  files: Record<string, string>,
  mainFile: string,
  onCompilerReady?: () => void,
): Promise<CompileResult> {
  const compiler = await getCompiler()
  onCompilerReady?.()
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

  return compiler.compile({
    input: files[mainFile] ?? '',
    mainTexPath: mainFile,
    additionalFiles,
    bibtex: /\\bibliography\s*\{/.test(files[mainFile] ?? '')
      && Object.keys(files).some(path => path.endsWith('.bib')),
    rerun: true,
  })
}
