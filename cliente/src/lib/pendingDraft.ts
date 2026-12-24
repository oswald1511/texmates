import { applyChanges, decodeChange, getHeads, getLastLocalChange, hasHeads } from '@automerge/automerge'
import type { DocHandle } from '@automerge/automerge-repo'

function encode(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}

// Una clave por cambio: las pestañas no sobrescriben los borradores entre sí.
// Solo se abre después de autorizar la edición y obtener el documento.
export function pendingDraft<T>(handle: DocHandle<T>, signal: AbortSignal, report: (text: string) => void) {
  const prefix = `texmates-draft:${handle.documentId}:`
  const pending = new Set<string>()
  let failed = false, unreadable = false, checking = false
  let timer: number | undefined
  const status = () => report(failed ? 'Sin copia local. No cierres la pestaña mientras haya cambios pendientes.' :
    unreadable ? 'No se pudo recuperar todo el borrador de este navegador.' :
    pending.size ? 'Cambios pendientes de guardar' : '')
  const changes: Uint8Array[] = []
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue
      const value = localStorage.getItem(key)
      if (!value) continue
      try {
        const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0))
        const hash = decodeChange(bytes).hash
        if (key !== prefix + hash) throw Error()
        changes.push(bytes)
        pending.add(hash)
      } catch { unreadable = true }
    }
    if (changes.length) {
      handle.update(doc => applyChanges(doc, changes)[0])
      if (!hasHeads(handle.doc()!, [...pending])) unreadable = true
    }
  } catch { unreadable = true }

  function schedule() {
    if (!pending.size || checking || timer !== undefined || signal.aborted) return
    timer = window.setTimeout(check, 1500)
  }
  async function check() {
    timer = undefined
    checking = true
    try {
      if (!navigator.onLine) return
      const doc = handle.doc()!
      const batch = [...pending].filter(hash => hasHeads(doc, [hash]))
      if (!batch.length) return
      const response = await fetch(`/proyectos/${handle.documentId}/acceso`, {
        headers: { 'X-Texmates-Heads': getHeads(doc).join(',') },
        cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      })
      if (response.status !== 204 || response.headers.get('X-Texmates-Saved') !== '1') return
      for (const hash of batch) {
        try { localStorage.removeItem(prefix + hash) } catch { unreadable = true }
        pending.delete(hash)
      }
      if (!pending.size) failed = false
      status()
    } catch { /* Reintentar sin descartar el lote. */ }
    finally { checking = false; schedule() }
  }
  let last = ''
  function changed() {
    const bytes = getLastLocalChange(handle.doc()!)
    if (!bytes) return
    const hash = decodeChange(bytes).hash
    if (hash === last) return
    last = hash
    pending.add(hash)
    try { localStorage.setItem(prefix + hash, encode(bytes)) }
    catch { failed = true }
    status()
    schedule()
  }
  handle.on('heads-changed', changed)
  window.addEventListener('beforeunload', event => {
    if (failed && pending.size) { event.preventDefault(); event.returnValue = true }
  }, { signal })
  signal.addEventListener('abort', () => {
    clearTimeout(timer)
    handle.off('heads-changed', changed)
  }, { once: true })
  status()
  schedule()
}
