import { hasHeads, updateText } from '@automerge/automerge'
import { isValidAutomergeUrl, type DocHandle, type Repo } from '@automerge/automerge-repo'
import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { WebSocket } from 'ws'
import { checkImages, imageIds } from './projectImages.js'

export type Project = {
  files: Record<string, string>
  [key: `entry:${string}`]: { path: string; kind: 'text' | 'folder' | 'image' }
}
type Version = {
  id: string
  date: number
  name: string
  author: string
  heads: ReturnType<DocHandle<Project>['heads']>
  images: string[]
}

// Solo se copian los datos visibles, nunca el historial interno del CRDT.
function snapshot(doc: Project): Project {
  const result: Project = { files: { ...doc.files } }
  for (const key of Object.keys(doc)) {
    if (!key.startsWith('entry:')) continue
    const field = key as `entry:${string}`
    const entry = doc[field]
    if (entry) result[field] = { path: entry.path, kind: entry.kind }
  }
  return result
}

function restore(draft: Project, target: Project) {
  for (const id of Object.keys(draft.files)) {
    if (!Object.hasOwn(target.files, id)) delete draft.files[id]
  }
  for (const [id, text] of Object.entries(target.files)) {
    if (!Object.hasOwn(draft.files, id)) draft.files[id] = text
    else if (draft.files[id] !== text) updateText(draft, ['files', id], text)
  }
  for (const key of new Set([...Object.keys(draft), ...Object.keys(target)])) {
    if (!key.startsWith('entry:')) continue
    const field = key as `entry:${string}`
    const entry = target[field]
    if (!entry) delete draft[field]
    else if (draft[field]?.path !== entry.path || draft[field]?.kind !== entry.kind) draft[field] = { ...entry }
  }
}

function items(doc: Project) {
  const result = new Map<string, Project[`entry:${string}`]>()
  for (const id of Object.keys(doc.files)) result.set(id, { path: id, kind: 'text' })
  for (const field of Object.keys(doc)) {
    if (field.startsWith('entry:')) result.set(field.slice(6), doc[field as `entry:${string}`])
  }
  return result
}

function availablePath(doc: Project, path: string, folder: boolean) {
  const occupied = new Map<string, string>()
  for (const item of items(doc).values()) {
    occupied.set(item.path, item.kind)
    let parent = item.path
    while (parent.includes('/')) {
      parent = parent.slice(0, parent.lastIndexOf('/'))
      if (!occupied.has(parent)) occupied.set(parent, 'folder')
    }
  }
  let result = ''
  const parts = path.split('/')
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1
    const prefix = result ? result + '/' : ''
    result = prefix + part
    if (!last && occupied.get(result) === 'folder') continue
    const dot = last && !folder ? part.lastIndexOf('.') : -1
    const ext = dot > 0 ? part.slice(dot) : ''
    for (let n = 1; occupied.has(result); n++) {
      const suffix = n === 1 ? ' (recuperado)' : ` (recuperado ${n})`
      const limit = 240 - prefix.length - suffix.length - ext.length
      if (limit < 1) return
      result = prefix + part.slice(0, Math.min(limit, part.length - ext.length)).trimEnd() + suffix + ext
    }
  }
  return result.length <= 240 ? result : undefined
}

export async function openHistory(repo: Repo, id: string, file: string, directory: string) {
  const url = `automerge:${id}`
  if (!isValidAutomergeUrl(url)) throw new Error('Proyecto inválido')
  const handle = await repo.find<Project>(url)
  let versions: Version[] = await readFile(file, 'utf8').then(text => JSON.parse(text) as Version[])
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
  let queue = Promise.resolve()
  let disposed = false
  function serialize<T>(operation: () => Promise<T>) {
    const pending = queue.then(() => {
      if (disposed) throw new Error('Proyecto eliminado')
      return operation()
    })
    queue = pending.then(() => {}, () => {})
    return pending
  }
  const current = () => handle.doc()!
  const matches = (heads: unknown) => JSON.stringify(handle.heads()) === JSON.stringify(heads)
  const archived = () => new Set(versions.flatMap(version => version.images))
  async function save(name: string, author = '') {
    const version: Version = {
      id: randomUUID(), date: Date.now(), name, author,
      heads: handle.heads(), images: imageIds(current()),
    }
    await repo.flush([handle.documentId])
    const next = [version, ...versions]
    await writeFile(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 })
    await rename(`${file}.tmp`, file)
    versions = next
  }

  let timer: NodeJS.Timeout | undefined
  function schedule() {
    if (disposed || timer || matches(versions[0]?.heads)) return
    timer = setTimeout(() => {
      timer = undefined
      void serialize(async () => {
        if (!matches(versions[0]?.heads)) await save('Guardado automático')
      }).catch(() => {
        console.error('No se pudo guardar una versión automática. Se reintentará.')
        schedule()
      })
    }, 5 * 60_000)
    timer.unref()
  }
  if (!versions.length) await save('Versión inicial')
  handle.on('change', schedule)
  schedule()

  async function request(req: IncomingMessage, res: ServerResponse) {
    const end = (status: number) => { res.writeHead(status).end() }
    let data: { action?: string; name?: string; author?: string; id?: string; item?: string; heads?: string[] } = {}
    if (req.method === 'POST') {
      if (!(Number(req.headers['content-length']) <= 8192)) return end(413)
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) body += chunk
      try { data = JSON.parse(body) } catch { return end(400) }
      if (!data || typeof data.author !== 'string' || !data.author.trim() || data.author.length > 80) return end(400)
    } else if (req.method !== 'GET') return end(405)
    await serialize(async () => {
      if (req.method === 'POST') {
        if (!matches(data.heads)) return end(409)
        const author = data.author!.trim()
        if (data.action === 'save') {
          if (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 100) return end(400)
          await save(data.name.trim(), author)
        } else if (data.action === 'remove' || data.action === 'recover') {
          const key = data.item
          if (!key || typeof key !== 'string' || key === 'main.tex') return end(400)
          const doc = current()
          const active = items(doc)
          const field = `entry:${key}` as const
          if (data.action === 'remove') {
            const item = active.get(key)
            if (!item) return end(404)
            if (item.kind === 'folder' && [...active.values()].some(e => e.path.startsWith(item.path + '/'))) return end(409)
            if (item.kind === 'image') {
              const retained = archived().add(key)
              if (!await checkImages(directory, imageIds(doc).filter(id => id !== key), retained)) return end(413)
              if (!matches(data.heads)) return end(409)
            }
            await save(`Antes de eliminar: ${item.path}`, author)
            if (!matches(data.heads)) return end(409)
            handle.change(draft => {
              delete draft[field]
              if (item.kind === 'text') delete draft.files[key]
            })
            await repo.flush([handle.documentId])
            return end(204)
          }
          const version = versions.find(v => v.id === data.id)
          if (!version || active.has(key)) return end(409)
          const source = handle.view(version.heads).doc()!
          const item = items(source).get(key)
          if (!item) return end(404)
          const path = availablePath(doc, item.path, item.kind === 'folder')
          if (!path) return end(422)
          if (item.kind === 'image') {
            if (!version.images.includes(key) || !await checkImages(directory, [...imageIds(doc), key], archived())) return end(413)
            if (!matches(data.heads)) return end(409)
          }
          handle.change(draft => {
            draft[field] = { kind: item.kind, path }
            if (item.kind === 'text') draft.files[key] = source.files[key]
          })
          await save(`Recuperación: ${path}`, author)
          return end(204)
        } else if (data.action === 'restore') {
          const version = versions.find(v => v.id === data.id)
          if (!version) return end(404)
          const target = snapshot(handle.view(version.heads).doc()!)
          const retained = archived()
          for (const image of imageIds(current())) retained.add(image)
          if (!await checkImages(directory, imageIds(target), retained)) return end(413)
          if (!matches(data.heads)) return end(409)
          if (!matches(versions[0]?.heads)) await save('Antes de restaurar', author)
          if (!matches(data.heads)) return end(409)
          handle.change(draft => restore(draft, target))
          await save(`Restauración: ${version.name}`.slice(0, 125), author)
        } else return end(400)
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(versions.map(({ images, ...version }) => version)))
    })
  }

  function watch(socket: WebSocket) {
    if (socket.readyState !== WebSocket.OPEN) return
    let pending: NodeJS.Timeout | undefined
    function send() {
      pending = undefined
      if (socket.readyState !== WebSocket.OPEN) return
      if (socket.bufferedAmount) return changed()
      socket.send(JSON.stringify(snapshot(current())))
    }
    function changed() {
      pending ??= setTimeout(send, 180)
    }
    handle.on('change', changed)
    socket.on('message', () => socket.close(1008, 'Solo lectura'))
    socket.once('close', () => {
      clearTimeout(pending)
      handle.off('change', changed)
    })
    send()
  }
  function dispose() {
    disposed = true
    clearTimeout(timer)
    handle.off('change', schedule)
    repo.delete(handle.documentId)
  }
  function confirm(heads: string[]) {
    return serialize(async () => {
      if (!hasHeads(current(), heads)) return false
      await repo.flush([handle.documentId])
      return true
    })
  }
  return { request, watch, current, archived, serialize, dispose, confirm }
}
