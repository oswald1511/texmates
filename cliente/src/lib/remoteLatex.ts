import type { Entry } from './projectTree'

export async function compileRemote(id: string, entries: Entry[], files: Record<string, string | Uint8Array>,
  signal: AbortSignal, progress: (message: string) => void) {
  const manifest = entries.filter(item => item.kind !== 'folder')
    .map(item => [item.path, item.kind, item.kind === 'image' ? item.id : files[item.path]] as const)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  const bytes = new TextEncoder().encode(JSON.stringify(manifest))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const version = Array.from(hash, n => n.toString(16).padStart(2, '0')).join('')
  const url = `/proyectos/${id}/compilar`
  const options = { method: 'POST', signal, headers: { 'X-Texmates-Version': version } }
  let done = false
  async function check() {
    try {
      const r = await fetch(`${url}/estado`, options)
      if (!r.ok) return
      const { message } = await r.json()
      if (!done && !signal.aborted) progress(message)
    } catch { /* Una consulta de estado fallida no cancela el PDF. */ }
    if (!done && !signal.aborted) timer = setTimeout(check, 700)
  }
  let timer = setTimeout(check, 500)
  const response = await fetch(url, options).finally(() => {
    done = true
    clearTimeout(timer)
    progress('')
  })
  if (response.status === 409) throw new Error('El documento cambió o todavía se está sincronizando. Volvé a compilar.')
  if (response.status === 429) {
    const limit = response.headers.get('X-Texmates-Limit')
    if (limit === 'busy') throw new Error('Ya hay una compilación en curso en este navegador. Esperá a que termine.')
    if (limit === 'minute') throw new Error(`Alcanzaste las 12 compilaciones por minuto. Volvé a intentar en ${response.headers.get('Retry-After')} s.`)
    throw new Error('El compilador está ocupado. Volvé a intentar en unos segundos.')
  }
  if (response.status === 403) throw new Error('No tenés acceso a este proyecto.')
  if (response.status === 422 || response.status === 413) throw new Error('Revisá las rutas, los formatos y el tamaño del proyecto.')
  if (!response.ok) throw new Error('El compilador no está disponible o se superó el límite de tiempo o memoria.')
  const result = await response.json() as { success: boolean; pdf?: string; log: string }
  const raw = result.pdf && atob(result.pdf)
  const pdf = raw ? new Uint8Array(raw.length) : undefined
  if (raw && pdf) {
    for (let i = 0; i < raw.length; i++) pdf[i] = raw.charCodeAt(i)
  }
  return { success: result.success, pdf, log: result.log }
}
