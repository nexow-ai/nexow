// Widget thumbnails: rendered previews captured automatically after each codegen
// so the library + on-canvas panel rows can show what a widget actually looks
// like. The sandboxed iframe is the only context that can rasterize the widget's
// DOM (see useWidgetCapture / sandbox.ts capture()), so we ask it for a PNG, then
// downscale to a lean data URL before persisting it (IndexedDB, keyed by widget
// id or library-entry id).
//
// The reactive map mirrors the persisted store so a preview captured while the
// panel is open shows up immediately; `loadThumbnails()` hydrates it on open.

import { getAllPendingIcons, getAllThumbnails, getAllWidgetIcons, saveThumbnail, copyThumbnail, deleteThumbnail, getThumbnail, getWidgetRecord, type WidgetVersion } from '~/widgets/db'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useWidgetEmbeds } from '~/composables/widgets/useWidgetEmbeds'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { canonicalTree, versionFiles } from '~/widgets/files'
import { whenDeferredHydrated } from '~/sync/hydrationGate'
import { adoptPosters, rememberPoster, forgetPoster } from '~/widgets/posters'
import { whenIdleAsync } from '~/utils/idle'
import { useChromeBusy } from '~/composables/ui-chrome/useChromeBusy'
import { commitIdOf } from '~/widgets/commitId'
import {
  rememberVersionThumb,
  REPLACED_THUMB_CACHE_SECONDS,
  shouldUploadVersionThumb,
  VERSION_THUMB_BUCKET,
  VERSION_THUMB_CACHE_SECONDS,
  versionThumbPath,
  versionThumbUploaded
} from '~/widgets/versionThumbs'
import { isCloudMode } from '~/sync/mode'
import { useVersionPictures } from '~/composables/widgets/useVersionPictures'
import { iconChoiceOf, parseIconPending } from '~/widgets/iconChoice'
import { resetCaptureQueue, serializeCapture } from '~/widgets/captureQueue'

// The longer edge of a stored preview, in CSS px (before devicePixelRatio). Big
// enough to stay crisp in the ~40px-tall panel rows on HiDPI, small enough that
// the encoded data URL stays a few KB per widget.
const THUMB_MAX_EDGE = 480
// JPEG keeps previews small; the capture bakes an opaque page background in, so
// there's no transparency to preserve.
const THUMB_QUALITY = 0.82

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Never let a thumbnail capture rasterize above half of CSS resolution — a
// full-DPR capture of a large widget builds a canvas big enough to freeze the
// tab (html-to-image runs on the shared main thread). The lower bound keeps a
// very large widget legible.
const THUMB_MIN_PIXEL_RATIO = 0.2
const THUMB_MAX_PIXEL_RATIO = 0.5

// Captures are serialized app-wide (widget previews AND screen pictures): see
// ~/widgets/captureQueue.

/**
 * "The stored previews are now in memory."
 *
 * Thumbnails are a DEFERRED hydration collection (they are big and nothing on the
 * first frame reads them), so for the first stretch of every cloud boot the reactive
 * map is empty — and "empty" is not "this widget has no preview". Every host that
 * BACKFILLS a missing preview has to wait for this, or it re-captures and re-uploads
 * a preview the account already had, for every widget, on every boot.
 *
 * Memoized per session; a caller may await it freely.
 */
let _loadedOnce: Promise<void> | null = null

/** Downscale a captured data URL so its longer edge is at most `maxEdge` px. */
function downscale(dataUrl: string, maxEdge = THUMB_MAX_EDGE): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const { width, height } = img
      if (!width || !height) return reject(new Error('Empty capture'))
      const scale = Math.min(1, maxEdge / Math.max(width, height))
      const w = Math.max(1, Math.round(width * scale))
      const h = Math.max(1, Math.round(height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return reject(new Error('Canvas unavailable'))
      ctx.drawImage(img, 0, 0, w, h)
      resolve(canvas.toDataURL('image/jpeg', THUMB_QUALITY))
    }
    img.onerror = () => reject(new Error('Failed to decode capture'))
    img.src = dataUrl
  })
}

// How long a just-updated preview stays "fresh" (pulses in the panel rows).
const FRESH_MS = 2600

/** A version list's active tree identity (mirrors the library's dedup key — the bare
 *  source for a one-file widget, the canonical tree otherwise). */
function activeCodeOf(versions: WidgetVersion[], activeVersionId: string | null): string | undefined {
  const v = versions.find((x) => x.id === activeVersionId) ?? versions[versions.length - 1]
  return v ? canonicalTree(versionFiles(v)) : undefined
}

export function useWidgetThumbnails() {
  const busy = useChromeBusy()
  // Reactive mirror of the persisted previews, keyed by id (widget or entry).
  const thumbnails = useState<Record<string, string>>('nexow-widget-thumbnails', () => ({}))
  // The icons owners CHOSE (see ~/widgets/widgetIcon), same id space. Kept apart from the
  // captured previews on purpose: a preview is telemetry the capture pipeline owns and
  // rewrites after every build, an icon is a choice nothing here may overwrite — and the
  // boot posters (adoptPosters) must keep showing what the widget looks like, not its icon.
  const icons = useState<Record<string, string>>('nexow-widget-icons', () => ({}))
  // An icon CHOSEN but not uploaded yet (WidgetRecord.iconPending: privacy mode, signed out,
  // or a server build's pick no browser has drawn) — drawn here in memory, so it shows
  // wherever the icon shows. Never a stored URL: the uploaded `icon` always wins.
  const pendingIcons = useState<Record<string, string>>('nexow-widget-icon-previews', () => ({}))
  const widgetLibrary = useWidgetLibrary()
  // Ids whose preview was (re)captured very recently, so the library / on-canvas
  // rows can pulse — making a new version's thumbnail update perceptible. Keyed by
  // the same id space as `thumbnails` (widget id or library-entry id).
  const freshThumbnails = useState<Record<string, number>>('nexow-fresh-thumbnails', () => ({}))
  const capture = useWidgetCapture()
  const versionPictures = useVersionPictures()
  const { embedUrlFor, embedKindFor } = useWidgetEmbeds()
  const supabase = import.meta.client ? useSupabaseClient() : null
  const supabaseUser = import.meta.client ? useSupabaseUser() : null

  /** The commit a widget is running right now (id + author), or null. */
  async function runningCommit(widgetId: string): Promise<{ commitId: string; author?: string } | null> {
    const record = await getWidgetRecord(widgetId).catch(() => undefined)
    const active = record?.versions.find((v) => v.id === record.activeVersionId)
    return active ? { commitId: commitIdOf(active), author: active.provenance?.authorId } : null
  }

  /**
   * Give the version that was just photographed its own hosted picture (~/widgets/versionThumbs).
   * Skipped unless the shot is of the SAME version the capture started on — a build landing
   * mid-capture would otherwise file one version's picture under the next one's name.
   */
  async function uploadVersionThumb(widgetId: string, dataUrl: string, before: { commitId: string; author?: string } | null) {
    const me = signedInId()
    if (!supabase || !before) return
    if (!shouldUploadVersionThumb({ cloud: isCloudMode(), me, author: before.author })) return
    if (versionThumbUploaded(before.commitId)) return
    const after = await runningCommit(widgetId)
    if (after?.commitId !== before.commitId) return
    const path = versionThumbPath(me, before.commitId)
    if (!path) return
    const blob = await (await fetch(dataUrl)).blob()
    const { error } = await supabase.storage.from(VERSION_THUMB_BUCKET)
      .upload(path, blob, { contentType: 'image/jpeg', cacheControl: VERSION_THUMB_CACHE_SECONDS, upsert: false })
    // A picture already there for this commit (another device, an earlier session) is the
    // same version — remembered either way, so it is not attempted again.
    const duplicate = !!error && /exists|duplicate|409/i.test(String((error as { message?: string }).message ?? error))
    if (!error || duplicate) rememberVersionThumb(before.commitId)
  }

  /**
   * Keep this device's own picture of the version that was just photographed
   * (~/widgets/versionPictures), in every storage mode — the hosted one only exists for a
   * version its author ran signed in. Same guard as the upload: the shot must be of the
   * version the capture started on.
   */
  async function keepVersionPicture(widgetId: string, dataUrl: string, before: { commitId: string } | null) {
    if (!before) return
    const after = await runningCommit(widgetId)
    if (after?.commitId !== before.commitId) return
    await versionPictures.remember(before.commitId, dataUrl)
  }

  function signedInId(): string | undefined {
    return (supabaseUser?.value as { sub?: string; id?: string } | null)?.sub
      ?? (supabaseUser?.value as { id?: string } | null)?.id
  }

  /**
   * Replace a version's uploaded picture with one the author retook while publishing it.
   *
   * The first upload never overwrites (a re-capture of the same version on every reload must
   * not re-upload it), so without this a Retake changed the listing's picture while the version
   * kept the rejected shot everywhere else it is shown: the rail, the repo tree. Same rules as the
   * first upload (cloud storage, the author's own version). When `widgetId` is given, the widget
   * must still run that version, so a build landing mid-capture can't file the next version's
   * picture under this one's name. True when the picture was replaced.
   */
  async function replaceVersionThumb(
    dataUrl: string,
    commit: { commitId: string; author?: string },
    widgetId?: string
  ): Promise<boolean> {
    const me = signedInId()
    if (!supabase || !import.meta.client) return false
    if (!shouldUploadVersionThumb({ cloud: isCloudMode(), me, author: commit.author })) return false
    if (widgetId && (await runningCommit(widgetId))?.commitId !== commit.commitId) return false
    const path = versionThumbPath(me, commit.commitId)
    if (!path) return false
    const blob = await (await fetch(dataUrl)).blob()
    const bucket = supabase.storage.from(VERSION_THUMB_BUCKET)
    const { error } = await bucket
      .upload(path, blob, { contentType: 'image/jpeg', cacheControl: REPLACED_THUMB_CACHE_SECONDS, upsert: true })
    if (error) return false
    rememberVersionThumb(commit.commitId)
    // This browser may hold the old picture for a year: fetch past the cache so the copy it
    // keeps is the new one.
    const url = bucket.getPublicUrl(path).data.publicUrl
    if (url) await fetch(url, { cache: 'reload' }).catch(() => {})
    return true
  }

  /** Flag an id as freshly-updated for FRESH_MS, then auto-clear it (unless it was
   *  re-marked in the meantime). Drives the row pulse. */
  function markFresh(id: string) {
    if (!import.meta.client) return
    const stamp = Date.now()
    freshThumbnails.value = { ...freshThumbnails.value, [id]: stamp }
    window.setTimeout(() => {
      if (freshThumbnails.value[id] !== stamp) return
      const next = { ...freshThumbnails.value }
      delete next[id]
      freshThumbnails.value = next
    }, FRESH_MS)
  }

  /** True while an id's preview counts as freshly-updated (for the pulse). */
  function isFresh(id: string): boolean {
    return !!freshThumbnails.value[id]
  }

  async function loadThumbnails() {
    if (!import.meta.client) return
    const [all, chosen, pending] = await Promise.all([
      getAllThumbnails(),
      getAllWidgetIcons().catch(() => ({})),
      getAllPendingIcons().catch(() => ({}))
    ])
    thumbnails.value = Object.fromEntries(all.map((t) => [t.id, t.dataUrl]))
    icons.value = chosen
    void drawPendingIcons(pending)
  }

  /** Draw the undrawn icon choices (a canvas each — only for the few widgets that have one). */
  async function drawPendingIcons(raw: Record<string, unknown>): Promise<void> {
    const entries = Object.entries(raw)
    if (!entries.length) return
    const { previewWidgetIcon } = await import('~/widgets/pwa/iconRender')
    const next: Record<string, string> = {}
    for (const [id, value] of entries) {
      const pending = parseIconPending(value)
      if (!pending) continue
      try {
        next[id] = (await previewWidgetIcon(iconChoiceOf(pending))).icon
      } catch {
        // No canvas / font: the widget keeps its old mark.
      }
    }
    pendingIcons.value = { ...next, ...pendingIcons.value }
  }

  /** Await the stored previews once per session — see `_loadedOnce`. */
  function ensureThumbnailsLoaded(): Promise<void> {
    if (!import.meta.client) return Promise.resolve()
    // Adoption hangs off THIS entry point, not off loadThumbnails, because this is the
    // only one that waits for hydration. The panel-opening callers read the map
    // whenever they happen to open — early in a cloud boot that is an empty cache, and
    // handing that to the boot posters would wipe the device's warm copy on the way to
    // discovering the account still has all of them.
    _loadedOnce ??= whenDeferredHydrated()
      .then(loadThumbnails)
      .then(() => adoptPosters(thumbnails.value))
    return _loadedOnce
  }

  /** The reactive preview data URL for an id, or undefined. */
  function thumbnailFor(id: string): string | undefined {
    return thumbnails.value[id]
  }

  /** The icon its owner chose for an id — uploaded, else chosen and not uploaded yet. */
  function iconFor(id: string): string | undefined {
    return icons.value[id] ?? pendingIcons.value[id]
  }

  /**
   * The picture to SHOW for an id: its chosen icon, else its captured preview. What every
   * row, card and picker uses; `thumbnailFor` stays the capture pipeline's own question
   * ("is there a preview yet?"), which an icon must not answer.
   */
  function pictureFor(id: string): string | undefined {
    return icons.value[id] ?? pendingIcons.value[id] ?? thumbnails.value[id]
  }

  /** Persist a preview and update the reactive map. */
  async function setThumbnail(id: string, dataUrl: string) {
    if (!import.meta.client) return
    await saveThumbnail(id, dataUrl)
    thumbnails.value = { ...thumbnails.value, [id]: dataUrl }
    rememberPoster(id, dataUrl)
    markFresh(id)
  }

  /** Copy a preview from one id to another (deploy / archive), updating state. */
  async function copyThumbnailTo(fromId: string, toId: string) {
    if (!import.meta.client) return
    await copyThumbnail(fromId, toId)
    const src = await getThumbnail(toId)
    if (src) {
      thumbnails.value = { ...thumbnails.value, [toId]: src.dataUrl }
      rememberPoster(toId, src.dataUrl)
      markFresh(toId)
    }
  }

  async function removeThumbnail(id: string) {
    if (!import.meta.client) return
    await deleteThumbnail(id)
    forgetPoster(id)
    if (id in thumbnails.value) {
      const next = { ...thumbnails.value }
      delete next[id]
      thumbnails.value = next
    }
  }

  /**
   * Hand a live widget's preview down to library entries that share its ACTIVE
   * CODE and have no preview of their own — the same content key the library
   * dedups on. This is what fills the card of an entry whose deployed copy is
   * happily rendering on a screen: the copy has its own id, so its capture
   * never reached the entry before. Existing entry previews are never
   * overwritten (a variant's render shouldn't repaint a curated card).
   */
  async function propagateThumbnail(widgetId: string): Promise<void> {
    if (!import.meta.client) return
    const thumb = thumbnails.value[widgetId] ?? (await getThumbnail(widgetId))?.dataUrl
    if (!thumb) return
    const rec = await getWidgetRecord(widgetId)
    const code = rec ? activeCodeOf(rec.versions, rec.activeVersionId) : undefined
    if (!code) return
    if (!widgetLibrary.library.value.length) await widgetLibrary.loadLibrary()
    for (const entry of widgetLibrary.library.value) {
      if (thumbnails.value[entry.id]) continue
      if (activeCodeOf(entry.versions, entry.activeVersionId) === code) {
        await setThumbnail(entry.id, thumb)
      }
    }
  }

  /**
   * Capture a fresh preview for a live widget once its runtime has rendered.
   * Waits for the widget's capturable runtime to register (the iframe rebuilds on
   * a code change), lets it settle so data/charts paint, then rasterizes and
   * downscales. Returns the stored data URL, or null if the widget never became
   * capturable / the capture failed (a missing preview is non-fatal).
   */
  async function captureThumbnailFor(
    widgetId: string,
    opts?: { settleMs?: number; maxWaitMs?: number }
  ): Promise<string | null> {
    if (!import.meta.client) return null
    const settleMs = opts?.settleMs ?? 1200
    const maxWaitMs = opts?.maxWaitMs ?? 6000
    const start = Date.now()
    // Wait for the (possibly rebuilding) runtime to be capturable again.
    const commitBefore = await runningCommit(widgetId)
    while (!capture.isCapturable(widgetId)) {
      if (Date.now() - start > maxWaitMs) return null
      await delay(150)
    }
    // Let the freshly-booted widget render its content (data fetches, chart paint).
    await delay(settleMs)
    // A widget showing a host-level embed has nothing to photograph: the site is
    // painted OVER the sandbox and the rasterizer runs inside it, so the capture
    // would be a white rectangle. Drop any earlier one for the same reason — it
    // is that stale blank the panel used to show — and let the panel render the
    // site instead (see useWidgetEmbeds / LibrarySitePreview).
    if (embedUrlFor(widgetId) || embedKindFor(widgetId) === 'phone') {
      await removeThumbnail(widgetId)
      return null
    }
    // A File widget's body is the host's viewer over the sandbox, too — but the file is
    // at hand, so its picture comes from the file (image / poster / PDF page 1).
    if (embedKindFor(widgetId) === 'file') {
      const record = await getWidgetRecord(widgetId)
      const active = record?.versions.find((v) => v.id === record.activeVersionId)
      const { fileWidgetThumbnail } = await import('~/files/thumbnail')
      const thumb = active ? await fileWidgetThumbnail(versionFiles(active)).catch(() => null) : null
      if (!thumb) {
        await removeThumbnail(widgetId)
        return null
      }
      await setThumbnail(widgetId, thumb)
      void propagateThumbnail(widgetId)
      return thumb
    }
    // Size the capture so the iframe rasterizes at most a THUMB_MAX_EDGE-ish image:
    // a small pixelRatio keeps the in-iframe canvas tiny, which is what prevents
    // the freeze on large/complex widgets.
    const size = capture.widgetSize(widgetId)
    const longestEdge = size ? Math.max(size.width, size.height) : 0
    const pixelRatio = longestEdge
      ? Math.min(THUMB_MAX_PIXEL_RATIO, Math.max(THUMB_MIN_PIXEL_RATIO, THUMB_MAX_EDGE / longestEdge))
      : THUMB_MIN_PIXEL_RATIO
    // Retry once: right after a code change the iframe may still be re-booting, so
    // the first capture can hit a not-yet-ready contentWindow.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // Yield to the browser so the capture never runs during a busy frame — and never
        // mid-gesture: idle callbacks are starved under continuous input and fire at their
        // deadline anyway, which is how a dozen post-boot captures (a DOM clone and a
        // raster each, on the shared main thread) landed inside the user's first drag.
        // Bounded, so a long edit still gets its preview afterwards.
        const quietBy = Date.now() + 8000
        while (busy.value && Date.now() < quietBy) await delay(250)
        await whenIdleAsync(1000)
        const shot = await serializeCapture(() =>
          capture.snapshotWidget({ id: widgetId }, { pixelRatio })
        )
        if (shot.dataUrl) {
          // The raster is already thumbnail-sized; downscale is a cheap safety cap.
          const thumb = await downscale(shot.dataUrl)
          await setThumbnail(widgetId, thumb)
          // Same-code library entries without a preview inherit this one.
          void propagateThumbnail(widgetId)
          // And the version itself gets a picture of its own: on this device always, hosted
          // when its author is signed in to the cloud.
          void keepVersionPicture(widgetId, thumb, commitBefore).catch(() => { /* a cache: the next capture refills it */ })
          void uploadVersionThumb(widgetId, thumb, commitBefore).catch(() => { /* retried on the next capture */ })
          return thumb
        }
      } catch {
        // fall through to the retry / null
      }
      if (attempt === 0) await delay(600)
    }
    return null
  }

  /**
   * "Update thumbnail": photograph the widget as it is NOW and make that the picture of the
   * version it runs, everywhere: the stored preview, this device's version picture, and the
   * hosted one (which the first capture wrote and nothing ever replaced). True on success.
   */
  async function updateThumbnailFor(widgetId: string): Promise<boolean> {
    const commit = await runningCommit(widgetId)
    // A host-level embed (PC, site, phone) is painted OVER the sandbox, so a raster of it is blank.
    if (embedUrlFor(widgetId) || embedKindFor(widgetId) === 'phone') return false
    // The same direct capture "Download image" uses — no idle/quiet waits, no silent null: the
    // background path in captureThumbnailFor is tuned for post-build backfills, not a click.
    const size = capture.widgetSize(widgetId)
    const edge = size ? Math.max(size.width, size.height) : 0
    const pixelRatio = edge ? Math.min(THUMB_MAX_PIXEL_RATIO, Math.max(THUMB_MIN_PIXEL_RATIO, THUMB_MAX_EDGE / edge)) : THUMB_MIN_PIXEL_RATIO
    const raw = await serializeCapture(() => capture.snapshotWidget({ id: widgetId }, { pixelRatio }))
    const shot = await downscale(raw.dataUrl)
    await setThumbnail(widgetId, shot)
    void propagateThumbnail(widgetId)
    if (commit) {
      await versionPictures.remember(commit.commitId, shot)
      await replaceVersionThumb(shot, commit, widgetId).catch(() => false)
    }
    return true
  }

  return {
    updateThumbnailFor,
    thumbnails,
    icons,
    loadThumbnails,
    thumbnailFor,
    iconFor,
    pictureFor,
    isFresh,
    setThumbnail,
    copyThumbnailTo,
    removeThumbnail,
    captureThumbnailFor,
    propagateThumbnail,
    replaceVersionThumb,
    ensureThumbnailsLoaded
  }
}

/**
 * Forget the memoized load — the incoming account has its own previews, and its own
 * deferred pull to wait for. Called on an account switch (rehydrateWorkspace) and
 * between test cases; without it a widget mounting under the new account would read
 * the OLD account's "already loaded" and backfill-capture a preview it already has.
 */
export function resetThumbnailLoad(): void {
  _loadedOnce = null
  resetCaptureQueue()
}

