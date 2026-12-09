import { Repo } from '@automerge/automerge-repo'
import { NodeFSStorageAdapter } from '@automerge/automerge-repo-storage-nodefs'
import { NodeWSServerAdapter } from '@automerge/automerge-repo-network-websocket'
import { WebSocketServer } from 'ws'
import { createServer, IncomingMessage, ServerResponse } from 'http'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { setupPresence } from './presence.js'
import { createTestAccess } from './testAccess.js'

// Obtener el directorio del archivo actual
const __dirname = dirname(fileURLToPath(import.meta.url))

// Crear el almacenamiento en disco
// Los archivos se guardarán en automerge-repo-data/ dentro del directorio del servidor
const isLocalTest = process.env.TEXMATES_LOCAL_TEST === '1'
const dataDir = isLocalTest
  ? join(__dirname, '..', 'datos', 'prueba')
  : join(__dirname, '..', 'automerge-repo-data')
console.log('Almacenamiento en:', dataDir)

const storageAdapter = new NodeFSStorageAdapter(dataDir)

// Puerto en el que escuchará el servidor
const PORT = isLocalTest ? 3002 : parseInt(process.env.PORT || '3001', 10)
const testHost = '127.0.0.1'
const testOrigin = `http://${testHost}:4174`
const testAccess = isLocalTest
  ? createTestAccess(testOrigin, join(dataDir, '..', 'invitacion-prueba.txt'))
  : null

// Servidor HTTP para el estado y la conexión WebSocket colaborativa.
const httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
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

  // 404 para otras rutas
  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: 'Not found' }))
})

// WebSocket server para Automerge
const wsServer = new WebSocketServer({
  noServer: true,
  ...(isLocalTest ? { maxPayload: 4 * 1024 * 1024 } : {}),
})
const presenceServer = new WebSocketServer({ noServer: true, maxPayload: 4096 })
const wss = new NodeWSServerAdapter(wsServer)
setupPresence(presenceServer)

httpServer.on('upgrade', (request, socket, head) => {
  if (testAccess && !testAccess.allowsUpgrade(request)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    return
  }
  const path = new URL(request.url ?? '/', 'http://localhost').pathname
  if (path === '/presence') {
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
    presenceServer.handleUpgrade(request, socket, head, ws => {
      presenceServer.emit('connection', ws, request)
    })
  } else if (path === '/') {
    wsServer.handleUpgrade(request, socket, head, ws => {
      wsServer.emit('connection', ws, request)
    })
  } else {
    socket.destroy()
  }
})

// Crear el repositorio de Automerge con el adaptador de red
const repo = new Repo({
  storage: storageAdapter,
  network: [wss],
})

// Log básico de conexión
wsServer.on('connection', (socket) => {
  console.log('Cliente WebSocket conectado:', socket.url)
})

wsServer.on('error', (err) => {
  console.error('WebSocket error:', err)
})

httpServer.listen(PORT, isLocalTest ? testHost : undefined, () => {
  if (testAccess) {
    const expiration = testAccess.start(() => {
      for (const server of [wsServer, presenceServer]) {
        for (const client of server.clients) client.close(1008, 'Invitación vencida')
      }
    })
    httpServer.once('close', () => clearTimeout(expiration))
  }
  console.log(`Servidor HTTP + WebSocket escuchando en el puerto ${PORT}`)
  console.log(`  WebSocket: ws://${isLocalTest ? testHost : 'localhost'}:${PORT}`)
})

// Exportar para testing
export { repo, wss, httpServer }
