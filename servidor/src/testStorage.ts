import { NodeFSStorageAdapter } from '@automerge/automerge-repo-storage-nodefs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

export type StorageFailure = 'quota' | 'disk'

async function storedBytes(directory: string): Promise<number> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  let bytes = 0
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) bytes += await storedBytes(path)
    else if (entry.isFile()) bytes += (await stat(path)).size
    else throw new Error('La carpeta de documentos de prueba contiene un archivo especial')
  }
  return bytes
}

export class TestStorage extends NodeFSStorageAdapter {
  private queue = Promise.resolve()
  private failed: StorageFailure | null = null

  private constructor(
    private readonly directory: string,
    private readonly maximum: number,
    private bytes: number,
    private readonly onFailure: (reason: StorageFailure) => void,
  ) {
    super(directory)
    if (bytes >= maximum) this.failed = 'quota'
  }

  static async open(directory: string, maximum: number, onFailure: (reason: StorageFailure) => void) {
    return new TestStorage(directory, maximum, await storedBytes(directory), onFailure)
  }

  get failure() {
    return this.failed
  }

  override save(key: string[], binary: Uint8Array) {
    return this.mutate(async () => {
      const previous = await super.load(key)
      const next = this.bytes - (previous?.byteLength ?? 0) + binary.byteLength
      if (next > this.maximum) {
        this.fail('quota')
        throw new Error('Se alcanzó la cuota de documentos de prueba')
      }
      await super.save(key, binary)
      this.bytes = next
    })
  }

  override remove(key: string[]) {
    return this.mutate(async () => {
      const previous = await super.load(key)
      await super.remove(key)
      this.bytes -= previous?.byteLength ?? 0
    })
  }

  override removeRange(keyPrefix: string[]) {
    return this.mutate(async () => {
      await super.removeRange(keyPrefix)
      this.bytes = await storedBytes(this.directory)
    })
  }

  private fail(reason: StorageFailure) {
    this.failed = reason
    this.onFailure(reason)
  }

  private mutate(operation: () => Promise<void>) {
    const pending = this.queue.then(async () => {
      if (this.failed) throw new Error('El almacenamiento de prueba está cerrado a cambios')
      try {
        await operation()
      } catch (error) {
        if (!this.failed) this.fail('disk')
        throw error
      }
    })
    this.queue = pending.catch(() => {})
    return pending
  }
}
