<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { basename, uploadImage, imageUrl, join, parent, validPath, type Entry } from '../lib/projectTree'

const props = defineProps<{ items: Entry[]; active: string; project: string; readonly: boolean; uploads: boolean; pdfFigures: boolean; remove: (item: Entry) => Promise<void> }>()
const emit = defineEmits<{
  open: [id: string]
  create: [entry: Entry, text: string]
  move: [item: Entry, path: string]
}>()
const closed = ref(new Set<string>())
const input = ref<HTMLInputElement>()
const preview = ref<HTMLDialogElement>()
const photo = ref('')
const menu = ref<{ item: Entry; x: number; y: number }>()
const dragged = ref<Entry>()
const destination = ref('')
const modal = ref<HTMLDialogElement>()
const nameField = ref<HTMLInputElement>()
const draft = ref('')
const errorMessage = ref('')
const saving = ref(false)
type Action =
  | { type: 'create'; kind: 'folder' | 'text'; dir: string }
  | { type: 'rename' | 'remove'; item: Entry }
  | { type: 'message'; title: string }
const action = ref<Action>()
const title = computed(() => {
  const task = action.value
  if (!task) return ''
  if (task.type === 'message') return task.title
  const folder = (task.type === 'create' ? task.kind : task.item.kind) === 'folder'
  if (task.type === 'create') return folder ? 'Nueva carpeta' : 'Nuevo archivo'
  return `${task.type === 'rename' ? 'Renombrar' : 'Eliminar'} ${folder ? 'carpeta' : 'archivo'}`
})

async function show(task: Action, message = '') {
  menu.value = undefined
  action.value = task
  errorMessage.value = message
  draft.value = task.type === 'rename' ? basename(task.item.path) : ''
  await nextTick()
  modal.value?.showModal()
  if (nameField.value) {
    nameField.value.focus()
    const dot = draft.value.lastIndexOf('.')
    nameField.value.setSelectionRange(0, task.type === 'rename' && task.item.kind !== 'folder' && dot > 0 ? dot : draft.value.length)
  }
}

function fail(message: string) {
  if (modal.value?.open) errorMessage.value = message
  else void show({ type: 'message', title: 'Archivos' }, message)
  return false
}

async function submit() {
  const task = action.value
  if (!task || saving.value) return
  if (task.type === 'message') return modal.value?.close()
  if (props.readonly) return fail('El proyecto es de solo lectura.')
  const name = draft.value.trim()
  if (task.type !== 'remove' && !name) return fail('Escribí un nombre.')
  if (task.type === 'create') {
    const path = join(task.dir, name)
    if (task.dir && !props.items.some(i => i.kind === 'folder' && i.path === task.dir)) return fail('La carpeta de destino cambió.')
    if (!available(path, name, task.kind)) return
    emit('create', { id: crypto.randomUUID(), kind: task.kind, path }, '')
    expand(task.dir)
  } else {
    const item = props.items.find(i => i.id === task.item.id)
    if (!item || item.path !== task.item.path) return fail('El elemento cambió. Volvé a abrir el menú.')
    if (task.type === 'rename') {
      if (name !== basename(item.path) && !move(item, parent(item.path), name)) return
    } else {
      saving.value = true
      try {
        await props.remove(item)
      } catch (error) {
        return fail(error instanceof Error ? error.message : 'No se pudo eliminar el elemento.')
      } finally {
        saving.value = false
      }
    }
  }
  modal.value?.close()
}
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
  void show({ type: 'create', kind, dir })
}

function expand(dir: string) {
  for (const item of props.items) if (item.path === dir) closed.value.delete(item.id)
}

function available(path: string, name: string, kind: Entry['kind']) {
  if (!validPath(path) || name.includes('/')) return fail('Nombre inválido o ruta demasiado larga.')
  if (kind === 'text' && !/\.(tex|bib|sty|cls|txt|bst|def|cfg)$/i.test(name)) return fail('Usá una extensión de texto LaTeX, por ejemplo .tex o .bib.')
  if (kind === 'image' && !/\.(png|jpe?g)$/i.test(name) && !(props.pdfFigures && /\.pdf$/i.test(name))) return fail('Solo se admiten imágenes PNG y JPG.')
  if (/^main\.pdf$/i.test(path)) return fail('El nombre main.pdf está reservado para el resultado.')
  if (props.items.some(item => item.path === path)) return fail('Ya existe un elemento con ese nombre.')
  return true
}

function move(item: Entry, dir: string, name = basename(item.path)) {
  menu.value = undefined
  const path = join(dir, name)
  if (!name || props.readonly || item.id === 'main.tex' || path === item.path) return
  if (dir === item.path || dir.startsWith(item.path + '/')) return fail('No podés mover una carpeta dentro de sí misma.')
  if (!available(path, name, item.kind)) return
  if (item.kind === 'image' && (/\.(png|pdf)$/i.test(name) !== item.id.endsWith('.png') ||
    /\.pdf$/i.test(name) !== /\.pdf$/i.test(item.path))) return fail('Conservá el formato original.')
  if (props.items.some(i => i.path.startsWith(item.path + '/') && !validPath(path + i.path.slice(item.path.length)))) return fail('La ruta resultante es demasiado larga.')
  emit('move', item, path)
  expand(dir)
  return true
}

async function upload(files: FileList | null, dir: string) {
  if (!files || props.readonly || busy.value) return
  busy.value = true
  try {
    for (const file of Array.from(files)) {
      const path = join(dir, file.name)
      const pdf = /\.pdf$/i.test(file.name)
      const kind = /\.(png|jpe?g|pdf)$/i.test(file.name) ? 'image' : 'text'
      if (!available(path, file.name, kind)) continue
      if (file.size > (kind === 'image' ? 5_000_000 : 500_000)) throw new Error('Máximo: 5 MB por imagen y 500 KB por texto.')
      if (kind === 'image' && !props.uploads) throw new Error('Las imágenes requieren un proyecto con enlace.')
      if (kind === 'image' && file.type !== (pdf ? 'application/pdf' : /\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg')) {
        throw new Error('El formato de la imagen no coincide con la extensión.')
      }
      const id = kind === 'image' ? await uploadImage(props.project, file) : crypto.randomUUID()
      emit('create', { id, kind, path }, kind === 'text' ? await file.text() : '')
      expand(dir)
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : 'No se pudo subir el archivo.')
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
  void navigator.clipboard.writeText(path).catch(() => show({ type: 'message', title: 'Copiá la ruta' }, path))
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
        <input ref="input" type="file" hidden multiple :accept="'.png,.jpg,.jpeg,.tex,.bib,.sty,.cls,.txt,.bst,.cfg,.def' + (pdfFigures ? ',.pdf' : '')" @change="upload(input?.files ?? null, destination)">
      </template>
    </header>
    <small v-if="pdfFigures && !readonly" class="figure-note" role="status">{{ busy ? 'Procesando archivos…' : 'Figuras PDF: se guarda la primera página como PNG con el nombre original.' }}</small>
    <div class="list">
      <div v-for="item in rows" :key="item.id" class="row" :class="{active:item.id === active}" :title="item.path"
        :draggable="!readonly && item.id !== 'main.tex'" @dragstart="dragged = item; $event.dataTransfer?.setData('text/plain', item.path)" @dragend="dragged = undefined"
        @drop.prevent.stop="drop($event, item.kind === 'folder' ? item.path : parent(item.path))" @contextmenu.prevent="options($event,item)">
        <i v-for="level in item.path.split('/').length - 1" :key="level" class="guide" aria-hidden="true"></i>
        <button class="name" :aria-expanded="item.kind === 'folder' ? !closed.has(item.id) : undefined" @click="open(item)">
          <span class="caret" aria-hidden="true">
            <svg v-if="item.kind === 'folder'" viewBox="0 0 12 12"><path d="m4 2 4 4-4 4"/></svg>
          </span>
          <svg v-if="item.kind === 'folder'" class="folder" viewBox="0 0 24 24" aria-hidden="true">
            <path v-if="closed.has(item.id)" d="M2 6a2 2 0 0 1 2-2h6l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z"/>
            <path v-else d="M2 19V6a2 2 0 0 1 2-2h6l2 3h7a2 2 0 0 1 2 2v2M2 19l3-8h18l-3 9H3Z"/>
          </svg>
          <svg v-else-if="item.kind === 'image'" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2.5" y="3.5" width="19" height="17" rx="2.5"/><circle cx="8" cy="9" r="1.7"/><path d="m3 18 5-5 3 3 5-6 5 6"/>
          </svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2h9l5 5v15H5ZM14 2v6h5M8 12h8m-8 4h6"/></svg>
          <span>{{ basename(item.path) }}</span>
        </button>
        <button :aria-label="`Opciones de ${item.path}`" @click="options($event,item)">⋯</button>
      </div>
    </div>
    <p v-if="busy" role="status">Subiendo…</p>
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
              <button @click="show({ type: 'rename', item: menu.item })">Renombrar</button>
              <button @click="show({ type: 'remove', item: menu.item })">Eliminar</button>
            </template>
          </template>
        </div>
      </div>
    </Teleport>
    <dialog ref="modal" class="file-dialog" aria-labelledby="file-dialog-title" @cancel="saving && $event.preventDefault()">
      <form v-if="action" @submit.prevent="submit">
        <h2 id="file-dialog-title">{{ title }}</h2>
        <p v-if="action.type === 'remove'">¿Querés eliminar <strong>{{ action.item.path }}</strong>?
          <span v-if="uploads">Antes de eliminarlo se guardará una versión en el historial.</span>
        </p>
        <template v-else-if="action.type !== 'message'">
          <label for="entry-name">Nombre</label>
          <input id="entry-name" ref="nameField" v-model="draft" autocomplete="off" spellcheck="false"
            :placeholder="action.type === 'create' && action.kind === 'folder' ? 'Ej. capítulos' : 'Ej. introduccion.tex'"
            :aria-invalid="!!errorMessage" @input="errorMessage = ''">
        </template>
        <p v-if="errorMessage" class="error" role="alert">{{ errorMessage }}</p>
        <footer>
          <button v-if="action.type !== 'message'" type="button" :disabled="saving" @click="modal?.close()">Cancelar</button>
          <button class="primary" type="submit" :disabled="saving">{{ action.type === 'remove' ? 'Eliminar' : action.type === 'rename' ? 'Guardar' : action.type === 'create' ? 'Crear' : 'Cerrar' }}</button>
        </footer>
      </form>
    </dialog>
    <dialog ref="preview" @click="preview?.close()"><button>Cerrar</button><img v-if="photo" :src="imageUrl(project,photo)" alt="Vista previa"></dialog>
  </div>
</template>

<style scoped>
.figure-note { display:block; padding:6px 12px; font-size:12px; line-height:1.4; color:var(--text); }
.explorer{display:flex;flex-direction:column;min-height:0;flex:1;color:var(--text);font-size:13px;container-type:inline-size}
header,.row,.name{display:flex;align-items:center}
header{padding:6px;border-bottom:1px solid var(--border);background:var(--surface);min-height:30px}
strong,.name{flex:1;min-width:0}
strong,.name span:last-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
button{border:0;background:none;color:inherit;font:inherit;cursor:pointer;padding:6px;border-radius:5px}
button:hover,.row:hover{background:var(--surface-raised,#302b40)}
svg{display:block;width:16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linejoin:round}
.list{overflow:auto;padding:6px 3px;flex:1}
.row{border-radius:5px;padding-left:5px}
.guide{align-self:stretch;flex:0 0 18px;background:linear-gradient(var(--border),var(--border)) 12px 0/1px 100% no-repeat}
.name{gap:5px;text-align:left;padding-block:8px}
.name svg{flex:none;stroke-linecap:round}
.name > svg{color:var(--accent)}
.active .name > svg{color:inherit}
.name[aria-expanded]{color:var(--text-h)}
.caret{flex:0 0 12px;color:var(--text)}
.caret svg{width:12px}
.name[aria-expanded="true"] .caret svg{transform:rotate(90deg)}
.active{background:var(--accent-bg);color:var(--accent)}
@container (max-width:155px) {
  header{flex-wrap:wrap}
  header strong{flex-basis:100%}
  .row{padding-left:0}
  .name{gap:2px}
  .guide{flex-basis:8px;background-position:4px 0}
  button{padding-inline:2px}
}
.backdrop{position:fixed;inset:0;z-index:5000}
.options,dialog{background:var(--surface,#211e30);color:var(--text,#eee);border:1px solid var(--border,#514960);border-radius:9px;box-shadow:0 6px 26px #0006}
.options{position:fixed;display:grid;padding:5px;width:178px;max-height:90vh;overflow:auto;font:13px system-ui}
.options button{text-align:left;padding:9px}
p{overflow-wrap:anywhere;padding:8px}
dialog img{display:block;max-width:80vw;max-height:75vh}
dialog::backdrop{background:#0009}
.file-dialog{width:min(380px,calc(100vw - 32px));box-sizing:border-box;padding:22px;border-radius:14px;box-shadow:0 20px 70px #0009}
.file-dialog::backdrop{background:#05040db3;backdrop-filter:blur(3px)}
.file-dialog h2{font-weight:600;line-height:1.3;font-size:18px;color:var(--text-h,#f5efff);margin:0 0 18px}
.file-dialog input{box-sizing:border-box;display:block;width:100%;margin-top:7px;border:1px solid var(--border);border-radius:7px;padding:11px;background:var(--bg);color:var(--text-h);font:inherit;font-size:14px}
.file-dialog input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-bg)}
.file-dialog p{padding:0;white-space:normal;overflow-wrap:anywhere}
.file-dialog strong{white-space:normal;color:var(--text-h)}
.error{color:var(--error);margin:10px 0 0}
footer{display:flex;justify-content:flex-end;gap:8px;margin-top:22px}
footer button{border:1px solid var(--border);padding:8px 16px;border-radius:7px;font-weight:600;color:var(--text-h)}
footer .primary{background:var(--accent-button);border-color:var(--accent-button);color:white}
footer .primary:hover{background:var(--accent-hover)}
</style>
