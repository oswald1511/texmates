import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname } from 'node:path'

const sessionCookie = 'texmates_prueba'
const duration = 2 * 60 * 60 * 1000
const attemptWindow = 60_000
const maxAttempts = 20

function digest(value: string) {
  return createHash('sha256').update(value).digest()
}

export function createTestAccess(origin: string, invitationPath: string, storageStatus: () => 204 | 503 | 507) {
  const secure = origin.startsWith('https:') ? '; Secure' : ''
  const invitation = randomBytes(32).toString('base64url')
  const expectedInvitation = digest(`Bearer ${invitation}`)
  const session = randomBytes(32).toString('base64url')
  const expectedSession = digest(session)
  let expiresAt = 0
  let attemptsUntil = 0
  let attempts = 0

  function hasSession(request: IncomingMessage): boolean {
    if (Date.now() >= expiresAt) return false
    const prefix = `${sessionCookie}=`
    const cookie = request.headers.cookie?.split(';')
      .map(part => part.trim())
      .find(part => part.startsWith(prefix))
    return cookie !== undefined && timingSafeEqual(digest(cookie.slice(prefix.length)), expectedSession)
  }

  function handleRequest(request: IncomingMessage, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store')
    if (request.method === 'POST' && request.headers.origin !== origin) {
      response.writeHead(403).end()
      return
    }

    const now = Date.now()
    if (now >= expiresAt) {
      response.writeHead(410).end()
      return
    }
    if (request.method === 'GET') {
      response.writeHead(hasSession(request) ? storageStatus() : 401).end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'GET, POST' }).end()
      return
    }

    if (now >= attemptsUntil) {
      attempts = 0
      attemptsUntil = now + attemptWindow
    }
    if (attempts >= maxAttempts) {
      response.writeHead(429, { 'Retry-After': Math.ceil((attemptsUntil - now) / 1000) }).end()
      return
    }
    attempts++

    const supplied = digest(request.headers.authorization ?? '')
    if (!timingSafeEqual(supplied, expectedInvitation)) {
      response.writeHead(401).end()
      return
    }

    const remainingSeconds = Math.ceil((expiresAt - now) / 1000)
    response.writeHead(storageStatus(), {
      'Set-Cookie': `${sessionCookie}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${remainingSeconds}${secure}`,
    }).end()
  }

  return {
    start(onExpiration: () => void) {
      mkdirSync(dirname(invitationPath), { recursive: true })
      writeFileSync(invitationPath, `${invitation}\n`, { mode: 0o600 })
      expiresAt = Date.now() + duration
      return setTimeout(onExpiration, duration).unref()
    },
    handleRequest,
    hasSession,
    allowsUpgrade(request: IncomingMessage) {
      return request.headers.origin === origin && hasSession(request)
    },
  }
}
