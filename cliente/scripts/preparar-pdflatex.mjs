// Conservar el cargador de BusyTeX, pero dejar los bloques sin comprimir
// para que Brotli pueda aprovechar repeticiones entre archivos.
import lz4 from 'lz4js'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { brotliCompress, brotliDecompressSync, constants } from 'node:zlib'

const base = new URL('../public/core/busytex/', import.meta.url)
const source = await readFile(new URL('texlive-basic.js', base), 'utf8')
const data = await readFile(new URL('texlive-basic.data', base))
const metadata = source.match(/loadPackage\((\{"files":.*\})\);/)?.[1]
const blocks = source.match(/var compressedData = (\{.*\})/)?.[1]
if (!metadata || !blocks) throw new Error('Formato desconocido de texlive-basic.js')

const manifest = JSON.parse(metadata)
const original = JSON.parse(blocks)
const chunkSize = (data.length - original.cachedOffset) / original.cachedChunks.length
const uuid = bytes => `sha256-${createHash('sha256').update(bytes).digest('hex')}`
if (chunkSize !== 2048 || uuid(data) !== manifest.package_uuid) {
  throw new Error('El índice no coincide con los datos de texlive-basic.')
}

function include(path) {
  if (!path.startsWith('/texlive/texmf-dist/')) return !path.endsWith('.dat')
  const file = path.slice('/texlive/texmf-dist/'.length)
  return /^(ls-R$|web2c\/|texmf-config\/|bibtex\/|makeindex\/)/.test(file)
    || /^texmf-var\/(ls-R$|tex\/|web2c\/pdftex\/pdflatex\.fmt$|fonts\/map\/pdftex\/updmap\/pdftex\.map$)/.test(file)
    || /^fonts\/(enc\/dvips\/(base|tetex)\/|tfm\/(jknappen\/ec|public\/(amsfonts|cm|latex-fonts|pdftex))\/|type1\/public\/(amsfonts|pdftex)\/)/.test(file)
    || /^tex\/latex\/(?!texfindpkg\/|latex-lab\/|fontinst\/)/.test(file)
    || /^tex\/generic\/(?!hyph-utf8\/|unicode-data\/|context\/|.*hyph\/)/.test(file)
}

// Los límites de un archivo pueden caer en medio de un bloque compartido.
// Copiar cada bloque una única vez y trasladar ambos extremos por igual.
const files = manifest.files.filter(file => include(file.filename)).sort((a, b) => a.start - b.start)
const packed = { ...original, offsets: [], sizes: [], successes: [], cachedOffset: 0 }
const parts = []
let last = -1
for (const file of files) {
  const first = Math.floor(file.start / chunkSize)
  const end = Math.ceil(file.end / chunkSize)
  if (first < last) throw new Error(`Rango superpuesto en ${file.filename}`)
  const shift = (first - packed.offsets.length + Number(first === last)) * chunkSize
  for (let index = Math.max(last + 1, first); index < end; index++) {
    const offset = original.offsets[index]
    const size = original.sizes[index]
    if (!(size > 0 && offset + size <= original.cachedOffset)) throw new Error('Bloque LZ4 inválido')
    const block = Buffer.alloc(chunkSize)
    const length = original.successes[index]
      ? lz4.decompressBlock(data, block, offset, size, 0)
      : data.copy(block, 0, offset, offset + size)
    if (length !== Math.min(chunkSize, manifest.files.at(-1).end - index * chunkSize)) {
      throw new Error(`Longitud de bloque incorrecta: ${index}`)
    }
    parts.push(block)
    packed.offsets.push(packed.cachedOffset)
    packed.sizes.push(chunkSize)
    packed.successes.push(0)
    packed.cachedOffset += chunkSize
    last = index
  }
  file.start -= shift
  file.end -= shift
}
parts.push(Buffer.alloc(chunkSize * packed.cachedChunks.length))
const output = Buffer.concat(parts)
const compact = { ...manifest, files, remote_package_size: output.length, package_uuid: uuid(output) }
const loader = source.replace(metadata, () => JSON.stringify(compact))
  .replace(blocks, () => JSON.stringify(packed))
  .replaceAll('texlive-basic.data', 'texlive-pdf.data')
await writeFile(new URL('texlive-pdf.data', base), output)
await writeFile(new URL('texlive-pdf.js', base), loader)
console.log(`pdfLaTeX: ${files.length} archivos, ${(output.length / 1048576).toFixed(1)} MiB antes de Brotli.`)

// En pdfLaTeX la segunda pasada ya produce el PDF definitivo si no quedan
// avisos de referencias pendientes. Conservar las pasadas extra si las pide TeX.
const pipeline = await readFile(new URL('busytex_pipeline.js', base), 'utf8')
const optimized = pipeline
  .replace('nonfinal: pdftex_nonfinal, final: pdftex_final', 'nonfinal: pdftex_final, final: pdftex_final')
  .replace('const error_messages = is_last_pass ?', 'const error_messages = cmd === final_cmd ?')
  .replace("'rerunfilecheck',", "'Package rerunfilecheck Warning:',")
  .replace('Uint8Array.from(Module.HEAPU8.slice(0, this.mem_header_size))', 'Module.HEAPU8.slice(0, this.mem_header_size)')
  .replace('HEAP32.slice(this.mem_header_size / 4)', 'HEAP32.subarray(this.mem_header_size / 4)')
if (!optimized.includes('nonfinal: pdftex_final') || !optimized.includes('const error_messages = cmd === final_cmd ?')) {
  throw new Error('Revisar las pasadas de pdfLaTeX en la nueva versión de BusyTeX.')
}
await writeFile(new URL('busytex_pipeline_pdf.js', base), optimized)

// La calidad máxima es cara: pagarla solo cuando cambia el motor o el paquete.
async function precompress(name, bytes) {
  const target = new URL(`${name}.pre.br`, base)
  try {
    const cached = await readFile(target)
    if (brotliDecompressSync(cached, { maxOutputLength: bytes.length }).equals(bytes)) return
  } catch {
    // Primera preparación o caché interrumpida.
  }
  console.log(`Comprimiendo ${name} por única vez para esta versión...`)
  const compressed = await promisify(brotliCompress)(bytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  })
  await writeFile(target, compressed)
}
await Promise.all([
  precompress('busytex.wasm', await readFile(new URL('busytex.wasm', base))),
  precompress('texlive-pdf.data', output),
])
