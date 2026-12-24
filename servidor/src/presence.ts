import { randomUUID } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'

type Cursor = {
  anchor: number
  head: number
  anchorLine?: number
  anchorColumn?: number
  headLine?: number
  headColumn?: number
  file: string
  fileHash?: string
}

type Participant = {
  sessionId: string
  userName: string
  userColor: string
  cursor?: Cursor
}

const rooms = new Map<string, Map<WebSocket, Participant>>()
export function participants(id: string) { return rooms.get(id)?.size ?? 0 }
const colors = ['#a044ca', '#087f67', '#c03862', '#3465c5', '#b45412']

function validName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 80 && !!name.trim() && !/[\x00-\x1f\x7f]/.test(name)
}

function send(socket: WebSocket, message: object) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
}

function broadcast(room: Map<WebSocket, Participant>, except: WebSocket, message: object) {
  for (const socket of room.keys()) {
    if (socket !== except) send(socket, message)
  }
}

function validCursor(value: any): value is Cursor {
  return value && typeof value.file === 'string' && value.file.length <= 256
    && ['anchor', 'head'].every(key =>
      Number.isSafeInteger(value[key]) && value[key] >= 0 && value[key] <= 10_000_000)
    && ['anchorLine', 'anchorColumn', 'headLine', 'headColumn'].every(key =>
      value[key] === undefined || (Number.isSafeInteger(value[key]) && value[key] >= 0 && value[key] <= 10_000_000))
    && (value.fileHash === undefined || (typeof value.fileHash === 'string' && value.fileHash.length <= 64))
}

export function setupPresence(server: WebSocketServer) {
  server.on('connection', (socket, request) => {
    const projectId = new URL(request.url ?? '/', 'http://localhost').searchParams.get('doc')
    if (!projectId || !/^[a-zA-Z0-9_-]{1,128}$/.test(projectId)) {
      socket.close(1008, 'Proyecto inválido')
      return
    }

    const sessionId = randomUUID()
    let participant: Participant | null = null
    let room: Map<WebSocket, Participant> | null = null

    socket.on('message', raw => {
      let message: any
      try {
        message = JSON.parse(raw.toString())
      } catch {
        socket.close(1008, 'Mensaje inválido')
        return
      }

      if (!participant) {
        if (message?.type !== 'join' || !validName(message.userName)) {
          socket.close(1008, 'Participante inválido')
          return
        }
        room = rooms.get(projectId) ?? new Map()
        participant = {
          sessionId,
          userName: message.userName.trim(),
          userColor: colors.includes(message.userColor) ? message.userColor : colors[0],
        }
        rooms.set(projectId, room)
        send(socket, { type: 'snapshot', selfId: sessionId, selfColor: participant.userColor, users: [...room.values()] })
        room.set(socket, participant)
        broadcast(room, socket, { type: 'joined', user: participant })
        return
      }

      if (message?.type === 'profile' && room && validName(message.userName)) {
        participant.userName = message.userName.trim()
        if (colors.includes(message.userColor)) participant.userColor = message.userColor
        send(socket, { type: 'profile', user: participant })
        broadcast(room, socket, { type: 'joined', user: participant })
        return
      }

      if (message?.type === 'cursor' && validCursor(message.cursor) && room) {
        const cursor = message.cursor as Cursor
        participant.cursor = {
          anchor: cursor.anchor,
          head: cursor.head,
          file: cursor.file,
          ...(cursor.anchorLine === undefined ? {} : { anchorLine: cursor.anchorLine }),
          ...(cursor.anchorColumn === undefined ? {} : { anchorColumn: cursor.anchorColumn }),
          ...(cursor.headLine === undefined ? {} : { headLine: cursor.headLine }),
          ...(cursor.headColumn === undefined ? {} : { headColumn: cursor.headColumn }),
          ...(cursor.fileHash === undefined ? {} : { fileHash: cursor.fileHash }),
        }
        broadcast(room, socket, { type: 'cursor', sessionId, cursor: participant.cursor })
      }
    })

    socket.on('close', () => {
      if (!room || !participant) return
      room.delete(socket)
      broadcast(room, socket, { type: 'left', sessionId })
      if (room.size === 0) rooms.delete(projectId)
    })
    socket.on('error', error => console.error('Error de presencia:', error))
  })

  setupHeartbeat(server)
}

// Recuperar cupos si el navegador o el túnel desaparecen sin avisar.
export function setupHeartbeat(server: WebSocketServer, interval = 15_000) {
  const alive = new WeakMap<WebSocket, boolean>()
  server.on('connection', socket => {
    alive.set(socket, true)
    socket.on('pong', () => alive.set(socket, true))
  })
  const heartbeat = setInterval(() => {
    for (const socket of server.clients) {
      if (alive.get(socket) === false) {
        socket.terminate()
      } else {
        alive.set(socket, false)
        socket.ping()
      }
    }
  }, interval)
  server.on('close', () => clearInterval(heartbeat))
}
