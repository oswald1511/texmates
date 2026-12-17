import { execFile } from 'node:child_process'
import type { LatexEngine, LatexResult } from './latexEngine.js'

export function createSshEngine(key: string): LatexEngine {
  return files => new Promise<LatexResult>((resolve, reject) => {
    const payload = Object.create(null)
    for (const [path, value] of Object.entries(files)) {
      payload[path] = typeof value === 'string' ? value : Buffer.from(value).toString('base64')
    }
    const child = execFile('ssh.exe', [
      '-F', 'none', '-T', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5',
      '-o', `UserKnownHostsFile="${key.replaceAll('\\', '/')}.hosts"`,
      '-i', key, 'compiler@192.168.247.2',
    ], { windowsHide: true, timeout: 36_000, maxBuffer: 40_000_000 }, (error, stdout) => {
      if (error) return reject(error)
      try {
        const result = JSON.parse(stdout)
        if (typeof result.success !== 'boolean' || typeof result.log !== 'string' ||
          (result.success && (typeof result.pdf !== 'string' || !result.pdf.startsWith('JVBERi0')))) {
          throw new Error('Respuesta inválida')
        }
        resolve(result.success
          ? { success: true, pdf: result.pdf, log: result.log }
          : { success: false, log: result.log })
      } catch (err) { reject(err) }
    })
    child.stdin!.on('error', () => child.kill())
    child.stdin!.end(JSON.stringify(payload))
  })
}
