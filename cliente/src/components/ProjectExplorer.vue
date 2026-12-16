<script setup lang="ts">
import { computed, ref } from 'vue'
import { basename, imageRequest, imageUrl, join, parent, validPath, type Entry } from '../lib/projectTree'

const props = defineProps<{ items: Entry[]; active: string; project: string; readonly: boolean; uploads: boolean }>()
const emit = defineEmits<{
  open: [id: string]
  create: [entry: Entry, text: string]
  move: [item: Entry, path: string]
  remove: [item: Entry]
}>()
const closed = ref(new Set<string>())
const input = ref<HTMLInputElement>()
const preview = ref<HTMLDialogElement>()
const photo = ref('')
const menu = ref<{ item: Entry; x: number; y: number }>()
const dragged = ref<Entry>()
const destination = ref('')
const notice = ref('')
const busy = ref(false)
const rows = computed(() => {
  const children = new Map<string, Entry[]>()
  for (const item of props.items) {
    if (!item.path) continue
    const dir = parent(item.path)
    if (!children.has(dir)) children.set(dir, [])
    children.get(dir)!.push(item)
  }
  const list: Entry[] = []
  const visit = (dir: string) => {
    const group = children.get(dir) ?? []
    children.delete(dir)
    group.sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || a.path.localeCompare(b.path))
    for (const item of group) {
      list.push(item)
      if (item.kind === 'folder' && !closed.value.has(item.id)) visit(item.path)
    }
  }
  visit('')
  return list
})

function open(item: Entry) {
  if (item.kind === 'text') emit('open', item.id)
  else if (item.kind === 'image') {
    photo.value = item.id
    preview.value?.showModal()
  } else if (!closed.value.delete(item.id)) closed.value.add(item.id)
}

function options(event: MouseEvent, item: Entry) {
  menu.value = { item, x: Math.max(4, Math.min(event.clientX, innerWidth - 196)), y: Math.max(4, Math.min(event.clientY, innerHeight - 270)) }
}

function choose(kind: Entry['kind'], dir = '') {
  menu.value = undefined
  if (props.readonly) return
  if (kind === 'image') {
    destination.value = dir
    input.value?.click()
    return
  }
  const name = prompt(kind === 'folder' ? 'Nombre de la carpeta:' : 'Nombre del archivo (ej: capitulo1.tex):')?.trim()
  if (!name) return
  const path = join(dir, name)
  if (!available(path, name, kind)) return
  emit('create', { id: crypto.randomUUID(), kind, path }, '')
  expand(dir)
}

function expand(dir: string) {
  for (const item of props.items) if (item.path === dir) closed.value.delete(item.id)
}

function available(path: string, name: string, kind: Entry['kind']) {
  if (!validPath(path) || name.includes('/')) return alert('Nombre inválido o ruta demasiado larga.')
  if (kind === 'text' && !/\.(tex|bib|sty|cls|txt|bst|def|cfg)$/i.test(name)) return alert('Usá una extensión de texto LaTeX, por ejemplo .tex o .bib.')
  if (kind === 'image' && !/\.(png|jpe?g)$/i.test(name)) return alert('Solo se admiten imágenes PNG y JPG.')
  if (props.items.some(item => item.path === path)) return alert('Ya existe un elemento con ese nombre.')
  return true
}

function move(item: Entry, dir: string, name = basename(item.path)) {
  menu.value = undefined
  const path = join(dir, name)
  if (!name || props.readonly || item.id === 'main.tex' || path === item.path) return
  if (dir === item.path || dir.startsWith(item.path + '/')) return alert('No podés mover una carpeta dentro de sí misma.')
  if (!available(path, name, item.kind)) return
  if (item.kind === 'image' && name.toLowerCase().endsWith('.png') !== item.id.endsWith('.png')) return alert('Conservá el formato original.')
  if (props.items.some(i => i.path.startsWith(item.path + '/') && !validPath(path + i.path.slice(item.path.length)))) return alert('La ruta resultante es demasiado larga.')
  emit('move', item, path)
  expand(dir)
  notice.value = path
}

function rename(item: Entry) {
  move(item, parent(item.path), prompt('Nuevo nombre:', basename(item.path))?.trim() || '')
}

async function upload(files: FileList | null, dir: string) {
  if (!files || props.readonly || busy.value) return
  busy.value = true
  try {
    for (const file of Array.from(files)) {
      const path = join(dir, file.name)
      const kind = /\.(png|jpe?g)$/i.test(file.name) ? 'image' : 'text'
      if (!available(path, file.name, kind)) continue
      if (file.size > (kind === 'image' ? 5_000_000 : 500_000)) throw new Error('Máximo: 5 MB por imagen y 500 KB por texto.')
      if (kind === 'image' && !props.uploads) throw new Error('Las imágenes requieren un proyecto con enlace.')
      if (kind === 'image' && file.type !== (/\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg')) {
        throw new Error('El formato de la imagen no coincide con la extensión.')
      }
      const id = kind === 'image' ? await imageRequest(props.project, '', file) : crypto.randomUUID()
      emit('create', { id, kind, path }, kind === 'text' ? await file.text() : '')
      expand(dir)
    }
  } catch (error) {
    alert(error instanceof Error ? error.message : 'No se pudo subir el archivo.')
  } finally {
    busy.value = false
    if (input.value) input.value.value = ''
  }
}

function drop(event: DragEvent, dir = '') {
  if (dragged.value) move(dragged.value, dir)
  else if (event.dataTransfer) void upload(event.dataTransfer.files, dir)
  dragged.value = undefined
}

function copy(path: string) {
  menu.value = undefined
  void navigator.clipboard.writeText(path).catch(() => prompt('Copiá la ruta:', path))
}
</script>

<template>
  <div class="explorer" @dragover.prevent @drop.prevent="drop($event)" @keydown.esc="menu = undefined">
    <header>
      <strong>Archivos</strong>
      <template v-if="!readonly">
        <button title="Nuevo archivo" aria-label="Nuevo archivo" @click="choose('text')"><svg viewBox="0 0 24 24"><path d="M13 21H4V3h10l5 5v5M14 3v6h5M18 14v8m-4-4h8"/></svg></button>
        <button title="Nueva carpeta" aria-label="Nueva carpeta" @click="choose('folder')"><svg viewBox="0 0 24 24"><path d="M12 20H2V5h8l2 3h10v5m-4 1v8m-4-4h8"/></svg></button>
        <button title="Subir archivos" aria-label="Subir archivos" :disabled="busy" @click="choose('image')"><svg viewBox="0 0 24 24"><path d="M12 16V3m-6 6 6-6 6 6M3 15v6h18v-6"/></svg></button>
        <input ref="input" type="file" hidden multiple accept=".png,.jpg,.jpeg,.tex,.bib,.sty,.cls,.txt,.bst,.cfg,.def" @change="upload(input?.files ?? null, destination)">
      </template>
    </header>
    <div class="list">
      <div v-for="item in rows" :key="item.id" class="row" :class="{active:item.id === active}" :title="item.path"
        :style="{paddingLeft: `${6 + 13 * (item.path.split('/').length - 1)}px`}"
        :draggable="!readonly && item.id !== 'main.tex'" @dragstart="dragged = item; $event.dataTransfer?.setData('text/plain', item.path)" @dragend="dragged = undefined"
        @drop.prevent.stop="drop($event, item.kind === 'folder' ? item.path : parent(item.path))" @contextmenu.prevent="options($event,item)">
        <button class="name" @click="open(item)">
          <span>{{ item.kind === 'folder' ? closed.has(item.id) ? '▸' : '▾' : item.kind === 'image' ? '▧' : '𝑇' }}</span>
          <span>{{ basename(item.path) }}</span>
        </button>
        <button :aria-label="`Opciones de ${item.path}`" @click="options($event,item)">⋯</button>
      </div>
    </div>
    <p v-if="busy" role="status">Subiendo…</p>
    <p v-if="notice" role="status">Actualizá las rutas en LaTeX: <br>{{ notice }}<br><button @click="copy(notice)">Copiar ruta</button><button @click="notice = ''">Cerrar</button></p>
    <Teleport to="body">
      <div v-if="menu" class="backdrop" @click="menu = undefined" @contextmenu.prevent="menu = undefined">
        <div class="options" :style="{left: menu.x+'px',top: menu.y+'px'}">
          <button @click="copy(menu.item.path)">Copiar ruta</button>
          <template v-if="!readonly">
            <template v-if="menu.item.kind === 'folder'">
              <button @click="choose('text',menu.item.path)">Nuevo archivo</button>
              <button @click="choose('folder',menu.item.path)">Nueva carpeta</button>
              <button @click="choose('image',menu.item.path)">Subir archivos</button>
            </template>
            <template v-if="menu.item.id !== 'main.tex'">
              <button @click="rename(menu.item)">Renombrar</button>
              <button @click="emit('remove',menu.item)">Eliminar</button>
            </template>
          </template>
        </div>
      </div>
    </Teleport>
    <dialog ref="preview" @click="preview?.close()"><button>Cerrar</button><img v-if="photo" :src="imageUrl(project,photo)" alt="Vista previa"></dialog>
  </div>
</template>

<style scoped>
.explorer{display:flex;flex-direction:column;min-height:0;flex:1;color:var(--text);font-size:13px}
header,.row,.name{display:flex;align-items:center}
header{padding:6px;border-bottom:1px solid var(--border);background:var(--surface);min-height:30px}
strong,.name{flex:1;min-width:0}
strong,.name span:last-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
button{border:0;background:none;color:inherit;font:inherit;cursor:pointer;padding:6px;border-radius:5px}
button:hover,.row:hover{background:var(--surface-raised,#302b40)}
svg{display:block;width:16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linejoin:round}
.list{overflow:auto;padding:6px 3px;flex:1}
.row{border-radius:5px}
.name{gap:8px;text-align:left}
.name span:first-child{color:#c5a2ff;font-size:16px}
.active{background:var(--accent-bg);color:#ff9bb5}
.backdrop{position:fixed;inset:0;z-index:5000}
.options,dialog{background:var(--surface,#211e30);color:var(--text,#eee);border:1px solid var(--border,#514960);border-radius:9px;box-shadow:0 6px 26px #0006}
.options{position:fixed;display:grid;padding:5px;width:178px;max-height:90vh;overflow:auto;font:13px system-ui}
.options button{text-align:left;padding:9px}
p{overflow-wrap:anywhere;padding:8px}
dialog img{display:block;max-width:80vw;max-height:75vh}
dialog::backdrop{background:#0009}
</style>
