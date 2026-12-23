import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Repo } from '@automerge/automerge-repo'
import { createProjectLinks } from '../dist/projectLinks.js'
import { TestStorage } from '../dist/testStorage.js'

const first = 'abcdefghijkm'
const second = 'abcdefghijkn'
const key = id => [id,'snapshot','test']

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'texmates-admin-'))
  t.after(() => rm(root,{recursive:true,force:true}))
  return { file:join(root,'registry.json'), open:limit=>TestStorage.open(join(root,'docs'),limit,()=>{}) }
}

test('cuota llena al reiniciar: borrar el proyecto indicado sin abrirlo y volver a guardar',async t=>{
  const {file,open} = await fixture(t)
  const initial = await open(16)
  for (const id of [first,second]) await initial.save(key(id),new Uint8Array(8))
  const project = {name:'Práctica de física',editHash:'solo servidor',view:'privado'}
  await writeFile(file,JSON.stringify({[first]:project,[second]:project}))
  const storage = await open(16)
  const links = await createProjectLinks({},'http://localhost',file,()=>507,id=>storage.removeRange([id]))
  const list = await links.listProjects(id=>storage.documentBytes(id))
  assert.equal(list.projects.length,2)
  assert.equal(list.projects[0].documents,8)
  assert.doesNotMatch(JSON.stringify(list),/editHash|privado|solo servidor/)
  assert.equal(await links.deleteFromPanel(first,'Práctica de física '),false)
  assert.equal(await links.deleteFromPanel(first,'práctica de física'),false)
  assert.equal(storage.failure,'quota')
  assert.equal(await links.deleteFromPanel(first,project.name),true)
  assert.equal(await links.deleteFromPanel(first,project.name),false)
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{[second]:project})
  assert.deepEqual(storage.usage,{bytes:8,limit:16,failure:null})
  await storage.save(key(second),new Uint8Array(10))
  assert.equal((await open(16)).usage.bytes,10)
})

test('la cuota se recupera solo al bajar del límite, aun tras interrumpir el borrado',async t=>{
  const {file,open} = await fixture(t)
  const initial = await open(100)
  await initial.save(key(first),new Uint8Array(8))
  await initial.save(key(second),new Uint8Array(20))
  const storage = await open(16)
  await writeFile(file,JSON.stringify({[first]:{deleting:true},[second]:{name:'Otro'}}))
  const links = await createProjectLinks({},'http://localhost',file,()=>507,id=>storage.removeRange([id]))
  assert.equal(storage.failure,'quota')
  assert.equal(storage.usage.bytes,20)
  await assert.rejects(storage.save(key(first),new Uint8Array(1)))
  await links.deleteFromPanel(second,'Otro')
  assert.equal(storage.failure,null)
  assert.equal(storage.usage.bytes,0)
})

test('cuota durante una sesión: cerrar conexiones y borrar con historial activo',async t=>{
  const {file,open} = await fixture(t)
  const storage = await open(32768)
  const repo = new Repo({storage})
  try {
    const doc = repo.create({files:{'main.tex':'Prueba'}})
    const id = doc.documentId
    await repo.flush([id])
    await writeFile(file,JSON.stringify({[id]:{name:'Ensayo'}}))
    const links = await createProjectLinks(repo,'http://localhost',file,()=>204,id=>storage.removeRange([id]))
    await links.track(id)
    const documentBytes = await storage.documentBytes(id)
    assert.ok(documentBytes > 0)
    const metadata = storage.usage.bytes - documentBytes
    let closed
    links.connect(id,{once(){},close(code){closed=code}})
    await assert.rejects(storage.save(key(second),new Uint8Array(32769)))
    assert.equal(storage.failure,'quota')
    assert.equal(await links.deleteFromPanel(id,'Ensayo'),true)
    assert.equal(closed,4004)
    assert.equal(storage.failure,null)
    await storage.save(key(second),new Uint8Array(10))
    assert.equal(await storage.documentBytes(id),0)
    assert.equal(storage.usage.bytes,metadata+10)
  } finally { await repo.shutdown() }
})
