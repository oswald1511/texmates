import { compile, CompileFailure } from 'node-tectonic'
import { mkdtemp, writeFile, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'

export interface CompileResult {
  success: boolean
  pdfBase64?: string
  error?: string
  log?: string
}

export interface CompileInput {
  files: Record<string, string>
  mainFile: string
}

/**
 * Compila un proyecto LaTeX completo a PDF usando Tectonic
 * @param input Objeto con files (mapa de archivos) y mainFile (archivo principal)
 * @returns Resultado con PDF en base64 o error
 */
export async function compileLatex(input: CompileInput): Promise<CompileResult> {
  const { files, mainFile } = input
  
  // Crear directorio temporal para la compilación
  const tempDir = await mkdtemp(join(tmpdir(), 'tectonic-'))
  
  try {
    // Escribir TODOS los archivos al directorio temporal
    // para que \input{}, \include{}, \bibliography{} funcionen
    for (const [fileName, content] of Object.entries(files)) {
      await writeFile(join(tempDir, fileName), content, 'utf-8')
    }

    const mainTexContent = files[mainFile]
    if (!mainTexContent) {
      throw new Error(`Archivo principal "${mainFile}" no encontrado`)
    }
    
    // Usar ruta absoluta para input.tex
    const inputTexPath = join(tempDir, 'input.tex')
    await writeFile(inputTexPath, mainTexContent, 'utf-8')
    
    // Compilar usando ruta absoluta a input.tex
    const result = await compile({
      texFile: inputTexPath,
      returnBuffer: true,
      args: ['--keep-intermediates', '--print'],
    })

    if (result.success && result.pdfBuffer) {
      const pdfBase64 = result.pdfBuffer.toString('base64')
      return {
        success: true,
        pdfBase64,
        log: result.stdout,
      }
    } else {
      const failureMessage = result.failure 
        ? (result.failure as CompileFailure).message 
        : 'Error desconocido en la compilación'
      return {
        success: false,
        error: failureMessage,
        log: result.stdout + '\n' + result.stderr,
      }
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error interno del servidor',
      log: '',
    }
  } finally {
    // Limpiar directorio temporal
    try {
      await rm(tempDir, { recursive: true, force: true })
    } catch {
      // Ignorar errores de limpieza
    }
  }
}