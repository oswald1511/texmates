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
  <button type="button" class="theme-toggle" @click="toggle"
    :title="light ? 'Modo oscuro' : 'Modo claro'"
    :aria-label="light ? 'Modo oscuro' : 'Modo claro'">
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path v-if="light" d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"/>
      <g v-else stroke="var(--compile)">
        <circle cx="12" cy="12" r="4"/>
        <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>
      </g>
    </svg>
  </button>
</template>

<style scoped>
.theme-toggle {
  background:var(--surface-raised); border:1px solid var(--border);
  display:grid; place-items:center; width:34px; height:34px; flex:none;
  border-radius:8px; padding:0; cursor:pointer; color:var(--accent);
}
.theme-toggle:hover { border-color:var(--accent) }
</style>
