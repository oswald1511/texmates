import assert from 'node:assert/strict'
import test from 'node:test'
import * as Automerge from '@automerge/automerge'
import { cbor } from '@automerge/automerge-repo'
import { WebSocketServer } from 'ws'
import { ProjectWebSocket } from '../dist/projectWebSocket.js'

const peerId = 'test-client'
const serverId = 'test-server'
const documentId = 'project-1'
const source = Automerge.from({ text: 'Contenido de prueba' })
const [, readRequest] = Automerge.generateSyncMessage(Automerge.init(), Automerge.initSyncState())
const [doc, state] = Automerge.receiveSyncMessage(source, Automerge.initSyncState(), readRequest)
const [, writeRequest] = Automerge.generateSyncMessage(doc, state)

function connect(role) {
  const adapter = new ProjectWebSocket(new WebSocketServer({ noServer: true }))
  adapter.peerId = serverId
  const messages = []
  const sent = []
  const socket = {
    readyState: 1,
    code: undefined,
    send(message) { sent.push(message) },
    close(code) { this.code = code },
  }
  adapter.on('message', message => messages.push(message))
  adapter.authorize(socket, { id: documentId, role })
  adapter.receiveMessage(cbor.encode({
    type: 'join', senderId: peerId, supportedProtocolVersions: ['1'], peerMetadata: {},
  }), socket)
  assert.equal(sent.length, 1)
  return { adapter, messages, sent, socket }
}

function frame(type, data, id = documentId) {
  return { type, documentId: id, data, senderId: peerId, targetId: serverId }
}

test('solo lectura puede sincronizar la lectura pero no puede enviar cambios', () => {
  assert(Automerge.decodeSyncMessage(writeRequest).changes.length > 0)
  const { adapter, messages, socket } = connect('view')
  adapter.receiveMessage(cbor.encode(frame('request', readRequest)), socket)
  adapter.receiveMessage(cbor.encode(frame('sync', writeRequest)), socket)
  assert.equal(messages.length, 1)
  assert.equal(socket.code, 1008)
})

test('un enlace de edición solo habilita mensajes de su documento', () => {
  const { adapter, messages, sent, socket } = connect('edit')
  adapter.receiveMessage(cbor.encode(frame('sync', writeRequest)), socket)
  adapter.send({ ...frame('sync', writeRequest, 'project-2'), senderId: serverId, targetId: peerId })
  adapter.receiveMessage(cbor.encode(frame('request', readRequest, 'project-2')), socket)
  assert.equal(messages.length, 1)
  assert.equal(sent.length, 1)
  assert.equal(socket.code, 1008)
})
