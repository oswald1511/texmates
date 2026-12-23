import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, copyFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const motor = resolve(process.argv[2])
const manifest = process.argv[3]
const tex = join(motor,'tex')
const dist = join(tex,'texmf-dist')
const variable = join(tex,'texmf-var')
const bin = join(tex,'bin/windows')
const tmp = join(motor,'descargas')
const packages = JSON.parse(readFileSync(manifest,'utf8'))
const git = 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/PortableGit-2.56.1.2-64-bit.7z.exe'
const mirrors = ['ctan.math.illinois.edu','mirrors.ibiblio.org/CTAN','ftp.fau.de/ctan']
const system = join(process.env.SystemRoot,'System32')
const env = {SystemRoot:process.env.SystemRoot,PATH:system,TEMP:tmp,TMP:tmp,USERPROFILE:tmp}
const tar = (archive,path,...files) => execFileSync(join(system,'tar.exe'),
  ['-xf',archive,'-C',path,...files],{env,cwd:tmp,windowsHide:true,timeout:90000})
const make = path => mkdirSync(path,{recursive:true})
for (const path of [tmp,bin,dist,variable,join(tex,'texmf-local'),join(tex,'texmf-config'),join(tex,'tlpkg/gpg')]) make(path)

async function download({name,size,hash}) {
  const file = join(tmp,name === '7zr' ? '7zr.exe' : name+'.archive')
  const urls = name === '7zr' ? ['https://github.com/ip7z/7zip/releases/download/26.06/7zr.exe'] :
    name === 'git' ? [git,git] : mirrors.map(host=>`https://${host}/systems/texlive/tlnet/archive/${name}.tar.xz`)
  const valid = data => (!size || size === data.length) &&
    createHash(hash.length === 64 ? 'sha256' : 'sha512').update(data).digest('hex') === hash
  if (existsSync(file) && valid(readFileSync(file))) return
  for (const url of urls) {
    try {
      const response = await fetch(url,{signal:AbortSignal.timeout(180000)})
      if (!response.ok) continue
      const data = await response.bytes()
      if (!valid(data)) continue
      writeFileSync(file,data)
      return
    } catch { /* probar otro espejo con la misma huella */ }
  }
  throw Error(`No se pudo descargar y verificar ${name}`)
}

function index(path) {
  const rows = ['% ls-R -- filename database for kpathsea; do not change this line.']
  const paths = new Map()
  function walk(dir) {
    const entries = readdirSync(join(path,dir),{withFileTypes:true})
    rows.push('',(dir === './' ? dir : dir.slice(0,-1))+':',...entries.map(e=>e.name))
    for (const entry of entries) {
      if (entry.isDirectory()) walk(dir+entry.name+'/')
      else paths.set(entry.name,join(path,dir,entry.name))
    }
  }
  walk('./')
  writeFileSync(join(path,'ls-R'),rows.join('\n')+'\n')
  return paths
}

async function build() {
  const queue = [{name:'7zr',hash:'e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc'},
    {name:'git',hash:'61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391'},...packages]
  await Promise.all(Array.from({length:5},async () => {
    while (queue.length) await download(queue.shift())
  }))
  const verify = join(motor,'verify')
  make(verify)
  const libs = ['assuan-9','gpg-error-0','intl-8','iconv-2','2.0','bz2-1','gcrypt-20','npth-0','z','gcc_s-seh-1','winpthread-1']
  execFileSync(join(tmp,'7zr.exe'),['x','-y','-o'+verify,'git.archive','usr\\bin\\gpgv.exe',...libs.map(n=>`usr\\bin\\msys-${n}.dll`)],
    {env,cwd:tmp,windowsHide:true,timeout:90000})
  execFileSync(join(verify,'usr/bin/gpgv.exe'),['--version'],{env,cwd:tmp,windowsHide:true})
  const unpack = join(tmp,'base')
  make(unpack)
  for (const p of packages) tar(join(tmp,p.name+'.archive'),p.relocated ? dist : unpack)
  const {cpSync} = await import('node:fs')
  cpSync(join(unpack,'texmf-dist'),dist,{recursive:true})
  copyFileSync(join(unpack,'tlpkg/gpg/pubring.gpg'),join(tex,'tlpkg/gpg/pubring.gpg'))
  for (const file of readdirSync(join(unpack,'bin/windows'))) {
    if (/^(?:pdflatex|pdftex|bibtex|pdftoppm)\.exe$|\.dll$/i.test(file)) copyFileSync(join(unpack,'bin/windows',file),join(bin,file))
  }
  writeFileSync(join(tex,'texmf.cnf'),`TEXMFLOCAL = $SELFAUTOPARENT/texmf-local
TEXMFHOME = $TEXMFLOCAL
TEXMFVAR = $TEXMFSYSVAR
TEXMFCONFIG = $TEXMFSYSCONFIG
shell_escape = f
`)
  const paths = index(dist)
  const files = readdirSync(dist,{recursive:true}).map(file=>' texmf-dist/'+file.replaceAll('\\','/'))
  writeFileSync(join(tex,'tlpkg/texlive.tlpdb'),['depend release/2026',...packages.map(p=>'name '+p.name),...files].join('\n')+'\n')
  const maps = 'ps2pk35 cm-super-t1 cm-super-t2a cm-super-t2b cm-super-t2c cm-super-ts1 cm-super-x2 cm cmextra cmtext-bsr-interpolated cyrillic latxfont symbols charter dummy-space euler fpls lm mathpple pazo usy utopia uzd'
  const mapDir = join(variable,'fonts/map/pdftex/updmap')
  make(mapDir)
  writeFileSync(join(mapDir,'pdftex.map'),maps.split(' ').map(n=>readFileSync(paths.get(n+'.map') ?? n+'.map','latin1')).join('\n'),'latin1')
  const fmt = join(variable,'web2c/pdftex')
  make(fmt)
  const languages = join(variable,'tex/generic/config')
  make(languages)
  writeFileSync(join(languages,'language.dat'),`english hyphen.tex
=usenglish
=USenglish
=american
dumylang dumyhyph.tex
nohyphenation zerohyph.tex
ukenglish loadhyph-en-gb.tex
=british
=UKenglish
usenglishmax loadhyph-en-us.tex
`)
  index(variable)
  execFileSync(join(bin,'pdftex.exe'),['-ini','-no-shell-escape','-halt-on-error','-jobname=pdflatex','-progname=pdflatex','-translate-file=cp227.tcx','*pdflatex.ini'],
    {env,cwd:fmt,windowsHide:true,timeout:90000})
  rmSync(join(fmt,'pdflatex.log'),{force:true})
  index(variable)
  rmSync(tmp,{recursive:true})
}
await build().catch(error => {
  writeFileSync(join(motor,'fallo-motor.txt'),error.message.slice(0,600))
  process.exit(1)
})
