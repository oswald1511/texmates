<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { Repo } from '@automerge/automerge-repo'
import { BrowserWebSocketClientAdapter } from '@automerge/automerge-repo-network-websocket'

const router = useRouter()
const docId = ref('')
const showUrl = ref('')
const creating = ref(false)

// Tipo para el proyecto multi-archivo
type ProjectData = {
  files: Record<string, string>
  activeFile: string
}

// Crear nuevo documento en el servidor
async function crearNuevoDocumento() {
  creating.value = true
  
  try {
    // Crear repo para crear el documento
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = `${protocol}//${window.location.hostname}:3001`
    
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
      },
      activeFile: 'main.tex'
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
    alert('Error al crear el documento. Verifica que el servidor esté corriendo.')
  } finally {
    creating.value = false
  }
}

// Navegar al editor
function irAlEditor() {
  if (docId.value.trim()) {
    const url = docId.value.trim()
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
    <h1>Texmates - Editor LaTeX Colaborativo</h1>
    
    <div class="card">
      <h3>Crear nuevo documento</h3>
      <button @click="crearNuevoDocumento" :disabled="creating">
        {{ creating ? 'Creando...' : 'Crear documento' }}
      </button>
      
      <div v-if="showUrl" class="url-display">
        <p>URL del documento:</p>
        <div class="url-text">{{ showUrl }}</div>
        <p class="small">Copiado al portapapeles. Comparte este enlace.</p>
      </div>
      
      <div class="or-divider">o</div>
      
      <h4>Unirse a documento existente</h4>
      <input 
        v-model="docId" 
        type="text" 
        placeholder="ID del documento"
        @keyup.enter="irAlEditor"
      />
      <button @click="irAlEditor">Unirse</button>
      
      <div v-if="docId" class="id-help">
        <p class="small">Pega el ID o URL completa del documento</p>
        <button @click="copiarId" class="copy-btn">Copiar ID</button>
      </div>
    </div>
    
    <p class="note">Compartí el link para que otros colaboren en tiempo real</p>
  </div>
</template>

<style scoped>
.home-container {
  max-width: 600px;
  margin: 100px auto;
  padding: 20px;
  text-align: center;
}

.card {
  background: #282c34;
  border-radius: 8px;
  padding: 30px;
  box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
}

h1, h3, h4 {
  color: #ffffff;
  margin-bottom: 16px;
}

button {
  background: #61dafb;
  border: none;
  padding: 12px 24px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 16px;
  font-weight: bold;
  margin: 5px;
}

button:hover:not(:disabled) {
  background: #2181c9;
}

button:disabled {
  background: #444;
  cursor: not-allowed;
}

input {
  width: 100%;
  padding: 10px;
  margin: 10px 0;
  border-radius: 4px;
  border: 1px solid #444;
  background: #1a1a1a;
  color: #ffffff;
}

.or-divider {
  color: #888;
  margin: 20px 0;
  font-weight: bold;
}

.url-display {
  margin-top: 15px;
  padding: 10px;
  background: #1a1a1a;
  border-radius: 4px;
}

.url-text {
  font-family: monospace;
  font-size: 12px;
  word-break: break-all;
  color: #4fc3f7;
  margin: 5px 0;
}

.small {
  color: #888;
  font-size: 12px;
  margin: 5px 0;
}

.copy-btn {
  background: #4fc3f7;
  padding: 8px 16px;
  font-size: 14px;
}

.id-help {
  margin-top: 10px;
}

.note {
  color: #888;
  margin-top: 30px;
  font-size: 14px;
}
</style>