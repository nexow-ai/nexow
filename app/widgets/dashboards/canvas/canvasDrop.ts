// DashboardCanvas: what lands on the canvas from outside — library widgets dragged
// in, files dropped or pasted (each becomes a File widget, or goes to a widget that
// takes drops), and a dropped screen bundle (.zip).
import { computed, ref, type Ref } from 'vue'
import type { Dashboard, useDashboards } from '~/composables/widgets/useDashboards'
import { DEFAULT_PX } from '~/utils/dashboard/layout'
import { assetKindOf } from '~/widgets/assets'
import { AssetStoreError, putAsset } from '~/widgets/assetStore'
import { assetErrorMessage, fileWidgetSize, fileWidgetTree } from '~/files/fileWidgetTree'
import { fileDropTargetAt } from '~/files/dropTargets'
import { claimDashboardImagePasteEvent, clipboardImageFiles, isEditablePasteTarget } from '~/utils/dashboard/mediaInput'
import { notify } from '~/utils/notify'
import { htmlTitle, htmlToWidgetCode } from '~/widgets/htmlArtifact'
import { ENTRY_PATH } from '~/widgets/files'
import type { useAuth } from '~/composables/account/useAuth'
import type { useAuthModal } from '~/composables/account/useAuthModal'
import type { useWidgetDnD } from '~/composables/widgets/useWidgetDnD'
import type { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import type { useScreenBundle } from '~/composables/widgets/useScreenBundle'

type Dashboards = ReturnType<typeof useDashboards>
type WidgetDnD = ReturnType<typeof useWidgetDnD>

export interface CanvasDropDeps {
  dashboard: () => Dashboard
  /** The canvas's `active` prop. */
  active: () => boolean
  locked: Ref<boolean>
  screenVisible: Ref<boolean>
  canvasEl: Ref<HTMLElement | null>
  /** The drop-preview ghost element (a template ref in the canvas). */
  dropPreviewEl: Ref<HTMLElement | null>
  contentSize: Ref<{ w: number; h: number }>
  canvasPoint: (clientX: number, clientY: number) => { x: number; y: number } | null
  visibleCanvasCenter: () => { x: number; y: number } | null
  auth: Pick<ReturnType<typeof useAuth>, 'isAuthenticated'>
  openAuth: ReturnType<typeof useAuthModal>['openAuth']
  library: ReturnType<typeof useWidgetLibrary>['library']
  readDrop: WidgetDnD['readDrop']
  libraryDragging: WidgetDnD['libraryDragging']
  endLibraryDrag: WidgetDnD['endLibraryDrag']
  importScreen: ReturnType<typeof useScreenBundle>['importScreen']
  addFileWidget: Dashboards['addFileWidget']
  deployFromLibrary: Dashboards['deployFromLibrary']
  deployFromWidget: Dashboards['deployFromWidget']
  t: (key: string, params?: Record<string, unknown>) => string
}

export function createCanvasDrop({
  dashboard,
  active,
  locked,
  screenVisible,
  canvasEl,
  dropPreviewEl,
  contentSize,
  canvasPoint,
  visibleCanvasCenter,
  auth,
  openAuth,
  library,
  readDrop,
  libraryDragging,
  endLibraryDrag,
  importScreen,
  addFileWidget,
  deployFromLibrary,
  deployFromWidget,
  t
}: CanvasDropDeps) {
  const fileDragging = ref(false)
  const imageDropUploading = ref(false)

  // Drop shield: while a library row is being dragged onto the active screen, a
  // full-canvas overlay captures drag events above widget iframes. HTML5 DnD over
  // sandboxed iframes forces expensive cross-process compositing and feels laggy.
  const showDropShield = computed(() => active() && (libraryDragging.value || fileDragging.value))

  // Drop-preview ghost — positioned via direct DOM writes (rAF-coalesced) so
  // dragover doesn't tick Vue's reactivity every pointer event.
  let pendingDrop: { x: number; y: number } | null = null
  let dropPreviewRaf: number | null = null

  function paintDropPreview() {
    dropPreviewRaf = null
    const el = dropPreviewEl.value
    const host = canvasEl.value
    const at = pendingDrop
    if (!el || !host || !at) return
    const pt = canvasPoint(at.x, at.y)
    if (!pt) return
    const x = Math.max(0, Math.min(pt.x - DEFAULT_PX.w / 2, contentSize.value.w - DEFAULT_PX.w))
    const y = Math.max(0, Math.min(pt.y - DEFAULT_PX.h / 2, contentSize.value.h - DEFAULT_PX.h))
    el.style.transform = `translate(${x}px, ${y}px)`
  }

  function scheduleDropPreview(clientX: number, clientY: number) {
    pendingDrop = { x: clientX, y: clientY }
    if (dropPreviewRaf === null) dropPreviewRaf = requestAnimationFrame(paintDropPreview)
  }

  function clearDropPreview() {
    pendingDrop = null
    if (dropPreviewRaf !== null) {
      cancelAnimationFrame(dropPreviewRaf)
      dropPreviewRaf = null
    }
  }

  function hasFileDrag(e: DragEvent): boolean {
    return Array.from(e.dataTransfer?.types ?? []).includes('Files')
  }

  function droppedFiles(e: DragEvent): File[] {
    return Array.from(e.dataTransfer?.files ?? [])
  }

  function isPointInsideCanvas(e: DragEvent): boolean {
    const el = canvasEl.value
    if (!el) return false
    const rect = el.getBoundingClientRect()
    return e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom
  }

  function onDragEnter(e: DragEvent) {
    if (hasFileDrag(e)) fileDragging.value = true
  }

  function onDragLeave(e: DragEvent) {
    clearDropPreview()
    if (!isPointInsideCanvas(e)) fileDragging.value = false
  }

  function onGlobalDragEnter(e: DragEvent) {
    if (active() && hasFileDrag(e)) fileDragging.value = true
  }

  function onGlobalDragOver(e: DragEvent) {
    if (active() && hasFileDrag(e)) fileDragging.value = true
  }

  function onGlobalDragLeave(e: DragEvent) {
    const outsideWindow =
      e.clientX <= 0 ||
      e.clientY <= 0 ||
      e.clientX >= window.innerWidth ||
      e.clientY >= window.innerHeight
    if (outsideWindow) fileDragging.value = false
  }

  function onGlobalDrop() {
    fileDragging.value = false
  }

  // Files dropped or pasted on the canvas: each becomes a File widget (the host's viewer and
  // editor over one of the widget's own files — images, video, MP3, PDF, Word, Excel). The
  // bytes go to private storage, or stay on the device in privacy mode (~/widgets/assetStore).
  //
  // Drops QUEUE, one after another. An upload to storage takes seconds (a video, a long
  // PDF), and a file dropped meanwhile used to be ignored without a word.
  let fileDropQueue: Promise<void> = Promise.resolve()
  let fileDropsPending = 0

  function handleFileDrop(files: File[], at: { x: number; y: number }): Promise<void> {
    const usable = files.filter((f) => !!assetKindOf(f))
    if (!usable.length) {
      notify({ level: 'warn', title: t('files.drop.unsupported'), force: true })
      return Promise.resolve()
    }
    fileDropsPending++
    imageDropUploading.value = true
    const run = fileDropQueue
      .then(() => uploadDroppedFiles(usable, at))
      .finally(() => {
        if (--fileDropsPending === 0) imageDropUploading.value = false
      })
    fileDropQueue = run.catch(() => {})
    return run
  }

  async function uploadDroppedFiles(usable: File[], at: { x: number; y: number }): Promise<void> {
    let failed = 0
    let lastError = ''
    for (const [index, file] of usable.entries()) {
      try {
        const pointer = await putAsset(file, { name: file.name })
        const offset = index * 28
        const ok = await addFileWidget({
          tree: fileWidgetTree(pointer),
          at: { x: at.x + offset, y: at.y + offset },
          size: fileWidgetSize(pointer.kind)
        }, dashboard().id)
        if (!ok) failed++
      } catch (err) {
        if (err instanceof AssetStoreError && err.code === 'signed-out') {
          // Claims can lag the live session by a beat — only prompt when truly signed out.
          if (!auth.isAuthenticated.value) openAuth('email')
          notify({ level: 'info', title: t('files.drop.signIn'), force: true })
          return
        }
        failed++
        lastError = assetErrorMessage(err, t, file.name)
      }
    }
    if (failed) notify({ level: 'error', title: failed === 1 && lastError ? lastError : t('files.drop.error'), force: true })
  }

  /** A whole HTML page — a Claude artifact copied with its source, an exported single-file
   *  app — becomes a widget that replays it (~/widgets/htmlArtifact). Only a full document
   *  counts, so pasting an ordinary snippet of text never turns into a widget. */
  function isHtmlPage(text: string): boolean {
    const head = text.trimStart().slice(0, 200).toLowerCase()
    return head.startsWith('<!doctype html') || head.startsWith('<html')
  }

  async function addHtmlWidget(html: string, at: { x: number; y: number } | undefined, fallbackTitle?: string): Promise<void> {
    const code = htmlToWidgetCode(html)
    const title = htmlTitle(html) ?? fallbackTitle ?? 'HTML'
    const ok = await addFileWidget({
      tree: { code, files: [{ path: ENTRY_PATH, code }], title, prompt: 'Imported from an HTML page' },
      at,
      size: { w: 480, h: 560 }
    }, dashboard().id)
    notify(ok
      ? { level: 'success', title: t('widget.htmlImport.added', { title }), force: true }
      : { level: 'error', title: t('widget.htmlImport.failed'), force: true })
  }

  function onGlobalPaste(e: ClipboardEvent) {
    if (!screenVisible.value || locked.value || isEditablePasteTarget(e.target)) return
    const text = e.clipboardData?.getData('text/plain') ?? ''
    if (!e.clipboardData?.files?.length && isHtmlPage(text)) {
      const at = visibleCanvasCenter()
      if (!at) return
      e.preventDefault()
      void addHtmlWidget(text, at)
      return
    }
    // A screenshot arrives as an image ITEM; a file copied in the OS file manager (a PDF,
    // a spreadsheet) arrives in `files`.
    const images = clipboardImageFiles(e.clipboardData)
    const files = images.length
      ? images
      : Array.from(e.clipboardData?.files ?? []).filter((f) => !!assetKindOf(f))
    if (!files.length) return
    const at = visibleCanvasCenter()
    if (!at) return
    if (!claimDashboardImagePasteEvent(e)) return
    void handleFileDrop(files, at)
  }

  // Show the copy cursor while a library widget hovers the canvas (and, by calling
  // preventDefault, mark the canvas as a valid drop target).
  function onDragOver(e: DragEvent) {
    if (e.dataTransfer) e.dataTransfer.dropEffect = locked.value ? 'none' : 'copy'
    if (hasFileDrag(e)) {
      fileDragging.value = true
      return
    }
    if (!locked.value && libraryDragging.value && active()) scheduleDropPreview(e.clientX, e.clientY)
  }

  // Drop a dashboard file (image -> Supabase-backed image widget) or a widget dragged
  // from the library panel/open widget list, deploying a copy centred on the drop point.
  function onDrop(e: DragEvent) {
    endLibraryDrag()
    clearDropPreview()
    fileDragging.value = false

    // A dropped .zip is a screen bundle — the same import the context menu offers, by the
    // gesture people reach for first. Deliberately BEFORE the lock check: an import adds a
    // NEW screen and never touches this one, so the lock that protects this canvas has no
    // say in it (the menu item is enabled on a locked screen for the same reason). It is
    // also the route that still works when a browser refuses to open a file dialog at all.
    const dropped = droppedFiles(e)
    const bundle = dropped.length === 1 && /\.zip$/i.test(dropped[0]!.name) ? dropped[0]! : null
    if (bundle) {
      void importScreen(bundle)
      return
    }

    if (locked.value) return
    const el = canvasEl.value
    if (!el) return
    const pt = canvasPoint(e.clientX, e.clientY)
    if (!pt) return
    const at = { x: pt.x, y: pt.y }

    if (dropped.length || hasFileDrag(e)) {
      // A widget that takes dropped files (ctx.files.onDrop) gets them, added to ITS files;
      // anywhere else each file becomes a File widget.
      // A dropped .html page (a downloaded Claude artifact) is a widget, not a file.
      const page = dropped.length === 1 && /\.html?$/i.test(dropped[0]!.name) ? dropped[0]! : null
      if (page) {
        void page.text().then((html) => addHtmlWidget(html, at, page.name.replace(/\.html?$/i, '')))
        return
      }
      const target = dropped.length ? fileDropTargetAt(e.clientX, e.clientY) : null
      if (target) {
        void target(dropped).catch((err: unknown) => {
          notify({ level: 'error', title: err instanceof Error && err.message ? err.message : t('files.drop.error'), force: true })
        })
        return
      }
      void handleFileDrop(dropped, at)
      return
    }

    const payload = readDrop(e)
    if (!payload) return
    if (payload.kind === 'library') {
      const entry = library.value.find((x) => x.id === payload.id)
      if (entry) void deployFromLibrary(entry, at)
    } else {
      void deployFromWidget(payload.id, at)
    }
  }

  return {
    imageDropUploading,
    showDropShield,
    clearDropPreview,
    onDragEnter,
    onDragLeave,
    onDragOver,
    onDrop,
    onGlobalDragEnter,
    onGlobalDragOver,
    onGlobalDragLeave,
    onGlobalDrop,
    onGlobalPaste
  }
}
