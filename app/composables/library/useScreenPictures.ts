// SCREEN PICTURES: a live shot of each screen, retaken in the background after it changes.
//
// The Screens and Workspaces tabs show screens as picture cards, and the header's screen
// tabs preview them on hover. A widget renders in a sandboxed iframe, so the picture is
// the dashboard shot (useWidgetCapture renderDashboardShot): the canvas DOM rasterized,
// every visible widget's own sandbox capture painted over its rect. Only the ACTIVE screen
// is on the page, so only the active screen can be shot; a screen changed while hidden
// (the Copilot, a sync from another device) is retaken the next time it is visited,
// because its stored signature no longer matches — and until then its card says so
// (isScreenOutdated).
//
// A PHONE shoots its own stacked flow layout into its own key (`screen-m:`), so a phone's
// portrait shot and a desktop's landscape one never overwrite each other; each device
// shows its own first and the other's as the fallback (pictureForScreen).
//
// A shot costs one sandbox capture per visible widget plus a DOM rasterization, so the
// engine works hard to take as few as possible:
//   * a change only ARMS a timer (the debounce, trailing) — a burst of edits is one shot;
//   * at most one shot per screen per throttle window, and the trailing one always lands;
//   * never mid-gesture, never while the chrome is busy, never in a hidden tab, never while
//     a phone's stack is scrolled away from its top;
//   * it waits for the screen's widgets to be capturable and to paint, then for idle, and
//     queues behind any widget-preview capture (~/widgets/captureQueue);
//   * a shot the screen moved under (switched away, or edited again) is thrown away and
//     rescheduled rather than stored; one that comes back empty backs off, then gives up
//     on that exact screen until it changes.
//
// LIVE DATA: a screen whose layout did not change still shows moving data, so the screen
// being looked at is re-shot every SCREEN_SHOT_REFRESH_MS — only while the user has paused
// (the chrome is idle), never once an hour has passed without any input (a dashboard left
// open overnight stops), and stored only when the picture actually changed (a static
// screen costs no upload).
//
// ONE ENGINE per app, created by startScreenPictures() inside a detached effect scope:
// its computeds and watchers must outlive whichever component started it (the workspace
// shell unmounts on navigation and account switches). useScreenPictures() is the read side
// every card uses, plus actions that hand off to the engine.

import { computed, effectScope, getCurrentScope, onScopeDispose, watch, type EffectScope } from 'vue'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useDashboards, type Dashboard, type Workspace } from '~/composables/widgets/useDashboards'
import { useChromeBusy, useChromeIdle } from '~/composables/ui-chrome/useChromeBusy'
import { usePhoneLayout } from '~/composables/ui-chrome/usePhoneLayout'
import { useAppearancePrefs } from '~/composables/settings/useAppearance'
import { whenIdleAsync } from '~/utils/idle'
import { serializeCapture } from '~/widgets/captureQueue'
import { composeLayoutPicture, composeMosaicPicture } from '~/marketplace/layoutPicture'
import { getScreenLibrary, getWorkspaceLibrary, type ScreenLibraryEntry, type WorkspaceLibraryEntry } from '~/widgets/db'
import {
  encodeScreenPicture,
  forgetShotSignatures,
  hasShotSignature,
  isScreenPictureKey,
  isShotCurrent,
  orphanScreenPictureKeys,
  phoneScreenPictureKey,
  rememberShotSignature,
  resetShotSignatures,
  savedScreenPictureKey,
  screenPictureKey,
  screenSignature,
  shouldPictureScreen,
  workspacePictureKey,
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
/** The screen being looked at is re-shot this often, for its live data. */
export const SCREEN_SHOT_REFRESH_MS = 15 * 60_000
/** No refresh once this long has passed without any input; the next input resumes it. */
export const SCREEN_SHOT_REFRESH_WINDOW_MS = 60 * 60_000
/** A refresh that finds the user mid-something looks again this much later. */
const REFRESH_RETRY_MS = 30_000
/** A phone stack scrolled further than this from its top is not shot (the picture is its top). */
const PHONE_TOP_SLACK_PX = 8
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
  /** What a shot of `d` would show on this device, as one comparable string. */
  signatureOf: (d: Dashboard) => string
  /** The key this device shoots `dashboardId` into (phone or desktop). */
  keyFor: (dashboardId: string) => string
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
  const idle = useChromeIdle()
  const { isPhone } = usePhoneLayout()
  const prefs = useAppearancePrefs()
  const colorMode = useColorMode()

  let timer: ReturnType<typeof setTimeout> | null = null
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  /** The screen the refresh timer is armed for. */
  let refreshFor: string | null = null
  let inFlight = false
  let waitingVisible = false
  let waitingTop: HTMLElement | null = null
  let watching = false
  let lastInputAt = Date.now()
  /** Nobody has touched the app for the refresh window: a screen left open stops here. */
  let refreshPaused = false
  /** When each screen was last ATTEMPTED (shot or not): the throttle, and a failure's backoff. */
  const lastShotAt = new Map<string, number>()
  /** Shots that came back empty, per screen, for the signature they were taken at. */
  const failures = new Map<string, { sig: string; count: number }>()

  onScopeDispose(() => {
    cancel()
    cancelRefresh()
  })

  // ---- What the active screen looks like, as one comparable string --------------------
  const appearance = computed(() => `${colorMode.value}:${hash(JSON.stringify(prefs.value))}`)

  function keyFor(dashboardId: string): string {
    return isPhone.value ? phoneScreenPictureKey(dashboardId) : screenPictureKey(dashboardId)
  }

  function signatureOf(d: Dashboard): string {
    return screenSignature(d, {
      previewOf: (id) => thumbs.thumbnails.value[id],
      appearance: appearance.value,
      canvas: canvasSize.value,
      flow: isPhone.value
    })
  }

  const activeSignature = computed(() => (activeDashboard.value ? signatureOf(activeDashboard.value) : null))

  function needsShot(d: Dashboard, sig: string): boolean {
    const failed = failures.get(d.id)
    if (failed?.sig === sig && failed.count >= MAX_FAILURES) return false
    const key = keyFor(d.id)
    return !thumbs.thumbnails.value[key] || !isShotCurrent(key, sig)
  }

  // ---- Scheduling ----------------------------------------------------------------------
  function cancel() {
    if (timer) clearTimeout(timer)
    timer = null
  }

  function schedule(dashboardId: string, ms: number, force = false) {
    cancel()
    timer = setTimeout(() => {
      timer = null
      void run(dashboardId, force)
    }, ms)
  }

  function evaluate(ms = SCREEN_SHOT_DEBOUNCE_MS) {
    if (!watching) return
    const d = activeDashboard.value
    const sig = activeSignature.value
    if (!d || !sig || !shouldPictureScreen(d)) {
      cancel()
      cancelRefresh()
      return
    }
    if (!refreshPaused && (!refreshTimer || refreshFor !== d.id)) armRefresh(d.id)
    if (!needsShot(d, sig)) return cancel()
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

  /** A phone's stack scrolled away from its top: look again once it is back up there. */
  function scrolledAway(container: HTMLElement | null): boolean {
    return !!container && isPhone.value && container.scrollTop > PHONE_TOP_SLACK_PX
  }

  function whenAtTop(container: HTMLElement) {
    if (waitingTop === container) return
    waitingTop?.removeEventListener('scroll', onScroll)
    waitingTop = container
    container.addEventListener('scroll', onScroll, { passive: true })
  }

  function onScroll() {
    const container = waitingTop
    if (!container || container.scrollTop > PHONE_TOP_SLACK_PX) return
    container.removeEventListener('scroll', onScroll)
    waitingTop = null
    evaluate()
  }

  function held(): boolean {
    return isGesturing() || busy.value
  }

  async function run(dashboardId: string, force = false): Promise<void> {
    const d = activeDashboard.value
    if (!d || d.id !== dashboardId || inFlight) return
    if (document.visibilityState !== 'visible') return whenVisible()
    if (held()) return schedule(dashboardId, SCREEN_SHOT_HOLD_RETRY_MS, force)
    const since = Date.now() - (lastShotAt.get(dashboardId) ?? 0)
    if (since < SCREEN_SHOT_THROTTLE_MS) return schedule(dashboardId, SCREEN_SHOT_THROTTLE_MS - since, force)
    const sig = activeSignature.value
    if (!sig || !shouldPictureScreen(d) || (!force && !needsShot(d, sig))) return
    const container = findDashboardCanvas(dashboardId)
    if (container && scrolledAway(container)) return whenAtTop(container)

    const key = keyFor(dashboardId)
    inFlight = true
    shooting.value = dashboardId
    let settled = false
    try {
      const picture = await shoot(dashboardId).catch(() => null)
      if (picture === HELD) {
        // A refresh the user interrupted: try again shortly rather than in a quarter hour.
        if (force) armRefresh(dashboardId, REFRESH_RETRY_MS)
        return
      }
      lastShotAt.set(dashboardId, Date.now())
      // The screen moved under the shot: it describes something that is no longer there.
      if (activeDashboard.value?.id !== dashboardId || activeSignature.value !== sig || keyFor(dashboardId) !== key) return
      if (!picture) {
        // Nothing came back (no canvas, an encode over the cap): back off, then stop
        // trying this exact screen until it changes.
        const failed = failures.get(dashboardId)
        failures.set(dashboardId, { sig, count: failed?.sig === sig ? failed.count + 1 : 1 })
        return
      }
      failures.delete(dashboardId)
      // A refresh of a screen whose data did not move: same picture, nothing to upload.
      if (picture !== thumbs.thumbnails.value[key]) await thumbs.setThumbnail(key, picture)
      rememberShotSignature(key, sig)
      settled = true
      armRefresh(dashboardId)
    } catch {
      // A failed write is not fatal: the next change, or the next visit, tries again.
    } finally {
      inFlight = false
      if (shooting.value === dashboardId) shooting.value = null
      // Anything that changed meanwhile (or a shot that was thrown away) gets its turn.
      if (!settled || activeDashboard.value?.id !== dashboardId) evaluate()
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
    if (held() || scrolledAway(container)) return HELD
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
    const own = keyFor(dashboardId)
    inFlight = true
    shooting.value = dashboardId
    try {
      const picture = await shoot(dashboardId).catch(() => null)
      if (typeof picture !== 'string') return
      await thumbs.setThumbnail(key, picture)
      // Still the screen it was taken of: it is that screen's picture too.
      if (activeDashboard.value?.id === dashboardId && activeSignature.value === sig && keyFor(dashboardId) === own) {
        await thumbs.setThumbnail(own, picture)
        rememberShotSignature(own, sig)
        lastShotAt.set(dashboardId, Date.now())
      }
    } finally {
      inFlight = false
      if (shooting.value === dashboardId) shooting.value = null
    }
  }

  // ---- Refresh for live data ---------------------------------------------------------------

  function cancelRefresh() {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
    refreshFor = null
  }

  function armRefresh(dashboardId: string, ms = SCREEN_SHOT_REFRESH_MS) {
    cancelRefresh()
    refreshFor = dashboardId
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      refresh(dashboardId)
    }, ms)
  }

  function refresh(dashboardId: string) {
    const d = activeDashboard.value
    if (!d || d.id !== dashboardId) return cancelRefresh()
    if (Date.now() - lastInputAt > SCREEN_SHOT_REFRESH_WINDOW_MS) {
      refreshPaused = true
      refreshFor = null
      return
    }
    // Mid-something (or another shot is coming anyway): look again shortly.
    if (!idle.value || timer || inFlight || document.visibilityState !== 'visible') {
      return armRefresh(dashboardId, REFRESH_RETRY_MS)
    }
    refreshFor = dashboardId
    void run(dashboardId, true)
  }

  /** Any input: the user is here. A paused refresh resumes from now. */
  function noteInput() {
    lastInputAt = Date.now()
    if (!refreshPaused) return
    refreshPaused = false
    const d = activeDashboard.value
    if (d && shouldPictureScreen(d)) armRefresh(d.id)
  }

  // ---- Housekeeping --------------------------------------------------------------------

  /**
   * Drop the pictures nothing points at. Once per session, after the account's previews
   * and its tree are in: a screen deleted (and not undone) in an earlier session, a saved
   * screen or workspace deleted on another device. Never with an empty tree or an
   * unreadable library — "nothing there" must not be read as "everything is an orphan".
   */
  async function sweepOrphans(): Promise<void> {
    const keys = Object.keys(thumbs.thumbnails.value).filter(isScreenPictureKey)
    if (!keys.length) return
    const live = new Set(workspaces.value.flatMap((ws) => ws.dashboards.map((d) => d.id)))
    if (!live.size) return
    const [screens, savedWorkspaces] = await Promise.all([
      getScreenLibrary().catch(() => null),
      getWorkspaceLibrary().catch(() => null)
    ])
    if (!screens || !savedWorkspaces) return
    const orphans = orphanScreenPictureKeys(
      keys,
      live,
      new Set(screens.map((e) => e.id)),
      new Set(savedWorkspaces.map((e) => e.id))
    )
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
      watch([idle, busy], ([isIdle, isBusy]) => {
        if (!isIdle || isBusy) noteInput()
      })
    })
  })

  return { evaluate, shootInto, signatureOf, keyFor }
}

/** The read side of the screen pictures, and the actions that hand off to the engine. */
export function useScreenPictures() {
  const thumbs = useWidgetThumbnails()
  const { isPhone } = usePhoneLayout()
  // Which screen is being photographed right now (drives the card's shimmer).
  const shooting = useState<string | null>(SHOOTING_KEY, () => null)

  /** The key whose picture this device shows for a screen: its own kind first. */
  function displayKeyFor(dashboardId: string): string | null {
    const desktop = screenPictureKey(dashboardId)
    const phone = phoneScreenPictureKey(dashboardId)
    const [first, second] = isPhone.value ? [phone, desktop] : [desktop, phone]
    if (thumbs.thumbnails.value[first]) return first
    if (thumbs.thumbnails.value[second]) return second
    return null
  }

  /** The picture this device shows for a live screen (its own shot, else the other kind's). */
  function pictureForScreen(dashboardId: string): string | undefined {
    const key = displayKeyFor(dashboardId)
    return key ? thumbs.thumbnails.value[key] : undefined
  }

  function pictureForEntry(entryId: string): string | undefined {
    return thumbs.thumbnails.value[savedScreenPictureKey(entryId)]
  }

  function pictureForWorkspaceEntry(entryId: string): string | undefined {
    return thumbs.thumbnails.value[workspacePictureKey(entryId)]
  }

  function isShooting(dashboardId: string): boolean {
    return shooting.value === dashboardId
  }

  function isFreshScreen(dashboardId: string): boolean {
    return thumbs.isFresh(screenPictureKey(dashboardId)) || thumbs.isFresh(phoneScreenPictureKey(dashboardId))
  }

  function isFreshEntry(entryId: string): boolean {
    return thumbs.isFresh(savedScreenPictureKey(entryId))
  }

  function isFreshWorkspaceEntry(entryId: string): boolean {
    return thumbs.isFresh(workspacePictureKey(entryId))
  }

  /**
   * The screen changed since this device last photographed it. Only ever true for a picture
   * THIS device took (it knows what that picture showed): a device that never shot the
   * screen says nothing rather than "outdated".
   */
  function isScreenOutdated(d: Dashboard): boolean {
    if (!engine) return false
    const key = engine.keyFor(d.id)
    if (!thumbs.thumbnails.value[key] || !hasShotSignature(key)) return false
    return !isShotCurrent(key, engine.signatureOf(d))
  }

  /** Ask for the active screen's picture soon (the Screens tab, when it has none). */
  function requestShot() {
    engine?.evaluate(800)
  }

  /** Give a freshly-saved screen the picture of the live screen it was saved from. */
  async function copyToEntry(dashboardId: string, entryId: string): Promise<void> {
    if (!import.meta.client) return
    const key = displayKeyFor(dashboardId)
    if (key) {
      await thumbs.copyThumbnailTo(key, savedScreenPictureKey(entryId))
      return
    }
    // Never photographed (saved right after an edit, before the shot): take it now when
    // the screen is on the page, else the entry falls back to its drawn picture.
    await engine?.shootInto(dashboardId, savedScreenPictureKey(entryId))
  }

  /**
   * A freshly-saved workspace: its screens' pictures as one mosaic (the first four screens
   * with something on them). Screens never photographed keep their name on a plain tile;
   * with no picture at all, the entry falls back to its drawn picture (backfillWorkspaceEntry).
   */
  async function saveWorkspacePicture(workspace: Workspace, entryId: string): Promise<void> {
    if (!import.meta.client) return
    const cells = workspace.dashboards
      .filter(shouldPictureScreen)
      .slice(0, 4)
      .map((d) => ({ picture: pictureForScreen(d.id) ?? null, title: d.name }))
    const picture = await composeMosaicPicture(cells).catch(() => null)
    if (picture) await thumbs.setThumbnail(workspacePictureKey(entryId), picture)
  }

  /** Draw a saved picture once, from the widgets' stored previews, unless one lands meanwhile. */
  async function backfill(key: string, screens: Parameters<typeof composeLayoutPicture>[0]): Promise<void> {
    if (!import.meta.client || thumbs.thumbnails.value[key] || backfilling.has(key)) return
    backfilling.add(key)
    try {
      await thumbs.ensureThumbnailsLoaded()
      if (thumbs.thumbnails.value[key]) return
      const picture = await composeLayoutPicture(screens, async (ref) => thumbs.thumbnailFor(ref) ?? null)
      // A just-saved entry may have received its real picture meanwhile (copyToEntry,
      // saveWorkspacePicture): that one is the real shot, and the drawing must not win.
      if (picture && !thumbs.thumbnails.value[key]) await thumbs.setThumbnail(key, picture)
    } catch {
      // The card keeps its placeholder art.
    }
  }

  /**
   * A saved screen with no picture (saved before pictures existed, or installed from the
   * marketplace) gets one drawn from its widgets' stored previews, once.
   */
  function backfillEntry(entry: ScreenLibraryEntry): Promise<void> {
    return backfill(savedScreenPictureKey(entry.id), [entry.screen])
  }

  /** The same for a saved workspace: its first four screens, drawn. */
  function backfillWorkspaceEntry(entry: WorkspaceLibraryEntry): Promise<void> {
    return backfill(workspacePictureKey(entry.id), entry.screens)
  }

  async function removePicture(key: string): Promise<void> {
    forgetShotSignatures([key])
    await thumbs.removeThumbnail(key).catch(() => {})
  }

  /** A saved screen was deleted (confirmed, permanent): its picture goes with it. */
  function removeEntryPicture(entryId: string): Promise<void> {
    return removePicture(savedScreenPictureKey(entryId))
  }

  /** A saved workspace was deleted: its picture goes with it. */
  function removeWorkspaceEntryPicture(entryId: string): Promise<void> {
    return removePicture(workspacePictureKey(entryId))
  }

  return {
    pictureForScreen,
    pictureForEntry,
    pictureForWorkspaceEntry,
    isShooting,
    isFreshScreen,
    isFreshEntry,
    isFreshWorkspaceEntry,
    isScreenOutdated,
    requestShot,
    copyToEntry,
    saveWorkspacePicture,
    backfillEntry,
    backfillWorkspaceEntry,
    removeEntryPicture,
    removeWorkspaceEntryPicture
  }
}
