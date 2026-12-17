export type LatexIssue = { message: string; path?: string; line?: number }

export function latexErrors(log: string, paths: string[]) {
  const files = [...paths].sort((a,b) => b.length - a.length)
  const stack: (string | undefined)[] = []
  const issues: LatexIssue[] = []
  let pending: LatexIssue | undefined
  for (const row of log.split(/\r?\n/)) {
    if (/^(?:!|.+?:\d+:)\s+==> Fatal error/.test(row)) {
      pending = undefined
      stack.length = 0
      continue
    }
    if (row === '! Emergency stop.' && pending?.message.includes('not found')) continue
    const direct = row.match(/^(.+?):(\d+):\s*(.+)$/)
    if (direct) {
      const path = files.find(f => direct[1] === f || direct[1]!.endsWith('/' + f))
      issues.push({ path, line: Number(direct[2]), message: direct[3]! })
      pending = undefined
    } else if (row.startsWith('!')) {
      pending = { message: row.slice(1).trim(), path: stack.at(-1) }
      issues.push(pending)
    } else if (pending) {
      const line = row.match(/^l\.(\d+)\b/)
      if (line) {
        pending.line = Number(line[1])
        pending = undefined
      }
    } else {
      // TeX anida los archivos abiertos, incluidos los paquetes, entre paréntesis.
      for (const match of row.matchAll(/[()]/g)) {
        if (match[0] === ')') stack.pop()
        else {
          const rest = row.slice(match.index! + 1).replace(/^"?(\.\/)?/, '')
          stack.push(files.find(f => rest.startsWith(f) && /^[\s()"]?$/.test(rest.charAt(f.length))))
        }
      }
    }
  }
  const unique = new Map(issues.map(issue => [JSON.stringify(issue), issue]))
  return [...unique.values()]
}
