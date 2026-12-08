import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Paquete babel-spanish de TeX Live (LPPL 1.3 o posterior).
// Se guarda junto a BusyTeX y queda fuera de Git.
const source = 'https://ctan.math.washington.edu/tex-archive/systems/texlive/tlnet/archive/babel-spanish.r79461.tar.xz'
const sha256 = '58b92ff26bc27683adbb19a1805a6a6c2e06594f5aa4c80170b92b0ff7c10b74'
const destination = fileURLToPath(new URL('../public/core/busytex/lang/', import.meta.url))
const files = ['spanish.ldf', 'romanidx.sty']

async function prepare() {
  try {
    const installed = await Promise.all(files.map(file => readFile(join(destination, file))))
    if (installed.every(content => content.length > 0)) {
      console.log('✓ Babel-Spanish ya está preparado')
      return
    }
  } catch {
    // Falta alguno de los archivos; se vuelven a descargar ambos.
  }

  console.log('Descargando Babel-Spanish desde el archivo de TeX Live...')
  const response = await fetch(source)
  if (!response.ok) throw new Error(`No se pudo descargar Babel-Spanish: HTTP ${response.status}`)
  const archive = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(archive).digest('hex') !== sha256) {
    throw new Error('El archivo descargado de Babel-Spanish no coincide con la versión esperada')
  }

  const extracted = files.map(file => execFileSync(
    'tar', ['-xOf', '-', `tex/generic/babel-spanish/${file}`],
    { input: archive, maxBuffer: 1024 * 1024 },
  ))
  await mkdir(destination, { recursive: true })
  await Promise.all(files.map((file, index) => writeFile(join(destination, file), extracted[index])))
  console.log('✓ Babel-Spanish preparado para compilar sin conexión externa')
}

prepare().catch(error => {
  console.error(error)
  process.exitCode = 1
})
