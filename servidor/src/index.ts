import { Repo } from '@automerge/automerge-repo'
import { NodeFSStorageAdapter } from '@automerge/automerge-repo-storage-nodefs'
import { NodeWSServerAdapter } from '@automerge/automerge-repo-network-websocket'
import { WebSocketServer } from 'ws'
import { createServer, IncomingMessage, ServerResponse } from 'http'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { setupPresence } from './presence.js'

// Obtener el directorio del archivo actual
const __dirname = dirname(fileURLToPath(import.meta.url))

// Crear el almacenamiento en disco
// Los archivos se guardarán en automerge-repo-data/ dentro del directorio del servidor
const dataDir = join(__dirname, '..', 'automerge-repo-data')
console.log('Almacenamiento en:', dataDir)

const storageAdapter = new NodeFSStorageAdapter(dataDir)

// Puerto en el que escuchará el servidor
const PORT = parseInt(process.env.PORT || '3001', 10)

// Servidor HTTP para el estado y la conexión WebSocket colaborativa.
const httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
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
const wsServer = new WebSocketServer({ noServer: true })
const presenceServer = new WebSocketServer({ noServer: true, maxPayload: 4096 })
const wss = new NodeWSServerAdapter(wsServer)
setupPresence(presenceServer)

httpServer.on('upgrade', (request, socket, head) => {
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

httpServer.listen(PORT, () => {
  console.log(`Servidor HTTP + WebSocket escuchando en el puerto ${PORT}`)
  console.log(`  WebSocket: ws://localhost:${PORT}`)
})

// Exportar para testing
export { repo, wss, httpServer }
