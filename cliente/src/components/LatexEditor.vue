<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { EditorView, basicSetup } from 'codemirror'
import { oneDark } from '@codemirror/theme-one-dark'
import { latex } from 'codemirror-lang-latex'
import { indentWithTab } from '@codemirror/commands'
import { keymap } from '@codemirror/view'
import { EditorState } from '@codemirror/state'
import { Decoration, WidgetType } from '@codemirror/view'
import { lineNumbers } from '@codemirror/view'
import { 
  Repo, 
  type DocHandle as RepoDocHandle
} from '@automerge/automerge-repo'
import { BrowserWebSocketClientAdapter } from '@automerge/automerge-repo-network-websocket'
import { automergeSyncPlugin, type DocHandle as CodeMirrorDocHandle } from '@automerge/automerge-codemirror'

// Tipo para cursor remoto
type RemoteCursor = {
  anchor: number
  head: number
  anchorLine?: number
  anchorColumn?: number
  headLine?: number
  headColumn?: number
  file: string
  fileHash?: string
  userId: string
  userName: string
  userColor: string
}

// Tipo para el proyecto multi-archivo con cursors de colaboración
type ProjectData = {
  files: Record<string, string>
  // Campo heredado: los cursores nuevos se envían por WebSocket y no se guardan.
  cursors?: Record<string, RemoteCursor>
}

function hashText(text: string): string {
  let hash = 2166136261
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619)
  }
  return `${text.length}:${hash >>> 0}`
}

class RemoteCursorWidget extends WidgetType {
  private readonly userName: string
  private readonly userColor: string

  constructor(userName: string, userColor: string) {
    super()
    this.userName = userName
    this.userColor = userColor
  }

  eq(other: WidgetType): boolean {
    return other instanceof RemoteCursorWidget
      && other.userName === this.userName
      && other.userColor === this.userColor
  }

  toDOM(): HTMLElement {
    const wrapper = document.createElement('span')
    wrapper.setAttribute('aria-label', `Cursor de ${this.userName}`)
    wrapper.title = this.userName
    Object.assign(wrapper.style, {
      display: 'inline-block',
      position: 'relative',
      width: '0',
      height: '1.2em',
      verticalAlign: 'text-bottom',
      zIndex: '2',
    })

    const caret = document.createElement('span')
    Object.assign(caret.style, {
      position: 'absolute',
      inset: '0 auto 0 0',
      borderLeft: `2px solid ${this.userColor}`,
    })

    const label = document.createElement('span')
    label.textContent = this.userName
    Object.assign(label.style, {
      position: 'absolute',
      left: '-1px',
      bottom: '100%',
      padding: '1px 5px',
      borderRadius: '3px 3px 3px 0',
      backgroundColor: this.userColor,
      color: '#fff',
      font: '10px/1.4 system-ui, sans-serif',
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
    })

    wrapper.append(caret, label)
    return wrapper
  }
}

// Generar ID único de usuario (persistir en localStorage)
function getUserId(): string {
  let userId = localStorage.getItem('texmates-user-id')
  if (!userId) {
    userId = 'user-' + Math.random().toString(36).substring(2, 10)
    localStorage.setItem('texmates-user-id', userId)
  }
  return userId
}

// Generar nombre de usuario
function getUserName(): string {
  let userName = localStorage.getItem('texmates-user-name')
  if (!userName) {
    userName = 'Usuario ' + Math.random().toString(36).substring(2, 6).toUpperCase()
    localStorage.setItem('texmates-user-name', userName)
  }
  return userName
}

// Generar color único basado en userId
function getUserColor(userId: string): string {
  let hash = 0
  for (let i = 0; i < userId.length; i++) {
    hash = userId.charCodeAt(i) + ((hash << 5) - hash)
  }

  const hue = Math.abs(hash) % 360
  const saturation = 0.72
  const lightness = 0.38
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
  const hueSegment = hue / 60
  const secondary = chroma * (1 - Math.abs((hueSegment % 2) - 1))
  const match = lightness - chroma / 2
  const channels = hueSegment < 1 ? [chroma, secondary, 0]
    : hueSegment < 2 ? [secondary, chroma, 0]
    : hueSegment < 3 ? [0, chroma, secondary]
    : hueSegment < 4 ? [0, secondary, chroma]
    : hueSegment < 5 ? [secondary, 0, chroma]
    : [chroma, 0, secondary]

  return `#${channels.map(channel => Math.round((channel + match) * 255).toString(16).padStart(2, '0')).join('')}`
}

// Estado del componente
const editor = ref<HTMLDivElement | null>(null)
const preview = ref<HTMLIFrameElement | null>(null)
const mainContent = ref<HTMLDivElement | null>(null)
const view = ref<EditorView | null>(null)
const docId = ref<string>('')
const activeFile = ref<string>('main.tex')
const projectFiles = ref<Record<string, string>>({})
const filesPanelWidth = ref(220)
const viewportWidth = ref(window.innerWidth)
const compactFilesPanelWidth = ref<number | null>(null)
const editorPanelRatio = ref(1)
const filesSidebarCollapsed = ref(false)
const displayedFilesPanelWidth = computed(() => {
  if (viewportWidth.value > 1000) return filesPanelWidth.value
  const compactDefault = clamp(viewportWidth.value * 0.14, 72, 132)
  const minPanelWidth = Math.max(80, (viewportWidth.value - 16 - 72) / 3)
  const physicalMax = viewportWidth.value <= 700
    ? viewportWidth.value - 8 - Math.min(240, viewportWidth.value * 0.65)
    : viewportWidth.value - 16 - minPanelWidth * 2
  const responsiveMax = Math.max(compactDefault, viewportWidth.value * 0.3)
  const maxFilesWidth = Math.max(72, Math.min(physicalMax, responsiveMax))
  const desiredWidth = compactFilesPanelWidth.value
    ?? Math.min(filesPanelWidth.value, compactDefault)
  return Math.min(desiredWidth, maxFilesWidth)
})
function minimumEditorPreviewWidth(availableWidth: number): number {
  return viewportWidth.value <= 1000
    ? availableWidth * 0.4
    : Math.min(240, availableWidth * 0.4)
}
// La preferencia guardada puede venir de una ventana mucho más ancha: limitar
// su representación sin modificarla permite recuperar el reparto al maximizar.
const displayedEditorPanelRatio = computed(() => {
  const availableWidth = viewportWidth.value
    - (filesSidebarCollapsed.value ? 0 : displayedFilesPanelWidth.value)
    - (filesSidebarCollapsed.value ? 8 : 16)
  if (availableWidth <= 0) return 1
  const minimum = minimumEditorPreviewWidth(availableWidth)
  const minimumRatio = minimum / (availableWidth - minimum)
  return clamp(editorPanelRatio.value, minimumRatio, 1 / minimumRatio)
})
// Lista reactiva de nombres de archivos
const fileNames = computed(() => Object.keys(projectFiles.value))
const isCompiling = ref(false)
const compileError = ref<string | null>(null)
const compileLog = ref<string | null>(null)
const showFullLog = ref(false)
const showPreview = ref(true) // toggle para mostrar/ocultar preview
const mobilePanel = ref<'editor' | 'preview'>('editor')
const pdfPreviewUrl = ref('')
const pdfPreviewKey = ref(0)

// Awareness / Presencia
const currentUserId = ref(getUserId())
const currentUserName = ref(getUserName())
const currentUserColor = ref(getUserColor(currentUserId.value))

// Computed para el template (evita problemas de typing de refs en template)
const currentUserNameDisplay = computed(() => currentUserName.value)
const currentUserColorDisplay = computed(() => currentUserColor.value)

// Ref reactiva para el documento actual (para reactividad de computed)
const currentDoc = ref<ProjectData | null>(null)

let cursorUpdateScheduled = false
type PanelResizeKind = 'files-editor' | 'editor-preview'
type ActivePanelResize = {
  kind: PanelResizeKind
  pointerId: number
  separator: HTMLElement
  startX: number
  startFilesWidth: number
  startEditorWidth: number
  mainWidth: number
}
let activePanelResize: ActivePanelResize | null = null

const mainContentStyle = computed(() => ({
  '--files-panel-width': `${displayedFilesPanelWidth.value}px`,
  '--editor-panel-fr': `${displayedEditorPanelRatio.value}fr`,
}))
const editorPanelPercent = computed(() =>
  Math.round(displayedEditorPanelRatio.value * 100 / (displayedEditorPanelRatio.value + 1)),
)

function panelLayoutStorageKey(projectId: string): string {
  return `texmates-panel-layout:${projectId}`
}

function loadPanelLayout(projectId: string) {
  compactFilesPanelWidth.value = null
  try {
    const stored = localStorage.getItem(panelLayoutStorageKey(projectId))
    if (!stored) return

    const layout = JSON.parse(stored) as {
      filesPanelWidth?: number
      compactFilesPanelWidth?: number
      editorPanelRatio?: number
    }
    if (Number.isFinite(layout.filesPanelWidth)) {
      filesPanelWidth.value = Math.max(72, Math.min(420, layout.filesPanelWidth!))
    }
    if (Number.isFinite(layout.compactFilesPanelWidth)) {
      compactFilesPanelWidth.value = clamp(layout.compactFilesPanelWidth!, 72, 420)
    }
    if (Number.isFinite(layout.editorPanelRatio) && layout.editorPanelRatio! > 0) {
      editorPanelRatio.value = clamp(layout.editorPanelRatio!, 0.01, 100)
    }
  } catch {
    // Si el almacenamiento local no está disponible o está corrupto, se usan los valores por defecto.
  }
}

function savePanelLayout() {
  if (!docId.value) return
  try {
    localStorage.setItem(panelLayoutStorageKey(docId.value), JSON.stringify({
      filesPanelWidth: filesPanelWidth.value,
      compactFilesPanelWidth: compactFilesPanelWidth.value,
      editorPanelRatio: editorPanelRatio.value,
    }))
  } catch {
    // El cambio de tamaño sigue funcionando aunque el navegador no permita persistirlo.
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value))
}

function beginPanelResize(event: PointerEvent, kind: PanelResizeKind) {
  if (!mainContent.value || activePanelResize || !event.isPrimary) return

  event.preventDefault()
  const separator = event.currentTarget as HTMLElement
  activePanelResize = {
    kind,
    pointerId: event.pointerId,
    separator,
    startX: event.clientX,
    startFilesWidth: mainContent.value.querySelector('.files-sidebar')?.getBoundingClientRect().width
      ?? (filesSidebarCollapsed.value ? 0 : filesPanelWidth.value),
    startEditorWidth: mainContent.value.querySelector('.editor-panel')?.getBoundingClientRect().width ?? 0,
    mainWidth: mainContent.value.getBoundingClientRect().width,
  }
  // Mantener los eventos aunque el puntero entre al iframe del PDF.
  separator.setPointerCapture(event.pointerId)
  separator.addEventListener('lostpointercapture', endPanelResize)
  mainContent.value.classList.add('resizing-panels')
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', updatePanelResize)
  window.addEventListener('pointerup', endPanelResize)
  window.addEventListener('pointercancel', endPanelResize)
}

function updatePanelResize(event: PointerEvent) {
  if (!activePanelResize || event.pointerId !== activePanelResize.pointerId) return

  const resize = activePanelResize
  const deltaX = event.clientX - resize.startX
  const separatorSpace = showPreview.value && viewportWidth.value > 700 ? 16 : 8

  if (resize.kind === 'files-editor') {
    const panelCount = showPreview.value && viewportWidth.value > 700 ? 2 : 1
    const availableAfterFiles = resize.mainWidth - separatorSpace
    const minPanelWidth = Math.min(240, Math.max(80, availableAfterFiles / (panelCount + 1)))
    const minFilesWidth = window.innerWidth <= 1000 ? 72 : 160
    const physicalMax = resize.mainWidth - panelCount * minPanelWidth - separatorSpace
    const responsiveMax = window.innerWidth <= 1000
      ? Math.max(72, window.innerWidth * 0.3)
      : 420
    const maxFilesWidth = Math.min(physicalMax, responsiveMax)
    const nextWidth = clamp(
      resize.startFilesWidth + deltaX,
      minFilesWidth,
      Math.max(minFilesWidth, Math.min(420, maxFilesWidth)),
    )
    if (viewportWidth.value <= 1000) compactFilesPanelWidth.value = nextWidth
    else filesPanelWidth.value = nextWidth
    return
  }

  const availableWidth = resize.mainWidth - resize.startFilesWidth - separatorSpace
  const minPanelWidth = minimumEditorPreviewWidth(availableWidth)
  const editorWidth = clamp(
    resize.startEditorWidth + deltaX,
    minPanelWidth,
    Math.max(minPanelWidth, availableWidth - minPanelWidth),
  )
  editorPanelRatio.value = editorWidth / Math.max(minPanelWidth, availableWidth - editorWidth)
}

function endPanelResize(event?: PointerEvent) {
  if (!activePanelResize || (event && event.pointerId !== activePanelResize.pointerId)) return
  const { separator, pointerId } = activePanelResize
  activePanelResize = null
  separator.removeEventListener('lostpointercapture', endPanelResize)
  if (separator.hasPointerCapture(pointerId)) separator.releasePointerCapture(pointerId)
  mainContent.value?.classList.remove('resizing-panels')
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  window.removeEventListener('pointermove', updatePanelResize)
  window.removeEventListener('pointerup', endPanelResize)
  window.removeEventListener('pointercancel', endPanelResize)
  savePanelLayout()
}

function handlePanelResizeKeydown(event: KeyboardEvent, kind: PanelResizeKind) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()

  const direction = event.key === 'ArrowRight' ? 1 : -1
  const step = event.shiftKey ? 32 : 12
  if (kind === 'files-editor' && mainContent.value) {
    const panelCount = showPreview.value && viewportWidth.value > 700 ? 2 : 1
    const separatorSpace = panelCount === 2 ? 16 : 8
    const currentFilesWidth = mainContent.value.querySelector('.files-sidebar')?.getBoundingClientRect().width
      ?? filesPanelWidth.value
    const availableAfterFiles = mainContent.value.clientWidth - separatorSpace
    const minPanelWidth = Math.min(240, Math.max(80, availableAfterFiles / (panelCount + 1)))
    const minFilesWidth = window.innerWidth <= 1000 ? 72 : 160
    const physicalMax = mainContent.value.clientWidth - panelCount * minPanelWidth - separatorSpace
    const responsiveMax = window.innerWidth <= 1000
      ? Math.max(72, window.innerWidth * 0.3)
      : 420
    const maxFilesWidth = Math.min(physicalMax, responsiveMax)
    const nextWidth = clamp(
      currentFilesWidth + direction * step,
      minFilesWidth,
      Math.max(minFilesWidth, Math.min(420, maxFilesWidth)),
    )
    if (viewportWidth.value <= 1000) compactFilesPanelWidth.value = nextWidth
    else filesPanelWidth.value = nextWidth
  } else {
    const separatorSpace = showPreview.value ? 16 : 8
    const currentFilesWidth = mainContent.value?.querySelector('.files-sidebar')?.getBoundingClientRect().width
      ?? (filesSidebarCollapsed.value ? 0 : filesPanelWidth.value)
    const availableWidth = (mainContent.value?.clientWidth ?? 0) - currentFilesWidth
      - (filesSidebarCollapsed.value ? 8 : separatorSpace)
    const minPanelWidth = minimumEditorPreviewWidth(availableWidth)
    const maxEditorWidth = Math.max(minPanelWidth, availableWidth - minPanelWidth)
    const currentEditorWidth = mainContent.value?.querySelector('.editor-panel')?.getBoundingClientRect().width
      ?? (availableWidth * displayedEditorPanelRatio.value) / (displayedEditorPanelRatio.value + 1)
    const editorWidth = clamp(
      currentEditorWidth + direction * step,
      minPanelWidth,
      maxEditorWidth,
    )
    editorPanelRatio.value = editorWidth / Math.max(minPanelWidth, availableWidth - editorWidth)
  }
  savePanelLayout()
}

function scheduleLocalCursorUpdate() {
  if (cursorUpdateScheduled) return
  cursorUpdateScheduled = true

  queueMicrotask(() => {
    cursorUpdateScheduled = false
    const selection = view.value?.state.selection.main
    if (selection) updateLocalCursor(selection.anchor, selection.head)
  })
}

// La presencia es efímera: nunca se escribe en el documento Automerge.
function updateLocalCursor(anchor: number, head: number) {
  if (presenceSocket?.readyState !== WebSocket.OPEN) return
  const editorDoc = view.value?.state.doc
  const text = editorDoc?.toString() ?? projectFiles.value[activeFile.value] ?? ''
  const anchorLine = editorDoc?.lineAt(anchor)
  const headLine = editorDoc?.lineAt(head)
  const linePositions = anchorLine && headLine
    ? {
        anchorLine: anchorLine.number,
        anchorColumn: anchor - anchorLine.from,
        headLine: headLine.number,
        headColumn: head - headLine.from,
      }
    : {}

  presenceSocket.send(JSON.stringify({
    type: 'cursor',
    cursor: {
      anchor,
      head,
      ...linePositions,
      file: activeFile.value,
      fileHash: hashText(text),
    },
  }))
}

// Posiciones locales de cursors por usuario (se remapean con los cambios del documento).
const userCursors = ref<Record<string, RemoteCursor>>({})
type LiveUser = { sessionId: string; userName: string; userColor: string; cursor?: RemoteCursor }
const liveUsers = ref<Record<string, LiveUser>>({})
const presenceConnected = ref(false)

const connectedUsers = computed(() => Object.values(liveUsers.value))

// Obtener iniciales del nombre
function getInitials(name: string): string {
  return name.split(' ').map(n => n[0]).join('').toUpperCase().substring(0, 2)
}

// Generar color con transparencia para cursor remoto
function getRgba(color: string, alpha: number = 0.3): string {
  // Si el color ya es rgba/rgb, ajustamos el alpha
  if (color.startsWith('rgba')) {
    return color.replace(/rgba\([^)]+\)/, `rgba(${color.match(/\d+/g)?.slice(0, 3).join(', ')}, ${alpha})`)
  }
  if (color.startsWith('rgb')) {
    return color.replace(/rgb\([^)]+\)/, `rgba(${color.match(/\d+/g)?.join(', ')}, ${alpha})`)
  }
  // Si es hex, convertimos a rgba
  const hex = color.replace('#', '')
  const r = parseInt(hex.substring(0, 2), 16)
  const g = parseInt(hex.substring(2, 4), 16)
  const b = parseInt(hex.substring(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

// Computed reactivo que depende de las refs
const cursorDecorations = computed(() => {
  const docState = currentDoc.value
  if (!docState) {
    return Decoration.none
  }
  
  const currentFile = activeFile.value
  const editorDoc = view.value?.state.doc
  
  const decoList: any[] = []
  
  Object.values(userCursors.value).forEach(cursor => {
    if (cursor.file !== currentFile) return // Solo mostrar cursors del archivo actual
    
    const fileLength = editorDoc?.length ?? docState.files[currentFile]?.length ?? 0
    const resolvePosition = (position: number, lineNumber?: number, column?: number) => {
      if (editorDoc && lineNumber !== undefined && column !== undefined) {
        const line = editorDoc.line(Math.max(1, Math.min(editorDoc.lines, lineNumber)))
        return line.from + Math.max(0, Math.min(line.length, column))
      }
      return Math.max(0, Math.min(fileLength, position))
    }
    const anchor = resolvePosition(cursor.anchor, cursor.anchorLine, cursor.anchorColumn)
    const head = resolvePosition(cursor.head, cursor.headLine, cursor.headColumn)

    decoList.push(
      Decoration.widget({
        widget: new RemoteCursorWidget(cursor.userName, cursor.userColor),
        // El cursor representa una posición antes del carácter siguiente.
        // En el fin de línea, side: 1 lo dibuja después del salto y parece
        // que estuviera en la línea siguiente.
        side: -1,
      }).range(head)
    )

    if (anchor !== head) {
      const selectionDeco = Decoration.mark({
        class: 'remote-cursor',
        attributes: {
          'style': `background-color: ${getRgba(cursor.userColor, 0.2)}; border: 1px solid ${cursor.userColor}; position: relative;`
        }
      })
      decoList.push(selectionDeco.range(Math.min(anchor, head), Math.max(anchor, head)))
    }
  })
  
  return Decoration.set(decoList, true)
})

// Plugin que devuelve las decorations
// Nota: Este plugin necesita actualizarse cuando cambian los cursors
// Se usa en conjunto con refreshCursors en el handler de cambios remotos
const remoteCursorsPlugin = EditorView.decorations.of((_view: EditorView) => cursorDecorations.value)

// Actualizar las decorations remotas sin alterar la selección local.
function refreshCursors() {
  view.value?.dispatch({})
}

let repo: Repo | null = null
let docHandle: RepoDocHandle<ProjectData> | null = null
let removeDocChangeListener: (() => void) | null = null
let presenceSocket: WebSocket | null = null
let presenceRetry: number | null = null
let presenceActive = false
let pdfBlobUrl: string | null = null
let previewResizeTimer: number | null = null
let previewResizeObserver: ResizeObserver | null = null

function updateViewportWidth() {
  viewportWidth.value = window.innerWidth
}

function schedulePdfPreviewFit() {
  if (previewResizeTimer !== null) window.clearTimeout(previewResizeTimer)
  previewResizeTimer = window.setTimeout(() => {
    previewResizeTimer = null
    if (preview.value && pdfBlobUrl) {
      pdfPreviewKey.value++
    }
  }, 250)
}

function connectPresence() {
  if (!presenceActive || !docId.value) return
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(`${protocol}//${location.hostname}:3001/presence?doc=${encodeURIComponent(docId.value)}`)
  presenceSocket = socket
  socket.onopen = () => {
    socket.send(JSON.stringify({
      type: 'join',
      userName: currentUserName.value,
      userColor: currentUserColor.value,
    }))
  }
  socket.onmessage = event => {
    if (presenceSocket !== socket) return
    let message: any
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    const updateCursor = (sessionId: string, cursor: RemoteCursor) => {
      const user = liveUsers.value[sessionId]
      if (!user || !cursor) return
      userCursors.value = {
        ...userCursors.value,
        [sessionId]: {
          ...cursor,
          userId: sessionId,
          userName: user.userName,
          userColor: user.userColor,
        },
      }
      refreshCursors()
    }
    if (message.type === 'snapshot' && Array.isArray(message.users)) {
      presenceConnected.value = true
      const users: Record<string, LiveUser> = {}
      const cursors: Record<string, RemoteCursor> = {}
      for (const user of message.users as LiveUser[]) {
        if (typeof user.sessionId !== 'string') continue
        users[user.sessionId] = user
        if (user.cursor) cursors[user.sessionId] = {
          ...user.cursor,
          userId: user.sessionId,
          userName: user.userName,
          userColor: user.userColor,
        }
      }
      liveUsers.value = users
      userCursors.value = cursors
      refreshCursors()
      const selection = view.value?.state.selection.main
      if (selection) updateLocalCursor(selection.anchor, selection.head)
    } else if (message.type === 'joined' && message.user?.sessionId) {
      liveUsers.value = { ...liveUsers.value, [message.user.sessionId]: message.user }
    } else if (message.type === 'cursor' && typeof message.sessionId === 'string') {
      updateCursor(message.sessionId, message.cursor)
    } else if (message.type === 'left' && typeof message.sessionId === 'string') {
      const users = { ...liveUsers.value }
      const cursors = { ...userCursors.value }
      delete users[message.sessionId]
      delete cursors[message.sessionId]
      liveUsers.value = users
      userCursors.value = cursors
      refreshCursors()
    }
  }
  socket.onclose = () => {
    if (presenceSocket !== socket) return
    presenceSocket = null
    presenceConnected.value = false
    liveUsers.value = {}
    userCursors.value = {}
    refreshCursors()
    if (presenceActive) presenceRetry = window.setTimeout(connectPresence, 1000)
  }
}

function stopPresence() {
  presenceActive = false
  if (presenceRetry !== null) window.clearTimeout(presenceRetry)
  presenceRetry = null
  presenceSocket?.close()
  presenceSocket = null
  presenceConnected.value = false
}

// Obtener el docId de la URL
function getDocIdFromUrl(): string {
  const path = window.location.pathname
  const match = path.match(/\/doc\/(.+)/)
  return match ? match[1] : ''
}

// Cambiar el archivo activo. El plugin sincroniza el texto de cada archivo por su ruta Automerge.
function switchFile(fileName: string) {
  if (!docHandle || activeFile.value === fileName || projectFiles.value[fileName] === undefined) return

  activeFile.value = fileName
  projectFiles.value = { ...docHandle!.doc()!.files }
  createEditorView(fileName)
  updateLocalCursor(0, 0)
}

// Crear un nuevo archivo
function createFile() {
  const name = prompt('Nombre del nuevo archivo (ej: capitulo1.tex):')
  if (!name || !docHandle) return

  if (projectFiles.value[name] !== undefined) {
    alert('El archivo ya existe')
    return
  }

  activeFile.value = name
  docHandle.change(d => {
    if (!d.files) d.files = {}
    d.files[name] = ''
  })

  projectFiles.value = { ...docHandle.doc()!.files }
  createEditorView(name)
  updateLocalCursor(0, 0)
}

// Eliminar un archivo
function deleteFile(name: string) {
  if (name === 'main.tex') {
    alert('No se puede eliminar el archivo principal (main.tex)')
    return
  }

  if (!confirm(`¿Estás seguro de eliminar ${name}?`)) return
  if (!docHandle) return

  const wasActiveFile = activeFile.value === name
  if (wasActiveFile) activeFile.value = 'main.tex'

  docHandle.change(d => {
    if (!d.files) d.files = {}
    delete d.files[name]
  })

  projectFiles.value = { ...docHandle.doc()!.files }
  if (wasActiveFile) {
    createEditorView('main.tex')
    updateLocalCursor(0, 0)
  }
}

// Crear un estado inicial del editor
function createInitialState(text: string, extensions: any[] = []): EditorState {
  const defaultExtensions = [
    basicSetup,
    oneDark,
    // El cierre automático de entornos agrega \end{...} al editar \begin{...}.
    // Desactivarlo evita insertar texto que el usuario no pidió.
    latex({ autoCloseTags: false }),
    keymap.of([indentWithTab]),
    lineNumbers() // Añadir números de línea
  ]
  return EditorState.create({
    doc: text,
    extensions: [...defaultExtensions, ...extensions]
  })
}

function createEditorView(fileName: string) {
  if (!editor.value || !docHandle) return

  view.value?.destroy()
  const state = createInitialState(projectFiles.value[fileName] || '', [
    remoteCursorsPlugin,
    automergeSyncPlugin({
      handle: docHandle as unknown as CodeMirrorDocHandle<unknown>,
      path: ['files', fileName],
    }),
    EditorView.updateListener.of(update => {
      if (update.docChanged) {
        const oldLength = update.startState.doc.length
        const newLength = update.state.doc.length
        const newFileHash = hashText(update.state.doc.toString())
        const mappedCursors = { ...userCursors.value }

        for (const [userId, cursor] of Object.entries(mappedCursors)) {
          // El cursor propio lo publica la selección real de CodeMirror;
          // remapearlo acá lo adelanta un carácter y el eco posterior puede
          // no restaurarlo si Automerge ya contenía ese mismo offset.
          if (userId === currentUserId.value) continue
          if (cursor.file !== fileName) continue
          // Un cursor puede llegar por Automerge antes que el cambio de texto.
          // El hash indica si sus posiciones ya pertenecen al documento nuevo.
          if (cursor.fileHash === newFileHash) continue
          const mapPosition = (position: number) => {
            const oldPosition = Math.max(0, Math.min(oldLength, position))
            return Math.max(0, Math.min(newLength, update.changes.mapPos(oldPosition, 1)))
          }
          const mapEndpoint = (position: number, lineNumber?: number, column?: number) => {
            const oldPosition = Math.max(0, Math.min(oldLength, position))
            const oldLine = lineNumber !== undefined
              ? update.startState.doc.line(Math.max(1, Math.min(update.startState.doc.lines, lineNumber)))
              : update.startState.doc.lineAt(oldPosition)
            const oldColumn = column ?? oldPosition - oldLine.from
            const mappedLineStart = update.changes.mapPos(oldLine.from, 1)
            const mappedLine = update.state.doc.lineAt(Math.max(0, Math.min(newLength, mappedLineStart)))
            const mappedPosition = oldLine.text === mappedLine.text
              ? mappedLine.from + Math.max(0, Math.min(mappedLine.length, oldColumn))
              : mapPosition(oldPosition)
            const nextLine = update.state.doc.lineAt(mappedPosition)
            return {
              position: mappedPosition,
              line: nextLine.number,
              column: mappedPosition - nextLine.from,
            }
          }
          const anchor = mapEndpoint(cursor.anchor, cursor.anchorLine, cursor.anchorColumn)
          const head = mapEndpoint(cursor.head, cursor.headLine, cursor.headColumn)
          mappedCursors[userId] = {
            ...cursor,
            anchor: anchor.position,
            head: head.position,
            anchorLine: anchor.line,
            anchorColumn: anchor.column,
            headLine: head.line,
            headColumn: head.column,
            fileHash: newFileHash,
          }
        }

        userCursors.value = mappedCursors
      }

      if (!update.view.hasFocus || (!update.selectionSet && !update.docChanged)) return

      const previous = update.startState.selection.main
      const selection = update.state.selection.main
      if (
        !update.docChanged
        && previous.anchor === selection.anchor
        && previous.head === selection.head
      ) return

      scheduleLocalCursorUpdate()
    }),
  ])
  const newView = new EditorView({ state, parent: editor.value })
  view.value = newView
  newView.contentDOM.focus()
}

// Compilar LaTeX llamando al servidor
async function compileLatex() {
  if (!view.value) return
  
  isCompiling.value = true
  compileError.value = null
  compileLog.value = null
  showFullLog.value = false

  const filesForCompile = {
    ...projectFiles.value,
    [activeFile.value]: view.value.state.doc.toString(),
  }

  try {
    const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:'
    const apiUrl = `${protocol}//${window.location.hostname}:3001/api/compile`
    
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        files: filesForCompile,
        mainFile: activeFile.value 
      })
    })

    const result = await response.json()

    if (result.success && result.pdfBase64) {
      // Limpiar URL anterior si existe
      if (pdfBlobUrl) {
        URL.revokeObjectURL(pdfBlobUrl)
      }
      // Convertir base64 a blob URL
      const binaryString = atob(result.pdfBase64)
      const bytes = new Uint8Array(binaryString.length)
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i)
      }
      const blob = new Blob([bytes], { type: 'application/pdf' })
      pdfBlobUrl = URL.createObjectURL(blob)
      pdfPreviewUrl.value = `${pdfBlobUrl}#zoom=page-width`
      pdfPreviewKey.value++
      compileError.value = null
    } else {
      compileError.value = result.error || 'Error desconocido en la compilación'
      compileLog.value = result.log || ''
      console.error('Compile error:', result.log)
    }
  } catch (error) {
    compileError.value = error instanceof Error ? error.message : 'Error de conexión con el servidor'
    console.error('Error compilando:', error)
  } finally {
    isCompiling.value = false
  }
}

// Toggle preview panel
function togglePreview() {
  showPreview.value = !showPreview.value
  if (!showPreview.value) mobilePanel.value = 'editor'
}

// Limpiar blob URL al desmontar
function cleanup() {
  if (pdfBlobUrl) {
    URL.revokeObjectURL(pdfBlobUrl)
    pdfBlobUrl = null
  }
  pdfPreviewUrl.value = ''
}

// Obtener icono según extensión del archivo
function getFileIcon(fileName: string): string {
  if (fileName.endsWith('.tex')) return '📄'
  if (fileName.endsWith('.bib')) return '📚'
  if (fileName.endsWith('.cls') || fileName.endsWith('.sty')) return '⚙️'
  if (fileName.match(/\.(png|jpg|jpeg|gif|svg)$/i)) return '🖼️'
  if (fileName.endsWith('.pdf')) return '📕'
  return '📝'
}

// Inicializar el editor
async function initEditor() {
  const id = getDocIdFromUrl()
  console.log('docId:', id)
  
  if (!id) {
    console.error('No docId found in URL')
    return
  }
  
  docId.value = id
  loadPanelLayout(id)

  // Crear el repositorio con WebSocket network adapter
  console.log('Creando Repo con WebSocket...')
  
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const wsUrl = `${protocol}//${window.location.hostname}:3001`
  console.log('WebSocket URL:', wsUrl)
  
  // Crear el adapter de red
  const networkAdapter = new BrowserWebSocketClientAdapter(wsUrl)
  
  try {
    repo = new Repo({
      network: [networkAdapter]
    })

    // Esperar a que la conexión WebSocket esté lista antes de buscar el documento
    console.log('Esperando conexión WebSocket...')
    await networkAdapter.whenReady()
    console.log('✓ Conexión WebSocket establecida')

    // Intentar encontrar el documento existente
    console.log('Buscando documento existente con ID:', id)
    
    console.log(`repo.find(automerge:${id})`)
    
    // En automerge-repo v2 alpha, find() devuelve un documento que puede estar vide o sin sincronizar
    // No lanza error, así que manejamos el caso de campo vacío
    docHandle = await repo.find<ProjectData>(`automerge:${id}` as any)
    console.log('✓ repo.find() completado, docHandle:', !!docHandle)
    
    if (!docHandle) {
      console.log('  -> docHandle es null, creando documento nuevo...')
      docHandle = await repo.create<ProjectData>({
        files: { 'main.tex': '\\documentclass{article}\n\\begin{document}\n\\end{document}' },
      } as ProjectData)
      console.log('✓ Documento creado:', docHandle.documentId)
    }
    
    // Esperar a que el documento esté listo (tiene archivos o es nuevo)
    let attempts = 0
    const maxAttempts = 20
    while (attempts < maxAttempts) {
      const doc = docHandle.doc()
      if (doc && (doc.files || (doc as any).text)) {
        console.log('✓ Documento listo después de', attempts, 'intentos')
        break
      }
      console.log('  Esperando documento listo..., intento', attempts + 1)
      await new Promise(resolve => setTimeout(resolve, 100))
      attempts++
    }

    // La selección de archivo es local a esta pantalla, no se comparte por Automerge.
    const initDoc = docHandle.doc()
    if (initDoc?.files) {
      projectFiles.value = { ...initDoc.files }
      activeFile.value = initDoc.files['main.tex'] !== undefined
        ? 'main.tex'
        : Object.keys(initDoc.files)[0] ?? 'main.tex'
      currentDoc.value = initDoc
    }

    // El plugin aplica transacciones de CodeMirror a Automerge y reconcilia cambios remotos.
    const handleChange = (payload: any) => {
      const doc = payload.doc
      if (!doc?.files) return

      projectFiles.value = { ...doc.files }
      currentDoc.value = doc
      queueMicrotask(refreshCursors)

      if (projectFiles.value[activeFile.value] === undefined) {
        const fallbackFile = projectFiles.value['main.tex'] !== undefined
          ? 'main.tex'
          : Object.keys(projectFiles.value)[0] ?? 'main.tex'
        activeFile.value = fallbackFile
        queueMicrotask(() => {
          if (activeFile.value !== fallbackFile || projectFiles.value[fallbackFile] === undefined) return
          createEditorView(fallbackFile)
          updateLocalCursor(0, 0)
        })
      }
    }
    docHandle.on('change', handleChange)
    removeDocChangeListener = () => docHandle?.off('change', handleChange)

    if (!editor.value) {
      console.error('Editor element not found')
      return
    }

    createEditorView(activeFile.value)
    presenceActive = true
    connectPresence()
    updateLocalCursor(0, 0)
    refreshCursors()
    console.log('✓ Editor inicializado correctamente')
  } catch (error) {
    console.error('Error al inicializar el editor:', error)
  }
}

// Limpiar al desmontar
onUnmounted(() => {
  stopPresence()
  window.removeEventListener('resize', schedulePdfPreviewFit)
  window.removeEventListener('resize', updateViewportWidth)
  if (previewResizeTimer !== null) window.clearTimeout(previewResizeTimer)
  previewResizeObserver?.disconnect()
  previewResizeObserver = null
  endPanelResize()
  const editorView = view.value
  view.value = null
  editorView?.destroy()
  removeDocChangeListener?.()
  removeDocChangeListener = null
  cleanup()
})

onMounted(() => {
  window.addEventListener('resize', schedulePdfPreviewFit)
  window.addEventListener('resize', updateViewportWidth)
  const previewContainer = mainContent.value?.querySelector('.preview-container')
  if (previewContainer) {
    previewResizeObserver = new ResizeObserver(schedulePdfPreviewFit)
    previewResizeObserver.observe(previewContainer)
  }
  initEditor()
})
</script>

<template>
  <div class="editor-layout">
    <!-- Toolbar -->
    <div class="toolbar">
      <div class="toolbar-left">
        <button
          class="btn btn-small btn-secondary"
          type="button"
          :aria-label="filesSidebarCollapsed ? 'Mostrar archivos' : 'Ocultar archivos'"
          :aria-expanded="!filesSidebarCollapsed"
          aria-controls="files-sidebar"
          @click="filesSidebarCollapsed = !filesSidebarCollapsed"
        >{{ filesSidebarCollapsed ? '▸ Archivos' : '◂ Archivos' }}</button>
        <span class="doc-id">Documento: {{ docId }}</span>
      </div>
      <div class="toolbar-center">
        <button 
          class="btn btn-primary" 
          @click="compileLatex" 
          :disabled="isCompiling"
        >
          <span v-if="isCompiling" class="spinner"></span>
          {{ isCompiling ? 'Compilando...' : 'Compilar PDF' }}
        </button>
        <button class="btn btn-secondary" @click="togglePreview">
          {{ showPreview ? 'Ocultar Preview' : 'Mostrar Preview' }}
        </button>
      </div>
      <div class="toolbar-right">
        <span class="sync-status">{{ presenceConnected ? '● Conectado' : '○ Desconectado' }}</span>
        <!-- Presence / Usuarios conectados -->
        <div class="presence-avatars" v-if="connectedUsers.length > 0">
          <div 
            v-for="cursor in connectedUsers" 
            :key="cursor.sessionId"
            class="presence-avatar"
            :style="{ backgroundColor: cursor.userColor }"
            :title="`${cursor.userName}`"
          >
            {{ getInitials(cursor.userName) }}
            <span class="presence-indicator" :style="{ backgroundColor: cursor.userColor }"></span>
          </div>
        </div>
        <!-- Usuario actual -->
        <div v-if="presenceConnected" class="presence-avatar current-user" :style="{ backgroundColor: currentUserColorDisplay }" :title="currentUserNameDisplay + ' (tú)'">
          {{ getInitials(currentUserNameDisplay) }}
          <span class="presence-indicator" :style="{ backgroundColor: currentUserColorDisplay }"></span>
        </div>
      </div>
    </div>

    <!-- Error banner -->
    <div v-if="compileError" class="error-banner">
      <div class="error-header">
        <span>Error de compilación</span>
        <button class="btn btn-small" @click="compileError = null; compileLog = null">Cerrar</button>
      </div>
      <pre class="error-message">{{ compileError }}</pre>
      <div v-if="compileLog" class="error-log">
        <div @click="showFullLog = !showFullLog" class="log-toggle">
          {{ showFullLog ? 'Ocultar log completo' : 'Ver log completo' }}
        </div>
        <pre v-show="showFullLog">{{ compileLog }}</pre>
      </div>
    </div>

    <div v-if="showPreview" class="mobile-panel-switch" role="group" aria-label="Panel visible">
      <button
        class="btn btn-small"
        :class="mobilePanel === 'editor' ? 'btn-primary' : 'btn-secondary'"
        :aria-pressed="mobilePanel === 'editor'"
        @click="mobilePanel = 'editor'"
      >Código</button>
      <button
        class="btn btn-small"
        :class="mobilePanel === 'preview' ? 'btn-primary' : 'btn-secondary'"
        :aria-pressed="mobilePanel === 'preview'"
        @click="mobilePanel = 'preview'"
      >PDF</button>
    </div>

    <!-- Main content: Files Sidebar + Editor + Preview -->
    <div
      ref="mainContent"
      class="main-content"
      :class="{
        'preview-hidden': !showPreview,
        'mobile-preview-active': mobilePanel === 'preview',
        'files-hidden': filesSidebarCollapsed,
      }"
      :style="mainContentStyle"
    >
      <!-- Files Sidebar -->
      <div v-if="!filesSidebarCollapsed" id="files-sidebar" class="panel files-sidebar">
        <div class="panel-header">
          Archivos
          <button class="btn btn-small btn-secondary" @click="createFile" title="Nuevo archivo">+</button>
        </div>
        <div class="files-list">
          <div 
            v-for="fileName in fileNames"
            :key="fileName"
            class="file-item"
            :class="{ active: activeFile === fileName }"
            @click="switchFile(fileName)"
            @contextmenu.prevent="deleteFile(fileName)"
            :title="fileName"
            style="cursor: pointer; padding: 8px; border: 1px solid transparent; transition: background 0.15s;"
          >
            <span class="file-icon" style="user-select: text;">{{ getFileIcon(fileName) }}</span>
            <span class="file-name" style="user-select: text;">{{ fileName }}</span>
            <span v-if="fileName === 'main.tex'" class="file-main-badge">main</span>
            <span v-if="fileName !== 'main.tex'" class="file-delete" @click.stop="deleteFile(fileName)" title="Eliminar">×</span>
          </div>
        </div>
      </div>

      <div
        v-if="!filesSidebarCollapsed"
        class="panel-resizer files-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Ajustar ancho entre archivos y código"
        :aria-valuenow="Math.round(displayedFilesPanelWidth)"
        :aria-valuemin="viewportWidth <= 1000 ? 72 : 160"
        aria-valuemax="420"
        tabindex="0"
        @pointerdown="beginPanelResize($event, 'files-editor')"
        @keydown="handlePanelResizeKeydown($event, 'files-editor')"
      ></div>

      <!-- Editor Panel -->
      <div class="panel editor-panel">
        <div class="panel-header">
          Editor LaTeX: {{ activeFile }}
        </div>
        <div ref="editor" class="editor-container"></div>
      </div>

      <div
        v-if="showPreview"
        class="panel-resizer editor-preview-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Ajustar ancho entre código y PDF"
        :aria-valuenow="editorPanelPercent"
        aria-valuemin="0"
        aria-valuemax="100"
        tabindex="0"
        @pointerdown="beginPanelResize($event, 'editor-preview')"
        @keydown="handlePanelResizeKeydown($event, 'editor-preview')"
      ></div>

      <!-- Preview Panel -->
      <div v-if="showPreview" class="panel preview-panel">
        <div class="panel-header">
          Vista Previa PDF
          <button class="btn btn-small" @click="compileLatex" :disabled="isCompiling">
            {{ isCompiling ? '⏳' : '🔄' }}
          </button>
        </div>
        <div class="preview-container">
          <iframe 
            ref="preview" 
            class="pdf-preview" 
            :key="pdfPreviewKey"
            :src="pdfPreviewUrl || 'about:blank'"
            title="PDF Preview"
          />
          <div v-if="!pdfBlobUrl && !isCompiling" class="preview-placeholder">
            <p>Presiona "Compilar PDF" para generar la vista previa</p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
:global(#app:has(.editor-layout)) {
  width: 100%;
  max-width: none;
  margin: 0;
  border: 0;
  text-align: left;
}

.editor-layout {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  width: 100vw;
  max-width: 100vw;
  min-width: 0;
  box-sizing: border-box;
  overflow: hidden;
  font-family: var(--sans, system-ui, sans-serif);
  background: var(--bg, #fff);
  color: var(--text, #08060d);
}

/* Toolbar */
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 16px;
  background: var(--code-bg, #f4f3ec);
  border-bottom: 1px solid var(--border, #e5e4e7);
  flex-shrink: 0;
  gap: 16px;
}

.toolbar-left, .toolbar-center, .toolbar-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.toolbar-left {
  min-width: 0;
}

.toolbar-left > .btn {
  flex-shrink: 0;
}

.toolbar-center {
  flex: 1;
  justify-content: center;
}

.doc-id {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mono, monospace);
  font-size: 13px;
  color: var(--text-h, #08060d);
  background: var(--bg, #fff);
  padding: 4px 8px;
  border-radius: 4px;
  border: 1px solid var(--border, #e5e4e7);
}

.sync-status {
  font-size: 12px;
  color: #22c55e;
  font-family: var(--mono, monospace);
}

/* Buttons */
.btn {
  padding: 8px 16px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.btn-primary {
  background: var(--accent, #aa3bff);
  color: white;
  border-color: var(--accent, #aa3bff);
}

.btn-primary:hover:not(:disabled) {
  filter: brightness(1.1);
}

.btn-secondary {
  background: var(--social-bg, rgba(244, 243, 236, 0.5));
  color: var(--text-h, #08060d);
  border-color: var(--border, #e5e4e7);
}

.btn-secondary:hover:not(:disabled) {
  background: var(--accent-bg, rgba(170, 59, 255, 0.1));
  border-color: var(--accent-border, rgba(170, 59, 255, 0.5));
}

.btn-small {
  padding: 4px 10px;
  font-size: 12px;
}

.spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(255,255,255,0.3);
  border-top-color: white;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* Error Banner */
.error-banner {
  background: #fef2f2;
  border: 1px solid #fecaca;
  border-radius: 8px;
  padding: 12px 16px;
  margin: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.error-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-weight: 600;
  color: #dc2626;
}

.error-message {
  margin: 0;
  font-family: var(--mono, monospace);
  font-size: 13px;
  color: #dc2626;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 150px;
  overflow: auto;
}

.error-log {
  border-top: 1px solid #fecaca;
  padding-top: 8px;
  margin-top: 4px;
}

.log-toggle {
  cursor: pointer;
  color: #dc2626;
  font-size: 12px;
  text-decoration: underline;
  user-select: none;
}

.log-toggle:hover {
  color: #b91c1c;
}

.error-log pre {
  margin: 8px 0 0;
  font-family: var(--mono, monospace);
  font-size: 11px;
  color: #7f1d1d;
  background: #fff;
  border: 1px solid #fecaca;
  border-radius: 4px;
  padding: 8px;
  max-height: 300px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

/* Main Content - Split View */
.main-content {
  display: grid;
  grid-template-columns:
    minmax(160px, min(var(--files-panel-width, 220px), calc(100% - 496px)))
    8px
    minmax(240px, var(--editor-panel-fr, 1fr))
    8px
    minmax(240px, 1fr);
  grid-template-rows: minmax(0, 1fr);
  flex: 1;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
}

.main-content.preview-hidden {
  grid-template-columns:
    minmax(160px, min(var(--files-panel-width, 220px), calc(100% - 248px)))
    8px
    minmax(240px, 1fr);
}

.main-content.files-hidden {
  grid-template-columns:
    minmax(0, var(--editor-panel-fr, 1fr))
    8px
    minmax(0, 1fr);
}

.main-content.files-hidden.preview-hidden {
  grid-template-columns: minmax(0, 1fr);
}

.panel {
  display: flex;
  flex-direction: column;
  background: var(--bg, #fff);
  min-width: 0;
}

.files-sidebar {
  border-right: 1px solid var(--border, #e5e4e7);
}

.editor-panel {
  min-width: 0;
  border-right: 1px solid var(--border, #e5e4e7);
  overflow: hidden; /* CodeMirror maneja su propio scroll */
  min-height: 0; /* Crucial para que flex: 1 funcione correctamente en columnas */
}

.preview-panel {
  min-width: 0;
}

.panel-resizer {
  position: relative;
  z-index: 2;
  width: 8px;
  min-width: 8px;
  height: 100%;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
}

.panel-resizer::after {
  content: '';
  position: absolute;
  inset: 0 auto 0 3px;
  width: 2px;
  background: transparent;
  transition: background-color 0.15s;
}

.panel-resizer:hover::after,
.panel-resizer:focus-visible::after {
  background: var(--accent, #aa3bff);
}

.panel-resizer:focus-visible {
  outline: none;
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--code-bg, #f4f3ec);
  border-bottom: 1px solid var(--border, #e5e4e7);
  font-size: 13px;
  font-weight: 500;
  color: var(--text-h, #08060d);
  flex-shrink: 0;
}

/* Editor Container - CodeMirror native structure reset */
.editor-container {
  display: flex !important;
  flex-direction: column !important;
  height: 100% !important;
  width: 100% !important;
  overflow: hidden !important;
}

.editor-container :deep(.cm-editor) {
  height: 100% !important;
  flex: 1 1 auto !important;
}

.editor-container :deep(.cm-scroller) {
  height: 100% !important;
  overflow: auto !important;
  font-family: var(--mono, ui-monospace, Consolas, monospace);
  line-height: 1.4;
  text-align: left !important;
}

.editor-container :deep(.cm-content) {
  padding: 12px 16px !important;
  caret-color: var(--text, #abb2bf) !important;
  text-align: left !important;
}

.editor-container :deep(.cm-line) {
  text-align: left !important;
}

/* Line numbers / gutter styles */
.editor-container :deep(.cm-gutters) {
  background: var(--code-bg, #f4f3ec) !important;
  border-right: 1px solid var(--border, #e5e4e7) !important;
  padding: 0 8px !important;
}

.editor-container :deep(.cm-lineNumbers .cm-gutterElement) {
  color: var(--text, #6b6375) !important;
  padding-right: 12px !important;
  font-size: 12px !important;
  font-family: var(--mono, ui-monospace, Consolas, monospace) !important;
  user-select: none !important;
}

/* Dark mode for gutters */
@media (prefers-color-scheme: dark) {
  .editor-container :deep(.cm-gutters) {
    background: #1e1e2e !important;
    border-right: 1px solid #313244 !important;
  }
  
  .editor-container :deep(.cm-lineNumbers .cm-gutterElement) {
    color: #6c7086 !important;
  }
}

/* Preview Container */
.preview-container {
  flex: 1;
  position: relative;
  min-height: 0;
  background: #f0f0f0;
}

/* El iframe del PDF interrumpe el arrastre incluso con pointer capture.
   La capa solo existe mientras se mueve un separador. */
.main-content.resizing-panels .preview-container::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 1;
  cursor: col-resize;
}

.pdf-preview {
  width: 100%;
  height: 100%;
  border: none;
  background: white;
  display: block;
}

.preview-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text, #6b6375);
  font-size: 14px;
  text-align: center;
  padding: 24px;
}

.mobile-panel-switch {
  display: none;
}

/* En ventanas angostas se conserva la distribución en tres columnas y se
   compacta la lista de archivos para darle espacio al editor y al PDF. */
@media (max-width: 1000px) {
  .main-content {
    grid-template-columns:
      minmax(72px, var(--files-panel-width, 220px))
      8px
      minmax(0, var(--editor-panel-fr, 1fr))
      8px
      minmax(0, 1fr) !important;
    overflow: hidden;
  }

  .main-content.preview-hidden {
    grid-template-columns:
      minmax(72px, var(--files-panel-width, 220px))
      8px
      minmax(0, 1fr) !important;
  }

  .main-content.files-hidden {
    grid-template-columns:
      minmax(0, var(--editor-panel-fr, 1fr))
      8px
      minmax(0, 1fr) !important;
  }

  .main-content.files-hidden.preview-hidden {
    grid-template-columns: minmax(0, 1fr) !important;
  }

  .main-content > .files-sidebar {
    width: auto;
    min-width: 0;
  }

  .files-sidebar .panel-header {
    padding: 8px 6px;
    font-size: 0;
  }

  .files-sidebar .panel-header .btn {
    font-size: 13px;
  }

  .file-item {
    gap: 4px;
    padding: 6px 4px;
  }

  .file-main-badge {
    display: none;
  }

  .file-delete {
    flex: 0 0 14px;
    width: 14px;
  }

  .panel-resizer {
    display: block;
  }

}

@media (max-width: 700px) {
  .mobile-panel-switch {
    display: flex;
    justify-content: center;
    gap: 8px;
    padding: 6px;
    flex-shrink: 0;
    background: var(--code-bg, #f4f3ec);
    border-bottom: 1px solid var(--border, #e5e4e7);
  }

  .main-content,
  .main-content.preview-hidden {
    grid-template-columns:
      minmax(72px, var(--files-panel-width, 220px))
      8px
      minmax(0, 1fr) !important;
  }

  .main-content.files-hidden,
  .main-content.files-hidden.preview-hidden {
    grid-template-columns: minmax(0, 1fr) !important;
  }

  .main-content > .editor-preview-resizer,
  .main-content > .preview-panel {
    display: none;
  }

  .main-content.mobile-preview-active > .editor-panel {
    display: none;
  }

  .main-content.mobile-preview-active > .preview-panel {
    display: flex;
    grid-column: 3;
  }

  .main-content.files-hidden.mobile-preview-active > .preview-panel {
    grid-column: 1;
  }
}

@media (max-width: 760px) {
  .toolbar {
    flex-wrap: wrap;
  }
  
  .toolbar-center {
    order: 3;
    width: 100%;
    justify-content: center;
    margin-top: 8px;
  }
}

@media (min-width: 761px) {
  .files-sidebar,
  .editor-panel,
  .preview-panel {
    height: 100%;
  }
}

/* Dark mode support */
@media (prefers-color-scheme: dark) {
  .error-banner {
    background: #7f1d1d;
    border-color: #991b1b;
  }
  
  .error-header {
    color: #fca5a5;
  }
  
  .error-message {
    color: #fca5a5;
  }
  
  .error-log {
    border-color: #991b1b;
  }
  
  .log-toggle {
    color: #fca5a5;
  }
  
  .log-toggle:hover {
    color: #fecaca;
  }
  
  .error-log pre {
    color: #fecaca;
    background: #450a0a;
    border-color: #991b1b;
  }
  
  .preview-placeholder {
    color: var(--text, #9ca3af);
  }
  
  .pdf-preview {
    background: #1f2028;
  }
}

/* Files Sidebar */
.files-sidebar {
  width: auto;
  min-width: 0;
  max-width: none;
  border-right: 1px solid var(--border, #e5e4e7);
  background: var(--code-bg, #f4f3ec);
  flex-shrink: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.files-sidebar .panel-header {
  background: var(--code-bg, #f4f3ec);
  border-bottom: 1px solid var(--border, #e5e4e7);
  padding: 8px 12px;
}

.files-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px 4px;
}

.file-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.15s;
  position: relative;
  user-select: none;
}

.file-item:hover {
  background: var(--accent-bg, rgba(170, 59, 255, 0.1));
}

.file-item.active {
  background: var(--accent-bg, rgba(170, 59, 255, 0.2));
  font-weight: 500;
}

.file-icon {
  font-size: 14px;
  width: 18px;
  text-align: center;
  color: var(--text-h, #08060d);
}

.file-name {
  flex: 1;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.file-main-badge {
  font-size: 10px;
  background: var(--accent, #aa3bff);
  color: white;
  padding: 1px 6px;
  border-radius: 10px;
  font-weight: 600;
}

.file-delete {
  width: 18px;
  height: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: var(--text, #6b6375);
  font-size: 16px;
  line-height: 1;
  opacity: 0;
  transition: all 0.15s;
}

.file-item:hover .file-delete {
  opacity: 1;
}

.file-delete:hover {
  background: #fee2e2;
  color: #dc2626;
}

/* Presence / Usuarios conectados */
.presence-avatars {
  display: flex;
  gap: 4px;
  margin-right: 8px;
}

.presence-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: white;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--sans, system-ui, sans-serif);
  position: relative;
  cursor: default;
  transition: transform 0.15s, box-shadow 0.15s;
  border: 2px solid white;
  box-shadow: 0 1px 3px rgba(0,0,0,0.1);
}

.presence-avatar:hover {
  transform: scale(1.1);
  box-shadow: 0 2px 6px rgba(0,0,0,0.2);
  z-index: 10;
}

.presence-avatar.current-user {
  margin-left: 4px;
  border-color: var(--accent, #aa3bff);
}

.presence-indicator {
  position: absolute;
  bottom: -2px;
  right: -2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid white;
  animation: pulse 2s infinite;
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}

/* Remote cursors */
/* Los estilos se aplican inline desde cursorDecorations computed */
/* No usamos !important aquí para permitir que los estilos inline tengan prioridad */
.remote-cursor {
  border-radius: 2px;
  animation: cursor-blink 1s infinite;
}

.remote-cursor::before {
  content: ' ';
  position: absolute;
  left: -20px;
  top: 50%;
  transform: translateY(-50%);
  width: 12px;
  height: 16px;
  /* El color de fondo se hereda del inline style del elemento padre */
  background-color: inherit;
  border-radius: 2px;
  opacity: 0.8;
}

@keyframes cursor-blink {
  0%, 50% { opacity: 1; }
  51%, 100% { opacity: 0.5; }
}

.remote-selection {
  position: relative;
}

/* Asegurar que los widgets de cursor remoto se posicionen correctamente */
.editor-container :deep(.cm-cursorLayer) {
  z-index: 10;
}
</style>
