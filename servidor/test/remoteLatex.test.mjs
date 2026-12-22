import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { createCompiler } from '../dist/remoteLatex.js'
import { validWindowsPaths, createWindowsLab } from '../dist/windowsLab.js'
import { budget, catalog, requests } from '../dist/texCatalog.js'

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

function request(compiler, id, text, allowed = () => true) {
  const manifest = JSON.stringify([['main.tex', 'text', text]])
  const hash = createHash('sha256').update(manifest).digest('hex')
  const doc = { files: { 'main.tex': text } }
  const response = {
    writeHead(status) { this.status = status; return this },
    end(body) { this.body = body },
  }
  return compiler(id, hash, '', () => doc, allowed, response).then(() => response)
}

test('un fallo libera el turno; solo se comparte el resultado de la misma versión y proyecto', async () => {
  const calls = []
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const compiler = createCompiler(async files => {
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
  assert.equal((await request(compiler, 'b', 'tres')).status, 429)
  assert.deepEqual(calls, ['uno', 'dos'])
  first.reject(new Error('motor no disponible'))
  assert.equal((await a).status, 503)
  assert.equal(JSON.parse((await c).body).log, 'otro proyecto')
  authorized = false
  second.resolve({ success: false, log: 'error de sintaxis' })
  assert.equal((await reader).status, 403)
  assert.equal(JSON.parse((await b).body).log, 'error de sintaxis')
  assert.deepEqual(calls, ['uno', 'dos', 'dos'])
})
