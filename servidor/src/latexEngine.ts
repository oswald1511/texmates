// Las rutas son relativas al proyecto. El texto es UTF-8 y las imágenes, bytes.
// Cada motor se ocupa de su transporte y del aislamiento del trabajo.
export type LatexFiles = Readonly<Record<string, string | Uint8Array>>
export type LatexResult =
  | { success: true; log: string; pdf: string } // PDF en base64
  | { success: false; log: string }

export type LatexEngine = {
  (files: LatexFiles, progress?: (message: string) => void, environmentChanged?: () => void): Promise<LatexResult>
  convertFigure?: (pdf: Buffer) => Promise<Buffer>
  packageUsage?: () => Promise<{ bytes: number; limit: number }>
}
