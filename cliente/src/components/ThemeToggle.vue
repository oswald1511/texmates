<script setup lang="ts">
import { ref } from 'vue'

const light = ref(document.documentElement.dataset.theme === 'light')
function toggle() {
  light.value = !light.value
  const theme = light.value ? 'light' : 'dark'
  document.documentElement.dataset.theme = theme
  try { localStorage.setItem('texmates-theme', theme) } catch { /* Preferencia solo para esta página. */ }
}
</script>

<template>
  <button type="button" class="theme-toggle" @click="toggle">{{ light ? 'Modo oscuro' : 'Modo claro' }}</button>
</template>

<style scoped>
.theme-toggle {
  background:var(--surface-raised); color:var(--text-h); border:1px solid var(--border);
  border-radius:8px; padding:9px 13px; font:13px var(--sans); cursor:pointer;
}
.theme-toggle:hover { border-color:var(--accent) }
</style>
