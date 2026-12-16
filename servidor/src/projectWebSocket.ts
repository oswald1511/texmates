import { decodeSyncMessage } from '@automerge/automerge'
import { cbor } from '@automerge/automerge-repo'
import { NodeWSServerAdapter } from '@automerge/automerge-repo-network-websocket'
import { WebSocket } from 'ws'
import type { ProjectGrant } from './projectLinks.js'

export class ProjectWebSocket extends NodeWSServerAdapter {
  private grants = new WeakMap<WebSocket, ProjectGrant>()
  private senders = new WeakMap<WebSocket, string>()

  authorize(socket: WebSocket, grant: ProjectGrant) {
    this.grants.set(socket, grant)
  }

  override receiveMessage(bytes: Uint8Array, socket: WebSocket) {
    if (socket.readyState !== WebSocket.OPEN) return
    const grant = this.grants.get(socket)
    try {
      const incoming = cbor.decode(bytes)
      if (typeof incoming !== 'object' || incoming === null) throw new Error('Mensaje inválido')
      const { type, senderId, targetId, documentId, data, supportedProtocolVersions } = incoming as Record<string, unknown>
      if (!grant || typeof senderId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(senderId)) {
        throw new Error('Remitente inválido')
      }
      const joined = this.senders.get(socket)
      if (type === 'join' && !joined && !(senderId in this.sockets)) {
        if (!Array.isArray(supportedProtocolVersions) || !supportedProtocolVersions.includes('1')) {
          throw new Error('Versión del protocolo no admitida')
        }
        this.senders.set(socket, senderId)
        // No aceptar storageId ni otra metadata persistente aportada por el cliente.
        return super.receiveMessage(cbor.encode({
          type, senderId, supportedProtocolVersions: ['1'], peerMetadata: { isEphemeral: true },
        }), socket)
      }
      if (joined !== senderId || documentId !== grant.id || targetId !== this.peerId) {
        throw new Error('Documento no autorizado')
      }
      if (type === 'request' || type === 'sync') {
        if (!(data instanceof Uint8Array)) throw new Error('Mensaje inválido')
        if (grant.role === 'view' && decodeSyncMessage(data).changes.length > 0) {
          throw new Error('El enlace solo permite ver')
        }
      } else if (type !== 'doc-unavailable') {
        throw new Error('Mensaje inválido')
      }
      super.receiveMessage(bytes, socket)
    } catch {
      socket.close(1008, 'Mensaje no permitido')
    }
  }

  override send(message: Parameters<NodeWSServerAdapter['send']>[0]) {
    if ('documentId' in message) {
      const socket = this.sockets[message.targetId]
      if (!socket || this.grants.get(socket)?.id !== message.documentId) return
    }
    super.send(message)
  }
}
