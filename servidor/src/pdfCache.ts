type Entry = {
  version: string
  body: Buffer
  expires: number
  timer: NodeJS.Timeout
}

// El orden del Map va del menos al más recientemente solicitado.
// Guardar la respuesta UTF-8 permite contabilizar también el log y el base64.
export class PdfCache {
  private entries = new Map<string, Entry>()
  private bytes = 0

  constructor(
    private readonly limit = 128_000_000,
    private readonly idleMs = 30 * 60_000,
    private readonly now = Date.now,
  ) {}

  delete(id: string) {
    const entry = this.entries.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    this.bytes -= entry.body.length
    this.entries.delete(id)
  }

  clear() {
    for (const id of this.entries.keys()) this.delete(id)
  }

  get(id: string, version: string) {
    const entry = this.entries.get(id)
    if (!entry) return
    if (entry.expires <= this.now()) {
      this.delete(id)
      return
    }
    if (entry.version !== version) return
    entry.expires = this.now() + this.idleMs
    entry.timer.refresh()
    this.entries.delete(id)
    this.entries.set(id, entry)
    return entry.body
  }

  put(id: string, version: string, body: Buffer) {
    this.delete(id)
    if (body.length > this.limit) return
    while (this.bytes + body.length > this.limit) {
      this.delete(this.entries.keys().next().value!)
    }
    const timer = setTimeout(() => this.delete(id), this.idleMs).unref()
    this.entries.set(id, { version, body, expires: this.now() + this.idleMs, timer })
    this.bytes += body.length
  }
}
