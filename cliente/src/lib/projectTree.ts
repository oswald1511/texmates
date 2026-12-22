export type Entry = { id: string; path: string; kind: 'text' | 'folder' | 'image' }
export type TreeData = {
  files: Record<string, string>
  // Una clave por elemento evita que dos clientes inicialicen mapas en conflicto.
  [key: `entry:${string}`]: Omit<Entry, 'id'>
}

export const basename = (path: string) => path.split('/').pop()!
export const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const join = (dir: string, name: string) => dir ? `${dir}/${name}` : name
export const validPath = (path: string) => path.length <= 240 && path.split('/').every(part =>
  part && part !== '.' && part !== '..' && !/[\\:*?"<>|\x00-\x1f]/.test(part) && part.trim() === part)

export function entries(doc: TreeData): Entry[] {
  const result: Entry[] = []
  for (const id of Object.keys(doc.files)) {
    const path = id === 'main.tex' ? id : doc[`entry:${id}`]?.path ?? id
    result.push({ id, path, kind: 'text' })
  }
  for (const key of Object.keys(doc)) {
    if (!key.startsWith('entry:')) continue
    const id = key.slice(6)
    const item = doc[`entry:${id}`]
    if (item?.kind === 'folder' || (item?.kind === 'image' && /^[a-f0-9]{32}\.(png|jpg)$/.test(id))) {
      result.push({ id, path: item.path, kind: item.kind })
    }
  }
  const paths = new Set(result.map(item => item.path))
  for (const path of [...paths]) {
    if (typeof path !== 'string') continue
    for (let dir = parent(path); dir; dir = parent(dir)) {
      if (!paths.has(dir)) {
        result.push({ id: `implicit:${dir}`, path: dir, kind: 'folder' })
        paths.add(dir)
      }
    }
  }
  return result.filter(item => typeof item.path === 'string')
}

export function imageUrl(project: string, id: string) {
  return `/proyectos/${project}/imagenes/${id}`
}

export async function uploadImage(project: string, file: File) {
  const response = await fetch(`/proyectos/${project}/imagenes`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${location.hash.slice(1)}` },
    body: file,
  })
  if (!response.ok) throw new Error(response.status === 413
    ? 'Límite de imágenes: 5 MB por archivo, 25 MB activos y 50 MB en el historial.'
    : response.status === 415 ? 'Formato de imagen inválido o no admitido.'
    : response.status === 422 ? 'No se pudo convertir la primera página del PDF. Revisá que sea válido y no tenga contraseña.'
    : 'No se pudo guardar el cambio. Volvé a intentar.')
  return (await response.json()).id as string
}
