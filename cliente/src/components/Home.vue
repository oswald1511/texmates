<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { Repo } from '@automerge/automerge-repo'
import { BrowserWebSocketClientAdapter } from '@automerge/automerge-repo-network-websocket'
import { usesProjectLinks, webSocketUrl } from '../lib/webSocketUrl'

const router = useRouter()
const docId = ref('')
const showUrl = ref('')
const creating = ref(false)
const projectError = ref('')
const projectName = ref('')

// Tipo para el proyecto multi-archivo
type ProjectData = {
  files: Record<string, string>
}

// Crear nuevo documento en el servidor
async function crearNuevoDocumento() {
  creating.value = true
  projectError.value = ''
  
  try {
    if (usesProjectLinks) {
      const result = await fetch('/proyectos', { method: 'POST', body: projectName.value.trim() })
      if (result.status === 429) {
        projectError.value = 'Se crearon varios documentos hace un momento. Probá de nuevo en un minuto.'
        return
      }
      if (result.status === 507) {
        projectError.value = 'Se alcanzó el límite de documentos o de almacenamiento.'
        return
      }
      if (!result.ok) throw new Error('No se pudo crear el documento')
      const { edit } = await result.json()
      const link = new URL(edit, window.location.origin)
      void navigator.clipboard?.writeText(link.href).catch(() => {})
      await router.push(`${link.pathname}${link.hash}`)
      return
    }
    // Crear repo para crear el documento
    const wsUrl = webSocketUrl()
    
    const repo = new Repo({
      network: [
        new BrowserWebSocketClientAdapter(wsUrl)
      ]
    })
    
    // Crear documento con múltiples archivos iniciales
    const initialProject: ProjectData = {
      files: {
        'main.tex': '\\documentclass{article}\n\\begin{document}\nHola Mundo desde main.tex!\n\\end{document}',
        'referencias.bib': '% Bibliografía BibTeX\n'
      }
    }
    const docHandle = repo.create<ProjectData>(initialProject)
    
    // Obtener el ID del documento creado
    const url = docHandle.url
    console.log('Documento creado con URL:', url)
    
    // Extraer el ID de la URL automerge:xxx
    const id = url.split(':')[1]
    
    // Esperar a que el documento se sincronice con el servidor
    // La sincronización ocurre via WebSocket al servidor que tiene NodeFSStorageAdapter
    // Esperamos a que el documento esté disponible haciendo find en el mismo repo
    let synced = false
    for (let i = 0; i < 50; i++) { // max 5 segundos
      await new Promise(resolve => setTimeout(resolve, 100))
      try {
        // Usar el mismo repo para hacer find - esto consulta la red
        const testHandle = await repo.find<ProjectData>(`automerge:${id}` as any)
        const doc = testHandle.doc()
        console.log(`Intento ${i+1}: doc =`, doc)
        if (doc && doc.files) {
          synced = true
          console.log('Documento sincronizado con el servidor')
          break
        }
      } catch (e) {
        console.log(`Intento ${i+1}: error en find:`, e)
        // No encontrado todavía, seguir esperando
      }
    }
    
    if (!synced) {
      console.warn('Timeout esperando sincronización, pero navegando de todos modos')
      // Último intento: forzar cambio para disparar sync
      docHandle.change(d => {
        d.files = d.files // no-op para disparar sync
      })
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    
    const baseUrl = window.location.origin
    const fullUrl = `${baseUrl}/doc/${id}`
    showUrl.value = fullUrl
    docId.value = id
    
    // Copiar al portapapeles
    navigator.clipboard.writeText(fullUrl).catch(() => {})
    
    // Navegar al editor
    router.push(`/doc/${id}`)
    
    // IMPORTANTE: No cerrar el repo aquí - se mantendrá vivo durante la navegación
    // El repo se limpiará cuando la página se descargue
  } catch (error) {
    console.error('Error al crear documento:', error)
    projectError.value = 'No se pudo crear el documento. Volvé a intentar.'
  } finally {
    creating.value = false
  }
}

// Navegar al editor
function irAlEditor() {
  projectError.value = ''
  if (docId.value.trim()) {
    const url = docId.value.trim()
    if (usesProjectLinks) {
      try {
        const link = new URL(url, window.location.origin)
        if (link.origin === window.location.origin && /^\/doc\/[1-9A-HJ-NP-Za-km-z]+$/.test(link.pathname)
          && /^#[A-Za-z0-9_-]{43}$/.test(link.hash)) {
          void router.push(`${link.pathname}${link.hash}`)
          return
        }
      } catch {
        // Mostrar el mismo mensaje para cualquier enlace inválido.
      }
      projectError.value = 'Pegá el enlace completo del documento que te compartieron.'
      return
    }
    // Si es una URL completa (empieza con automerge:), extraer solo el ID
    const id = url.startsWith('automerge:') ? url.split(':')[1] : url
    router.push(`/doc/${id}`)
  }
}

// Copiar ID al portapapeles
function copiarId() {
  navigator.clipboard.writeText(docId.value).catch(() => {})
}
</script>

<template>
  <div class="home-container">
    <header class="home-header"><span class="brand-mark" aria-hidden="true">✦</span> texmates</header>
    <main class="home-main">
      <div class="eyebrow">EDITOR LATEX COLABORATIVO</div>
      <h1>Una idea, muchas manos.</h1>
      <p class="intro">Documentos LaTeX para crear y editar con tus compañeros en tiempo real.</p>

      <div class="card">
        <h2>Crear nuevo documento</h2>
        <label v-if="usesProjectLinks">Nombre del proyecto
          <input v-model="projectName" maxlength="80" placeholder="Trabajo práctico" @keyup.enter="!creating && projectName.trim() && crearNuevoDocumento()">
        </label>
        <button class="create-button" @click="crearNuevoDocumento" :disabled="creating || (usesProjectLinks && !projectName.trim())">
          {{ creating ? 'Creando...' : 'Crear documento' }}
        </button>
        <p v-if="projectError" role="alert">{{ projectError }}</p>

        <div v-if="showUrl" class="url-display">
          <p>URL del documento:</p>
          <div class="url-text">{{ showUrl }}</div>
          <p class="small">Copiado al portapapeles. Comparte este enlace.</p>
        </div>

        <div class="or-divider">o</div>

        <h2>Unirse a documento existente</h2>
        <div class="join-row">
          <input
            v-model="docId"
            type="text"
            :aria-label="usesProjectLinks ? 'Enlace del documento' : 'ID del documento'"
            :placeholder="usesProjectLinks ? 'Enlace del documento' : 'ID del documento'"
            @keyup.enter="irAlEditor"
          />
          <button class="join-button" @click="irAlEditor">Unirse</button>
        </div>

        <div v-if="docId" class="id-help">
          <p class="small">Pega el ID o URL completa del documento</p>
          <button @click="copiarId" class="copy-btn">Copiar ID</button>
        </div>
      </div>
      <p class="note">Compartí el link para que otros colaboren en tiempo real</p>
    </main>
  </div>
</template>

<style scoped>
.card input { display:block; box-sizing:border-box; width:100%; padding:12px; margin:8px 0 16px; background:var(--bg); color:var(--text-h); border:1px solid var(--border); border-radius:8px; font:inherit }
.home-container {
  min-height: 100svh;
  box-sizing: border-box;
  padding: 32px max(24px, calc((100vw - 1120px) / 2));
  background: radial-gradient(ellipse 70% 60% at 50% 42%, #38204c 0%, #1a102b 45%, var(--bg) 100%);
}

.home-header {
  color: var(--text-h);
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.03em;
}

.brand-mark {
  color: var(--accent);
  margin-right: 6px;
}

.home-main {
  width: min(100%, 460px);
  margin: clamp(64px, 12vh, 140px) auto 70px;
}

.eyebrow {
  color: #d0b0e7;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.15em;
}

h1 {
  color: var(--text-h);
  font-size: clamp(36px, 5vw, 56px);
  line-height: 1.08;
  letter-spacing: -0.05em;
  margin: 14px 0;
}

.intro {
  color: var(--text);
  font-size: 16px;
  line-height: 1.6;
  margin: 0 0 28px;
}

.card {
  padding: 24px;
  background: rgba(21, 19, 33, 0.88);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow);
}

h2 {
  color: var(--text-h);
  font-size: 14px;
  font-weight: 600;
  margin: 0 0 12px;
}

button {
  padding: 10px 16px;
  border: 1px solid var(--border);
  border-radius: 8px;
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  transition: background-color .15s, border-color .15s;
}

.create-button {
  background: var(--accent-button);
  border-color: var(--accent-button);
  color: #fff;
  box-shadow: 0 6px 24px rgba(255, 45, 101, .24);
}

.create-button:hover:not(:disabled) {
  background: #bd1745;
  border-color: #bd1745;
}

.join-button, .copy-btn {
  background: var(--surface-raised);
  color: var(--text-h);
}

.join-button:hover, .copy-btn:hover {
  background: var(--accent-bg);
  border-color: var(--accent-border);
}

button:focus-visible, input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

button:disabled {
  opacity: .6;
  cursor: not-allowed;
}

.join-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

input {
  box-sizing: border-box;
  min-width: 0;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text-h);
  font-size: 14px;
}

input::placeholder {
  color: var(--text);
}

.or-divider {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: 22px 0;
  color: var(--text);
  font-size: 12px;
}

.or-divider::before, .or-divider::after {
  content: '';
  height: 1px;
  flex: 1;
  background: var(--border);
}

.url-display {
  margin-top: 16px;
  padding: 12px;
  background: var(--surface-raised);
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text-h);
  font-size: 13px;
}

.url-text {
  font-family: var(--mono);
  font-size: 12px;
  word-break: break-all;
  color: #ff9bb5;
  margin: 8px 0;
}

.small {
  color: var(--text);
  font-size: 12px;
  margin: 6px 0;
}

.copy-btn {
  padding: 7px 11px;
  font-size: 12px;
}

.id-help {
  margin-top: 14px;
}

.note {
  color: var(--text);
  margin-top: 18px;
  font-size: 13px;
  text-align: center;
}

@media (max-width: 520px) {
  .home-container { padding: 22px 16px; }
  .home-main { margin-top: 72px; }
  .card { padding: 20px; }
  .intro { font-size: 14px; }
}
</style>
