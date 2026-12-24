import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { createCompiler } from '../dist/remoteLatex.js'
import { minuteLimit } from '../dist/minuteLimit.js'
import { PdfCache } from '../dist/pdfCache.js'
import { validWindowsPaths, createWindowsLab } from '../dist/windowsLab.js'
import { budget, catalog, requests, diagnostics, storageLimit } from '../dist/texCatalog.js'

test('resuelve condicionales, envoltorios, avisos de éxito parcial y fuentes EC', () => {
  const source = String.raw`\newcommand{\comprobar}[1]{%
    \stepcounter{total}%
    \IfFileExists{#1.sty}{\usepackage{#1}}{}}
    \comprobar{cleveref}
    \IfFileExists{otro.cls}{}{}
    % \comprobar{omitir}`
  assert.deepEqual([...requests({'main.tex':source})],['cleveref.sty','otro.cls'])
  assert.deepEqual([...diagnostics("FALTA: a.sty\nFALTA: b.cls\nFALTA: ../malo.sty\nFont ecti1200 at 600 not found")],
    ['a.sty','b.cls','cm-super-t1.enc'])
  assert.deepEqual([...diagnostics("LaTeX Error: File `a.sty' not found.")],['a.sty'])
  assert.equal(storageLimit('2000'),2_000_000_000)
  assert.throws(() => storageLimit('0'))
  assert.throws(() => storageLimit('NaN'))
})

test('los reintentos comparten 100 MB y solo el host puede ampliar el límite', async () => {
  const prompts = []
  const reserve = budget(async bytes => { prompts.push(bytes); return bytes === 100000001 })
  const pack = size => ({ name:'ejemplo', size })
  await reserve([pack(70000000),pack(30000000)])
  assert.deepEqual(prompts,[])
  await reserve([pack(1)])
  await assert.rejects(reserve([pack(2)]),/cancelada/)
  assert.deepEqual(prompts,[100000001,100000003])
})

test('el catálogo excluye ejecutables, scripts de instalación y proveedores ambiguos', () => {
  const entry = (name, file, extra = '') => `name ${name}
category Package
relocated 1
containersize 50
containerchecksum ${'a'.repeat(128)}
${extra}depend base
runfiles size=1
 RELOC/tex/latex/${name}/${file}`
  const db = catalog([entry('uno','a.sty'),entry('dos','a.sty'),entry('tres','b.sty'),
    entry('cuatro','bin.exe'),entry('cinco','c.sty','execute addMap algo.map\n')].join('\n\n'))
  assert.equal(db.packs.size,3)
  assert.equal(db.owners.get('a.sty'),null)
  assert.deepEqual(db.packs.get('tres').deps,['base'])
  assert.deepEqual([...requests({'main.tex':'\\documentclass{article}\n% \\usepackage{ignorar}\n\\usepackage[x]{uno, dos}',
    'uno.sty':'\\RequirePackage{tres}'})],['article.cls','dos.sty','tres.sty'])
})

test('el laboratorio rechaza nombres ambiguos de Windows y orígenes públicos', () => {
  assert.ok(validWindowsPaths(['main.tex', 'capítulo 1/parte.tex', 'img/a.png']))
  for (const path of ['../x.tex', 'aux.tex', 'x/NUL.txt', 'X./a.tex', 'x:stream.tex',
    'x\\a.tex', 'main.TEX', 'main.tex/otro.tex', 'COM¹.tex', 'a//b.tex', 'x~1.tex']) {
    assert.equal(validWindowsPaths(['main.tex', path]), false, path)
  }
  assert.throws(() => createWindowsLab('{}', 'https://example.org'))
})

function request(compiler, id, text, allowed = () => true, actual = text, browser = id) {
  const manifest = JSON.stringify([['main.tex', 'text', text]])
  const hash = createHash('sha256').update(manifest).digest('hex')
  const doc = { files: { 'main.tex': actual } }
  const response = {
    writeHead(status, headers) { this.status = status; this.headers = headers; this.cache = headers?.['X-Texmates-Cache']; return this },
    end(body) { this.body = body },
  }
  return compiler(id, hash, '', () => doc, allowed, response, browser).then(() => response)
}

test('dos creaciones por navegador en ventana móvil sin consumir cupos ajenos', () => {
  let now = 0, remaining = 4
  const limit = minuteLimit(2,()=>now)
  const create = browser => limit(browser,()=>remaining-- > 0)
  assert.equal(create('Ana'),0)
  now = 5000
  assert.equal(create('Ana'),0)
  assert.equal(create('Ana'),55)
  assert.equal(create('Beto'),0)
  assert.equal(create('Beto'),0)
  assert.equal(create('Leo'),-1)
  now = 60000
  remaining = 4
  assert.equal(create('Ana'),0)
  assert.equal(create('Ana'),5)
  assert.equal(create('Leo'),0)
  assert.equal(create('Leo'),0)
})

test('un turno por navegador, doce trabajos nuevos; caché y esperas compartidas sin cargo', async () => {
  let now = 0, calls = 0
  const gate = Promise.withResolvers()
  const compiler = createCompiler(async () => {
    if (++calls === 1) await gate.promise
    return {success:true,pdf:'JVBERi0=',log:''}
  },()=>now)
  const submit = (browser,id,text) => request(compiler,id,text,()=>true,text,browser)
  const first = submit('Ana','a','original')
  const shared = submit('Ana','a','original')
  const blocked = await submit('Ana','b','otro')
  assert.equal(blocked.status,429)
  assert.equal(blocked.headers['X-Texmates-Limit'],'busy')
  assert.equal((await submit('Beto','b','otro')).status,200)
  gate.resolve()
  assert.equal((await first).status,200)
  assert.equal((await shared).status,200)
  for (let i=1;i<12;i++) assert.equal((await submit('Ana','a',String(i))).status,200)
  now = 59001
  const excess = await submit('Ana','c','nuevo')
  assert.equal(excess.status,429)
  assert.equal(excess.headers['Retry-After'],1)
  assert.equal((await submit('Ana','a','11')).cache,'HIT')
  assert.equal(calls,13)
  now = 60000
  assert.equal((await submit('Ana','c','nuevo')).status,200)
})

test('LRU por bytes, reemplazo y vencimiento a los 30 minutos desde el último acceso', () => {
  let now = 0
  const cache = new PdfCache(6, undefined, () => now)
  const body = Buffer.from('abc')
  cache.put('a','1',body)
  cache.put('b','1',body)
  now = 1_799_999
  assert.equal(cache.get('a','1'),body)
  cache.put('c','1',body)
  assert.equal(cache.get('b','1'),undefined)
  now += 1_799_999
  assert.equal(cache.get('a','1'),body)
  now++
  assert.equal(cache.get('c','1'),undefined)
  cache.put('a','2',body)
  assert.equal(cache.get('a','1'),undefined)
  cache.put('a','3',Buffer.alloc(7))
  assert.equal(cache.get('a','2'),undefined)
  assert.equal(cache.get('a','3'),undefined)
})

test('solo reutiliza éxitos con acceso, versión, proyecto y entorno válidos', async () => {
  let calls = 0
  const compiler = createCompiler(async (files, _, changed) => {
    calls++
    if (files['main.tex'] === 'error') return { success:false, log:'error' }
    if (files['main.tex'] === 'paquete') changed()
    return { success:true, pdf:'JVBERi0=', log:`intento ${calls}` }
  })
  const a = await request(compiler,'a','uno')
  assert.equal(a.cache,'MISS')
  const repeat = await request(compiler,'a','uno')
  assert.equal(repeat.cache,'HIT')
  assert.deepEqual(repeat.body,a.body)
  assert.equal((await request(compiler,'a','uno',()=>false)).status,403)
  assert.equal((await request(compiler,'a','uno',()=>true,'dos')).status,409)
  assert.equal(calls,1)
  assert.equal((await request(compiler,'b','uno')).cache,'MISS')
  assert.equal((await request(compiler,'a','dos')).cache,'MISS')
  await request(compiler,'a','error')
  assert.equal((await request(compiler,'a','error')).cache,'MISS')
  assert.equal((await request(compiler,'a','dos')).cache,'HIT')
  compiler.forget('a')
  assert.equal((await request(compiler,'a','dos')).cache,'MISS')
  await request(compiler,'b','paquete')
  assert.equal((await request(compiler,'a','dos')).cache,'MISS')
  assert.equal(calls,8)
})

test('un fallo libera el turno; solo se comparte el resultado de la misma versión y proyecto', async () => {
  const calls = []
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const compiler = createCompiler(async (files, progress) => {
    progress('Preparando paquetes')
    calls.push(files['main.tex'])
    if (calls.length === 1) return first.promise
    if (calls.length === 2) return second.promise
    return { success: false, log: 'otro proyecto' }
  })
  const a = request(compiler, 'a', 'uno')
  let authorized = true
  const b = request(compiler, 'b', 'dos')
  const reader = request(compiler, 'b', 'dos', () => authorized)
  const c = request(compiler, 'c', 'dos')
  const version = createHash('sha256').update(JSON.stringify([['main.tex','text','uno']])).digest('hex')
  assert.equal(compiler.progress('a',version),'Preparando paquetes')
  assert.equal(compiler.progress('b',version),'')
  assert.equal((await request(compiler, 'b', 'tres')).status, 429)
  assert.deepEqual(calls, ['uno', 'dos'])
  first.reject(new Error('motor no disponible'))
  assert.equal((await a).status, 503)
  assert.equal(compiler.progress('a',version),'')
  assert.equal(JSON.parse((await c).body).log, 'otro proyecto')
  authorized = false
  second.resolve({ success: false, log: 'error de sintaxis' })
  assert.equal((await reader).status, 403)
  assert.equal(JSON.parse((await b).body).log, 'error de sintaxis')
  assert.deepEqual(calls, ['uno', 'dos', 'dos'])
})
