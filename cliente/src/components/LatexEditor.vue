<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, defineAsyncComponent } from 'vue'
import { EditorView, basicSetup } from 'codemirror'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import ThemeToggle from './ThemeToggle.vue'
import { latex } from 'codemirror-lang-latex'
import { indentWithTab, insertNewlineKeepIndent } from '@codemirror/commands'
import { keymap } from '@codemirror/view'
import { EditorState } from '@codemirror/state'
import { Decoration, WidgetType } from '@codemirror/view'
import { lineNumbers } from '@codemirror/view'
import { 
  Repo,
  isValidAutomergeUrl,
  type DocHandle as RepoDocHandle
} from '@automerge/automerge-repo'
import { BrowserWebSocketClientAdapter } from '@automerge/automerge-repo-network-websocket'
import { automergeSyncPlugin, type DocHandle as CodeMirrorDocHandle } from '@automerge/automerge-codemirror'
import { compileProject } from '../lib/browserLatex'
import { compileRemote } from '../lib/remoteLatex'
import ProjectExplorer from './ProjectExplorer.vue'
import { entries, imageUrl, validPath, type Entry, type TreeData } from '../lib/projectTree'
import { usesProjectLinks, webSocketUrl } from '../lib/webSocketUrl'
import { pendingDraft } from '../lib/pendingDraft'

const loadPreview = () => import('./PdfPreview.vue')
const PdfPreview = defineAsyncComponent(loadPreview)
const ProjectHistory = defineAsyncComponent(() => import('./ProjectHistory.vue'))
const historyOpen = ref(false)

const texColors = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.keyword, tags.heading, tags.processingInstruction], color: 'var(--accent)' },
  { tag: [tags.bracket, tags.operator], color: 'var(--bracket)' },
  { tag: tags.comment, color: 'var(--text)', fontStyle: 'italic' },
  { tag: tags.invalid, color: 'var(--error)' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
]))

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
type ProjectData = TreeData & {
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

// Las versiones anteriores guardaban nombres aleatorios en otra clave.
const nameKey = 'texmates-profile-name'
const colorKey = 'texmates-profile-color'
function preference(key: string) {
  try { return localStorage.getItem(key)?.trim() ?? '' } catch { return '' }
}

function remember(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Perfil solo para esta pestaña. */ }
}

// Estado del componente
const editor = ref<HTMLDivElement | null>(null)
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
  const compactDefault = clamp(viewportWidth.value * (viewportWidth.value <= 700 ? 0.33 : 0.22), 112, 170)
  const minPanelWidth = Math.max(80, (viewportWidth.value - 16 - 72) / 3)
  const physicalMax = viewportWidth.value <= 700
    ? viewportWidth.value - 8 - Math.min(240, viewportWidth.value * 0.65)
    : viewportWidth.value - 16 - minPanelWidth * 2
  const responsiveMax = viewportWidth.value * 0.35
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
const tree = computed(() => currentDoc.value ? entries(currentDoc.value) : [])
const activePath = computed(() => tree.value.find(item => item.id === activeFile.value)?.path)
const editorReady = ref(false)
const editorLoadFailed = ref(false)
const editorLoadMessage = ref('No se pudo abrir el documento.')
const editorLoad = new AbortController()
const readOnly = ref(false)
const viewLink = ref('')
const shareMessage = ref('')
const shareMenu = ref<HTMLDetailsElement | null>(null)
let shareTimer: number | undefined
const projectStatus = ref('')
const draftStatus = ref('')
const documentConnected = ref(false)
const connectionMessage = computed(() => [
  !documentConnected.value ? 'Reconectando al documento…' : !presenceConnected.value ? 'Reconectando cursores…' : '',
  draftStatus.value,
].filter(Boolean).join(' · '))
let statusTimer: number | undefined
const isCompiling = ref(false)
const packageProgress = ref('')
let remoteCompiler = false
const pdfFigures = ref(false)
const isLoadingCompiler = ref(false)
const compilerDownload = ref<{ loaded: number; total: number } | null>(null)
const downloadLabel = computed(() => {
  const download = compilerDownload.value
  if (!download) return ''
  if (!download.total) return 'Preparando la descarga de LaTeX…'
  const mib = 1024 * 1024
  return `Preparando LaTeX · archivo actual: ${(download.loaded / mib).toFixed(1)} de ${(download.total / mib).toFixed(1)} MiB`
})
const compileError = ref<string | null>(null)
const compileLog = ref<string | null>(null)
import { latexErrors, type LatexIssue } from '../lib/latexErrors'
const report = ref<'errors' | 'log' | null>(null)
const issues = ref<LatexIssue[]>([])
const compiledIds = new Map<string, string>()
function jump(issue: LatexIssue) {
  const id = compiledIds.get(issue.path ?? '')
  if (!id || !issue.line || !Object.hasOwn(projectFiles.value, id)) return
  switchFile(id)
  const cm = view.value
  if (!cm || issue.line > cm.state.doc.lines) return
  cm.dispatch({ selection: { anchor: cm.state.doc.line(issue.line).from }, scrollIntoView: true })
  cm.focus()
}
const projectName = ref('')
const confirmation = ref('')
const settings = ref<HTMLDialogElement>()
const projectMenu = ref<HTMLDetailsElement | null>(null)
function closeProjectMenu() {
  if (!projectMenu.value?.open) return
  projectMenu.value.open = false
  projectMenu.value.querySelector('summary')?.focus()
}
function openProjectSettings() {
  closeProjectMenu()
  confirmation.value = ''
  settingsError.value = ''
  settings.value?.showModal()
}
const saving = ref(false)
const settingsError = ref('')
async function updateProject() {
  const deleting = !!projectName.value
  if (saving.value || (deleting && confirmation.value !== projectName.value)) return
  saving.value = true
  settingsError.value = ''
  try {
    const response = await fetch(`/proyectos/${docId.value}/proyecto`, {
      method: deleting ? 'DELETE' : 'POST',
      headers: { Authorization: `Bearer ${location.hash.slice(1)}` },
      body: deleting ? confirmation.value : confirmation.value.trim(),
    })
    if (!response.ok) throw new Error()
    if (deleting) location.replace('/')
    else {
      projectName.value = confirmation.value.trim()
      settings.value?.close()
    }
  } catch {
    settingsError.value = 'No se pudo confirmar la operación. Recargá el proyecto para revisar su estado.'
  } finally { saving.value = false }
}
const showPreview = ref(true) // toggle para mostrar/ocultar preview
const mobilePanel = ref<'editor' | 'preview'>('editor')
const pdfPreviewUrl = ref('')
const pdfFilename = ref('documento.pdf')

// Awareness / Presencia
const currentUserId = ref('')
const currentUserName = ref(preference(nameKey))
const profileColors = [
  { name: 'Violeta', value: '#a044ca' },
  { name: 'Verde', value: '#087f67' },
  { name: 'Rosa', value: '#c03862' },
  { name: 'Azul', value: '#3465c5' },
  { name: 'Naranja', value: '#b45412' },
]
const savedColor = preference(colorKey)
const currentUserColor = ref(profileColors.some(color => color.value === savedColor) ? savedColor : profileColors[0]!.value)
const profile = ref<HTMLDialogElement>()
const profileName = ref('')
const profileColor = ref(currentUserColor.value)

function openProfile() {
  profileName.value = currentUserName.value
  profileColor.value = currentUserColor.value
  profile.value?.showModal()
}

function updateProfile(name: string, color: string) {
  currentUserName.value = name
  currentUserColor.value = color
  if (presenceSocket?.readyState === WebSocket.OPEN) {
    presenceSocket.send(JSON.stringify({ type: 'profile', userName: name, userColor: color }))
  }
}

function saveProfile() {
  const name = profileName.value.trim()
  if (!name || name.length > 80) return
  const firstVisit = !currentUserName.value
  remember(colorKey, profileColor.value)
  remember(nameKey, name)
  updateProfile(name, profileColor.value)
  profile.value?.close()
  if (firstVisit) void initEditor()
}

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
  // Mantener los eventos aunque el puntero entre al visor del PDF.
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
      ? Math.max(72, window.innerWidth * 0.35)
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
      ? Math.max(72, window.innerWidth * 0.35)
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

function updateViewportWidth() {
  viewportWidth.value = window.innerWidth
}

function connectPresence() {
  if (!presenceActive || !docId.value) return
  const id = encodeURIComponent(docId.value)
  const path = usesProjectLinks ? `/proyectos/${id}/presence` : `/presence?doc=${id}`
  const socket = new WebSocket(webSocketUrl(path))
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
      currentUserId.value = message.selfId
      currentUserColor.value = message.selfColor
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
    } else if (message.type === 'profile' && message.user?.sessionId === currentUserId.value) {
      currentUserColor.value = message.user.userColor
    } else if (message.type === 'joined' && message.user?.sessionId) {
      liveUsers.value = { ...liveUsers.value, [message.user.sessionId]: message.user }
      if (message.user.cursor) updateCursor(message.user.sessionId, message.user.cursor)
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
  socket.onclose = event => {
    if (event.code === 4004) {
      if (!saving.value) location.replace('/')
      return
    }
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
  if (activeFile.value === fileName || projectFiles.value[fileName] === undefined) return

  activeFile.value = fileName
  if (docHandle) projectFiles.value = { ...docHandle.doc()!.files }
  createEditorView(fileName)
  updateLocalCursor(0, 0)
}

// Crear un nuevo archivo
function createFile(item: Entry, text: string) {
  if (readOnly.value || !docHandle) return
  const { id, path, kind } = item
  docHandle.change(d => {
    d[`entry:${id}`] = { path, kind }
    if (kind === 'text') d.files[id] = text
  })
  if (kind === 'text') switchFile(id)
}

function moveFile(item: Entry, path: string) {
  if (readOnly.value || !docHandle || item.id === 'main.tex') return
  const affected = tree.value.filter(i => i.id === item.id || (item.kind === 'folder' && i.path.startsWith(item.path + '/')))
  docHandle.change(d => {
    for (const entry of affected) {
      d[`entry:${entry.id}`] = { kind: entry.kind, path: path + entry.path.slice(item.path.length) }
    }
  })
}

const images = new Map<string, Uint8Array>()
async function deleteFile(item: Entry) {
  if (readOnly.value || !docHandle || item.id === 'main.tex') return
  if (item.kind === 'folder' && tree.value.some(i => i.path.startsWith(item.path + '/'))) {
    throw new Error('Vaciá la carpeta antes de eliminarla.')
  }
  if (usesProjectLinks) {
    const response = await fetch(`/proyectos/${docId.value}/historial`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${location.hash.slice(1)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remove', item: item.id, heads: docHandle.heads(), author: currentUserName.value }),
    })
    if (response.status === 409) throw new Error('El proyecto está cambiando. Revisá el archivo y volvé a intentar.')
    if (response.status === 413) throw new Error('No hay espacio para conservar la imagen en el historial.')
    if (!response.ok) throw new Error('No se pudo confirmar el borrado. Revisá el historial.')
    return
  }
  docHandle?.change(d => {
    delete d[`entry:${item.id}`]
    if (item.kind === 'text') delete d.files[item.id]
  })
}

// Crear un estado inicial del editor
function createInitialState(text: string, extensions: any[] = []): EditorState {
  const defaultExtensions = [
    EditorView.lineWrapping,
    keymap.of([{
      key: 'Enter',
      run: editor => !editor.state.readOnly && insertNewlineKeepIndent(editor),
    }]),
    basicSetup,
    texColors,
    // El cierre automático de entornos agrega \end{...} al editar \begin{...}.
    // Desactivarlo evita insertar texto que el usuario no pidió.
    latex({ autoCloseTags: false }),
    EditorState.readOnly.of(readOnly.value),
    EditorView.editable.of(!readOnly.value),
    keymap.of([indentWithTab]),
    lineNumbers() // Añadir números de línea
  ]
  return EditorState.create({
    doc: text,
    extensions: [...defaultExtensions, ...extensions]
  })
}

function createEditorView(fileName: string) {
  if (!editor.value || (!readOnly.value && !docHandle)) return

  view.value?.destroy()
  const state = createInitialState(projectFiles.value[fileName] || '', [
    remoteCursorsPlugin,
    docHandle ? automergeSyncPlugin({
      handle: docHandle as unknown as CodeMirrorDocHandle<unknown>,
      path: ['files', fileName],
    }) : [],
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

// Compilar LaTeX en el navegador de quien pulsa el botón.
async function compileLatex() {
  if (!view.value || isCompiling.value) return
  
  isCompiling.value = true
  // Descargar el visor mientras se prepara el PDF.
  void loadPreview().catch(() => {})
  isLoadingCompiler.value = !remoteCompiler
  compileError.value = null
  compileLog.value = null
  report.value = null
  issues.value = []
  compiledIds.clear()

  const sourceName = 'main.tex'

  try {
    const filesForCompile: Record<string, string | Uint8Array> = Object.create(null)
    const snapshot = tree.value
    const paths = new Set<string>()
    for (const item of snapshot) {
      if (item.kind === 'text') compiledIds.set(item.path, item.id)
      if (!validPath(item.path) || paths.has(item.path)) throw new Error(`Revisá la ruta duplicada o inválida: ${item.path}`)
      paths.add(item.path)
      if (item.kind === 'image' && !/\.(png|jpe?g)$/i.test(item.path) &&
        !(pdfFigures.value && /\.pdf$/i.test(item.path) && item.id.endsWith('.png'))) throw new Error(`Imagen inválida: ${item.path}`)
      if (item.kind === 'text') filesForCompile[item.path] = item.id === activeFile.value
        ? view.value.state.doc.toString() : projectFiles.value[item.id]!
    }
    if (!remoteCompiler) await Promise.all(snapshot.filter(i => i.kind === 'image').map(async item => {
      let bytes = images.get(item.id)
      if (!bytes) {
        const response = await fetch(imageUrl(docId.value, item.id), { signal: editorLoad.signal })
        if (!response.ok) throw new Error(`No se pudo descargar ${item.path}`)
        bytes = new Uint8Array(await response.arrayBuffer())
        images.set(item.id, bytes)
      }
      filesForCompile[item.path] = bytes
    }))
    const result = remoteCompiler
      ? await compileRemote(docId.value, snapshot, filesForCompile, editorLoad.signal,
          message => { packageProgress.value = message })
      : await compileProject(filesForCompile, sourceName, {
      signal: editorLoad.signal,
      onDownload: (progress) => { compilerDownload.value = progress },
      onCompilerReady: () => {
        compilerDownload.value = null
        isLoadingCompiler.value = false
      },
    })
    if (editorLoad.signal.aborted) return

    compileLog.value = result.log || ''
    issues.value = latexErrors(compileLog.value, [...compiledIds.keys()])
    if (result.success && result.pdf) {
      // Limpiar URL anterior si existe
      if (pdfBlobUrl) {
        URL.revokeObjectURL(pdfBlobUrl)
      }
      const blob = new Blob([new Uint8Array(result.pdf)], { type: 'application/pdf' })
      pdfBlobUrl = URL.createObjectURL(blob)
      pdfFilename.value = `${sourceName.split('/').pop()?.replace(/\.tex$/i, '') || 'documento'}.pdf`
      pdfPreviewUrl.value = pdfBlobUrl
      compileError.value = null
    } else {
      compileError.value = result.log.match(/^! .+/m)?.[0] || 'Error de compilación LaTeX'
    }
  } catch (error) {
    if (editorLoad.signal.aborted) return
    compileError.value = error instanceof Error ? error.message : 'No se pudo iniciar BusyTeX'
  } finally {
    if (compileError.value && !issues.value.length) issues.value = [{ message: compileError.value }]
    if (issues.value.length) {
      report.value = 'errors'
      mobilePanel.value = 'editor'
    }
    compilerDownload.value = null
    isLoadingCompiler.value = false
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

function waitForSyncPeer(adapter: BrowserWebSocketClientAdapter, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      adapter.off('peer-candidate', onPeer)
      signal.removeEventListener('abort', onAbort)
    }
    const onPeer = () => {
      cleanup()
      resolve()
    }
    const onAbort = () => {
      cleanup()
      reject(signal.reason)
    }
    // whenReady() también resuelve por tiempo, aunque el servidor todavía no haya respondido.
    adapter.on('peer-candidate', onPeer)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function authorizeProject(id: string, signal: AbortSignal) {
  const token = window.location.hash.slice(1)
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Abrí el enlace completo que te compartieron.')
  const response = await fetch(`/proyectos/${id}/acceso`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    signal,
  })
  if (response.status === 507) throw new Error('El almacenamiento está lleno. El documento guardado se conserva.')
  if (response.status === 429) throw new Error('Hubo demasiados intentos. Volvé a probar en un minuto.')
  if (!response.ok) throw new Error('El enlace no es válido o el documento ya no está disponible.')
  const access = await response.json()
  remoteCompiler = access.remoteCompiler === true
  pdfFigures.value = access.pdfFigures === true
  readOnly.value = access.role === 'view'
  projectName.value = access.name ?? ''
  viewLink.value = access.view ?? ''
}

let resetDocumentSocket = () => {}
let previousCheck = Date.now()
let unreachable = false
async function checkProjectStatus() {
  if (editorLoad.signal.aborted) return
  const now = Date.now()
  const resumed = now - previousCheck > 90_000
  previousCheck = now
  try {
    const response = await fetch(`/proyectos/${docId.value}/acceso`, {
      signal: AbortSignal.any([editorLoad.signal, AbortSignal.timeout(8000)]),
    })
    if (response.status === 204 && (resumed || unreachable)) {
      // Al volver de suspensión un socket puede seguir figurando abierto.
      resetDocumentSocket()
      presenceSocket?.close()
      unreachable = false
    }
    if (response.status === 507 || response.status === 503) {
      projectStatus.value = 'El almacenamiento no está disponible. Los cambios nuevos no se guardan ni se sincronizan.'
    } else if (response.status === 204) projectStatus.value = ''
  } catch {
    if (!editorLoad.signal.aborted) {
      unreachable = true
      documentConnected.value = false
    }
  }
  if (!editorLoad.signal.aborted) statusTimer = window.setTimeout(checkProjectStatus, 5_000)
}

function closeShareMenu() {
  if (!shareMenu.value?.open) return
  shareMenu.value.open = false
  shareMenu.value.querySelector('summary')?.focus()
}

function dismissMenus(event: PointerEvent) {
  if (projectMenu.value?.open && !projectMenu.value.contains(event.target as Node)) {
    projectMenu.value.open = false
  }
  if (shareMenu.value?.open && !shareMenu.value.contains(event.target as Node)) {
    shareMenu.value.open = false
  }
}

async function copyProjectLink(onlyView: boolean) {
  if (onlyView && !viewLink.value && !readOnly.value) return
  const url = onlyView && !readOnly.value ? new URL(viewLink.value, window.location.origin).href : window.location.href
  closeShareMenu()
  try {
    await navigator.clipboard.writeText(url)
    if (editorLoad.signal.aborted) return
    window.clearTimeout(shareTimer)
    shareMessage.value = '✓ Enlace copiado'
    shareTimer = window.setTimeout(() => { shareMessage.value = '' }, 2000)
  } catch {
    window.prompt('Enlace del documento', url)
  }
}

// Un lector nunca recibe el documento de Automerge, que incluye los borradores.
function readLive(id: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let socket: WebSocket
    let retry: number | undefined
    function connect() {
      if (signal.aborted) return
      socket = new WebSocket(webSocketUrl(`/proyectos/${id}/lectura`))
      resetDocumentSocket = () => socket.close()
      socket.onmessage = event => {
        documentConnected.value = true
        const doc: ProjectData = JSON.parse(event.data)
        currentDoc.value = doc
        projectFiles.value = doc.files
        for (const image of images.keys()) if (!doc[`entry:${image}`]) images.delete(image)
        if (!Object.hasOwn(doc.files, activeFile.value)) {
          activeFile.value = 'main.tex'
          if (editorReady.value) createEditorView(activeFile.value)
        }
        const editorView = view.value
        const next = doc.files[activeFile.value] ?? ''
        if (editorView) {
          const prev = editorView.state.doc.toString()
          if (prev !== next) {
            let start = 0, suffix = 0
            while (start < prev.length && prev[start] === next[start]) start++
            while (suffix < Math.min(prev.length, next.length) - start && prev.at(-1 - suffix) === next.at(-1 - suffix)) suffix++
            editorView.dispatch({ changes: { from: start, to: prev.length - suffix, insert: next.slice(start, next.length - suffix) } })
          }
        }
        resolve()
      }
      socket.onclose = () => {
        documentConnected.value = false
        if (!signal.aborted) retry = window.setTimeout(connect, 1000)
      }
    }
    signal.addEventListener('abort', () => {
      clearTimeout(retry)
      socket?.close()
      reject(signal.reason)
    }, { once: true })
    connect()
  })
}

async function syncEditor(id: string, signal: AbortSignal) {
  const documentUrl = `automerge:${id}`
  if (!isValidAutomergeUrl(documentUrl)) throw new Error('Proyecto inválido')
  const path = usesProjectLinks ? `/proyectos/${id}/sync` : ''
  class SingleConnection extends BrowserWebSocketClientAdapter {
    override connect(...args: Parameters<BrowserWebSocketClientAdapter['connect']>) {
      if (signal.aborted || this.socket?.readyState === WebSocket.OPEN) return
      this.socket?.close()
      super.connect(...args)
    }
  }
  const networkAdapter = new SingleConnection(webSocketUrl(path), 7000)
  resetDocumentSocket = () => networkAdapter.socket?.close()
  networkAdapter.on('peer-candidate', () => { documentConnected.value = true })
  networkAdapter.on('peer-disconnected', () => { documentConnected.value = false })
  repo = new Repo({ network: [networkAdapter] })
  await waitForSyncPeer(networkAdapter, signal)
  docHandle = await repo.find<ProjectData>(documentUrl, { signal })
  signal.throwIfAborted()
  if (usesProjectLinks) pendingDraft(docHandle, signal, text => { draftStatus.value = text })
  const initDoc = docHandle.doc()!
  projectFiles.value = { ...initDoc.files }
  activeFile.value = initDoc.files['main.tex'] !== undefined ? 'main.tex' : Object.keys(initDoc.files)[0] ?? 'main.tex'
  currentDoc.value = initDoc
  const handleChange = ({ doc }: { doc: ProjectData | undefined }) => {
    if (!doc?.files) return
    projectFiles.value = { ...doc.files }
    for (const image of images.keys()) if (!doc[`entry:${image}`]) images.delete(image)
    currentDoc.value = doc
    queueMicrotask(refreshCursors)
    if (projectFiles.value[activeFile.value] === undefined) {
      const fallbackFile = projectFiles.value['main.tex'] !== undefined ? 'main.tex' : Object.keys(projectFiles.value)[0] ?? 'main.tex'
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
}

function projectAt(heads?: ReturnType<RepoDocHandle<ProjectData>['heads']>) {
  const handle = heads ? docHandle!.view(heads) : docHandle!
  return { doc: handle.doc()!, heads: handle.heads() }
}

async function initEditor() {
  const id = getDocIdFromUrl()
  const documentUrl = `automerge:${id ?? ''}`
  if (!id || !isValidAutomergeUrl(documentUrl)) {
    editorLoadFailed.value = true
    return
  }
  docId.value = id
  loadPanelLayout(id)
  const signal = editorLoad.signal
  window.addEventListener('offline', () => {
    documentConnected.value = false
    resetDocumentSocket()
    presenceSocket?.close()
  }, { signal })
  const deadline = window.setTimeout(() => {
    editorLoad.abort(new Error('El servidor tardó demasiado en responder'))
  }, 20_000)
  try {
    if (usesProjectLinks) {
      try {
        await authorizeProject(id, signal)
      } catch (error) {
        if (!signal.aborted && error instanceof Error) editorLoadMessage.value = error.message
        throw error
      }
    }
    if (readOnly.value) await readLive(id, signal)
    else await syncEditor(id, signal)

    if (!editor.value) {
      throw new Error('No se encontró el contenedor del editor')
    }

    createEditorView(activeFile.value)
    editorReady.value = true
    presenceActive = true
    connectPresence()
    updateLocalCursor(0, 0)
    refreshCursors()
    previousCheck = Date.now()
    if (usesProjectLinks) statusTimer = window.setTimeout(checkProjectStatus, 5_000)
  } catch (error) {
    if (signal.reason?.name === 'AbortError') return
    editorLoadFailed.value = true
    console.error('Error al inicializar el editor:', error)
    void repo?.shutdown()
    repo = null
  } finally {
    window.clearTimeout(deadline)
  }
}

function reloadEditor() {
  window.location.reload()
}

// Limpiar al desmontar
onUnmounted(() => {
  editorLoad.abort()
  window.clearTimeout(statusTimer)
  window.clearTimeout(shareTimer)
  stopPresence()
  window.removeEventListener('resize', updateViewportWidth)
  endPanelResize()
  const editorView = view.value
  view.value = null
  editorView?.destroy()
  removeDocChangeListener?.()
  removeDocChangeListener = null
  void repo?.shutdown()
  cleanup()
})

onMounted(() => {
  window.addEventListener('resize', updateViewportWidth)
  window.addEventListener('pointerdown', dismissMenus, { signal: editorLoad.signal })
  window.addEventListener('storage', event => {
    if (event.key !== nameKey && event.key !== colorKey) return
    const name = preference(nameKey)
    const color = preference(colorKey)
    if (!name || !profileColors.some(option => option.value === color)) return
    if (name === currentUserName.value && color === currentUserColor.value) return
    const firstVisit = !currentUserName.value
    updateProfile(name, color)
    if (firstVisit) {
      profile.value?.close()
      void initEditor()
    }
  }, { signal: editorLoad.signal })
  if (currentUserName.value) void initEditor()
  else openProfile()
})
</script>

<template>
  <div class="editor-layout">
    <dialog ref="profile" class="profile-dialog" aria-labelledby="profile-title" @cancel="!currentUserName && $event.preventDefault()">
      <form @submit.prevent="saveProfile">
        <h2 id="profile-title">{{ currentUserName ? 'Tu perfil' : 'Bienvenido a Texmates' }}</h2>
        <label for="profile-name">Nombre:</label>
        <input id="profile-name" v-model="profileName" autofocus required maxlength="80" placeholder="Ej. Ramón" autocomplete="nickname">
        <fieldset class="profile-colors">
          <legend>Color:</legend>
          <label v-for="color in profileColors" :key="color.value" :title="color.name">
            <input v-model="profileColor" type="radio" name="cursor-color" :value="color.value" :aria-label="color.name"
              :style="{ backgroundColor: color.value }">
          </label>
        </fieldset>
        <footer>
          <button v-if="currentUserName" type="button" class="btn btn-secondary" @click="profile?.close()">Cancelar</button>
          <button type="submit" class="btn btn-primary" :disabled="!profileName.trim() || (!!currentUserName && !presenceConnected)">
            {{ currentUserName ? 'Guardar cambios' : 'Entrar al proyecto' }}
          </button>
        </footer>
      </form>
    </dialog>
    <!-- Toolbar -->
    <div class="toolbar">
      <div class="toolbar-left">
        <button
          class="btn btn-small btn-secondary"
          type="button"
          :aria-label="filesSidebarCollapsed ? 'Mostrar archivos' : 'Ocultar archivos'"
          :title="filesSidebarCollapsed ? 'Mostrar archivos' : 'Ocultar archivos'"
          :aria-expanded="!filesSidebarCollapsed"
          aria-controls="files-sidebar"
          @click="filesSidebarCollapsed = !filesSidebarCollapsed"
        >
          <svg class="files-toggle-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="3" width="20" height="18" rx="3" />
            <path d="M9 3v18" />
            <path :d="filesSidebarCollapsed ? 'M14 9l3 3-3 3' : 'M17 9l-3 3 3 3'" />
          </svg>
        </button>
        <button v-if="usesProjectLinks && editorReady && !readOnly" class="btn btn-small btn-secondary"
          aria-label="Historial" title="Historial de versiones" @click="historyOpen = true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l4 2"/>
          </svg>
        </button>
        <ProjectHistory v-if="historyOpen && !readOnly" :project="docId" :author="currentUserName" :project-at="projectAt"
          @close="historyOpen = false" />
        <span v-if="!usesProjectLinks" class="doc-id">Documento: {{ docId }}</span>
        <div v-else-if="editorReady" class="share-links">
          <details ref="shareMenu" @keydown.esc="closeShareMenu">
            <summary class="btn btn-small btn-secondary" @click="shareMessage = ''">
              Compartir
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
            </summary>
            <div class="share-menu">
              <button v-if="!readOnly" class="btn btn-small btn-secondary" type="button" @click="copyProjectLink(false)">Copiar enlace de edición</button>
              <button v-if="readOnly || viewLink" class="btn btn-small btn-secondary" type="button" @click="copyProjectLink(true)">Copiar enlace de solo lectura</button>
            </div>
          </details>
          <span v-if="shareMessage" class="share-feedback" role="status">{{ shareMessage }}</span>
        </div>
        <ThemeToggle />
      </div>
      <div class="toolbar-center">
        <button 
          class="btn btn-primary" 
          @click="compileLatex" 
          :disabled="isCompiling || !editorReady"
        >
          <span v-if="isCompiling" class="spinner"></span>
          {{ compilerDownload ? 'Descargando LaTeX…' : isLoadingCompiler ? 'Cargando motor...' : isCompiling ? 'Compilando...' : 'Compilar PDF' }}
        </button>
        <button class="btn btn-secondary" @click="togglePreview">
          {{ showPreview ? 'Ocultar Preview' : 'Mostrar Preview' }}
        </button>
      </div>
      <div class="toolbar-right">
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
        <button v-if="presenceConnected" type="button" class="presence-avatar current-user" :style="{ backgroundColor: currentUserColor }"
          :title="`${currentUserName} · Editar perfil`" aria-label="Editar perfil" @click="openProfile">
          {{ getInitials(currentUserName) }}
        </button>
      </div>
    </div>

    <p v-if="editorReady && connectionMessage" class="compiler-download sync-status" role="status">{{ connectionMessage }}</p>
    <p v-if="projectStatus" class="compiler-download" role="alert">{{ projectStatus }}</p>
    <p v-if="packageProgress" class="compiler-download" role="status">{{ packageProgress }}</p>
    <p v-if="compilerDownload" class="compiler-download" role="status">
      {{ downloadLabel }}. La primera descarga puede tardar unos minutos.
    </p>

    <dialog ref="settings" class="profile-dialog" @cancel="saving && $event.preventDefault()">
      <form @submit.prevent="updateProject">
        <h2>{{ projectName ? 'Eliminar proyecto' : 'Asignar nombre al proyecto' }}</h2>
        <p v-if="projectName">Se eliminarán los archivos, las imágenes y el historial para todos. Esta acción es irreversible.</p>
        <label>{{ projectName ? `Escribí el nombre exacto: ${projectName}` : 'Nombre del proyecto' }}
          <input v-model="confirmation" maxlength="80" required autocomplete="off" :disabled="saving">
        </label>
        <p v-if="settingsError" role="alert">{{ settingsError }}</p>
        <footer>
          <button type="button" class="btn btn-secondary" :disabled="saving" @click="settings?.close()">Cancelar</button>
          <button class="btn btn-primary" :class="{ danger: projectName }"
            :disabled="saving || !confirmation.trim() || (!!projectName && confirmation !== projectName)">
            {{ projectName ? 'Eliminar definitivamente' : 'Guardar nombre' }}
          </button>
        </footer>
      </form>
    </dialog>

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
        <ProjectExplorer :items="tree" :active="activeFile" :project="docId" :readonly="readOnly" :uploads="usesProjectLinks" :pdf-figures="pdfFigures"
          @open="switchFile" @create="createFile" @move="moveFile" :remove="deleteFile" />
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
          <span class="file-title">{{ projectName || 'Editor LaTeX' }} · {{ activePath }}{{ readOnly ? ' · Solo lectura' : '' }}</span>
          <template v-if="usesProjectLinks && editorReady && !readOnly">
            <details v-if="projectName" ref="projectMenu" class="project-menu" @keydown.esc="closeProjectMenu">
              <summary class="btn btn-small btn-secondary" title="Opciones del proyecto" aria-label="Opciones del proyecto">⋯</summary>
              <div class="share-menu">
                <button type="button" class="btn btn-small btn-secondary" @click="openProjectSettings">Eliminar proyecto</button>
              </div>
            </details>
            <button v-else class="btn btn-small btn-secondary" type="button" aria-label="Asignar nombre al proyecto"
              @click="openProjectSettings">Nombrar</button>
          </template>
        </div>
        <div v-if="editorLoadFailed" class="editor-load-status" role="alert">
          {{ editorLoadMessage }}
          <button class="btn btn-small btn-secondary" type="button" @click="reloadEditor">
            Reintentar
          </button>
        </div>
        <p v-else-if="!editorReady" class="editor-load-status" role="status">Cargando documento…</p>
        <div ref="editor" class="editor-container"></div>
        <section v-if="compileLog !== null || issues.length" class="report">
          <button class="btn btn-small" :aria-pressed="report === 'errors'" @click="report = report === 'errors' ? null : 'errors'">Errores ({{ issues.length }})</button>
          <button class="btn btn-small" :aria-pressed="report === 'log'" @click="report = report === 'log' ? null : 'log'">Log completo</button>
          <pre v-if="report === 'log'">{{ compileLog || 'No se generó un log.' }}</pre>
          <div v-if="report === 'errors'">
            <p v-if="!issues.length">Sin errores.</p>
            <button v-for="(issue,i) in issues" :key="i" class="issue"
              :disabled="!issue.line || !issue.path || !Object.hasOwn(projectFiles, compiledIds.get(issue.path) ?? '')" @click="jump(issue)">
              {{ issue.path }} {{ issue.line ? `· Línea ${issue.line}` : '' }} — {{ issue.message }}
            </button>
          </div>
        </section>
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
        </div>
        <div class="preview-container">
          <PdfPreview v-if="pdfPreviewUrl" :url="pdfPreviewUrl" :filename="pdfFilename" />
          <div v-else-if="!isCompiling" class="preview-placeholder">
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
  line-height:1.35;
  background: var(--bg, #fff);
  color: var(--text, #08060d);
}

/* Toolbar */
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 14px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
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

.share-links { position: relative; flex: none; }
.share-links summary { display: flex; align-items: center; gap: 5px; list-style: none; cursor: pointer; }
.share-links summary::-webkit-details-marker { display: none; }
.share-links svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2; }
.share-links details[open] svg { transform: rotate(180deg); }
.share-menu, .share-feedback {
  position: absolute;
  z-index: 10;
  left: 0;
  top: calc(100% + 4px);
  display: grid;
  gap: 6px;
  width: max-content;
  max-width: calc(100vw - 76px);
  box-sizing: border-box;
  padding: 8px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
}
.share-feedback { pointer-events: none; font-size: 13px; color: var(--text-h); }
.project-menu { position:relative; flex:none }
.project-menu summary { list-style:none; cursor:pointer }
.project-menu summary::-webkit-details-marker { display:none }
.project-menu .share-menu { left:auto; right:0 }
.project-menu .share-menu button { color:var(--error) }

.files-toggle-icon {
  width: 20px;
  height: 20px;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.toolbar-left > .btn {
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  padding: 0;
  justify-content: center;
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
  color: var(--text);
  background: var(--surface);
  padding: 6px 9px;
  border-radius: 6px;
  border: 1px solid var(--border);
}

.sync-status {
  font-size: 14px;
  color: var(--error);
}

.editor-load-status {
  display: grid;
  justify-items: start;
  gap: 8px;
  padding: 12px;
}

.compiler-download {
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  color: var(--text);
  font-size: 13px;
}

/* Buttons */
.btn {
  padding: 8px 16px;
  border-radius: 8px;
  border: 1px solid transparent;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s, border-color 0.15s;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.btn-primary {
  background: var(--accent-button);
  color: white;
  border-color: var(--accent-button);
}

.btn-primary:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.toolbar-center .btn-primary {
  color:#121925;
  background:var(--compile);
  border-color:var(--compile);
}
.toolbar-center .btn-primary:hover:not(:disabled) { background:#ffc757; border-color:#ffc757 }

.btn-secondary {
  background: var(--surface-raised);
  color: var(--text-h);
  border-color: var(--border);
}

.btn-secondary:hover:not(:disabled) {
  background: var(--accent-bg);
  border-color: var(--accent-border);
}

.btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.btn-small {
  padding: 4px 10px;
  font-size: 12px;
}

.spinner {
  width: 14px;
  height: 14px;
  border: 2px solid #12192540;
  border-top-color: currentColor;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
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
  background: var(--bg);
  min-width: 0;
}

.files-sidebar {
  border-right: 1px solid var(--border);
}

.editor-panel {
  min-width: 0;
  border-right: 1px solid var(--border);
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
  background: var(--border);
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
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  font-size: 13px;
  font-weight: 500;
  color: var(--text-h);
  flex-shrink: 0;
}

/* Editor Container - CodeMirror native structure reset */
.editor-container {
  flex:1;
  min-height:0;
  display: flex !important;
  flex-direction: column !important;
  height: 100% !important;
  width: 100% !important;
  overflow: hidden !important;
}

.file-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1 }
.editor-panel > .panel-header { display:flex; align-items:center; gap:6px }
.btn-primary.danger,.btn-primary.danger:hover:not(:disabled) { background:#aa3154; border-color:#aa3154 }
.report { border-top:1px solid var(--border); padding:6px; flex:none; background:var(--surface); text-align:left }
.report > button { color:var(--text-h); background:var(--surface-raised); margin-right:6px }
.report button[aria-pressed=true] { color:var(--accent); background:var(--bg) }
.report pre,.report div { margin:5px 0 0; max-height:25dvh; overflow:auto; font:12px/1.5 var(--mono); text-transform:none; user-select:text }
.issue { display:block; width:100%; text-align:left; background:transparent; color:var(--error); padding:8px; border:0; overflow-wrap:anywhere; font:inherit }
.issue:enabled { cursor:pointer; text-decoration:underline }
.issue:enabled:hover { background:var(--bg) }
.editor-container :deep(.cm-editor) {
  height: 100% !important;
  flex: 1 1 auto !important;
  background: var(--bg) !important;
  color: var(--text-h);
  font-size:16px;
  letter-spacing:normal;
}
.editor-container :deep(.cm-activeLine),
.editor-container :deep(.cm-activeLineGutter) { background-color:var(--surface-raised) }
.editor-container :deep(.cm-cursor) { border-left-color:var(--text-h) }
.editor-container :deep(.cm-selectionBackground) { background:var(--accent-bg) !important }
.editor-container :deep(.cm-tooltip),
.editor-container :deep(.cm-panels) { background:var(--surface); color:var(--text-h); border-color:var(--border) }

.editor-container :deep(.cm-scroller) {
  height: 100% !important;
  overflow: auto !important;
  font-family: var(--mono, ui-monospace, Consolas, monospace);
  line-height: 1.4;
  text-align: left !important;
}

.editor-container :deep(.cm-content) {
  min-width: 0;
  box-sizing: border-box;
  /* La etiqueta del cursor remoto mide 16 px por encima de la línea. */
  padding: 20px 0 4px !important;
  caret-color: var(--text-h) !important;
  text-align: left !important;
}

.editor-container :deep(.cm-line) {
  padding-inline: 4px;
  text-align: left !important;
}

/* Line numbers / gutter styles */
.editor-container :deep(.cm-gutters) {
  background: var(--surface) !important;
  border-right: 1px solid var(--border) !important;
  padding: 0 !important;
}

.editor-container :deep(.cm-foldGutter .cm-gutterElement) { padding:0; width:10px; font-size:11px }

.editor-container :deep(.cm-lineNumbers .cm-gutterElement) {
  color: var(--text) !important;
  padding: 0 2px 0 6px !important;
  min-width: 2ch;
  font-size: 14px !important;
  font-family: var(--mono, ui-monospace, Consolas, monospace) !important;
  user-select: none !important;
}

/* Preview Container */
.preview-container {
  flex: 1;
  position: relative;
  min-height: 0;
  background: var(--surface-raised);
}

/* Evitar que el visor del PDF interrumpa el arrastre.
   La capa solo existe mientras se mueve un separador. */
.main-content.resizing-panels .preview-container::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 1;
  cursor: col-resize;
}

.preview-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text);
  background: var(--surface-raised);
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

  .panel-resizer {
    display: block;
  }

}

@media (max-width: 700px) {
  .editor-container :deep(.cm-editor) { font-size:12px }
  .editor-container :deep(.cm-lineNumbers .cm-gutterElement) { font-size:12px !important }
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
  .toolbar-left, .toolbar-right { gap: 6px; min-width: max-content; }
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

/* Files Sidebar */
.files-sidebar {
  width: auto;
  min-width: 0;
  max-width: none;
  border-right: 1px solid var(--border);
  background: var(--bg);
  flex-shrink: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* Presence / Usuarios conectados */
.profile-dialog {
  box-sizing: border-box;
  width: min(410px, calc(100vw - 32px));
  padding: 24px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
  color: var(--text-h);
  box-shadow: var(--shadow);
  font: 14px/1.5 var(--sans);
}
.profile-dialog::backdrop { background: #05040db3; backdrop-filter: blur(3px); }
.profile-dialog h2 { margin: 0 0 18px; font-size: 20px; line-height: 1.3; }
.profile-dialog input:not([type]), #profile-name {
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 10px 12px;
  margin-top: 6px;
  background: var(--bg);
  color: inherit;
  border: 1px solid var(--border);
  border-radius: 8px;
  font: inherit;
}
#profile-name:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-bg); }
.profile-dialog footer { display: flex; gap: 8px; margin-top: 20px; justify-content: flex-end; flex-wrap: wrap; }
.profile-colors { display: flex; gap: 5px; margin: 16px 0 0; padding: 0; border: 0; }
.profile-colors legend { padding: 0; margin-bottom: 4px; }
.profile-colors label { display: grid; place-items: center; width: 42px; height: 42px; cursor: pointer; }
.profile-colors input {
  appearance: none;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  margin: 0;
  border-radius: 50%;
  cursor: pointer;
}
.profile-colors input:checked { outline: 2px solid var(--text-h); outline-offset: 2px; }
.profile-colors input:checked::after { content: '✓'; color: white; font: bold 18px var(--sans); }
.profile-colors input:focus-visible { box-shadow: 0 0 0 6px var(--accent); }
.presence-avatars {
  display: flex;
  gap: 4px;
  margin-right: 0;
}

.presence-avatar {
  width: 27px;
  height: 27px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: white;
  font-size: 10px;
  font-weight: 700;
  font-family: var(--sans, system-ui, sans-serif);
  position: relative;
  cursor: default;
  transition: transform 0.15s, box-shadow 0.15s;
  border: 1px solid #ffffff45;
  box-shadow: none;
}

.presence-avatar:hover {
  transform: scale(1.1);
  box-shadow: 0 2px 6px rgba(0,0,0,0.2);
  z-index: 10;
}

.presence-avatar.current-user {
  margin-left: 4px;
  cursor: pointer;
  padding: 0;
  box-sizing: content-box;
  border-color: var(--text-h);
}

.presence-indicator {
  display: none;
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
