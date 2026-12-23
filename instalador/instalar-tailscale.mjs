import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = join(process.env.ProgramFiles,'Tailscale','tailscale.exe')
const msi = 'tailscale-setup-1.106.6-amd64.msi'
const digest = '9b7bef47bc3b6eb717118fc591413321eb0737c59b801c5347ec71dd25cab38b'
export class SetupError extends Error {}

export async function installTailscale(signal) {
  if (existsSync(cli)) return
  console.log('[..] Descargando Tailscale desde pkgs.tailscale.com…')
  const timeout = AbortSignal.timeout(300_000)
  const response = await fetch(`https://pkgs.tailscale.com/stable/${msi}`, {
    signal: signal ? AbortSignal.any([signal,timeout]) : timeout,
  })
  if (!response.ok) throw new SetupError(`Descarga de Tailscale: HTTP ${response.status}`)
  const bytes = await response.bytes()
  if (createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw new SetupError('La descarga de Tailscale no coincide con la versión esperada.')
  }
  const temp = await mkdtemp(join(tmpdir(), 'texmates-'))
  try {
    const file = join(temp, msi)
    await writeFile(file, bytes, { flag: 'wx' })
    signal?.throwIfAborted()
    console.log('[..] Aceptá el permiso de Windows para instalar Tailscale.')
    const { status } = spawnSync(join(process.env.SystemRoot,'System32','msiexec.exe'),
      ['/i', file, '/passive', '/norestart'], { stdio: 'ignore' })
    if (status === 3010) throw new SetupError('Reiniciá Windows y volvé a abrir Texmates.')
    if (status !== 0 || !existsSync(cli)) throw new SetupError(`No se instaló Tailscale (código ${status}). Volvé a abrir Texmates.`)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
