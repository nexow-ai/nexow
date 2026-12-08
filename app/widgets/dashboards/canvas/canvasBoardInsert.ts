// DashboardCanvas: putting new things on the canvas from its menus and palettes —
// board elements (text, notes, shapes, lines, media), Higgsfield generations and
// the palette's chat starters.
import { ref, type Ref } from 'vue'
import type { Dashboard, Group, Widget, useDashboards } from '~/composables/widgets/useDashboards'
import type { PaletteStarter } from '~/components/dashboard/DashboardAddPalette.vue'
import { isBoardMediaKind, type BoardElementKind } from '~/utils/dashboard/boardElement'
import { DASHBOARD_AUDIO_ACCEPT, DASHBOARD_IMAGE_ACCEPT, DASHBOARD_VIDEO_ACCEPT, isDashboardImageFile, isDashboardVideoFile } from '~/utils/dashboard/mediaInput'
import { notify } from '~/utils/notify'
import { openEmbedFormFor } from '~/utils/dashboard/embedWidget'
import { AssetStoreError, putAsset } from '~/widgets/assetStore'
import { assetErrorMessage, fileWidgetSize, fileWidgetTree } from '~/files/fileWidgetTree'
import { blankSheetFile } from '~/files/blankSheet'
import { blankDocFile } from '~/files/blankDoc'
import { useWidgetDraft } from '~/composables/widgets/useWidgetDraft'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import type { useAuth } from '~/composables/account/useAuth'
import type { useAuthModal } from '~/composables/account/useAuthModal'
import type { useDashboardImageUpload } from '~/composables/widgets/useDashboardImageUpload'

type Dashboards = ReturnType<typeof useDashboards>

// Palette starters that land as a File widget rather than a chat.
type FileStarter = 'spreadsheet' | 'document' | 'pdf' | 'audio'
const FILE_EXT: Record<FileStarter, string> = { spreadsheet: 'xlsx', document: 'docx', pdf: 'pdf', audio: 'mp3' }
const PICK_ACCEPT = { pdf: 'application/pdf,.pdf', audio: DASHBOARD_AUDIO_ACCEPT }

export interface CanvasBoardInsertDeps {
  dashboard: () => Dashboard
  auth: Pick<ReturnType<typeof useAuth>, 'isAuthenticated' | 'userId'>
  openAuth: ReturnType<typeof useAuthModal>['openAuth']
  uploadDashboardImage: ReturnType<typeof useDashboardImageUpload>['uploadDashboardImage']
  /** Shared with file drops: one upload at a time. */
  imageDropUploading: Ref<boolean>
  selectedBoardId: Ref<string | null>
  autoEditBoardId: Ref<string | null>
  canvasPoint: (clientX: number, clientY: number) => { x: number; y: number } | null
  visibleFreeWidgets: Ref<Widget[]>
  groups: Ref<Group[]>
  addWidget: Dashboards['addWidget']
  addFileWidget: Dashboards['addFileWidget']
  addBoardElement: Dashboards['addBoardElement']
  updateBoardElement: Dashboards['updateBoardElement']
  t: (key: string, params?: Record<string, unknown>) => string
}

export function createCanvasBoardInsert({
  dashboard,
  auth,
  openAuth,
  uploadDashboardImage,
  imageDropUploading,
  selectedBoardId,
  autoEditBoardId,
  canvasPoint,
  visibleFreeWidgets,
  groups,
  addWidget,
  addFileWidget,
  addBoardElement,
  updateBoardElement,
  t
}: CanvasBoardInsertDeps) {
  // Whiteboard annotation layer: freeform board elements (text, notes, shapes,
  // lines) rendered natively over/under the widgets. Inserted from the canvas
  // context menu at the point that was right-clicked (or long-pressed): the
  // client coords are captured when the menu opens and converted to canvas
  // coords on select, so the element lands under the cursor.
  const menuClientPoint = ref<{ x: number; y: number } | null>(null)

  function insertBoardElement(kind: BoardElementKind, src?: string, opts: { above?: boolean } = {}) {
    const p = menuClientPoint.value
    const at = p ? canvasPoint(p.x, p.y) ?? undefined : undefined
    const id = addBoardElement({ kind, at, src }, dashboard().id)
    if (!id) return
    // Part of the same insert, not a second edit — one undo step removes it again.
    if (opts.above) updateBoardElement(dashboard().id, id, { above: true }, { withSnapshot: false })
    selectedBoardId.value = id
    // Media has no text to type into — skip the auto-edit handoff.
    autoEditBoardId.value = isBoardMediaKind(kind) ? null : id
  }

  function pickFile(accept: string): Promise<File | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = accept
      input.onchange = () => resolve(input.files?.[0] ?? null)
      // Cancel leaves the dialog with no change event in some browsers — clear
      // after the next tick so a dismissed picker doesn't hang forever.
      input.addEventListener('cancel', () => resolve(null), { once: true })
      input.click()
    })
  }

  async function insertBoardMedia(kind: 'image' | 'video', opts: { above?: boolean } = {}) {
    const userId = auth.userId.value
    if (!userId) {
      if (!auth.isAuthenticated.value) {
        openAuth('email')
        notify({ level: 'info', title: t('widget.imageDropSignIn'), force: true })
      }
      return
    }
    const file = await pickFile(kind === 'image' ? DASHBOARD_IMAGE_ACCEPT : DASHBOARD_VIDEO_ACCEPT)
    if (!file) return
    const ok = kind === 'image' ? isDashboardImageFile(file) : isDashboardVideoFile(file)
    if (!ok) {
      notify({ level: 'warn', title: t('widget.board.mediaUnsupported'), force: true })
      return
    }
    if (imageDropUploading.value) return
    imageDropUploading.value = true
    try {
      const src = await uploadDashboardImage(file, userId)
      insertBoardElement(kind, src, opts)
    } catch {
      notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
    } finally {
      imageDropUploading.value = false
    }
  }

  // "Generate…": the modal produces a stored URL (a Nexow model) or a File (Higgsfield,
  // then the same upload + insert as a picked image/video). A video can take minutes, so the
  // spot to land on (the right-click point, if any) and the above/under choice are
  // captured when the modal opens, not read back when the file arrives.
  const higgsfieldOpen = ref(false)
  let higgsfieldTarget: { point: { x: number; y: number } | null; above: boolean } = { point: null, above: false }

  function openHiggsfield(opts: { above?: boolean } = {}) {
    if (!auth.userId.value) {
      if (!auth.isAuthenticated.value) {
        openAuth('email')
        notify({ level: 'info', title: t('widget.imageDropSignIn'), force: true })
      }
      return
    }
    higgsfieldTarget = { point: menuClientPoint.value, above: !!opts.above }
    higgsfieldOpen.value = true
  }

  async function onHiggsfieldGenerated(kind: 'image' | 'video', media: File | string) {
    const userId = auth.userId.value
    if (!userId) return
    try {
      const src = typeof media === 'string' ? media : await uploadDashboardImage(media, userId)
      menuClientPoint.value = higgsfieldTarget.point
      insertBoardElement(kind, src, { above: higgsfieldTarget.above })
    } catch {
      notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
    }
  }

  function generateFromPalette() {
    menuClientPoint.value = null
    const occupied = visibleFreeWidgets.value.length > 0 || groups.value.length > 0
    openHiggsfield({ above: occupied })
  }

  function onInsertBoardKind(kind: BoardElementKind, opts: { above?: boolean } = {}) {
    if (isBoardMediaKind(kind)) void insertBoardMedia(kind, opts)
    else insertBoardElement(kind, undefined, opts)
  }

  // Insert from a palette (empty screen / quick-insert flash) rather than from the
  // context menu. Two things differ from a right-click insert:
  //
  //  • There is no click point to land on, so clear the one the last right-click
  //    left behind — otherwise the element materializes wherever that menu was
  //    opened, which may be nowhere near what the user is looking at.
  //  • Without a point it lands dead centre, and board elements paint UNDER the
  //    widgets: on a screen that already has boxes it would arrive invisible (and,
  //    for a note, take the auto-edit focus behind a widget). Something you just
  //    asked for has to show up, so a palette insert onto an occupied screen goes
  //    above them. Its context menu still sends it back down.
  function insertFromPalette(kind: BoardElementKind) {
    menuClientPoint.value = null
    const occupied = visibleFreeWidgets.value.length > 0 || groups.value.length > 0
    onInsertBoardKind(kind, { above: occupied })
  }

  // Camera / website skip the welcome hero: the new box opens on its chat (or URL
  // form), with a one-line draft the user can send or rewrite. The title stays the
  // "Widget N" placeholder so the first message still names it.
  // Spreadsheet, Document, PDF and Audio are the exception: they drop a File widget on a
  // blank file (or the PDF / audio file the user picks), so the viewer/editor opens straight away.
  async function insertFileWidget(kind: FileStarter) {
    try {
      const file = kind === 'pdf' || kind === 'audio'
        ? await pickFile(PICK_ACCEPT[kind])
        : kind === 'spreadsheet'
          ? await blankSheetFile(t('widget.paletteStarter.sheetName'))
          : await blankDocFile(t('widget.paletteStarter.docName'))
      if (!file) return
      const pointer = await putAsset(file, { name: file.name })
      const ok = await addFileWidget({ tree: fileWidgetTree(pointer), size: fileWidgetSize(pointer.kind) }, dashboard().id)
      if (!ok) notify({ level: 'error', title: t('files.drop.error'), force: true })
    } catch (err) {
      if (err instanceof AssetStoreError && err.code === 'signed-out') {
        if (!auth.isAuthenticated.value) openAuth('email')
        notify({ level: 'info', title: t('files.drop.signIn'), force: true })
        return
      }
      notify({ level: 'error', title: assetErrorMessage(err, t, FILE_EXT[kind]), force: true })
    }
  }

  function startFromPalette(kind: PaletteStarter) {
    if (kind in FILE_EXT) { void insertFileWidget(kind as FileStarter); return }
    const id = addWidget(dashboard().id)
    if (!id) return
    // A website needs a URL, not a prompt: open the empty widget on its URL form
    // (and its session history) instead of spending an AI turn on "Insert a website".
    if (kind === 'website') {
      openEmbedFormFor.add(id)
      return
    }
    useWidgetDraft(() => id).set(t(`widget.paletteStarter.prompt.${kind}`))
    useWidgetView().set(id, 'prompt')
  }

  return {
    menuClientPoint,
    higgsfieldOpen,
    openHiggsfield,
    onHiggsfieldGenerated,
    generateFromPalette,
    onInsertBoardKind,
    insertFromPalette,
    startFromPalette
  }
}
