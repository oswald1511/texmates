<script setup lang="ts">
import { ref, watch } from 'vue'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'

const props = defineProps<{ pdf: PDFDocumentProxy; number: number; width: number }>()
const emit = defineEmits<{ size: [number: number, ratio: number] }>()
const canvas = ref<HTMLCanvasElement | null>(null)
const painted = ref(false)
const error = ref(false)

watch([() => props.pdf, () => props.number, () => props.width, canvas], async ([pdf, number, width, target], _old, onCleanup) => {
  if (!target || width <= 0) return
  let cancelled = false
  let render: RenderTask | undefined
  onCleanup(() => {
    cancelled = true
    render?.cancel()
    target.width = target.height = 0
  })
  painted.value = false
  error.value = false
  try {
    const page = await pdf.getPage(number)
    if (cancelled) return
    const original = page.getViewport({ scale: 1 })
    emit('size', number, original.height / original.width)
    const viewport = page.getViewport({ scale: width / original.width })
    const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (width * viewport.height)))
    target.width = Math.max(1, Math.floor(width * density))
    target.height = Math.max(1, Math.floor(viewport.height * density))
    render = page.render({
      canvas: target,
      viewport,
      transform: [target.width / width, 0, 0, target.height / viewport.height, 0, 0],
    })
    await render.promise
    if (!cancelled) painted.value = true
  } catch {
    if (!cancelled) error.value = true
  }
}, { flush: 'post' })
</script>

<template>
  <p v-if="error" role="alert">No se pudo dibujar la página {{ number }}.</p>
  <canvas ref="canvas" v-show="painted" class="pdf-page" :aria-label="`Página ${number} del PDF`"></canvas>
</template>

<style scoped>
.pdf-page { display: block; width: 100%; height: 100%; }
p { color: #222; padding: 12px; }
</style>
