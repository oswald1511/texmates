import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Repo } from '@automerge/automerge-repo'
import { openHistory } from '../dist/history.js'
import { checkImages } from '../dist/projectImages.js'

test('el borrado exige una copia válida y la recuperación no pisa archivos nuevos', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'texmates-recovery-'))
  const repo = new Repo()
  t.after(async () => {
    await repo.shutdown()
    await rm(directory, { recursive: true })
  })
  const handle = repo.create({ files: { 'main.tex': 'Inicio' } })
  const path = join(directory, 'versions')
  const history = await openHistory(repo, handle.documentId, path, directory)
  async function send(action, id, heads = handle.heads()) {
    const body = JSON.stringify({ action, id, item: 'old', heads, author: 'Ana' })
    let status
    await history.request({
      method: 'POST', headers: { 'content-length': Buffer.byteLength(body) },
      setEncoding() {}, async *[Symbol.asyncIterator]() { yield body },
    }, { writeHead(code) { status = code; return this }, end() {} })
    return status
  }
  const before = handle.heads()
  handle.change(d => {
    d.files.old = 'original'
    d['entry:old'] = { path: 'uno.tex', kind: 'text' }
  })
  assert.equal(await send('remove', undefined, before), 409)
  // Simular un fallo al escribir la versión.
  await mkdir(`${path}.tmp`)
  await assert.rejects(send('remove'))
  assert.equal(handle.doc().files.old, 'original')
  await rm(`${path}.tmp`, { recursive: true })
  assert.equal(await send('remove'), 204)
  assert.equal(handle.doc().files.old, undefined)
  const [version] = JSON.parse(await readFile(path, 'utf8'))
  handle.change(d => {
    d.files['main.tex'] = 'posterior'
    d.files['uno.tex'] = 'nuevo'
    d.files['uno (recuperado).tex'] = 'otra copia'
  })
  assert.equal(await send('recover', version.id), 204)
  assert.equal(handle.doc()['entry:old'].path, 'uno (recuperado 2).tex')
  assert.equal(handle.doc().files.old, 'original')
  assert.equal(handle.doc().files['main.tex'], 'posterior')
  assert.equal(handle.doc().files['uno.tex'], 'nuevo')
  assert.equal(await send('recover', version.id), 409)
})

test('agrupa los cambios de cinco minutos y no crea versiones inactivas', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'texmates-history-'))
  const repo = new Repo()
  t.after(async () => {
    t.mock.timers.reset()
    await repo.shutdown()
    await rm(directory, { recursive: true })
  })
  const handle = repo.create({ files: { 'main.tex': 'Inicio' } })
  const path = join(directory, 'versions')
  const history = await openHistory(repo, handle.documentId, path, directory)
  const list = () => history.serialize(async () => JSON.parse(await readFile(path, 'utf8')))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  handle.change(doc => { doc.files['main.tex'] = 'A' })
  t.mock.timers.tick(240_000)
  handle.change(doc => { doc.files['main.tex'] = 'B' })
  assert.equal((await list()).length, 1)
  t.mock.timers.tick(60_000)
  const versions = await list()
  assert.equal(versions.length, 2)
  assert.equal(handle.view(versions[0].heads).doc().files['main.tex'], 'B')
  assert.equal(handle.view(versions[1].heads).doc().files['main.tex'], 'Inicio')
  t.mock.timers.tick(600_000)
  assert.equal((await list()).length, 2)
})

test('una imagen compartida ocupa una sola cuota y restaurar exige espacio en ambas', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'texmates-images-'))
  t.after(() => rm(directory, { recursive: true }))
  const active = [], archived = new Set()
  for (let i = 0; i < 15; i++) {
    const name = `${i}.png`
    await writeFile(join(directory, name), '')
    await truncate(join(directory, name), 5_000_000)
    if (i < 5) active.push(name)
    archived.add(name)
  }
  assert.equal(await checkImages(directory, active, archived), true)
  assert.equal(await checkImages(directory, active, archived, 1), false)
  assert.equal(await checkImages(directory, active.slice(1), archived), false)
  assert.equal(await checkImages(directory, [...active.slice(1), '8.png'], archived), true)
  assert.equal(await checkImages(directory, ['missing.png'], archived), false)
})
