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
): Promise<CompileResult> {
  const compiler = await getCompiler()
  return compiler.compile({
    input: files[mainFile] ?? '',
    mainTexPath: mainFile,
    additionalFiles: Object.entries(files)
      .filter(([path]) => path !== mainFile)
      .map(([path, content]) => ({ path, content })),
    bibtex: /\\bibliography\s*\{/.test(files[mainFile] ?? '')
      && Object.keys(files).some(path => path.endsWith('.bib')),
    rerun: true,
  })
}
