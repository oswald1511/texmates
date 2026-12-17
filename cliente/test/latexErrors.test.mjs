import test from 'node:test'
import assert from 'node:assert/strict'
import { latexErrors } from '../src/lib/latexErrors.ts'

const files = ['main.tex', 'otro.tex']
test('pdfLaTeX remoto: omitir el resumen fatal al saltar al archivo incluido', () => {
  const log = './otro.tex:2: Undefined control sequence.\n./otro.tex:2:  ==> Fatal error occurred, no output PDF file produced!'
  assert.deepEqual(latexErrors(log, files), [
    { message: 'Undefined control sequence.', path: 'otro.tex', line: 2 },
  ])
})
test('un comando inexistente en un archivo incluido, sin duplicar pasadas', () => {
  const pass = String.raw`(./main.tex
(/texlive/texmf-dist/tex/latex/latexconfig/epstopdf-sys.cfg) (./otro.tex
! Undefined control sequence.
l.2 \inexistente
!  ==> Fatal error occurred, no output PDF file produced!
`
  assert.deepEqual(latexErrors(pass.repeat(2), files), [
    { message: 'Undefined control sequence.', path: 'otro.tex', line: 2 },
  ])
})
test('llave sin cerrar: no inventar línea para el fin de archivo', () => {
  const log = String.raw`(./main.tex
Runaway argument?
{sin cerrar \end {document}
! File ended while scanning use of \textbf .
<inserted text>
                \par
<*> main.tex`
  assert.deepEqual(latexErrors(log, files), [
    { message: 'File ended while scanning use of \\textbf .', path: 'main.tex' },
  ])
})
test('archivo faltante: asociar la línea del cierre de emergencia al error original', () => {
  const log = `(./main.tex (./otro.tex)
! LaTeX Error: File \`faltante.tex' not found.
Enter file name:
! Emergency stop.
<read *>
l.4 \\input{faltante}`
  assert.deepEqual(latexErrors(log, files), [
    { message: "LaTeX Error: File `faltante.tex' not found.", path: 'main.tex', line: 4 },
  ])
})
