export function webSocketUrl(path = ''): string {
  const { protocol, host, hostname } = window.location
  const scheme = protocol === 'https:' ? 'wss:' : 'ws:'
  if (import.meta.env.MODE === 'prueba') {
    return `${scheme}//${host}${path || '/sync'}`
  }
  return `${scheme}//${hostname}:3001${path}`
}
