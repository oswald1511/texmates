<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import type { DocHandle } from '@automerge/automerge-repo'
import { diffLines } from 'diff'
import { entries, imageUrl, type TreeData } from '../lib/projectTree'

type Heads = ReturnType<DocHandle<TreeData>['heads']>
type Version = { id: string; name: string; date: number; author: string; heads: Heads }
type State = { doc: TreeData; heads: Heads }
const props = defineProps<{ project: string; author: string; projectAt: (heads?: Heads) => State }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const versions = shallowRef<Version[]>([])
const current = shallowRef(props.projectAt())
const selected = ref('')
const compare = ref('')
const file = ref('')
const name = ref('')
const busy = ref(false)
const error = ref('')
const confirming = ref(false)
const selectedVersion = computed(() => versions.value.find(v => v.id === selected.value))
const label = (v: Version) => `${v.name} · ${new Date(v.date).toLocaleString('es-AR')}${v.author ? ' · ' + v.author : ''}`

async function load(action?: 'save' | 'restore' | 'recover') {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    const headers = { Authorization: `Bearer ${location.hash.slice(1)}`, 'Content-Type': 'application/json' }
    const response = await fetch(`/proyectos/${props.project}/historial`, {
      method: action ? 'POST' : 'GET', headers,
      body: action && JSON.stringify({ action, name: name.value.trim(), author: props.author,
        id: selected.value, item: file.value, heads: current.value.heads }),
    })
    if (response.status === 409) throw new Error('El proyecto cambió o aún está sincronizando. Actualizá el historial y revisá los cambios.')
    if (response.status === 413) throw new Error('Faltan imágenes o no hay espacio suficiente para restaurar esta versión.')
    if (response.status === 422) throw new Error('La ruta recuperada sería demasiado larga. Renombrá el elemento que ocupa su lugar.')
    if (response.status === 403) throw new Error('Necesitás el enlace de edición para consultar el historial.')
    if (!response.ok) throw new Error('No se pudo acceder al historial. Volvé a intentar.')
    if (action === 'restore' || action === 'recover') {
      dialog.value?.close()
      return
    }
    versions.value = await response.json()
    current.value = props.projectAt()
    if (action === 'save') name.value = ''
    if (!selected.value || action === 'save') selected.value = versions.value[0]?.id ?? ''
    compare.value = ''
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Error de conexión.'
  } finally {
    busy.value = false
    confirming.value = false
  }
}

onMounted(() => {
  dialog.value?.showModal()
  void load()
})

function state(id: string) {
  if (!id) return current.value.doc
  const version = versions.value.find(v => v.id === id)
  try { return version && props.projectAt(version.heads).doc } catch { return undefined }
}
const left = computed(() => state(selected.value))
const right = computed(() => state(compare.value))
const changes = computed(() => {
  if (!left.value || !right.value) return []
  const before = new Map(entries(left.value).map(item => [item.id, item]))
  const after = new Map(entries(right.value).map(item => [item.id, item]))
  return Array.from(new Set([...before.keys(), ...after.keys()])).map(id => {
    const a = before.get(id), b = after.get(id)
    const status = !a ? 'Agregado' : !b ? 'Eliminado' : a.path !== b.path ? 'Movido'
      : left.value!.files[id] !== right.value!.files[id] ? 'Modificado' : ''
    const path = a && b && a.path !== b.path ? `${a.path} → ${b.path}` : (a ?? b)!.path
    return { id, path, status, kind: (a ?? b)!.kind, a, b }
  }).sort((a, b) => Number(!!b.status) - Number(!!a.status) || a.path.localeCompare(b.path))
})
watch(changes, list => {
  if (!list.some(entry => entry.id === file.value)) file.value = list[0]?.id ?? ''
})
const item = computed(() => changes.value.find(entry => entry.id === file.value))
const lines = computed(() => {
  if (item.value?.kind !== 'text') return []
  const a = left.value?.files[file.value] ?? ''
  const b = right.value?.files[file.value] ?? ''
  const chunks = diffLines(a, b, { timeout: 300, maxEditLength: 5000 })
  if (!chunks) return null
  let oldLine = 1, newLine = 1
  type Cell = { number: number; text: string }
  const rows: { before?: Cell; after?: Cell; changed: boolean }[] = []
  let removed = 0
  for (const chunk of chunks) {
    const parts = chunk.value.split('\n')
    if (chunk.value.endsWith('\n')) parts.pop()
    for (const text of parts) {
      if (chunk.removed) {
        rows.push({ before: { number: oldLine++, text }, changed: true })
        removed++
      } else if (chunk.added) {
        const after = { number: newLine++, text }
        if (removed) rows[rows.length - removed--]!.after = after
        else rows.push({ after, changed: true })
      } else {
        removed = 0
        rows.push({ before: { number: oldLine++, text }, after: { number: newLine++, text }, changed: false })
      }
    }
  }
  return rows
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="history-title" @close="emit('close')" @cancel="busy && $event.preventDefault()">
    <header>
      <h2 id="history-title">Historial de versiones</h2>
      <button :disabled="busy" @click="dialog?.close()">Cerrar</button>
    </header>
    <form @submit.prevent="load('save')">
      <input v-model="name" placeholder="Nombre de la versión" aria-label="Nombre de la versión" maxlength="100" required>
      <button class="primary" :disabled="busy || !name.trim()">Guardar versión</button>
      <button type="button" :disabled="busy" @click="load()">Actualizar</button>
    </form>
    <p class="hint">Guardado automático cada 5 minutos con cambios. Imágenes: 25 MB actuales y 50 MB de historial.</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="busy" role="status">Procesando…</p>
    <template v-if="versions.length">
      <div class="pair">
        <label>Versión para revisar
          <select v-model="selected" :disabled="busy || confirming">
            <option v-for="v in versions" :key="v.id" :value="v.id">{{ label(v) }}</option>
          </select>
        </label>
        <label>Comparar con
          <select v-model="compare" :disabled="busy || confirming">
            <option value="">Estado actual al abrir o actualizar</option>
            <option v-for="v in versions" :key="v.id" :value="v.id">{{ label(v) }}</option>
          </select>
        </label>
      </div>
      <p v-if="!left || !right" role="alert">La versión todavía no se sincronizó. Actualizá el historial.</p>
      <template v-else>
        <select v-model="file" :disabled="busy" aria-label="Archivo para comparar">
          <option v-for="entry in changes" :key="entry.id" :value="entry.id">{{ entry.status ? `${entry.status} · ` : '' }}{{ entry.path }}</option>
        </select>
        <div class="diff">
          <div v-if="item && item.kind !== 'text'" class="pair">
            <div v-for="(entry, i) in [item.a, item.b]" :key="i">
              <p>{{ entry?.path ?? 'No existe en esta versión' }}</p>
              <img v-if="entry?.kind === 'image'" :src="imageUrl(project, entry.id)" :alt="entry.path">
            </div>
          </div>
          <p v-else-if="!lines">Demasiadas diferencias para compararlas en pantalla.</p>
          <p v-else-if="!lines.length">Archivo vacío.</p>
          <div v-for="(line, i) in lines ?? []" :key="i" class="line" :class="{ changed: line.changed }">
            <code v-if="line.before" class="old"><span>{{ line.changed ? '−' : ' ' }}{{ line.before.number }}</span>{{ line.before.text }}</code>
            <code v-if="line.after" class="new"><span>{{ line.changed ? '+' : ' ' }}{{ line.after.number }}</span>{{ line.after.text }}</code>
          </div>
        </div>
        <footer v-if="selectedVersion">
          <template v-if="confirming">
            <span>¿Restaurar «{{ selectedVersion.name }}» en todo el proyecto para todos? El estado actual quedará en el historial.</span>
            <button :disabled="busy" @click="confirming = false">Cancelar</button>
            <button class="primary" :disabled="busy" @click="load('restore')">Confirmar restauración</button>
          </template>
          <template v-else>
            <span>{{ changes.filter(entry => entry.status).length }} elementos con cambios</span>
            <button v-if="!compare && item?.a && !item.b && !item.id.startsWith('implicit:')"
              class="primary" :disabled="busy" @click="load('recover')">
              {{ item.kind === 'folder' ? 'Recuperar carpeta vacía' : 'Recuperar archivo' }}
            </button>
            <button :disabled="busy" @click="confirming = true">Restaurar versión seleccionada</button>
          </template>
        </footer>
      </template>
    </template>
  </dialog>
</template>

<style scoped>
dialog{box-sizing:border-box;width:min(1120px,96vw);max-height:94dvh;padding:20px;border:1px solid var(--border);border-radius:14px;box-shadow:var(--shadow);background:var(--surface);color:var(--text-h);font:14px/1.45 var(--sans)}
dialog::backdrop{background:#05040db3;backdrop-filter:blur(3px)}
header,form,footer{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
header,footer{justify-content:space-between}
h2,p{margin:0}
h2{font-size:19px}
form,footer,.diff{margin-top:14px}
input,select,button{box-sizing:border-box;min-width:0;padding:9px 12px;color:inherit;background:var(--bg);font:inherit;border:1px solid var(--border);border-radius:7px}
button{cursor:pointer;background:var(--surface-raised);font-weight:600}
button:hover{border-color:var(--accent)}
button:disabled{opacity:.6;cursor:default}
.primary{background:var(--accent-button);color:white}
input,footer span{flex:1 1 200px;overflow-wrap:anywhere}
select{width:100%;margin-top:5px}
.hint,label,footer span{color:var(--text)}
label select{color:var(--text-h)}
.hint,[role]{margin-top:10px;font-size:13px}
[role=alert]{color:var(--error)}
.pair,.line{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
.pair{gap:12px;margin:12px 0;overflow-wrap:anywhere}
.diff{height:clamp(180px,44dvh,560px);overflow:auto;background:var(--bg);border:1px solid var(--border);border-radius:8px}
.diff p{padding:10px}
.diff img{display:block;max-width:95%;margin:auto}
code{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.6 var(--mono);display:grid;grid-template-columns:5em minmax(0,1fr);padding-right:5px}
code span{user-select:none;text-align:right;padding-right:12px;color:var(--text)}
.new{grid-column:2;border-left:1px solid var(--border)}
.changed .old{background:#ff695521;color:var(--error)}
.changed .new{background:#2cd09422;color:var(--success)}
@media(max-width:700px){
  dialog{padding:12px}
  .pair,.line{display:block}
  label{display:block;margin-top:6px}
  .line:not(.changed) .old{display:none}
  .new{border:0}
  .diff{height:32dvh}
}
</style>
