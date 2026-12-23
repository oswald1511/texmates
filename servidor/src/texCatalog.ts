import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { LatexEngine, LatexFiles } from './latexEngine.js'

const run = promisify(execFile)
const mirror = 'https://ctan.math.illinois.edu/systems/texlive/tlnet'
const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const digest = (bytes: Buffer) => createHash('sha512').update(bytes).digest('hex')
type Pack = { name: string; size: number; hash: string; deps: string[]; paths: string[]; expanded: number }
const day = 86_400_000
const archiveName = /^[a-f0-9]{128}$/
const maps = /^execute addMixedMap cm-super-(?:t1|t2[abc]|ts1|x2)\.map$/

export function storageLimit(value = process.env.TEXMATES_PACKAGE_MB) {
  const mb = Number(value ?? 2000)
  if (!Number.isSafeInteger(mb) || mb < 1 || mb > 100000) throw Error('TEXMATES_PACKAGE_MB inválido')
  return mb * 1_000_000
}

export function catalog(text: string) {
  const packs = new Map<string, Pack>()
  const owners = new Map<string, string | null>()
  for (const block of text.split(/\r?\n\r?\n/)) {
    const name = /^name ([A-Za-z0-9][A-Za-z0-9._+-]*)$/m.exec(block)?.[1]
    const hash = /^containerchecksum ([0-9a-f]{128})$/m.exec(block)?.[1]
    const size = Number(/^containersize (\d+)$/m.exec(block)?.[1])
    if (!name || name.endsWith('-dev') || !hash || !Number.isSafeInteger(size) || size <= 0 ||
        !/^category Package$/m.test(block) || !/^relocated 1$/m.test(block)) continue
    const actions = block.match(/^(?:execute|postaction) .+$/gm) ?? []
    if (actions.some(line => name !== 'cm-super' || !maps.test(line))) continue
    const files = /^runfiles .*\r?\n((?: [^\n]+\n?)+)/m.exec(block)?.[1]
    if (!files) continue
    const paths = files.trimEnd().split(/\r?\n/).map(line => line.replace(/^ RELOC\//, ''))
      .filter(path => name !== 'cm-super' || !path.startsWith('dvips/'))
    if (!paths.length || !paths.every(p => /^(tex|bibtex|fonts)\/[\w.+/-]+$/.test(p) &&
      !p.includes('..') && !p.split('/').some(part => !part || part.endsWith('.') ||
        /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) &&
      !/\.(exe|dll|bat|cmd|ps1|com|vbs|pl|py|sh|msi|scr|jar|js|hta|lnk|sys)$/i.test(p))) continue
    const expanded = Number(/^runfiles size=(\d+)/m.exec(block)?.[1]) * 4096
    if (!Number.isSafeInteger(expanded) || expanded <= 0) continue
    const deps = Array.from(block.matchAll(/^depend (\S+)$/gm), m => m[1])
    packs.set(name, { name, hash, size, paths, deps, expanded })
    for (const path of paths) {
      const file = path.split('/').pop()!
      owners.set(file, owners.has(file) && owners.get(file) !== name ? null : name)
    }
  }
  return { packs, owners }
}

export function requests(files: LatexFiles) {
  const names = new Set<string>()
  const wrappers = new Map<string,string>()
  const sources: string[] = []
  for (const value of Object.values(files)) {
    if (typeof value !== 'string') continue
    const source = value.replace(/(?<!\\)%[^\n]*/g, '')
    sources.push(source)
    // Solo envoltorios literales de un argumento. Nunca ejecutar macros en el host.
    for (const m of source.matchAll(/\\(?:re)?newcommand\s*\{\\([a-zA-Z]+)\}\s*\[1\]\s*\{\s*(?:\\stepcounter\{\w+\}\s*)?\\IfFileExists\s*\{#1\.(sty|cls)\}/g)) {
      wrappers.set(m[1],m[2])
    }
  }
  for (const source of sources) {
    for (const m of source.matchAll(/\\([a-zA-Z]+)\s*\{([\w.+-]+)\}/g)) {
      const ext = wrappers.get(m[1])
      const file = ext ? `${m[2]}.${ext}` : m[1] === 'IfFileExists' ? m[2] : ''
      if (/\.(sty|cls|def|fd|tfm|pfb|enc)$/.test(file) && !Object.hasOwn(files,file)) names.add(file)
    }
    for (const m of source.matchAll(/\\(usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g)) {
      for (const item of m[2].split(',')) {
        const file = item.trim() + (/class/i.test(m[1]) ? '.cls' : '.sty')
        if (/^[\w.+-]+\.(sty|cls)$/.test(file) && !Object.hasOwn(files, file)) names.add(file)
      }
    }
  }
  return names
}

export function diagnostics(log: string) {
  const needed = new Set<string>()
  for (const m of log.matchAll(/(?:^FALTA:\s*|LaTeX Error: File [`'])([\w.+-]+\.(?:sty|cls|def|fd|tfm|pfb|enc))(?:' not found|\s*$)/gm)) needed.add(m[1])
  for (const m of log.matchAll(/Font ([\w.-]+) at \d+ not found/g)) {
    if (/^(ec|tc)[a-z]{2}\d{4}$/.test(m[1])) needed.add('cm-super-t1.enc')
    else needed.add(`${m[1]}.tfm`)
  }
  return needed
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
  if (process.env.TEXMATES_OFFLINE === '1') throw Error('Sin conexión: falta un paquete en la caché.')
  await run(join(system, 'curl.exe'), ['-q', '-fsS', '--max-time', '120', '--max-filesize',
    String(limit), '-o', target, `${mirror}/${path}`], { windowsHide: true })
}

async function load(root: string, cache: string, local: string, progress: (message:string) => void) {
  const base = join(root, 'tex', 'tlpkg')
  const db = 'texlive.tlpdb'
  await mkdir(cache, { recursive: true })
  async function verify(dir: string) {
    const path = join(dir, db)
    const portable = process.env.TEXMATES_WINDOWS_LAB && process.env.TEXMATES_NATIVE_TEST === '1'
    const absolute = join(base, 'gpg', 'pubring.gpg').replace(/\\/g, '/')
    const key = portable ? './pubring.gpg' : absolute.replace(/^([A-Z]):/, (_, d) => '/' + d.toLowerCase())
    const verifier = portable
      ? join(root,'verify','usr','bin','gpgv.exe') : join(process.env.ProgramFiles!, 'Git/usr/bin/gpgv.exe')
    await run(verifier,
      ['--keyring', key, path + '.sha512.asc', path + '.sha512'],
      { windowsHide: true, cwd: portable ? join(base,'gpg') : undefined })
    const bytes = await readFile(path)
    if ((await readFile(path + '.sha512','utf8')).trim() !== digest(bytes) + '  ' + db) throw Error()
    const release = /^depend release\/\d+$/m.exec(local)?.[0]
    if (!release || !bytes.toString().split('\n').includes(release)) throw Error()
    const text = bytes.toString()
    return { ...catalog(text), hash: digest(bytes), revision: Number(/^depend revision\/(\d+)/m.exec(text)?.[1]),
      installed: new Set(Array.from(local.matchAll(/^name (\S+)$/gm), m => m[1])) }
  }
  const pointer = join(cache,'current')
  const current = await readFile(pointer,'utf8').catch(() => '')
  const previous = archiveName.test(current) ? join(cache,current + '.index') : cache
  let result = await verify(previous).catch(() => undefined)
  let checked = (await stat(pointer).catch(() => null))?.mtimeMs ?? 0
  if (!result || Date.now() - checked >= day || checked > Date.now()) {
    const dir = await mkdtemp(join(cache, 'index-'))
    try {
      progress('Verificando el catálogo de TeX Live…')
      await download('tlpkg/' + db + '.sha512',join(dir,db + '.sha512'),8192)
      if (!result || (await readFile(join(dir,db + '.sha512'),'utf8')).trim() !== result.hash + '  ' + db) {
        await download('tlpkg/' + db + '.sha512.asc',join(dir,db + '.sha512.asc'),8192)
        await download('tlpkg/' + db,join(dir,db),50_000_000)
        const fresh = await verify(dir)
        if (!fresh.revision || (result && fresh.revision < result.revision)) throw Error('Índice anterior')
        const dest = join(cache, fresh.hash + '.index')
        await mkdir(dest,{recursive:true})
        for (const ext of ['.sha512','.sha512.asc','']) await rename(join(dir,db + ext), join(dest,db + ext))
        result = fresh
      } else if (previous === cache) {
        const dest = join(cache, result.hash + '.index')
        await mkdir(dest,{recursive:true})
        for (const ext of ['.sha512','.sha512.asc','']) await copyFile(join(cache,db + ext),join(dest,db + ext))
      }
      await writeFile(join(dir,'current'), result.hash)
      await rename(join(dir,'current'),pointer)
      checked = Date.now()
    } catch (error) {
      if (!result) throw error
      checked = Date.now() - day + 900_000
    } finally { await rm(dir, { recursive: true, force: true }) }
  }
  // Conservar versiones descargadas usando únicamente metadatos firmados.
  const entries = await readdir(cache)
  const cached = new Set(entries.filter(name => archiveName.test(name)))
  for (const entry of entries.filter(name => /^[a-f0-9]{128}\.index$/.test(name) || name === db)) {
    if (entry === result.hash + '.index') continue
    if (entry === db && (await readFile(join(cache,db+'.sha512'),'utf8').catch(()=>'' )).startsWith(result.hash)) continue
    const old = await verify(entry === db ? cache : join(cache,entry)).catch(() => undefined)
    if (!old || old.hash === result.hash) continue
    let used = false
    for (const pack of old.packs.values()) {
      if (!cached.has(pack.hash) || cached.has(result.packs.get(pack.name)?.hash ?? '')) continue
      result.packs.set(pack.name,pack)
      for (const path of pack.paths) {
        const file = path.split('/').pop()!
        if (!result.owners.has(file)) result.owners.set(file,pack.name)
      }
      used = true
    }
    if (!used && entry !== db && entry !== current + '.index') {
      for (const ext of ['.sha512','.sha512.asc','']) await rm(join(cache,entry,db+ext),{force:true})
    }
  }
  return { ...result, checked }
}

export function withPackages(root: string, pwsh: string, engine: LatexEngine, extras?: string): LatexEngine {
  const localTree = join(extras ?? root, 'tex', 'texmf-local')
  const cache = join(process.env.LOCALAPPDATA!, process.env.TEXMATES_NATIVE_TEST === '1' ? 'TexmatesNativeTest' : 'Texmates', 'texlive-cache')
  const limit = storageLimit()
  const installed = new Set<string>()
  let expanded = 0
  let local: string
  let available: Set<string>
  let index: Awaited<ReturnType<typeof load>> | undefined
  let nextCheck = 0
  let queue = Promise.resolve()
  const compile: LatexEngine = async (files, progress = () => {}, environmentChanged = () => {}) => {
    const reserve = budget(async (bytes, names) => {
      progress('Esperando autorización del anfitrión…')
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
      if (!needed.length && !index && Date.now() >= nextCheck) {
        // Si ya hay un índice, actualizarlo al volver a usar el editor.
        // Un proyecto autocontenido debe funcionar incluso sin catálogo.
        const info = await stat(join(cache,'current')).catch(() => null)
        const now = Date.now()
        nextCheck = info ? info.mtimeMs + day : now + day
        if (nextCheck <= now || nextCheck > now + day) {
          nextCheck = now + 900_000
          index = await load(root,cache,local,progress).catch(() => undefined)
        }
      }
      if (!needed.length && (!index || Date.now() - index.checked < day)) return 0
      if (!index || Date.now() - index.checked >= day) {
        try { index = await load(root,cache,local,progress) }
        catch (error) {
          if (!needed.length) return 0
          throw error
        }
      }
      const db = index
      const pending = new Map<string, Pack>()
      function add(name: string) {
        if (db.installed.has(name) || installed.has(name) || pending.has(name)) return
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
      if (!pending.size) return 0
      let projected = (await packageUsage()).bytes
      for (const p of pending.values()) {
        projected += p.expanded
        const bytes = await readFile(join(cache,p.hash)).catch(() => null)
        if (!bytes || digest(bytes) !== p.hash) {
          missing.push(p)
          projected += p.size - (bytes?.length ?? 0)
        }
      }
      if (projected > limit) throw Error(`Límite de paquetes (${limit / 1e6} MB) superado. Revisá la caché del host.`)
      if (missing.length) await reserve(missing)
      for (const p of pending.values()) {
        const dir = await mkdtemp(join(cache,'pkg-'))
        try {
          const archive = join(cache,p.hash)
          if (missing.includes(p)) {
            progress(`Descargando ${p.name} (${(p.size/1e6).toFixed(2)} MB)…`)
            console.log(`Descargando ${p.name} (${p.size} bytes)`)
            await download(`archive/${p.name}.tar.xz`, join(dir,'download'), p.size)
            const bytes = await readFile(join(dir,'download'))
            if (bytes.length !== p.size || digest(bytes) !== p.hash) throw Error('Paquete no verificado.')
            await rename(join(dir,'download'), archive)
          }
          progress(`Preparando ${p.name}…`)
          await run(join(system,'tar.exe'), ['-xf',archive,'-C',dir], { windowsHide:true, timeout:30000 })
          environmentChanged()
          for (const path of p.paths) {
            const target = join(localTree,path)
            await mkdir(dirname(target), { recursive:true })
            await copyFile(join(dir,path),target)
          }
          if (p.name === 'cm-super') {
            const mapPath = 'fonts/map/pdftex/updmap/pdftex.map'
            const baseMap = join(root,'tex','texmf-var',mapPath)
            const map = extras ? join(localTree,mapPath) : baseMap
            const original = await readFile(baseMap,'utf8')
            await mkdir(dirname(map),{recursive:true})
            const lines = [original]
            for (const path of p.paths.filter(path => /^fonts\/map\/dvips\/cm-super\/cm-super-(t1|ts1)\.map$/.test(path))) {
              lines.push(await readFile(join(dir,path),'utf8'))
            }
            if (lines.length !== 3) throw Error('Mapas de fuentes incompletos')
            await writeFile(map + '.tmp', lines.join('\n'))
            await rename(map + '.tmp',map)
          }
          expanded += p.expanded
          installed.add(p.name)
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
    progress('Comprobando los paquetes del documento…')
    let previous
    for (let attempt = 0; ; attempt++) {
      try {
        const count = await prepare(needed)
        if (!count && previous) return previous
      } catch (e) {
        const message = e instanceof Error ? e.message : ''
        return { success:false, log: '! ' + (/^(Descarga cancelada|Dependencia incompatible|Límite de paquetes|Sin conexión)/.test(message)
          ? message : 'No se pudieron preparar los paquetes. Revisá el catálogo y la conexión del host.') }
      }
      progress(attempt ? 'Volviendo a compilar con los paquetes instalados…' : 'Generando el PDF…')
      const result = await engine(files)
      if (attempt >= 4) return result
      const missing = diagnostics(result.log)
      if (!missing.size) return result
      previous = result
      needed = missing
    }
  }
  async function packageUsage() {
    let bytes = expanded
    const entries = await readdir(cache).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    for (const file of entries) if (archiveName.test(file)) bytes += (await stat(join(cache,file))).size
    return { bytes, limit }
  }
  compile.packageUsage = packageUsage
  return compile
}
