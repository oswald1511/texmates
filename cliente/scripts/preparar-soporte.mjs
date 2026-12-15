import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Archivos originales de TeX Live. Se guardan junto a BusyTeX, fuera de Git.
const packages = [
  {
    name: 'babel-spanish.r79461', folder: 'lang', prefix: 'tex/generic/babel-spanish',
    files: ['spanish.ldf', 'romanidx.sty'],
    sha256: '58b92ff26bc27683adbb19a1805a6a6c2e06594f5aa4c80170b92b0ff7c10b74',
  },
  {
    name: 'booktabs.r77682', folder: 'styles', prefix: 'tex/latex/booktabs',
    files: ['booktabs.sty'],
    sha256: 'a5a9ed5c865f6aad4cd197f189f796f87b272bf9e0ebd2851debca2eef5fb613',
  },
  {
    name: 'xcolor.r77682', folder: 'styles', prefix: 'tex/latex/xcolor',
    files: ['xcolor.sty', 'svgnam.def', 'x11nam.def'],
    sha256: '081d28d119901fca408b82a4c12862ed829e45f14a8678034ef02f8ecfd5da54',
  },
  {
    name: 'cm-super.r15878', folder: 'fonts',
    sha256: '70867904e38451ab1a11ba4677dd5891914f128170b53fac26d3e9dca9d326e4',
  },
]

async function prepare({ name, folder, prefix, files, sha256 }) {
  const source = `https://ctan.math.washington.edu/tex-archive/systems/texlive/tlnet/archive/${name}.tar.xz`
  const destination = fileURLToPath(new URL(`../public/core/busytex/${folder}/`, import.meta.url))
  const installedFiles = files ?? ['cm-super-t1.enc', 'sfrm1200.pfb']
  try {
    const installed = await Promise.all(installedFiles.map(file => readFile(join(destination, file))))
    if (installed.every(content => content.length > 0)) {
      console.log(`✓ ${name} ya está preparado`)
      return
    }
  } catch {
    // Falta algún archivo; se vuelve a descargar el paquete.
  }

  console.log(`Descargando ${name} desde el archivo de TeX Live...`)
  const response = await fetch(source)
  if (!response.ok) throw new Error(`No se pudo descargar ${name}: HTTP ${response.status}`)
  const archive = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(archive).digest('hex') !== sha256) {
    throw new Error(`El archivo descargado de ${name} no coincide con la versión esperada`)
  }

  await mkdir(destination, { recursive: true })
  if (!files) {
    execFileSync('tar', ['-xf', '-', '-C', destination, '--strip-components', '4',
      'fonts/enc/dvips/cm-super/*.enc', 'fonts/type1/public/cm-super/*.pfb'], { input: archive })
    return
  }
  const extracted = files.map(file => execFileSync(
    'tar', ['-xOf', '-', `${prefix}/${file}`],
    { input: archive, maxBuffer: 1024 * 1024 },
  ))
  await Promise.all(files.map((file, index) => writeFile(join(destination, file), extracted[index])))
  console.log(`✓ ${name} preparado para compilar sin conexión externa`)
}

Promise.all(packages.map(prepare)).catch(error => {
  console.error(error)
  process.exitCode = 1
})
