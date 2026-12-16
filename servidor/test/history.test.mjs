import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Repo } from '@automerge/automerge-repo'
import { openHistory } from '../dist/history.js'
import { checkImages } from '../dist/projectImages.js'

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
