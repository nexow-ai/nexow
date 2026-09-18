// The two doors themselves: what the canvas menu actually calls.
//
// The FORMAT is covered end to end in test/screens/screenBundle.test.ts — this is about
// the half that file cannot reach: the file picker, the toasts, where an imported screen
// lands, and what Ctrl+Z does to it afterwards. Those are the paths a user hits when
// something goes wrong (a cancelled dialog, a .zip that is a holiday photo, an import
// fired from the shared-screens workspace), and none of them had a test.
//
// The picker is mocked because there is no dialog in a test runner. Everything else is
// real: the record stores, useDashboards, the zip codec, and the undo stack.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { addVersion, getWidgetRecord, newId, setWidgetChat } from '~/widgets/db'
import { readBundleFiles } from '~/screens/bundle'
import { stripCommonPrefix, unzipTextFiles } from '~/widgets/zip'
import { COLLAB_WORKSPACE_ID, useDashboards, type Dashboard } from '~/composables/widgets/useDashboards'
import type { OpenFileOptions, OpenFilesResult, SaveFileOptions, SaveOutcome } from '~/composables/native/useFilePicker'

const notify = vi.fn()
vi.mock('~/utils/notify', () => ({
  notify: (...args: unknown[]) => notify(...args),
  // test/setup.ts imports this; the mock has to keep providing it.
  clearNotifyThrottle: () => {}
}))

// useI18n() insists on a component setup; the toasts are asserted by level and key.
mockNuxtImport('useI18n', () => () => ({ t: (key: string) => key }))

// Typed from the real picker's signatures — inferring them from the default
// implementations narrows `saveFile` to the one outcome it happens to return first,
// and makes `.mock.calls` an empty tuple that cannot be indexed.
const saveFile = vi.fn<(contents: string | Blob, options: SaveFileOptions) => Promise<SaveOutcome>>(
  async () => 'saved'
)
const openFilesDetailed = vi.fn<(options: OpenFileOptions) => Promise<OpenFilesResult>>(
  async () => ({ files: [], outcome: 'cancelled' })
)
mockNuxtImport('useFilePicker', () => () => ({
  nativeFilesSupported: { value: false },
  saveFile,
  openFiles: async (o: OpenFileOptions) => (await openFilesDetailed(o)).files,
  openFilesDetailed
}))

/** The picker answering with a file the user chose. */
function picks(file: File) {
  openFilesDetailed.mockResolvedValueOnce({ files: [file], outcome: 'picked' })
}

const { useScreenBundle } = await import('~/composables/widgets/useScreenBundle')

/** The toast levels a call produced, in order. */
function levels(): string[] {
  return notify.mock.calls.map((c) => (c[0] as { level: string }).level)
}

/** The i18n KEYS the toasts used (t is stubbed to the identity). */
function keys(): string[] {
  return notify.mock.calls.map((c) => (c[0] as { title: string }).title)
}

/** A screen with one real widget (code + a conversation) on it. */
async function seedScreen(name = 'Desk'): Promise<Dashboard> {
  const { addDashboard } = useDashboards()
  const screen = addDashboard()
  screen.name = name
  screen.zoom = 1.2
  const widgetId = newId()
  const version = await addVersion(widgetId, { prompt: 'a chart', code: 'export function render(){}' })
  await setWidgetChat(widgetId, [
    { id: 'm1', role: 'user', content: 'a chart', at: 1 },
    { id: 'm2', role: 'assistant', content: 'Built it.', at: 2, builtVersion: true, versionId: version.id }
  ])
  screen.widgets.push({ id: widgetId, title: 'Chart', fx: 0, fy: 0, fw: 0.5, fh: 0.5, headerHidden: true })
  return screen
}

/** Export a screen and hand back the bytes the picker was given. */
async function exportBytes(screen: Dashboard): Promise<Uint8Array> {
  const { exportScreen } = useScreenBundle()
  expect(await exportScreen(screen)).toBe(true)
  const [contents] = saveFile.mock.calls.at(-1)!
  return new Uint8Array(await (contents as Blob).arrayBuffer())
}

describe('useScreenBundle', () => {
  beforeEach(() => {
    notify.mockClear()
    saveFile.mockClear()
    openFilesDetailed.mockClear()
    saveFile.mockResolvedValue('saved')
    openFilesDetailed.mockResolvedValue({ files: [], outcome: 'cancelled' })
  })

  // ---- Download ---------------------------------------------------------------

  it('hands the picker a real bundle, named after the screen', async () => {
    const screen = await seedScreen('BTC desk')
    const bytes = await exportBytes(screen)

    const [, options] = saveFile.mock.calls.at(-1)!
    expect(options.suggestedName).toBe('btc-desk.zip')
    expect(options.mimeType).toBe('application/zip')

    // Not just "some bytes were passed": they parse as the screen that was exported.
    const bundle = readBundleFiles(stripCommonPrefix(await unzipTextFiles(bytes)))
    expect(bundle.screen.name).toBe('BTC desk')
    expect(bundle.screen.zoom).toBe(1.2)
    expect(bundle.widgets).toHaveLength(1)
    expect(bundle.widgets[0]!.chat).toHaveLength(2)
    expect(levels()).toEqual(['success'])
    expect(keys()).toEqual(['widget.bundle.exported'])
  })

  it('says there is nothing to download rather than writing an empty archive', async () => {
    const { addDashboard } = useDashboards()
    const empty = addDashboard()
    const { exportScreen } = useScreenBundle()

    expect(await exportScreen(empty)).toBe(false)
    expect(saveFile).not.toHaveBeenCalled()
    expect(keys()).toEqual(['widget.bundle.exportEmpty'])
  })

  it('is silent when the user cancels the save dialog, and loud when it fails', async () => {
    const screen = await seedScreen()
    const { exportScreen } = useScreenBundle()

    saveFile.mockResolvedValueOnce('cancelled')
    expect(await exportScreen(screen)).toBe(false)
    expect(notify).not.toHaveBeenCalled()

    saveFile.mockResolvedValueOnce('failed')
    expect(await exportScreen(screen)).toBe(false)
    expect(keys()).toEqual(['widget.bundle.exportFailed'])
  })

  // ---- Upload -----------------------------------------------------------------

  it('adds the picked file as a new screen and switches to it', async () => {
    const source = await seedScreen('Clone me')
    const bytes = await exportBytes(source)
    notify.mockClear()

    const { dashboards, activeId } = useDashboards()
    const before = dashboards.value.length
    picks(new File([bytes as BlobPart], 'clone-me.zip', { type: 'application/zip' }))

    const { importScreen } = useScreenBundle()
    const id = await importScreen()

    expect(id).toBeTruthy()
    expect(dashboards.value.length).toBe(before + 1)
    expect(activeId.value).toBe(id)

    const added = dashboards.value.find((d) => d.id === id)!
    // De-duplicated against its new siblings — two copies, not one ambiguous pair.
    expect(added.name).toBe('Clone me (2)')
    expect(added.zoom).toBe(1.2)
    expect(added.widgets[0]!.headerHidden).toBe(true)
    // The records are written BEFORE the screen joins the tree, so a box that mounts
    // immediately always finds its code.
    const record = await getWidgetRecord(added.widgets[0]!.id)
    expect(record!.versions).toHaveLength(1)
    expect(record!.chat).toHaveLength(2)
    expect(keys()).toEqual(['widget.bundle.imported'])
  })

  it('does nothing at all when the user cancels the file dialog', async () => {
    const { dashboards } = useDashboards()
    const before = dashboards.value.length
    const { importScreen } = useScreenBundle()

    expect(await importScreen()).toBeNull()
    expect(dashboards.value.length).toBe(before)
    expect(notify).not.toHaveBeenCalled()
  })

  it('says so when the file chooser could not be opened', async () => {
    // The reported bug: clicking Import did nothing, said nothing, and never finished.
    // A picker that yields no file because it never OPENED is not a cancellation, and
    // staying silent about it is indistinguishable from the feature being broken.
    const { dashboards } = useDashboards()
    const before = dashboards.value.length
    openFilesDetailed.mockResolvedValueOnce({ files: [], outcome: 'failed' })

    expect(await useScreenBundle().importScreen()).toBeNull()
    expect(dashboards.value.length).toBe(before)
    expect(keys()).toEqual(['widget.bundle.pickerFailed'])
    expect(levels()).toEqual(['error'])
  })

  it('does not get stuck after a picker failure — the next attempt still runs', async () => {
    const source = await seedScreen('Retry me')
    const bytes = await exportBytes(source)
    notify.mockClear()

    openFilesDetailed.mockResolvedValueOnce({ files: [], outcome: 'failed' })
    const { importScreen } = useScreenBundle()
    expect(await importScreen()).toBeNull()

    notify.mockClear()
    picks(new File([bytes as BlobPart], 'retry-me.zip', { type: 'application/zip' }))
    expect(await importScreen()).toBeTruthy()
    expect(keys()).toEqual(['widget.bundle.imported'])
  })

  it('explains a file that is not a screen instead of failing generically', async () => {
    const { dashboards } = useDashboards()
    const before = dashboards.value.length
    const { importScreen } = useScreenBundle()

    await importScreen(new File(['definitely not a zip'], 'holiday.zip', { type: 'application/zip' }))
    expect(dashboards.value.length).toBe(before)
    expect(keys()).toEqual(['widget.bundle.importFailed'])
    // The reason rides the toast — "That could not be imported" alone sends the user
    // looking in the wrong place.
    const [notice] = notify.mock.calls.at(-1)! as [{ description?: string }]
    expect(notice.description).toMatch(/zip/i)
  })

  it('never lands a screen in the shared-screens workspace', async () => {
    const source = await seedScreen('Guest view')
    const bytes = await exportBytes(source)
    notify.mockClear()

    const { workspaces, activeWorkspace, setActiveWorkspace } = useDashboards()
    const own = activeWorkspace.value.id
    // The synthetic workspace holding screens other people are projecting: a real entry
    // in the tree, but never persisted, so a screen imported there would vanish on reload.
    workspaces.value.push({ id: COLLAB_WORKSPACE_ID, name: 'Shared', dashboards: [], activeDashboardId: '' })
    setActiveWorkspace(COLLAB_WORKSPACE_ID)
    expect(activeWorkspace.value.id).toBe(COLLAB_WORKSPACE_ID)

    picks(new File([bytes as BlobPart], 'guest.zip', { type: 'application/zip' }))
    const id = await useScreenBundle().importScreen()

    expect(id).toBeTruthy()
    const collab = workspaces.value.find((w) => w.id === COLLAB_WORKSPACE_ID)!
    expect(collab.dashboards).toHaveLength(0)
    expect(workspaces.value.find((w) => w.id === own)!.dashboards.some((d) => d.id === id)).toBe(true)
    // …and the user is taken to where it actually landed.
    expect(activeWorkspace.value.id).toBe(own)

    workspaces.value.splice(workspaces.value.findIndex((w) => w.id === COLLAB_WORKSPACE_ID), 1)
    setActiveWorkspace(own)
  })

  // ---- Undo -------------------------------------------------------------------

  it('is a single Ctrl+Z', async () => {
    const source = await seedScreen('Undo me')
    const bytes = await exportBytes(source)
    notify.mockClear()

    const { dashboards, undo, canUndo } = useDashboards()
    const before = dashboards.value.map((d) => d.id)
    picks(new File([bytes as BlobPart], 'undo-me.zip', { type: 'application/zip' }))
    const id = await useScreenBundle().importScreen()
    const imported = dashboards.value.find((d) => d.id === id)!
    const widgetId = imported.widgets[0]!.id

    expect(canUndo.value).toBe(true)
    // undo() is async — it restores any record the previous layout brings back before
    // swapping the tree in.
    expect(await undo()).toBe(true)

    // ONE undo takes the whole import back — not one widget at a time.
    expect(dashboards.value.map((d) => d.id)).toEqual(before)
    expect(dashboards.value.some((d) => d.id === id)).toBe(false)

    // The RECORD is deliberately left behind rather than hard-deleted: undo restores the
    // layout, and an unplaced record is what the library's orphan sweep is for (the same
    // contract every other widget-creating action here has). What must NOT happen is the
    // record disappearing while its screen could still come back via redo.
    expect((await getWidgetRecord(widgetId))!.versions).toHaveLength(1)
  })
})
