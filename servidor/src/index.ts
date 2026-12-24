import { Repo } from '@automerge/automerge-repo'
import { NodeFSStorageAdapter } from '@automerge/automerge-repo-storage-nodefs'
import { NodeWSServerAdapter } from '@automerge/automerge-repo-network-websocket'
import { WebSocketServer } from 'ws'
import { createServer, IncomingMessage, ServerResponse } from 'http'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { setupHeartbeat, setupPresence } from './presence.js'
import { createTestAccess } from './testAccess.js'
import { createTestFrontend } from './testFrontend.js'
import { TestStorage } from './testStorage.js'
import { createProjectLinks, projectPath } from './projectLinks.js'
import { ProjectWebSocket } from './projectWebSocket.js'
import { createSshEngine } from './sshLatex.js'

// Obtener el directorio del archivo actual
const __dirname = dirname(fileURLToPath(import.meta.url))

const isTest = process.env.TEXMATES_LOCAL_TEST === '1'
const useProjectLinks = isTest && process.env.TEXMATES_PROJECT_LINKS === '1'
const defaultTestPort = 4174
const PORT = Number(process.env.PORT || (isTest ? defaultTestPort : 3001))
if (isTest && (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535)) {
  throw new Error('El puerto de prueba debe estar entre 1024 y 65535')
}
const testPrefix = useProjectLinks ? 'prueba-enlaces' : 'prueba'
const testName = PORT === defaultTestPort ? testPrefix : `${testPrefix}-${PORT}`
const dataRoot = useProjectLinks && process.env.TEXMATES_DATA_DIR
  ? process.env.TEXMATES_DATA_DIR
  : join(__dirname, '..', 'datos')
const dataDir = isTest
  ? join(dataRoot, testName)
  : join(__dirname, '..', 'automerge-repo-data')
if (!process.env.TEXMATES_DATA_DIR) console.log('Almacenamiento en:', dataDir)

const testHost = '127.0.0.1'
const storageLimit = 50 * 1024 * 1024
// Cada editor abre dos canales: documento y presencia.
const connectionLimit = useProjectLinks ? 24 : 16
const publicOrigin = isTest ? process.env.TEXMATES_TEST_ORIGIN : undefined
if (publicOrigin) {
  const url = new URL(publicOrigin)
  if (url.protocol !== 'https:' || (publicOrigin !== url.origin && publicOrigin !== `${url.origin}/`)) {
    throw new Error('El origen de prueba debe ser una dirección HTTPS sin ruta, parámetros ni credenciales')
  }
}

// WebSocket server para Automerge
const wsServer = new WebSocketServer({
  noServer: true,
  ...(isTest ? { maxPayload: 4 * 1024 * 1024 } : {}),
})
const presenceServer = new WebSocketServer({ noServer: true, maxPayload: 4096 })
const readers = new WebSocketServer({ noServer: true, maxPayload: 1024 })
const scopedAdapter = useProjectLinks ? new ProjectWebSocket(wsServer) : null
const wss = scopedAdapter ?? new NodeWSServerAdapter(wsServer)
setupPresence(presenceServer)
setupHeartbeat(readers)

function closeTestConnections(code: number, reason: string) {
  for (const server of [wsServer, presenceServer, readers]) {
    for (const client of server.clients) client.close(code, reason)
  }
}

const limitedStorage = isTest
  ? await TestStorage.open(dataDir, storageLimit, () => closeTestConnections(1013, 'Almacenamiento de prueba pausado'))
  : null
const storageAdapter = limitedStorage ?? new NodeFSStorageAdapter(dataDir)
const repo = new Repo({
  storage: storageAdapter,
  network: [wss],
  ...(useProjectLinks ? { sharePolicy: async () => false } : {}),
})

function storageStatus() {
  if (limitedStorage?.failure === 'quota') return 507
  if (limitedStorage?.failure === 'disk') return 503
  return 204
}

const testOrigin = publicOrigin ? new URL(publicOrigin).origin : `http://${testHost}:${PORT}`
const testAccess = isTest && !useProjectLinks
  ? createTestAccess(testOrigin, join(dataDir, '..', `invitacion-${testName}.txt`), storageStatus)
  : null
const compilerKey = process.env.TEXMATES_COMPILER_KEY
const windowsLab = process.env.TEXMATES_WINDOWS_LAB
const nativeShare = !!windowsLab && !!publicOrigin
if (nativeShare && (!useProjectLinks || PORT !== 4193 || process.env.TEXMATES_NATIVE_TEST !== '1' ||
    process.env.TEXMATES_NATIVE_SHARE !== '1' || !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net:8443$/.test(testOrigin))) {
  throw new Error('Origen de laboratorio no autorizado.')
}
const engine = windowsLab && useProjectLinks
  ? (await import('./windowsLab.js')).createWindowsLab(windowsLab, `http://${testHost}:${PORT}`)
  : compilerKey ? createSshEngine(compilerKey) : undefined
const projectLinks = useProjectLinks
  ? await createProjectLinks(repo, testOrigin, join(dataDir, '..', `${testName}-proyectos.json`), storageStatus,
    id => storageAdapter.removeRange([id]), engine, nativeShare)
  : null
const hasAssets = projectLinks?.hasAssets ?? testAccess?.hasSession
export const hostPanel = windowsLab && projectLinks && limitedStorage ? {
  async summary() {
    return {
      ...await projectLinks.listProjects(id => limitedStorage.documentBytes(id)),
      storage: limitedStorage.usage,
      packages: await engine?.packageUsage?.(),
    }
  },
  remove: projectLinks.deleteFromPanel,
} : null
const testFrontend = hasAssets
  ? await createTestFrontend(join(__dirname, '..', '..', 'cliente', `dist-${testName}`), hasAssets)
  : null

// Servidor HTTP para el estado y la conexión WebSocket colaborativa.
async function handleHttp(req: IncomingMessage, res: ServerResponse) {
  if (await projectLinks?.handleRequest(req, res)) return
  if (testAccess && req.url === '/acceso-prueba') {
    testAccess.handleRequest(req, res)
    return
  }

  // Health check
  if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok' }))
    return
  }

  if (await testFrontend?.(req, res)) return

  // 404 para otras rutas
  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: 'Not found' }))
}
const httpServer = createServer((request, response) => {
  void handleHttp(request, response).catch(() => {
    if (response.destroyed) return
    if (response.headersSent) response.destroy()
    else response.writeHead(500).end()
  })
})

httpServer.on('upgrade', (request, socket, head) => {
  const path = (request.url ?? '/').split('?', 1)[0]
  const route = projectLinks ? projectPath(path) : null
  const grant = route && route.action !== 'acceso' && projectLinks?.authorize(request, route.id)
  if ((testAccess && !testAccess.allowsUpgrade(request)) || (projectLinks && !grant)
    || (route?.action === 'sync' && (!grant || grant.role !== 'edit'))) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    return
  }
  if (isTest && (limitedStorage?.failure || projectLinks && !projectLinks.reserve(request) ||
      wsServer.clients.size + presenceServer.clients.size + readers.clients.size >= connectionLimit)) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    return
  }
  if (path === '/presence' && !isTest) {
    const origin = request.headers.origin
    try {
      if (!origin || new URL(origin).hostname !== new URL(`http://${request.headers.host}`).hostname) {
        socket.destroy()
        return
      }
    } catch {
      socket.destroy()
      return
    }
  }
  if (route?.action === 'presence' && grant) request.url = `/presence?doc=${grant.id}`
  if (route?.action === 'lectura' && grant && projectLinks) {
    readers.handleUpgrade(request, socket, head, ws => {
      readers.emit('connection', ws, request)
      projectLinks.connect(grant.id, ws)
      ws.on('error', () => ws.terminate())
      void projectLinks.watch(grant.id, ws).catch(() => ws.close(1011, 'Documento no disponible'))
    })
  } else if (path === '/presence' || route?.action === 'presence') {
    presenceServer.handleUpgrade(request, socket, head, ws => {
      if (grant) projectLinks?.connect(grant.id, ws)
      presenceServer.emit('connection', ws, request)
    })
  } else if (path === (testAccess ? '/sync' : '/') || route?.action === 'sync') {
    // Una pestaña abierta puede reconectarse sin volver a pedir /acceso.
    if (grant && projectLinks) void projectLinks.track(grant.id).catch(() => socket.destroy())
    wsServer.handleUpgrade(request, socket, head, ws => {
      if (grant) projectLinks?.connect(grant.id, ws)
      if (grant) scopedAdapter?.authorize(ws, grant)
      wsServer.emit('connection', ws, request)
    })
  } else {
    socket.destroy()
  }
})

// Un intento de reconexión abandonado puede seguir contestando pings
// aunque el navegador ya no vaya a enviar el mensaje de ingreso.
if (useProjectLinks) {
  for (const server of [wsServer, presenceServer]) {
    server.on('connection', (socket, request) => {
      projectLinks?.reserve(request, socket)
      const deadline = setTimeout(() => socket.terminate(), 15_000)
      const cancel = () => clearTimeout(deadline)
      socket.once('message', cancel)
      socket.once('close', cancel)
    })
  }
}
readers.on('connection', (socket, request) => projectLinks?.reserve(request, socket))

wsServer.on('error', (err) => {
  console.error('WebSocket error:', err)
})

httpServer.listen(nativeShare ? 0 : PORT, isTest ? testHost : undefined, () => {
  if (testAccess) {
    const expiration = testAccess.start(() => closeTestConnections(1008, 'Invitación vencida'))
    httpServer.once('close', () => clearTimeout(expiration))
  }
  if (process.env.TEXMATES_DATA_DIR) return
  console.log(`Servidor HTTP + WebSocket escuchando en el puerto ${PORT}`)
  const syncPath = useProjectLinks ? '/proyectos/<id>/sync' : '/sync'
  console.log(`  WebSocket: ${isTest ? testOrigin.replace(/^http/, 'ws') + syncPath : `ws://localhost:${PORT}`}`)
})

// Exportar para testing
export { repo, wss, httpServer }
