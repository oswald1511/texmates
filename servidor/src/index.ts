import { Repo } from '@automerge/automerge-repo'
import { NodeFSStorageAdapter } from '@automerge/automerge-repo-storage-nodefs'
import { NodeWSServerAdapter } from '@automerge/automerge-repo-network-websocket'
import { WebSocketServer } from 'ws'
import { createServer, IncomingMessage, ServerResponse } from 'http'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { compileLatex } from './compile.js'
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

// Servidor HTTP que maneja tanto WebSocket como REST API
const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  // Endpoint de compilación LaTeX
  if (req.url === '/api/compile' && req.method === 'POST') {
    let body = ''
    for await (const chunk of req) {
      body += chunk
    }

    try {
      const { files, mainFile } = JSON.parse(body)
      if (!files || typeof files !== 'object') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: false, error: 'Campo "files" requerido (object)' }))
        return
      }
      if (!mainFile || typeof mainFile !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: false, error: 'Campo "mainFile" requerido (string)' }))
        return
      }
      if (!files[mainFile]) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: false, error: `Archivo principal "${mainFile}" no encontrado en files` }))
        return
      }

      console.log('Compilando proyecto LaTeX...', Object.keys(files).join(', '))
      const result = await compileLatex({ files, mainFile })

      res.writeHead(result.success ? 200 : 500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(result))
    } catch (error) {
      console.error('Error en /api/compile:', error)
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: false, error: 'Error interno del servidor' }))
    }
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
  console.log(`  REST API:  http://localhost:${PORT}/api/compile`)
})

// Exportar para testing
export { repo, wss, httpServer }
