export const usesProjectLinks = import.meta.env.MODE === 'prueba-enlaces'
export const isTestClient = import.meta.env.MODE === 'prueba' || usesProjectLinks

export function webSocketUrl(path = ''): string {
  const { protocol, host, hostname } = window.location
  const scheme = protocol === 'https:' ? 'wss:' : 'ws:'
  if (isTestClient) {
    return `${scheme}//${host}${path || '/sync'}`
  }
  return `${scheme}//${hostname}:3001${path}`
}
