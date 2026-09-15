// Downloading a screen as a .zip, and putting one back.
//
// The I/O half of app/screens: ./capture reads the records, ./bundle lays them out as
// files, ./install remaps them onto fresh ids, and this performs the file-picker and
// storage work around all three — which is also the half that cannot be unit-tested, so
// nothing but sequencing and error handling lives here.
//
// ORDERING IS LOAD-BEARING on the way in: ./materialize writes every record, link,
// thumbnail and stored item BEFORE the screen joins the workspace tree, because a
// WidgetBox mounts the moment its box appears and reads its code immediately. The same
// rule installScreen and createScreenWithWidgets already follow.

import { newId } from '~/widgets/db'
import { getAllLinks } from '~/widgets/db/linkDb'
import { stripCommonPrefix, unzipTextFiles, zipSlug, zipTextFilesDeflated, ZipReadError } from '~/widgets/zip'
import { BundleReadError, readBundleFiles, writeBundleFiles } from '~/screens/bundle'
import { captureScreenBundle } from '~/screens/capture'
import { buildScreenBundle } from '~/screens/install'
import { writeScreenBundle } from '~/screens/materialize'
import { uniqueName } from '~/marketplace/install'
import { COLLAB_WORKSPACE_ID, type Dashboard } from '~/composables/widgets/useDashboards'
import { notify } from '~/utils/notify'

/** Caps on what an archive may unpack to. A screen bundle is a file from outside the app,
 *  and these are the numbers that stop a crafted one from filling the user's storage. */
const MAX_ARCHIVE_ENTRIES = 20_000
const MAX_ARCHIVE_BYTES = 96 * 1024 * 1024

export function useScreenBundle() {
  const { t } = useI18n({ useScope: 'global' })
  const { saveFile, openFilesDetailed } = useFilePicker()
  const { workspaces, activeWorkspace, setActive, setActiveWorkspace, snapshot } = useDashboards()
  const { public: { appVersion } } = useRuntimeConfig()

  const exporting = ref(false)
  const importing = ref(false)

  /**
   * Write one screen to a .zip the user chooses.
   *
   * The archive is named for the screen and wraps everything in a folder of the same name,
   * so extracting `btc-desk.zip` gives a `btc-desk/` folder rather than spraying widgets
   * across whatever directory the user was in.
   */
  async function exportScreen(dashboard: Dashboard): Promise<boolean> {
    if (exporting.value) return false
    exporting.value = true
    try {
      const bundle = await captureScreenBundle(dashboard, await getAllLinks(), { appVersion })
      if (!bundle) {
        notify({ level: 'warn', title: t('widget.bundle.exportEmpty'), force: true })
        return false
      }
      const name = zipSlug(dashboard.name, 'screen')
      const bytes = await zipTextFilesDeflated(writeBundleFiles(bundle), { prefix: name })
      const outcome = await saveFile(new Blob([bytes as BlobPart], { type: 'application/zip' }), {
        suggestedName: `${name}.zip`,
        mimeType: 'application/zip',
        extensions: ['.zip'],
        pickerId: 'screen-bundle'
      })
      if (outcome === 'failed') {
        notify({ level: 'error', title: t('widget.bundle.exportFailed'), force: true })
        return false
      }
      if (outcome === 'cancelled') return false
      // Forced, like every other notice here: `notify` throttles by title for 8s, and
      // the one thing a deliberate, one-shot action must never do is complete in silence.
      notify({
        level: 'success',
        title: t('widget.bundle.exported', { name: dashboard.name }),
        description: t('widget.bundle.exportedDetail', {
          widgets: bundle.widgets.length,
          versions: bundle.widgets.reduce((n, w) => n + w.versions.length, 0)
        }),
        force: true
      })
      return true
    } catch {
      notify({ level: 'error', title: t('widget.bundle.exportFailed'), force: true })
      return false
    } finally {
      exporting.value = false
    }
  }

  /**
   * The workspace an imported screen lands in.
   *
   * Never the synthetic collab workspace: it holds screens other people are projecting
   * live and is dropped from the persisted tree by id, so a screen imported there would
   * silently disappear on the next reload.
   */
  function importTarget() {
    if (activeWorkspace.value && activeWorkspace.value.id !== COLLAB_WORKSPACE_ID) return activeWorkspace.value
    return workspaces.value.find((w) => w.id !== COLLAB_WORKSPACE_ID) ?? null
  }

  /** Read a picked file into a bundle build, or throw something user-facing. */
  async function buildFromFile(file: File) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const entries = stripCommonPrefix(
      await unzipTextFiles(bytes, { maxEntries: MAX_ARCHIVE_ENTRIES, maxBytes: MAX_ARCHIVE_BYTES })
    )
    return readBundleFiles(entries)
  }

  /**
   * The file to import, or null.
   *
   * Nulls are not all the same and the difference is the whole bug this exists for: a
   * user who cancels wants silence, and a user whose dialog never opened wants to be
   * TOLD — otherwise clicking the menu item appears to do nothing at all, forever, with
   * no way to tell whether the app is broken or just slow.
   */
  async function pickBundleFile(): Promise<File | null> {
    const { files, outcome } = await openFilesDetailed({
      mimeType: 'application/zip',
      extensions: ['.zip'],
      pickerId: 'screen-bundle'
    })
    if (outcome === 'picked' && files[0]) return files[0]
    if (outcome === 'failed') {
      notify({
        level: 'error',
        title: t('widget.bundle.pickerFailed'),
        description: t('widget.bundle.pickerFailedHint'),
        force: true
      })
    }
    return null
  }

  /**
   * Add a screen from a .zip as a NEW screen in the current workspace.
   *
   * Always additive: nothing that is already on the device is touched, so importing the
   * screen you exported ten minutes ago gives you a second copy rather than overwriting
   * the first. The name is de-duplicated against its new siblings for the same reason.
   */
  async function importScreen(picked?: File): Promise<string | null> {
    if (importing.value) return null
    importing.value = true
    try {
      const file = picked ?? (await pickBundleFile())
      // A cancelled dialog is an answer, not a failure: say nothing. Anything else has
      // already been reported by pickBundleFile.
      if (!file) return null
      const target = importTarget()
      if (!target) {
        notify({ level: 'error', title: t('widget.bundle.importFailed'), force: true })
        return null
      }
      const bundle = await buildFromFile(file)
      const build = buildScreenBundle(bundle, newId, {
        name: uniqueName(bundle.screen.name, target.dashboards.map((d) => d.name)),
        install: { source: 'file', at: Date.now() }
      })
      if (!build.dashboard.widgets.length && !build.dashboard.boardElements?.length) {
        notify({ level: 'error', title: t('widget.bundle.importEmpty'), force: true })
        return null
      }

      // The workspace switch comes BEFORE the snapshot, not after: setActiveWorkspace
      // resets the undo stack, and taking the snapshot first would hand the user a Ctrl+Z
      // that had already been thrown away. It also only ever happens after the file has
      // parsed, so a bad archive never moves them anywhere.
      if (target.id !== activeWorkspace.value.id) setActiveWorkspace(target.id)
      snapshot()
      await writeScreenBundle(build)
      target.dashboards.push(build.dashboard)
      setActive(build.dashboard.id)

      notify({
        level: build.skipped.length ? 'warn' : 'success',
        title: t('widget.bundle.imported', { name: build.dashboard.name }),
        description: build.skipped.length
          ? t('widget.bundle.importedSkipped', { count: build.skipped.length, names: build.skipped.slice(0, 3).join(', ') })
          : t('widget.bundle.importedDetail', { count: build.dashboard.widgets.length }),
        force: true
      })
      return build.dashboard.id
    } catch (e) {
      // A bad archive and an unreadable bundle both have something specific to say; only
      // an unexpected failure falls back to the generic message.
      const reason = e instanceof ZipReadError || e instanceof BundleReadError ? e.message : ''
      notify({
        level: 'error',
        title: t('widget.bundle.importFailed'),
        ...(reason ? { description: reason } : {}),
        force: true
      })
      return null
    } finally {
      importing.value = false
    }
  }

  return { exportScreen, importScreen, exporting, importing }
}
