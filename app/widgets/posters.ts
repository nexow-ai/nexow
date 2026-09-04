// Boot posters, in memory: `id → dataUrl` for every preview this device can show
// while a widget is queued and booting. Backed by ~/widgets/posterCache.
//
// A PLAIN MODULE, not a composable, for one reason: the boot plugin primes it BEFORE
// setBootState('ready'), and a detached boot continuation has no Nuxt context to hand
// useState. Same shape and the same reason as ~/widgets/mountQueue and ~/sync/cache —
// the state is global to the tab anyway, and the components that read it are already
// re-rendered by the ref.
//
// This map is deliberately SEPARATE from useWidgetThumbnails' `thumbnails` map even
// though the two hold the same pictures. That map is the account's previews as the
// account knows them: it is what a share publishes (useSharedScreens reads it first),
// what propagateThumbnail copies into library entries, and it is REPLACED wholesale by
// loadThumbnails so a preview deleted on another device disappears here. Seeding a
// device cache into it would let a stale local copy be published or re-uploaded. A
// poster is only ever painted, so it gets its own map and can never leak upward.
//
// Flow of a preview through the two:
//   captured / synced  →  thumbnails map (truth)  →  rememberPoster  →  poster map + device cache
//   boot               →  primePosters (device cache)  →  poster map  →  the widget box
import { shallowRef } from 'vue'
import { readPosterCache, writePosterCache, dropPosterCache, clearPosterCache } from '~/widgets/posterCache'

const _posters = shallowRef<Record<string, string>>({})
let _primed: Promise<void> | null = null

/** Reactive read: the still to show for this id, or undefined for a widget that has
 *  never been captured on any device (its box behaves exactly as it does today). */
export function posterFor(id: string): string | undefined {
  return _posters.value[id]
}

/** The whole map, for a template that wants to react to it. */
export function posterMap() {
  return _posters
}

/**
 * Read this device's posters into memory. Memoized: N widget hosts asking costs one
 * IndexedDB read.
 *
 * Awaited (under a timeout) by the boot plugin immediately before the app is declared
 * ready, because the render queue grants its first slots SYNCHRONOUSLY as the canvas
 * mounts — a read started after that loses the race on exactly the widgets the user
 * is looking at.
 */
export function primePosters(): Promise<void> {
  if (!import.meta.client) return Promise.resolve()
  _primed ??= readPosterCache().then((cached) => {
    // Merge under what is already known: a preview captured or synced while this read
    // was in flight is fresher than the device's copy of it.
    _posters.value = { ...cached, ..._posters.value }
  })
  return _primed
}

/**
 * Fill the map, but never hold a boot on it.
 *
 * Every caller is a boot path, and none of them needs the answer to continue — a
 * poster that lands late simply appears in whichever boxes are still covered. So the
 * ceiling lives HERE rather than at each call site: an IndexedDB that is slow, wedged,
 * or mid-upgrade in another tab costs a quarter second and then the app goes on
 * without posters, instead of holding the splash for as long as the read takes.
 */
export function primePostersSoon(ms = 250): Promise<void> {
  return Promise.race([primePosters(), new Promise<void>((resolve) => setTimeout(resolve, ms))])
}

/** A preview became known (captured, copied, or synced down) — show it now and keep
 *  it for the next boot. */
export function rememberPoster(id: string, dataUrl: string): void {
  if (!id || !dataUrl) return
  if (_posters.value[id] === dataUrl) return
  _posters.value = { ..._posters.value, [id]: dataUrl }
  void writePosterCache({ [id]: dataUrl })
}

/** A preview is gone (deleted, or the widget was removed). */
export function forgetPoster(id: string): void {
  if (!id) return
  if (id in _posters.value) {
    const next = { ..._posters.value }
    delete next[id]
    _posters.value = next
  }
  void dropPosterCache(id)
}

/**
 * The account's previews have landed — adopt them wholesale.
 *
 * A REPLACE, mirroring loadThumbnails: a preview deleted on another device must stop
 * being shown here too. The device cache is then topped up with whatever is new, so
 * the next boot starts from the account's current set rather than from whatever this
 * device happened to capture.
 */
export function adoptPosters(all: Record<string, string>): void {
  _posters.value = { ...all }
  void writePosterCache(all)
}

/** Account switch / sign-out: forget what is on screen and let the next prime re-read.
 *  The device cache itself is keyed by uuid and only ever read by explicit id, so it is
 *  left alone — switching back stays warm. A device WIPE clears it (see wipeLocalData). */
export function resetPosters(): void {
  _posters.value = {}
  _primed = null
}

/** Test hook: reset the memo and empty both the map and the device cache. */
export async function __resetPosters(): Promise<void> {
  resetPosters()
  await clearPosterCache()
}
