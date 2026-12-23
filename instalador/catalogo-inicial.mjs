// Generar únicamente durante el empaquetado, desde un catálogo firmado.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const [source,output] = process.argv.slice(2)
const cache = join(process.env.LOCALAPPDATA,'TexmatesNativeTest','texlive-cache')
const key = join(source,'tlpkg/gpg/pubring.gpg')
const id = (await readFile(join(cache,'current'),'utf8')).trim()
if (!/^[a-f0-9]{128}$/.test(id)) throw Error('Índice incorrecto')
const db = join(cache,id+'.index','texlive.tlpdb')
execFileSync(join(process.env.ProgramFiles,'Git/usr/bin/gpgv.exe'),
  ['--keyring',key.replaceAll('\\','/'),db+'.sha512.asc',db+'.sha512'])
const bytes = await readFile(db)
if (createHash('sha512').update(bytes).digest('hex') !== id ||
    (await readFile(db+'.sha512','utf8')).trim() !== id+'  texlive.tlpdb' ||
    !/^depend release\/2026$/m.test(bytes.toString())) throw Error('Catálogo incorrecto')
const local = await readFile(join(source,'tlpkg/texlive.tlpdb'),'utf8')
const wanted = new Set([...local.matchAll(/^name (\S+)$/gm)].map(m=>m[1]))
const packages = []
for (const block of bytes.toString().split(/\r?\n\r?\n/)) {
  const name = /^name ([a-zA-Z0-9_.-]+)$/m.exec(block)?.[1]
  if (!wanted.has(name)) continue
  if (name.endsWith('.windows') && !['kpathsea','pdftex','bibtex','latex-bin','wintools','luatex'].includes(name.split('.')[0])) continue
  const hash = /^containerchecksum ([a-f0-9]{128})$/m.exec(block)?.[1]
  const size = Number(/^containersize (\d+)$/m.exec(block)?.[1])
  if (!size || !hash || !/^ (?:RELOC\/|texmf-dist\/|tlpkg\/gpg\/pubring.gpg|bin\/windows\/)/m.test(block)) continue
  packages.push({name,hash,size,relocated:/^relocated 1$/m.test(block)})
}
if (packages.length < 80) throw Error('Selección incompleta')
await writeFile(output,JSON.stringify(packages))
