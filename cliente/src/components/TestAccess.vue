<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

const invite = ref('')
const allowed = ref(false)
const checking = ref(true)
const message = ref('')
const interruption = ref('')
let statusTimer: ReturnType<typeof setTimeout> | undefined
let active = true

function accessIssue(status: number): string {
  if (status === 507) return 'Se alcanzó el límite de almacenamiento. Los cambios nuevos no se guardan ni se sincronizan.'
  if (status === 503) return 'El almacenamiento de prueba no está disponible. Los cambios nuevos no se guardan ni se sincronizan.'
  if (status === 410) return 'La invitación venció. Pedile una nueva a quien inició la prueba.'
  return ''
}

async function observeAccess() {
  try {
    const response = await fetch('/acceso-prueba')
    interruption.value = response.status === 401
      ? 'La sesión de prueba terminó. Guardá una copia de tus cambios y recargá para ingresar de nuevo.'
      : accessIssue(response.status)
  } catch {
    // Una desconexión transitoria se puede recuperar sin cerrar el editor.
  }
  if (active && !interruption.value) statusTimer = setTimeout(observeAccess, 5_000)
}

async function checkAccess(method: 'GET' | 'POST') {
  checking.value = true
  message.value = ''
  try {
    const response = await fetch('/acceso-prueba', {
      method,
      headers: method === 'POST' ? { Authorization: `Bearer ${invite.value.trim()}` } : undefined,
    })
    if (response.status === 204) {
      allowed.value = true
      invite.value = ''
      statusTimer = setTimeout(observeAccess, 5_000)
    } else if (response.status === 429) {
      message.value = 'Hubo demasiados intentos. Volvé a probar en un minuto.'
    } else if (response.status === 401) {
      if (method === 'POST') message.value = 'La invitación no es válida.'
    } else {
      message.value = accessIssue(response.status) || 'No se pudo verificar el acceso a la instancia de prueba.'
    }
  } catch {
    message.value = 'No se pudo conectar con la instancia de prueba.'
  } finally {
    checking.value = false
  }
}

onMounted(() => checkAccess('GET'))
onUnmounted(() => {
  active = false
  clearTimeout(statusTimer)
})
</script>

<template>
  <template v-if="allowed">
    <p v-if="interruption" class="test-access-alert" role="alert">{{ interruption }}</p>
    <slot />
  </template>
  <main v-else class="test-access">
    <form class="test-access-form" @submit.prevent="checkAccess('POST')">
      <h1>Instancia de prueba</h1>
      <p>Ingresá la invitación que te compartieron para editar.</p>
      <label for="test-invitation">Invitación</label>
      <input
        id="test-invitation"
        v-model="invite"
        type="password"
        autocomplete="off"
        maxlength="43"
        required
        :disabled="checking"
      >
      <button type="submit" :disabled="checking">Entrar</button>
      <p v-if="message" role="alert">{{ message }}</p>
    </form>
  </main>
</template>

<style scoped>
.test-access {
  display: grid;
  min-height: 100dvh;
  place-items: center;
  padding: 1rem;
  box-sizing: border-box;
}

.test-access-form {
  display: grid;
  gap: 0.75rem;
  width: min(100%, 25rem);
  padding: 1.5rem;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 1rem;
  background: var(--surface);
}

.test-access-form h1 {
  font-size: 1.65rem;
  line-height: 1.15;
  margin: 0;
}

.test-access-form p {
  color: var(--text);
}

.test-access-form input,
.test-access-form button {
  border: 1px solid var(--border);
  border-radius: 0.4rem;
  padding: 0.55rem 0.7rem;
  font: inherit;
  color: var(--text-h);
}

.test-access-form input {
  background: var(--bg);
}

.test-access-form button {
  background: var(--accent-button);
  color:white;
}

.test-access-alert {
  position: fixed;
  z-index: 100;
  inset: auto 1rem 1rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--accent-border);
  border-radius: 0.5rem;
  background: var(--surface-raised);
}
</style>
