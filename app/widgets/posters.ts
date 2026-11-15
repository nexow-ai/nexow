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
import { uid as currentUid } from '~/sync/session'
import { widgetCollabId } from '~/sync/collabRouting'
import { isScreenPictureKey } from '~/widgets/dashboards/screenPictures'

const _posters = shallowRef<Record<string, string>>({})
let _primed: Promise<void> | null = null
let _primedUid = ''
/** Ids the device's cache is known to hold, so a refresh can tell an update from a
 *  brand-new row. Maintained alongside every write rather than re-read. */
let _onDevice = new Set<string>()
/**
 * Ids a widget box actually asked to poster this session.
 *
 * This is the cache's admission rule. The account's preview set is unbounded and is
 * mostly LIBRARY entries, which no box ever paints — adopting all of it would blow
 * past the cap every boot, evict an arbitrary slice, and re-add it the next boot,
 * churning megabytes for a set that is a coin flip. What a box asked for is the one
 * signal on hand for "a widget on this device's canvas", and it is stable across
 * boots, so the cache converges on exactly the widgets the user actually looks at.
 */
const _asked = new Set<string>()

/**
 * May this device keep a copy of this preview?
 *
 * No for a widget that belongs to someone else's LIVE SHARED SCREEN. A guest's
 * runtime backfills a preview for the host's widget like any other, and every store
 * write for a projected widget is routed (and for a viewer, refused) through the
 * collab seam — the cache has to sit under the same rule, or it becomes the one
 * durable on-device trace of another account's dashboard, outliving the session.
 *
 * And no for a SCREEN picture (~/widgets/dashboards/screenPictures): it shares the
 * preview store, but no widget box ever boots behind it, so a copy here would only take
 * a slot a widget's poster needs.
 */
function cacheable(id: string): boolean {
  return !!id && !widgetCollabId(id) && !isScreenPictureKey(id)
}

/** Reactive read: the still to show for this id, or undefined for a widget that has
 *  never been captured on any device (its box behaves exactly as it does today). */
export function posterFor(id: string): string | undefined {
  // Noting the ask is a side effect in a read, deliberately: it is idempotent, touches
  // no reactive state, and this is the only place that knows a box wanted a poster.
  if (id) _asked.add(id)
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
  const account = currentUid() ?? ''
  if (_primed && _primedUid === account) return _primed
  _primedUid = account
  _primed = readPosterCache(account).then((cached) => {
    // Merge under what is already known: a preview captured or synced while this read
    // was in flight is fresher than the device's copy of it.
    _posters.value = { ...cached, ..._posters.value }
    _onDevice = new Set(Object.keys(cached))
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
  const known = _posters.value[id] === dataUrl
  if (!known) _posters.value = { ..._posters.value, [id]: dataUrl }
  if (!cacheable(id)) return
  // Already shown AND already stored: nothing to do. Both halves matter — the map can
  // hold a preview the device does not (one learned before the prime landed), and
  // writePosterCache no longer re-reads to find that out for itself.
  if (known && _onDevice.has(id)) return
  const account = currentUid()
  if (!account) return
  _onDevice.add(id)
  void writePosterCache(account, { [id]: dataUrl })
}

/** A preview is gone (deleted, or the widget was removed). */
export function forgetPoster(id: string): void {
  if (!id) return
  if (id in _posters.value) {
    const next = { ..._posters.value }
    delete next[id]
    _posters.value = next
  }
  _onDevice.delete(id)
  const account = currentUid()
  if (account) void dropPosterCache(account, id)
}

/**
 * The account's previews have landed — adopt them wholesale.
 *
 * A REPLACE, mirroring loadThumbnails: a preview deleted on another device must stop
 * being shown here too. The device cache is then topped up with whatever is new, so
 * the next boot starts from the account's current set rather than from whatever this
 * device happened to capture.
 *
 * EXCEPT an empty one. `whenDeferredHydrated()` resolves even when the pull it was
 * waiting on gave up (it catches), so "the account has no previews" and "we could not
 * reach them" arrive here looking identical — and treating the second as the first
 * would blank every box and wipe this device's copy because the network was down. An
 * account that genuinely has none has nothing to clear anyway.
 */
export function adoptPosters(all: Record<string, string>): void {
  if (!Object.keys(all).length) return
  const before = _posters.value
  _posters.value = { ...all }
  const account = currentUid()
  if (!account) return
  // Only what the device should hold AND what actually changed: a row it already has
  // or a widget some box asked about, whose image is not the one already stored.
  const changed: Record<string, string> = {}
  for (const [id, dataUrl] of Object.entries(all)) {
    if (!cacheable(id)) continue
    if (!_onDevice.has(id) && !_asked.has(id)) continue
    if (before[id] === dataUrl && _onDevice.has(id)) continue
    changed[id] = dataUrl
    _onDevice.add(id)
  }
  void writePosterCache(account, changed)
}

/** Account switch / sign-out: forget what is on screen and let the next prime re-read
 *  under the incoming account. The device cache is left alone — its rows are scoped by
 *  uid, so switching back stays warm and the new account never sees them. Removing an
 *  account takes its rows (clearPosterCacheFor); a device WIPE takes the lot. */
export function resetPosters(): void {
  _posters.value = {}
  _primed = null
  _primedUid = ''
  _onDevice = new Set()
  _asked.clear()
}

/** Test hook: reset the memo and empty both the map and the device cache. */
export async function __resetPosters(): Promise<void> {
  resetPosters()
  await clearPosterCache()
}
