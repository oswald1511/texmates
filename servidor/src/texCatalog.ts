import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { LatexEngine, LatexFiles } from './latexEngine.js'

const run = promisify(execFile)
const mirror = 'https://ctan.math.illinois.edu/systems/texlive/tlnet'
const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const digest = (bytes: Buffer) => createHash('sha512').update(bytes).digest('hex')
type Pack = { name: string; size: number; hash: string; deps: string[]; paths: string[] }

export function catalog(text: string) {
  const packs = new Map<string, Pack>()
  const owners = new Map<string, string | null>()
  for (const block of text.split(/\r?\n\r?\n/)) {
    const name = /^name ([A-Za-z0-9][A-Za-z0-9._+-]*)$/m.exec(block)?.[1]
    const hash = /^containerchecksum ([0-9a-f]{128})$/m.exec(block)?.[1]
    const size = Number(/^containersize (\d+)$/m.exec(block)?.[1])
    if (!name || name.endsWith('-dev') || !hash || !size || !/^category Package$/m.test(block) ||
        !/^relocated 1$/m.test(block) || /^(execute|postaction) /m.test(block)) continue
    const files = /^runfiles .*\r?\n((?: [^\n]+\n?)+)/m.exec(block)?.[1]
    if (!files) continue
    const paths = files.trimEnd().split(/\r?\n/).map(line => line.replace(/^ RELOC\//, ''))
    if (!paths.every(p => /^(tex|bibtex|fonts)\/[\w.+/-]+$/.test(p) &&
      !p.includes('..') && !/\.(exe|dll|bat|cmd|ps1|com|vbs|pl|py|sh)$/i.test(p))) continue
    const deps = Array.from(block.matchAll(/^depend (\S+)$/gm), m => m[1])
    packs.set(name, { name, hash, size, paths, deps })
    for (const path of paths) {
      const file = path.split('/').pop()!
      owners.set(file, owners.has(file) && owners.get(file) !== name ? null : name)
    }
  }
  return { packs, owners }
}

export function requests(files: LatexFiles) {
  const names = new Set<string>()
  for (const value of Object.values(files)) {
    if (typeof value !== 'string') continue
    const source = value.replace(/(?<!\\)%[^\n]*/g, '')
    for (const m of source.matchAll(/\\(usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g)) {
      for (const item of m[2].split(',')) {
        const file = item.trim() + (/class/i.test(m[1]) ? '.cls' : '.sty')
        if (!Object.hasOwn(files, file)) names.add(file)
      }
    }
  }
  return names
}

export function budget(confirm: (bytes: number, names: string[]) => Promise<boolean>) {
  let total = 0
  return async (pending: Pack[]) => {
    const next = total + pending.reduce((n, p) => n + p.size, 0)
    if (next > 100_000_000 && !await confirm(next, pending.map(p => p.name))) {
      throw new Error('Descarga cancelada por el anfitrión.')
    }
    total = next
  }
}

async function download(path: string, target: string, limit: number) {
  await run(join(system, 'curl.exe'), ['-q', '-fsS', '--max-time', '120', '--max-filesize',
    String(limit), '-o', target, `${mirror}/${path}`], { windowsHide: true })
}

async function load(root: string, cache: string, local: string) {
  const base = join(root, 'tex', 'tlpkg')
  const db = 'texlive.tlpdb'
  await mkdir(cache, { recursive: true })
  async function verify(dir: string) {
    const path = join(dir, db)
    const key = join(base, 'gpg', 'pubring.gpg').replace(/\\/g, '/').replace(/^([A-Z]):/, (_, d) => '/' + d.toLowerCase())
    await run(join(process.env.ProgramFiles!, 'Git/usr/bin/gpgv.exe'),
      ['--keyring', key, path + '.sha512.asc', path + '.sha512'], { windowsHide: true })
    const bytes = await readFile(path)
    if ((await readFile(path + '.sha512','utf8')).trim() !== digest(bytes) + '  ' + db) throw Error()
    const release = /^depend release\/\d+$/m.exec(local)?.[0]
    if (!release || !bytes.toString().split('\n').includes(release)) throw Error()
    return { ...catalog(bytes.toString()), installed: new Set(Array.from(local.matchAll(/^name (\S+)$/gm), m => m[1])) }
  }
  try { return await verify(cache) } catch {
    const dir = await mkdtemp(join(cache, 'index-'))
    try {
      for (const ext of ['.sha512','.sha512.asc','']) {
        await download('tlpkg/' + db + ext, join(dir, db + ext), ext ? 8192 : 50_000_000)
      }
      const result = await verify(dir)
      for (const ext of ['.sha512','.sha512.asc','']) await rename(join(dir, db + ext), join(cache, db + ext))
      return result
    } finally { await rm(dir, { recursive: true, force: true }) }
  }
}

export function withPackages(root: string, pwsh: string, engine: LatexEngine): LatexEngine {
  const cache = join(process.env.LOCALAPPDATA!, 'Texmates', 'texlive-cache')
  let local: string
  let available: Set<string>
  let index: Awaited<ReturnType<typeof load>> | undefined
  let queue = Promise.resolve()
  return async files => {
    const reserve = budget(async (bytes, names) => {
      const message = `Texmates: ${(bytes / 1e6).toFixed(3)} MB acumulados. ¿Descargar ${names.slice(0,8).join(', ')}?`
      const { stdout } = await run(pwsh, ['-NoProfile','-NonInteractive','-Command',
        `(New-Object -ComObject WScript.Shell).Popup($env:TM_CONFIRM,120,'Texmates',292)`],
      { env: { ...process.env, TM_CONFIRM: message }, windowsHide: true, timeout: 125000 })
      return stdout.trim() === '6'
    })
    async function install(names: Iterable<string>) {
      local ??= await readFile(join(root,'tex','tlpkg','texlive.tlpdb'), 'utf8')
      available ??= new Set(Array.from(local.matchAll(/^ texmf-dist\/(?:tex|bibtex|fonts)\/.*\/([^/\s]+)$/gm), m => m[1]))
      const needed = [...names].filter(file => !available.has(file))
      if (!needed.length) return 0
      const db = index ??= await load(root, cache, local)
      const pending = new Map<string, Pack>()
      function add(name: string) {
        if (db.installed.has(name) || pending.has(name)) return
        const pack = db.packs.get(name)
        if (!pack || pending.size >= 100) throw Error('Dependencia incompatible: ' + name)
        pending.set(name, pack)
        pack.deps.forEach(add)
      }
      for (const file of needed) {
        const name = db.owners.get(file)
        if (name) add(name)
      }
      const missing: Pack[] = []
      for (const p of pending.values()) {
        const bytes = await readFile(join(cache,p.hash)).catch(() => null)
        if (!bytes || digest(bytes) !== p.hash) missing.push(p)
      }
      if (missing.length) await reserve(missing)
      for (const p of pending.values()) {
        const dir = await mkdtemp(join(cache,'pkg-'))
        try {
          const archive = join(cache,p.hash)
          if (missing.includes(p)) {
            console.log(`Descargando ${p.name} (${p.size} bytes)`)
            await download(`archive/${p.name}.tar.xz`, join(dir,'download'), p.size)
            const bytes = await readFile(join(dir,'download'))
            if (bytes.length !== p.size || digest(bytes) !== p.hash) throw Error('Paquete no verificado.')
            await rename(join(dir,'download'), archive)
          }
          await run(join(system,'tar.exe'), ['-xf',archive,'-C',dir], { windowsHide:true, timeout:30000 })
          for (const path of p.paths) {
            const target = join(root,'tex','texmf-local',path)
            await mkdir(dirname(target), { recursive:true })
            await copyFile(join(dir,path),target)
          }
          db.installed.add(p.name)
          for (const path of p.paths) available.add(path.split('/').pop()!)
          console.log('Disponible:',p.name)
        } finally { await rm(dir,{recursive:true,force:true}) }
      }
      return pending.size
    }
    function prepare(names: Iterable<string>) {
      const task = queue.then(() => install(names))
      queue = task.then(() => {}, () => {})
      return task
    }
    let needed: Iterable<string> = requests(files)
    let previous
    for (let attempt = 0; ; attempt++) {
      try {
        const count = await prepare(needed)
        if (!count && previous) return previous
      } catch (e) {
        const message = e instanceof Error ? e.message : ''
        return { success:false, log: '! ' + (/^(Descarga cancelada|Dependencia incompatible)/.test(message)
          ? message : 'No se pudieron preparar los paquetes. Revisá el catálogo y la conexión del host.') }
      }
      const result = await engine(files)
      if (result.success || attempt >= 4) return result
      const file = /LaTeX Error: File [`']([\w.+-]+)' not found/.exec(result.log)?.[1]
      if (!file) return result
      previous = result
      needed = [file]
    }
  }
}
