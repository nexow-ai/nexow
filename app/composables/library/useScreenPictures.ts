// SCREEN PICTURES: a live shot of each screen, retaken in the background after it changes.
//
// The Screens tab shows every screen as a picture card. A widget renders in a sandboxed
// iframe, so the picture is the dashboard shot (useWidgetCapture renderDashboardShot):
// the canvas DOM rasterized, every visible widget's own sandbox capture painted over its
// rect. Only the ACTIVE screen is on the page, so only the active screen can be shot; a
// screen changed while hidden (the Copilot, a sync from another device) is retaken the
// next time it is visited, because its stored signature no longer matches.
//
// A shot costs one sandbox capture per visible widget plus a DOM rasterization, so the
// engine works hard to take as few as possible:
//   * a change only ARMS a timer (SCREEN_SHOT_DEBOUNCE_MS, trailing) — a burst of edits is one shot;
//   * at most one shot per screen every SCREEN_SHOT_THROTTLE_MS, and the trailing one always lands;
//   * never mid-gesture, never while the chrome is busy, never in a hidden tab, never on
//     the phone layout (the flow layout is portrait; the desktop shot syncs to the phone);
//   * it waits for the screen's widgets to be capturable and to paint, then for idle, and
//     queues behind any widget-preview capture (~/widgets/captureQueue);
//   * a shot the screen moved under (switched away, or edited again) is thrown away and
//     rescheduled rather than stored; one that comes back empty backs off, then gives up
//     on that exact screen until it changes.
//
// ONE ENGINE per app, created by startScreenPictures() inside a detached effect scope:
// its computeds and watchers must outlive whichever component started it (the workspace
// shell unmounts on navigation and account switches). useScreenPictures() is the
// read side every card uses, plus actions that hand off to the engine.

import { computed, effectScope, getCurrentScope, onScopeDispose, watch, type EffectScope } from 'vue'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useDashboards, type Dashboard } from '~/composables/widgets/useDashboards'
import { useChromeBusy } from '~/composables/ui-chrome/useChromeBusy'
import { usePhoneLayout } from '~/composables/ui-chrome/usePhoneLayout'
import { useAppearancePrefs } from '~/composables/settings/useAppearance'
import { whenIdleAsync } from '~/utils/idle'
import { serializeCapture } from '~/widgets/captureQueue'
import { composeLayoutPicture } from '~/marketplace/layoutPicture'
import { getScreenLibrary, type ScreenLibraryEntry } from '~/widgets/db'
import {
  encodeScreenPicture,
  forgetShotSignatures,
  isScreenPictureKey,
  orphanScreenPictureKeys,
  rememberShotSignature,
  savedScreenPictureKey,
  screenPictureKey,
  screenSignature,
  isShotCurrent,
  resetShotSignatures,
  shouldPictureScreen,
  SCREEN_PICTURE_MAX_EDGE,
  SCREEN_PICTURE_WIDGET_PIXEL_RATIO
} from '~/widgets/dashboards/screenPictures'

/** Quiet time after the last change before the shot is taken. */
export const SCREEN_SHOT_DEBOUNCE_MS = 3000
/** Minimum time between two shots of the same screen. */
export const SCREEN_SHOT_THROTTLE_MS = 10_000
/** How often a held shot (gesture, busy chrome) looks again. */
export const SCREEN_SHOT_HOLD_RETRY_MS = 1500
/** How long to wait for the screen's widgets to become capturable. */
export const SCREEN_SHOT_WIDGETS_WAIT_MS = 8000
/** Time for freshly-booted widgets to fetch and paint before the shot. */
export const SCREEN_SHOT_SETTLE_MS = 1200
/** Give up on a signature after this many empty shots; the next change tries again. */
const MAX_FAILURES = 2

const SHOOTING_KEY = 'nexow-screen-shooting'

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A shot that waited and found the user busy: retried, never counted as a failure. */
const HELD = Symbol('held')

/** A small stable hash, so the appearance prefs ride the signature as a few characters. */
function hash(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function findDashboardCanvas(dashboardId: string): HTMLElement | null {
  return document.querySelector(
    `[data-nexow-dashboard-canvas][data-dashboard-id="${CSS.escape(dashboardId)}"]`
  )
}

interface Engine {
  /** Look at the active screen and arm (or disarm) its shot. */
  evaluate: (ms?: number) => void
  /** Shoot `dashboardId` now (it must be the active screen) and store it under `key` too. */
  shootInto: (dashboardId: string, key: string) => Promise<void>
}

let engine: Engine | null = null
let engineScope: EffectScope | null = null
const backfilling = new Set<string>()

/** Stop the engine and forget everything (between test cases). */
export function resetScreenPictures(): void {
  engineScope?.stop()
  engineScope = null
  engine = null
  backfilling.clear()
  resetShotSignatures()
}

/** Start the background shooter once, app-wide (client only). */
export function startScreenPictures(): void {
  if (!import.meta.client || engine) return
  engineScope = effectScope(true)
  engineScope.run(() => {
    engine = createEngine()
  })
}

function createEngine(): Engine {
  const thumbs = useWidgetThumbnails()
  const { activeDashboard, workspaces, canvasSize, isGesturing } = useDashboards()
  const shooting = useState<string | null>(SHOOTING_KEY, () => null)
  const busy = useChromeBusy()
  const { isPhone } = usePhoneLayout()
  const prefs = useAppearancePrefs()
  const colorMode = useColorMode()

  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight = false
  let waitingVisible = false
  let watching = false
  /** When each screen was last ATTEMPTED (shot or not): the throttle, and a failure's backoff. */
  const lastShotAt = new Map<string, number>()
  /** Shots that came back empty, per screen, for the signature they were taken at. */
  const failures = new Map<string, { sig: string; count: number }>()

  onScopeDispose(() => {
    if (timer) clearTimeout(timer)
    timer = null
  })

  // ---- What the active screen looks like, as one comparable string --------------------
  const appearance = computed(() => `${colorMode.value}:${hash(JSON.stringify(prefs.value))}`)

  function signatureOf(d: Dashboard): string {
    return screenSignature(d, {
      previewOf: (id) => thumbs.thumbnails.value[id],
      appearance: appearance.value,
      canvas: canvasSize.value
    })
  }

  const activeSignature = computed(() => (activeDashboard.value ? signatureOf(activeDashboard.value) : null))

  function needsShot(d: Dashboard, sig: string): boolean {
    const failed = failures.get(d.id)
    if (failed?.sig === sig && failed.count >= MAX_FAILURES) return false
    return !thumbs.thumbnails.value[screenPictureKey(d.id)] || !isShotCurrent(screenPictureKey(d.id), sig)
  }

  // ---- Scheduling ----------------------------------------------------------------------
  function cancel() {
    if (timer) clearTimeout(timer)
    timer = null
  }

  function schedule(dashboardId: string, ms: number) {
    cancel()
    timer = setTimeout(() => {
      timer = null
      void run(dashboardId)
    }, ms)
  }

  function evaluate(ms = SCREEN_SHOT_DEBOUNCE_MS) {
    if (!watching) return
    const d = activeDashboard.value
    const sig = activeSignature.value
    if (!d || !sig || isPhone.value || !shouldPictureScreen(d) || !needsShot(d, sig)) return cancel()
    schedule(d.id, ms)
  }

  /** A hidden tab never shoots: look again when it comes back. */
  function whenVisible() {
    if (waitingVisible) return
    waitingVisible = true
    const onChange = () => {
      if (document.visibilityState !== 'visible') return
      document.removeEventListener('visibilitychange', onChange)
      waitingVisible = false
      evaluate()
    }
    document.addEventListener('visibilitychange', onChange)
  }

  function held(): boolean {
    return isGesturing() || busy.value
  }

  async function run(dashboardId: string): Promise<void> {
    const d = activeDashboard.value
    if (!d || d.id !== dashboardId || inFlight) return
    if (document.visibilityState !== 'visible') return whenVisible()
    if (held()) return schedule(dashboardId, SCREEN_SHOT_HOLD_RETRY_MS)
    const since = Date.now() - (lastShotAt.get(dashboardId) ?? 0)
    if (since < SCREEN_SHOT_THROTTLE_MS) return schedule(dashboardId, SCREEN_SHOT_THROTTLE_MS - since)
    const sig = activeSignature.value
    if (!sig || isPhone.value || !shouldPictureScreen(d) || !needsShot(d, sig)) return

    inFlight = true
    shooting.value = dashboardId
    let stored = false
    try {
      const picture = await shoot(dashboardId).catch(() => null)
      if (picture === HELD) return
      lastShotAt.set(dashboardId, Date.now())
      // The screen moved under the shot: it describes something that is no longer there.
      if (activeDashboard.value?.id !== dashboardId || activeSignature.value !== sig) return
      if (!picture) {
        // Nothing came back (no canvas, an encode over the cap): back off, then stop
        // trying this exact screen until it changes.
        const failed = failures.get(dashboardId)
        failures.set(dashboardId, { sig, count: failed?.sig === sig ? failed.count + 1 : 1 })
        return
      }
      failures.delete(dashboardId)
      await thumbs.setThumbnail(screenPictureKey(dashboardId), picture)
      rememberShotSignature(screenPictureKey(dashboardId), sig)
      stored = true
    } catch {
      // A failed write is not fatal: the next change, or the next visit, tries again.
    } finally {
      inFlight = false
      if (shooting.value === dashboardId) shooting.value = null
      // Anything that changed meanwhile (or a shot that was thrown away) gets its turn.
      if (!stored || activeDashboard.value?.id !== dashboardId) evaluate()
    }
  }

  /** Wait for the widgets on screen to be capturable — a booting one would be a blank hole. */
  async function widgetsReady(container: HTMLElement): Promise<void> {
    const capture = useWidgetCapture()
    const view = container.getBoundingClientRect()
    const ids = [...container.querySelectorAll<HTMLElement>('[data-widget-id]')]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0 && r.left < view.right && r.right > view.left
          && r.top < view.bottom && r.bottom > view.top
      })
      .map((el) => el.dataset.widgetId ?? '')
      .filter(Boolean)
    const until = Date.now() + SCREEN_SHOT_WIDGETS_WAIT_MS
    while (ids.some((id) => !capture.isCapturable(id)) && Date.now() < until) await delay(250)
  }

  /**
   * Take the picture of the screen on the page. Null when there was nothing to take;
   * HELD when the user started doing something while it waited (not a failure: retried).
   */
  async function shoot(dashboardId: string): Promise<string | null | typeof HELD> {
    const container = findDashboardCanvas(dashboardId)
    if (!container) return null
    const rect = container.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    await widgetsReady(container)
    await delay(SCREEN_SHOT_SETTLE_MS)
    await whenIdleAsync(1500)
    if (held()) return HELD
    return serializeCapture(async () => {
      const canvas = await useWidgetCapture().renderDashboardShot(container, SCREEN_PICTURE_MAX_EDGE, {
        widgetPixelRatio: SCREEN_PICTURE_WIDGET_PIXEL_RATIO,
        visibleOnly: true
      })
      return encodeScreenPicture(canvas)
    })
  }

  async function shootInto(dashboardId: string, key: string): Promise<void> {
    const d = activeDashboard.value
    if (d?.id !== dashboardId || !shouldPictureScreen(d) || inFlight) return
    const sig = signatureOf(d)
    inFlight = true
    shooting.value = dashboardId
    try {
      const picture = await shoot(dashboardId).catch(() => null)
      if (typeof picture !== 'string') return
      await thumbs.setThumbnail(key, picture)
      // Still the screen it was taken of: it is that screen's picture too.
      if (activeDashboard.value?.id === dashboardId && activeSignature.value === sig) {
        await thumbs.setThumbnail(screenPictureKey(dashboardId), picture)
        rememberShotSignature(screenPictureKey(dashboardId), sig)
        lastShotAt.set(dashboardId, Date.now())
      }
    } finally {
      inFlight = false
      if (shooting.value === dashboardId) shooting.value = null
    }
  }

  // ---- Housekeeping --------------------------------------------------------------------

  /**
   * Drop the pictures nothing points at. Once per session, after the account's previews
   * and its tree are in: a screen deleted (and not undone) in an earlier session, a saved
   * screen deleted on another device. Never with an empty tree or an unreadable library —
   * "nothing there" must not be read as "everything is an orphan".
   */
  async function sweepOrphans(): Promise<void> {
    const keys = Object.keys(thumbs.thumbnails.value).filter(isScreenPictureKey)
    if (!keys.length) return
    const live = new Set(workspaces.value.flatMap((ws) => ws.dashboards.map((d) => d.id)))
    if (!live.size) return
    const entries = await getScreenLibrary().catch(() => null)
    if (!entries) return
    const orphans = orphanScreenPictureKeys(keys, live, new Set(entries.map((e) => e.id)))
    forgetShotSignatures(orphans)
    for (const key of orphans) await thumbs.removeThumbnail(key).catch(() => {})
  }

  // Wait for the stored previews: before they land every screen looks unpictured (and
  // every signature differs), so the first visit of each would reshoot it for nothing.
  const scope = getCurrentScope()
  void thumbs.ensureThumbnailsLoaded().then(() => {
    if (!scope?.active) return
    void sweepOrphans().catch(() => {})
    scope.run(() => {
      watching = true
      watch([() => activeDashboard.value?.id, activeSignature, isPhone], () => evaluate(), { immediate: true })
    })
  })

  return { evaluate, shootInto }
}

/** The read side of the screen pictures, and the actions that hand off to the engine. */
export function useScreenPictures() {
  const thumbs = useWidgetThumbnails()
  // Which screen is being photographed right now (drives the card's shimmer).
  const shooting = useState<string | null>(SHOOTING_KEY, () => null)

  function pictureForScreen(dashboardId: string): string | undefined {
    return thumbs.thumbnails.value[screenPictureKey(dashboardId)]
  }

  function pictureForEntry(entryId: string): string | undefined {
    return thumbs.thumbnails.value[savedScreenPictureKey(entryId)]
  }

  function isShooting(dashboardId: string): boolean {
    return shooting.value === dashboardId
  }

  function isFreshScreen(dashboardId: string): boolean {
    return thumbs.isFresh(screenPictureKey(dashboardId))
  }

  function isFreshEntry(entryId: string): boolean {
    return thumbs.isFresh(savedScreenPictureKey(entryId))
  }

  /** Ask for the active screen's picture soon (the Screens tab, when it has none). */
  function requestShot() {
    engine?.evaluate(800)
  }

  /** Give a freshly-saved screen the picture of the live screen it was saved from. */
  async function copyToEntry(dashboardId: string, entryId: string): Promise<void> {
    if (!import.meta.client) return
    if (pictureForScreen(dashboardId)) {
      await thumbs.copyThumbnailTo(screenPictureKey(dashboardId), savedScreenPictureKey(entryId))
      return
    }
    // Never photographed (saved right after an edit, before the shot): take it now when
    // the screen is on the page, else the entry falls back to its drawn picture.
    await engine?.shootInto(dashboardId, savedScreenPictureKey(entryId))
  }

  /**
   * A saved screen with no picture (saved before pictures existed, or installed from the
   * marketplace) gets one drawn from its widgets' stored previews, once.
   */
  async function backfillEntry(entry: ScreenLibraryEntry): Promise<void> {
    if (!import.meta.client || pictureForEntry(entry.id) || backfilling.has(entry.id)) return
    backfilling.add(entry.id)
    try {
      await thumbs.ensureThumbnailsLoaded()
      if (pictureForEntry(entry.id)) return
      const picture = await composeLayoutPicture([entry.screen], async (ref) => thumbs.thumbnailFor(ref) ?? null)
      // A just-saved entry may have received its live screen's picture meanwhile
      // (copyToEntry): that one is the real shot, and the drawing must not paint over it.
      if (picture && !pictureForEntry(entry.id)) await thumbs.setThumbnail(savedScreenPictureKey(entry.id), picture)
    } catch {
      // The card keeps its placeholder art.
    }
  }

  /** A saved screen was deleted (confirmed, permanent): its picture goes with it. */
  async function removeEntryPicture(entryId: string): Promise<void> {
    const key = savedScreenPictureKey(entryId)
    forgetShotSignatures([key])
    await thumbs.removeThumbnail(key).catch(() => {})
  }

  return {
    pictureForScreen,
    pictureForEntry,
    isShooting,
    isFreshScreen,
    isFreshEntry,
    requestShot,
    copyToEntry,
    backfillEntry,
    removeEntryPicture
  }
}
