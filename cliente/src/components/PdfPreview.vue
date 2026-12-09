<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl

const props = defineProps<{ url: string; filename: string }>()
const document = shallowRef<PDFDocumentProxy | null>(null)
const scrollArea = ref<HTMLDivElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const width = ref(0)
const page = ref(1)
const zoom = ref(100)
const painted = ref(false)
const error = ref('')
let observer: ResizeObserver | undefined

watch(() => props.url, async (url, _previous, onCleanup) => {
  document.value = null
  page.value = 1
  painted.value = false
  error.value = ''
  let cancelled = false
  const loading = getDocument({ url, disableWorkerRendering: true, useWasm: false })
  onCleanup(() => {
    cancelled = true
    void loading.destroy().catch(() => {})
  })
  try {
    const loaded = await loading.promise
    if (!cancelled) document.value = loaded
  } catch {
    if (!cancelled) error.value = 'No se pudo mostrar el PDF.'
  }
}, { immediate: true })

watch([document, page, zoom, width, canvas], async ([pdf, number, percent, available, target], _old, onCleanup) => {
  if (!pdf || !target || available <= 0) return
  let cancelled = false
  let render: RenderTask | undefined
  onCleanup(() => {
    cancelled = true
    render?.cancel()
  })
  painted.value = false
  error.value = ''
  try {
    const pdfPage = await pdf.getPage(number)
    if (cancelled) return
    const original = pdfPage.getViewport({ scale: 1 })
    const viewport = pdfPage.getViewport({ scale: available / original.width * percent / 100 })
    // Mantener el consumo de memoria acotado en celulares y con zoom alto.
    const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (viewport.width * viewport.height)))
    target.width = Math.max(1, Math.floor(viewport.width * density))
    target.height = Math.max(1, Math.floor(viewport.height * density))
    target.style.width = `${viewport.width}px`
    target.style.height = `${viewport.height}px`
    render = pdfPage.render({
      canvas: target,
      viewport,
      transform: [target.width / viewport.width, 0, 0, target.height / viewport.height, 0, 0],
    })
    await render.promise
    if (!cancelled) painted.value = true
  } catch {
    if (!cancelled) error.value = 'No se pudo dibujar esta página del PDF.'
  }
}, { flush: 'post' })

function goToPage(number: number) {
  const next = Math.min(document.value?.numPages ?? 1, Math.max(1, number))
  if (!Number.isInteger(next) || next === page.value) return
  page.value = next
  if (scrollArea.value) scrollArea.value.scrollTop = 0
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
    if (entry) width.value = Math.floor(entry.contentRect.width)
  })
  observer.observe(area)
})
onUnmounted(() => observer?.disconnect())
</script>

<template>
  <div class="pdf-viewer">
    <div class="pdf-toolbar" role="group" aria-label="Controles del PDF">
      <button type="button" aria-label="Página anterior" title="Página anterior" :disabled="page <= 1" @click="goToPage(page - 1)">⌃</button>
      <button type="button" aria-label="Página siguiente" title="Página siguiente" :disabled="page >= (document?.numPages ?? 1)" @click="goToPage(page + 1)">⌄</button>
      <input type="number" aria-label="Página actual" :value="page" min="1" :max="document?.numPages" :disabled="!document" @change="changePage">
      <span class="page-count">/ {{ document?.numPages ?? '—' }}</span>
      <span class="separator" aria-hidden="true"></span>
      <button type="button" aria-label="Reducir zoom" title="Reducir zoom" :disabled="zoom <= 50" @click="zoom -= 15">−</button>
      <button type="button" aria-label="Aumentar zoom" title="Aumentar zoom" :disabled="zoom >= 250" @click="zoom += 15">+</button>
      <span>{{ zoom }}%</span>
      <a :href="url" :download="filename" aria-label="Descargar PDF" title="Descargar PDF">↓</a>
    </div>
    <div ref="scrollArea" class="pdf-scroll">
      <p v-if="error" class="pdf-message" role="alert">{{ error }}</p>
      <p v-else-if="!painted" class="pdf-message" role="status">Preparando vista del PDF…</p>
      <canvas ref="canvas" v-show="painted" class="pdf-page" :aria-label="`Página ${page} del PDF`"></canvas>
    </div>
  </div>
</template>

<style scoped>
.pdf-viewer { display: flex; flex-direction: column; height: 100%; min-width: 0; }
.pdf-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; padding: 5px; background: var(--surface); color: var(--text-h); font-size: 12px; }
.pdf-toolbar button, .pdf-toolbar a, .pdf-toolbar input { box-sizing: border-box; min-height: 28px; padding: 0 5px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: inherit; font: inherit; }
.pdf-toolbar button, .pdf-toolbar a { display: inline-grid; place-items: center; min-width: 26px; text-decoration: none; }
.pdf-toolbar button:disabled { opacity: .5; }
.pdf-toolbar input { width: 3.25em; text-align: center; appearance: textfield; }
.pdf-toolbar input::-webkit-inner-spin-button, .pdf-toolbar input::-webkit-outer-spin-button { appearance: none; }
.page-count { white-space: nowrap; }
.separator { width: 1px; height: 20px; background: var(--border); }
.pdf-scroll { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; background: var(--surface-raised); padding: 8px; }
.pdf-page { display: block; margin: 0 auto; background: white; box-shadow: 0 2px 12px #0006; }
.pdf-message { padding: 12px; text-align: center; }
</style>
