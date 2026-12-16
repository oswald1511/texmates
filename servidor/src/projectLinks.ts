import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname } from 'node:path'
import type { Repo } from '@automerge/automerge-repo'
import { imageIds, projectImage } from './projectImages.js'
import { openHistory } from './history.js'
import type { WebSocket } from 'ws'

export type ProjectGrant = { id: string; role: 'edit' | 'view' }
type ProjectKeys = { editHash: string; view: string }
const tokenFormat = /^[A-Za-z0-9_-]{43}$/
const projectRoute = /^\/proyectos\/([1-9A-HJ-NP-Za-km-z]{1,64})\/(acceso|sync|presence|lectura|historial)$/
const maxProjects = 30

export function projectPath(path: string) {
  const match = projectRoute.exec(path)
  return match ? { id: match[1], action: match[2] } : null
}

function hash(value: string) {
  return createHash('sha256').update(value).digest()
}

function readCookie(req: IncomingMessage, name: string) {
  const prefix = `${name}=`
  return req.headers.cookie?.split(';').map(value => value.trim())
    .find(value => value.startsWith(prefix))?.slice(prefix.length) ?? ''
}

function rateLimit(maximum: number) {
  let count = 0
  let resetAt = 0
  return () => {
    const now = Date.now()
    if (now >= resetAt) {
      count = 0
      resetAt = now + 60_000
    }
    return ++count <= maximum
  }
}

export async function createProjectLinks(repo: Repo, origin: string, file: string, storageStatus: () => number) {
  const keys = new Map<string, ProjectKeys>(Object.entries(await readFile(file, 'utf8')
    .then(text => JSON.parse(text) as Record<string, ProjectKeys>)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return {}
      throw error
    })))
  const secure = origin.startsWith('https:') ? '; Secure' : ''
  const cookieFlags = `; HttpOnly; SameSite=Strict${secure}`
  const assetKey = randomBytes(32).toString('base64url')
  const assetHash = hash(assetKey)
  const assetCookie = `texmates_assets=${assetKey}; Path=/${cookieFlags}`
  const allowCreate = rateLimit(4)
  const allowLogin = rateLimit(120)
  const allowUpload = rateLimit(60)
  const allowVersion = rateLimit(60)
  const histories = new Map<string, ReturnType<typeof openHistory>>()
  const directory = (id: string) => `${file}.imagenes/${hash(id).toString('hex')}`
  function history(id: string) {
    let pending = histories.get(id)
    if (!pending) {
      pending = openHistory(repo, id, `${file}.${hash(id).toString('hex')}.versiones`, directory(id))
      histories.set(id, pending)
      pending.catch(() => histories.delete(id))
    }
    return pending
  }
  let queue = Promise.resolve()

  function grant(id: string, token: string): ProjectGrant | null {
    const project = keys.get(id)
    if (!project || !tokenFormat.test(token)) return null
    const supplied = hash(token)
    if (timingSafeEqual(supplied, Buffer.from(project.editHash, 'hex'))) return { id, role: 'edit' }
    if (timingSafeEqual(supplied, hash(project.view))) return { id, role: 'view' }
    return null
  }

  const hasGrant = (req: IncomingMessage, id: string) => grant(id, readCookie(req, 'texmates_document'))
  const link = (id: string, token: string) => `/doc/${id}#${token}`
  const sendJson = (res: ServerResponse, status: number, body: object) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))

  function create(res: ServerResponse) {
    if (!allowCreate()) {
      res.writeHead(429).end()
      return
    }
    const pending = queue.then(async () => {
      if (res.destroyed) return
      if (storageStatus() !== 204 || keys.size >= maxProjects) {
        res.writeHead(507).end()
        return
      }
      const doc = repo.create({
        files: {
          'main.tex': '\\documentclass{article}\n\\begin{document}\nHola, mundo.\n\\end{document}\n',
          'referencias.bib': '% Bibliografía BibTeX\n',
        },
      })
      const edit = randomBytes(32).toString('base64url')
      const project = { editHash: hash(edit).toString('hex'), view: randomBytes(32).toString('base64url') }
      try {
        await repo.flush([doc.documentId])
        await mkdir(dirname(file), { recursive: true })
        const next = Object.fromEntries(keys)
        next[doc.documentId] = project
        await writeFile(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 })
        await rename(`${file}.tmp`, file)
        keys.set(doc.documentId, project)
      } catch (error) {
        repo.delete(doc.documentId)
        throw error
      }
      sendJson(res, 201, { edit: link(doc.documentId, edit) })
    })
    queue = pending.catch(() => {})
    return pending
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse) {
    const route = projectPath(req.url ?? '')
    if (route?.action === 'historial') {
      res.setHeader('Cache-Control', 'no-store')
      const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? ''
      if (grant(route.id, token)?.role !== 'edit' || hasGrant(req, route.id)?.role !== 'edit'
        || (req.method !== 'GET' && req.headers.origin !== origin)) res.writeHead(403).end()
      else if (req.method === 'POST' && !allowVersion()) res.writeHead(429).end()
      else if (storageStatus() !== 204) res.writeHead(storageStatus()).end()
      else await (await history(route.id)).request(req, res)
      return true
    }
    const image = /^\/proyectos\/([1-9A-HJ-NP-Za-km-z]{1,64})\/imagenes(?:\/([a-f0-9]{32}\.(?:png|jpg)))?$/.exec(req.url ?? '')
    if (image) {
      res.setHeader('Cache-Control', 'no-store')
      const id = image[1]
      const access = hasGrant(req, id)
      const write = req.method !== 'GET'
      if (!access || (write && (access.role !== 'edit' || req.headers.origin !== origin
        || grant(id, req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? '')?.role !== 'edit'))) {
        res.writeHead(403).end()
      } else if (write && !allowUpload()) {
        res.writeHead(429).end()
      } else {
        const state = await history(id)
        const serve = async () => {
          const active = imageIds(state.current())
          if (access.role === 'view' && !active.includes(image[2])) {
            res.writeHead(403).end()
            return
          }
          await projectImage(req, res, directory(id), active, write ? state.archived() : new Set(), state.removeImage, image[2])
        }
        if (write) await state.serialize(serve)
        else await serve()
      }
      return true
    }
    const createProject = req.url === '/proyectos'
    if (!createProject && route?.action !== 'acceso') return false
    res.setHeader('Cache-Control', 'no-store')

    if (!createProject && route && req.method === 'GET') {
      const access = hasGrant(req, route.id)
      if (access) res.setHeader('Set-Cookie', assetCookie)
      res.writeHead(access ? storageStatus() : 403).end()
      return true
    }
    if (req.method !== 'POST' || req.headers.origin !== origin) {
      res.writeHead(403).end()
      return true
    }
    if (createProject) {
      await create(res)
      return true
    }
    if (!route || !allowLogin()) {
      res.writeHead(429).end()
      return true
    }
    const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1] ?? ''
    const access = grant(route.id, token)
    if (!access) {
      res.writeHead(403).end()
      return true
    }
    const status = storageStatus()
    if (status !== 204) {
      res.writeHead(status).end()
      return true
    }
    await history(route.id)
    res.setHeader('Set-Cookie', [
      `texmates_document=${token}; Path=/proyectos/${route.id}/${cookieFlags}`,
      assetCookie,
    ])
    sendJson(res, 200, {
      role: access.role,
      view: access.role === 'edit' ? link(route.id, keys.get(route.id)!.view) : undefined,
    })
    return true
  }

  return {
    handleRequest,
    watch: async (id: string, socket: WebSocket) => (await history(id)).watch(socket),
    track: (id: string) => history(id),
    hasAssets: (req: IncomingMessage) => timingSafeEqual(hash(readCookie(req, 'texmates_assets')), assetHash),
    authorize: (req: IncomingMessage, id: string) => req.headers.origin === origin ? hasGrant(req, id) : null,
  }
}
