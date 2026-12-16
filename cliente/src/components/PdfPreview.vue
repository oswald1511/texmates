<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { getDocument, GlobalWorkerOptions, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import PdfPage from './PdfPage.vue'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl
// Cada versión conserva su propia tarea, pero comparte el worker del visor.
const worker = PDFWorker.create({})
onUnmounted(() => worker.destroy())

const props = defineProps<{ url: string; filename: string }>()
const document = shallowRef<PDFDocumentProxy | null>(null)
const scrollArea = ref<HTMLDivElement | null>(null)
const width = ref(0)
const height = ref(0)
const scrollTop = ref(0)
const ratios = ref<number[]>([])
const page = ref(1)
const zoom = ref(100)
const error = ref('')
let observer: ResizeObserver | undefined

watch(() => props.url, async (url, _previous, onCleanup) => {
  document.value = null
  page.value = 1
  scrollTop.value = 0
  if (scrollArea.value) scrollArea.value.scrollTop = scrollArea.value.scrollLeft = 0
  error.value = ''
  let cancelled = false
  const loading = getDocument({ url, worker, disableWorkerRendering: true, useWasm: false })
  onCleanup(() => {
    cancelled = true
    void loading.destroy().catch(() => {})
  })
  try {
    const loaded = await loading.promise
    if (cancelled) return
    const first = await loaded.getPage(1)
    if (cancelled) return
    const viewport = first.getViewport({ scale: 1 })
    ratios.value = Array(loaded.numPages).fill(viewport.height / viewport.width)
    document.value = loaded
  } catch {
    if (!cancelled) error.value = 'No se pudo mostrar el PDF.'
  }
}, { immediate: true })

const pageWidth = computed(() => width.value * zoom.value / 100)
// Reservar el alto del documento completo, sin crear un canvas por cada hoja.
const layout = computed(() => {
  let top = 0
  const sheets = ratios.value.map((ratio, index) => {
    const height = Math.round(pageWidth.value * ratio)
    const sheet = { number: index + 1, top, height }
    top += height + 12
    return sheet
  })
  return { sheets, height: top - 12 }
})

const visiblePages = computed(() => {
  const margin = height.value / 2
  return layout.value.sheets.filter(sheet =>
    sheet.top + sheet.height >= scrollTop.value - margin &&
    sheet.top <= scrollTop.value + height.value + margin)
})

function recordSize(number: number, ratio: number) {
  ratios.value[number - 1] = ratio
}

function onScroll() {
  const area = scrollArea.value
  if (!area || !document.value || area.scrollTop === scrollTop.value) return
  scrollTop.value = area.scrollTop
  const center = area.scrollTop + area.clientHeight / 2 - 8
  const current = visiblePages.value.find(sheet => sheet.top + sheet.height + 6 >= center)
  if (area.scrollTop <= 0) page.value = 1
  else if (area.scrollTop + area.clientHeight >= area.scrollHeight - 1) page.value = document.value.numPages
  else if (current) page.value = current.number
}

// Conservar la posición dentro de la hoja al hacer zoom o mover el divisor.
watch(layout, (next, previous) => {
  const area = scrollArea.value
  const old = previous.sheets[page.value - 1]
  const sheet = next.sheets[page.value - 1]
  if (!area || !old?.height || !sheet || !area.clientHeight) return
  const offset = (scrollTop.value - old.top) / old.height
  area.scrollTop = sheet.top + offset * sheet.height
  scrollTop.value = area.scrollTop
}, { flush: 'post' })

function goToPage(number: number) {
  const next = Math.min(document.value?.numPages ?? 1, Math.max(1, number))
  const area = scrollArea.value
  const sheet = layout.value.sheets[next - 1]
  if (!area || !sheet) return
  page.value = next
  area.scrollTop = sheet.top
  scrollTop.value = area.scrollTop
}

function changePage(event: Event) {
  const input = event.target as HTMLInputElement
  goToPage(input.valueAsNumber)
  input.value = String(page.value)
}

onMounted(() => {
  const area = scrollArea.value
  if (!area) return
  observer = new ResizeObserver(([entry]) => {
    if (entry && entry.contentRect.width > 0) {
      width.value = Math.floor(entry.contentRect.width)
      height.value = area.clientHeight
    }
  })
  observer.observe(area)
})
onUnmounted(() => observer?.disconnect())
</script>

<template>
  <div class="pdf-viewer">
    <div class="pdf-toolbar" role="group" aria-label="Controles del PDF">
      <button type="button" aria-label="Página anterior" title="Página anterior" :disabled="page <= 1" @click="goToPage(page - 1)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 15 7-7 7 7" /></svg>
      </button>
      <button type="button" aria-label="Página siguiente" title="Página siguiente" :disabled="page >= (document?.numPages ?? 1)" @click="goToPage(page + 1)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 9 7 7 7-7" /></svg>
      </button>
      <input type="number" aria-label="Página actual" :value="page" min="1" :max="document?.numPages" :disabled="!document" @change="changePage">
      <span class="page-count">/ {{ document?.numPages ?? '—' }}</span>
      <span class="separator" aria-hidden="true"></span>
      <button type="button" aria-label="Reducir zoom" title="Reducir zoom" :disabled="zoom <= 50" @click="zoom -= 15">−</button>
      <button type="button" aria-label="Aumentar zoom" title="Aumentar zoom" :disabled="zoom >= 250" @click="zoom += 15">+</button>
      <span>{{ zoom }}%</span>
      <a :href="url" :download="filename" aria-label="Descargar PDF" title="Descargar PDF">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" /></svg>
      </a>
    </div>
    <div ref="scrollArea" class="pdf-scroll" @scroll="onScroll">
      <p v-if="error" class="pdf-message" role="alert">{{ error }}</p>
      <p v-else-if="!document || !width" class="pdf-message" role="status">Preparando vista del PDF…</p>
      <div v-else class="pdf-stack" :style="{ width: `${pageWidth}px`, height: `${layout.height}px` }">
        <div v-for="sheet in visiblePages" :key="sheet.number" class="pdf-sheet"
          :style="{ top: `${sheet.top}px`, height: `${sheet.height}px` }">
          <PdfPage :pdf="document" :number="sheet.number" :width="pageWidth" @size="recordSize" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pdf-viewer { display: flex; flex-direction: column; height: 100%; min-width: 0; }
.pdf-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; padding: 5px; background: var(--surface); color: var(--text-h); font-size: 12px; }
.pdf-toolbar button, .pdf-toolbar a, .pdf-toolbar input { box-sizing: border-box; min-height: 28px; padding: 0 5px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: inherit; font: inherit; }
.pdf-toolbar button, .pdf-toolbar a { display: inline-grid; place-items: center; min-width: 26px; text-decoration: none; }
.pdf-toolbar svg { display: block; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.pdf-toolbar button:disabled { opacity: .5; }
.pdf-toolbar input { width: 3.25em; text-align: center; appearance: textfield; }
.pdf-toolbar input::-webkit-inner-spin-button, .pdf-toolbar input::-webkit-outer-spin-button { appearance: none; }
.page-count { white-space: nowrap; }
.separator { width: 1px; height: 20px; background: var(--border); }
.pdf-scroll { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; background: var(--surface-raised); padding: 8px; }
.pdf-stack { position: relative; margin: 0 auto; overflow-anchor: none; }
.pdf-sheet { position: absolute; width: 100%; background: white; box-shadow: 0 2px 12px #0006; }
.pdf-message { padding: 12px; text-align: center; }
</style>
