import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname } from 'node:path'
import type { Repo } from '@automerge/automerge-repo'
import { imageIds, projectImage } from './projectImages.js'
import { openHistory } from './history.js'
import { createCompiler } from './remoteLatex.js'
import type { LatexEngine } from './latexEngine.js'
import type { WebSocket } from 'ws'
import { storedBytes } from './testStorage.js'
import { participants } from './presence.js'
import { minuteLimit } from './minuteLimit.js'

export type ProjectGrant = { id: string; role: 'edit' | 'view' }
type ProjectKeys = { editHash: string; view: string; name?: string; deleting?: boolean }
const tokenFormat = /^[A-Za-z0-9_-]{43}$/
const projectRoute = /^\/proyectos\/([1-9A-HJ-NP-Za-km-z]{1,64})\/(acceso|sync|presence|lectura|historial|proyecto)$/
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

async function readName(req: IncomingMessage) {
  if (!(Number(req.headers['content-length']) <= 320)) return ''
  req.setEncoding('utf8')
  let name = ''
  for await (const part of req) name += part
  return name === name.trim() && name.length <= 80 && !/[\x00-\x1f\x7f]/.test(name) ? name : ''
}

export async function createProjectLinks(repo: Repo, origin: string, file: string, storageStatus: () => number,
  clearDocument: (id: string) => Promise<void>, engine?: LatexEngine, nativeShare = false) {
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
  const prefix = nativeShare ? 'texmates_native' : 'texmates'
  const assetCookie = `${prefix}_assets=${assetKey}; Path=/${cookieFlags}`
  const allowCreate = rateLimit(4)
  const creationLimit = minuteLimit(2)
  const allowLogin = rateLimit(120)
  const allowUpload = rateLimit(60)
  const allowVersion = rateLimit(60)
  const allowCompile = rateLimit(120)
  const allowProgress = rateLimit(1500)
  const allowConfirm = rateLimit(900)
  const browserKey = (req: IncomingMessage) => readCookie(req, `${prefix}_browser`)
  const browserCookie = () => `${prefix}_browser=${randomBytes(32).toString('base64url')}; Path=/${cookieFlags}`
  function usageKey(req: IncomingMessage) {
    const key = browserKey(req)
    return tokenFormat.test(key) ? key : 'sin-cookie'
  }
  const byBrowser = new Map<string, Set<WebSocket>>()
  function reserve(req: IncomingMessage, socket?: WebSocket) {
    // Agrupar pestañas sin depender de la IP del proxy. No otorga permisos.
    const key = browserKey(req)
    if (!tokenFormat.test(key)) return true // clientes abiertos antes de actualizar
    const group = byBrowser.get(key) ?? new Set<WebSocket>()
    if (group.size >= 12) return false
    if (socket) {
      byBrowser.set(key, group)
      group.add(socket)
      socket.once('close', () => {
        group.delete(socket)
        if (!group.size) byBrowser.delete(key)
      })
    }
    return true
  }
  const compiler = engine ? createCompiler(engine) : null
  const histories = new Map<string, ReturnType<typeof openHistory>>()
  const directory = (id: string) => `${file}.imagenes/${hash(id).toString('hex')}`
  const versions = (id: string) => `${file}.${hash(id).toString('hex')}.versiones`
  const sockets = new Map<string, Set<WebSocket>>()
  function connect(id: string, socket: WebSocket) {
    const group = sockets.get(id) ?? new Set<WebSocket>()
    sockets.set(id, group)
    group.add(socket)
    socket.once('close', () => group.delete(socket))
  }

  async function persist(id: string, project?: ProjectKeys) {
    const next = Object.fromEntries(keys)
    if (project) next[id] = project
    else delete next[id]
    await writeFile(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 })
    await rename(`${file}.tmp`, file)
    if (project) keys.set(id, project)
    else keys.delete(id)
  }

  async function purge(id: string) {
    if (!/^[1-9A-HJ-NP-Za-km-z]{10,64}$/.test(id)) throw new Error('Identificador inválido')
    await clearDocument(id)
    await rm(directory(id), { recursive: true, force: true })
    await rm(versions(id), { force: true })
    await rm(`${versions(id)}.tmp`, { force: true })
    await persist(id)
  }
  // Si se interrumpió la limpieza, terminarla antes de aceptar conexiones.
  for (const [id, project] of keys) if (project.deleting) await purge(id)
  function history(id: string) {
    if (!keys.has(id) || keys.get(id)?.deleting) throw Error('Proyecto eliminado')
    let pending = histories.get(id)
    if (!pending) {
      pending = openHistory(repo, id, versions(id), directory(id))
      histories.set(id, pending)
      pending.catch(() => histories.delete(id))
    }
    return pending
  }
  let queue = Promise.resolve()

  async function removeProject(id: string, project: ProjectKeys) {
    const opened = histories.get(id)
    const state = opened && await opened.catch(() => undefined)
    const remove = async () => {
      const deleting = { ...project, deleting: true }
      keys.set(id,deleting)
      try { await persist(id, deleting) }
      catch (error) { keys.set(id,project); throw error }
      compiler?.forget(id)
      for (const socket of sockets.get(id) ?? []) socket.close(4004, 'Proyecto eliminado')
      sockets.delete(id)
      state?.dispose()
      histories.delete(id)
      await purge(id)
    }
    // Un documento cerrado se puede purgar incluso si la cuota impide abrirlo.
    if (state) await state.serialize(remove)
    else await remove()
  }

  const displayName = (id: string, project: ProjectKeys) => project.name || `Sin nombre · ${id.slice(-8)}`
  // Solo para el proceso del panel. No se registran rutas HTTP de administración.
  async function listProjects(measure: (id: string) => Promise<number>) {
    await queue
    const projects = []
    for (const [id, project] of keys) {
      if (project.deleting) continue
      projects.push({ id, name: displayName(id,project), documents: await measure(id),
        images: await storedBytes(directory(id)), users: participants(id) })
    }
    return { projects, maxProjects }
  }

  function deleteFromPanel(id: string, confirmation: string) {
    const pending = queue.then(async () => {
      const project = keys.get(id)
      if (!project || project.deleting || confirmation !== displayName(id,project)) return false
      await removeProject(id, project)
      return true
    })
    queue = pending.then(() => {}, () => {})
    return pending
  }

  function grant(id: string, token: string): ProjectGrant | null {
    const project = keys.get(id)
    if (!project || project.deleting || !tokenFormat.test(token)) return null
    const supplied = hash(token)
    if (timingSafeEqual(supplied, Buffer.from(project.editHash, 'hex'))) return { id, role: 'edit' }
    if (timingSafeEqual(supplied, hash(project.view))) return { id, role: 'view' }
    return null
  }

  const hasGrant = (req: IncomingMessage, id: string) => grant(id, readCookie(req, `${prefix}_document`))
  const link = (id: string, token: string) => `/doc/${id}#${token}`
  const sendJson = (res: ServerResponse, status: number, body: object) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))

  function create(res: ServerResponse, name: string, browser: string) {
    if (!name) { res.writeHead(400).end(); return }
    if (storageStatus() !== 204 || keys.size >= maxProjects) { res.writeHead(507).end(); return }
    const retry = creationLimit(browser, allowCreate)
    if (retry) {
      res.writeHead(429, retry > 0 ? { 'Retry-After': retry } : {}).end()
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
        await persist(doc.documentId, { ...project, name })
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
    if (req.method === 'GET' && req.url?.split('?',1)[0] === '/' && !tokenFormat.test(browserKey(req))) {
      res.setHeader('Set-Cookie', browserCookie())
    }
    const compile = /^\/proyectos\/([1-9A-HJ-NP-Za-km-z]{1,64})\/compilar(\/estado)?$/.exec(req.url ?? '')
    if (compile && compiler) {
      const id = compile[1]
      res.setHeader('Cache-Control', 'no-store')
      const authorized = () => req.method === 'POST' && req.headers.origin === origin && !!hasGrant(req, id)
      const digest = req.headers['x-texmates-version']
      if (!authorized()) res.writeHead(403).end()
      else if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) ||
        req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0) res.writeHead(400).end()
      else if (compile[2]) {
        if (!allowProgress()) res.writeHead(429).end()
        else sendJson(res, 200, { message: compiler.progress(id, digest) })
      }
      else if (!allowCompile()) res.writeHead(429).end()
      else {
        const state = await history(id)
        await compiler(id, digest, directory(id), state.current, authorized, res, usageKey(req))
      }
      return true
    }
    const route = projectPath(req.url ?? '')
    if (route?.action === 'proyecto') {
      const { id } = route
      const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? ''
      if (!['POST', 'DELETE'].includes(req.method ?? '') || req.headers.origin !== origin
        || grant(id, token)?.role !== 'edit' || hasGrant(req, id)?.role !== 'edit') {
        res.writeHead(403).end()
        return true
      }
      const name = await readName(req)
      const pending = queue.then(async () => {
        const project = keys.get(id)
        if (!name || !project || project.deleting || (req.method === 'DELETE' ? name !== project.name : !!project.name)) {
          res.writeHead(409).end()
          return
        }
        if (req.method === 'POST') await persist(id, { ...project, name })
        else await removeProject(id, project)
        res.writeHead(204).end()
      })
      queue = pending.catch(() => {})
      await pending
      return true
    }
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
          await projectImage(req, res, directory(id), active, write ? state.archived() : new Set(), image[2], engine?.convertFigure)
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
      const requested = req.headers['x-texmates-heads']
      if (requested !== undefined && storageStatus() === 204) {
        if (access?.role !== 'edit') res.writeHead(403).end()
        else if (typeof requested !== 'string' || !/^[a-f0-9]{64}(,[a-f0-9]{64}){0,63}$/.test(requested)) res.writeHead(400).end()
        else if (!allowConfirm()) res.writeHead(429).end()
        else {
          const saved = await (await history(route.id)).confirm(requested.split(','))
          if (saved) res.setHeader('X-Texmates-Saved', '1')
          res.writeHead(saved ? storageStatus() : 409).end()
        }
        return true
      }
      res.writeHead(access ? storageStatus() : 403).end()
      return true
    }
    if (req.method !== 'POST' || req.headers.origin !== origin) {
      res.writeHead(403).end()
      return true
    }
    if (createProject) {
      await create(res, await readName(req), usageKey(req))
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
      `${prefix}_document=${token}; Path=/proyectos/${route.id}/${cookieFlags}`,
      ...(!tokenFormat.test(browserKey(req)) ? [browserCookie()] : []),
      assetCookie,
    ])
    sendJson(res, 200, {
      role: access.role,
      remoteCompiler: !!compiler,
      pdfFigures: !!engine?.convertFigure,
      name: keys.get(route.id)?.name,
      view: access.role === 'edit' ? link(route.id, keys.get(route.id)!.view) : undefined,
    })
    return true
  }

  return {
    listProjects, deleteFromPanel, reserve,
    connect,
    handleRequest,
    watch: async (id: string, socket: WebSocket) => (await history(id)).watch(socket),
    track: (id: string) => history(id),
    hasAssets: (req: IncomingMessage) => timingSafeEqual(hash(readCookie(req, `${prefix}_assets`)), assetHash),
    authorize: (req: IncomingMessage, id: string) => req.headers.origin === origin ? hasGrant(req, id) : null,
  }
}
