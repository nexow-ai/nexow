// "Is the account's deferred half in memory yet?" — and, if not, get it.
//
// The boot pull is split in two: the docs the first frame reads, and the ones it does
// not (previews, usage, notices, assistant transcripts — and, since they dominate the
// payload, every widget VERSION and CHAT message beyond the one version each widget is
// actually running). See DEFERRED_HYDRATION_COLLECTIONS.
//
// That makes "the cache does not have it" ambiguous for the length of one pull, and
// several callers must not act on the ambiguous answer: deleting a widget whose child
// docs are absent leaves orphan rows that resurrect it, and reading "the whole record"
// would return a one-entry version history. They wait on this.
//
// WHY IT PULLS RATHER THAN JUST WAITING. A gate that only a second call can open is a
// deadlock waiting for someone to forget the pairing — and the pairing lives in four
// places (boot, two account-switch paths, privacy-mode deactivation). Waiting here
// STARTS the pull if it has not started, so a missed call costs a round trip, never a
// hang. `hydrateDeferredCollections` is idempotent and returns the in-flight promise,
// so concurrent waiters share one pull.
//
// WHY ITS OWN MODULE, and not a function on the replicator: the widget store
// (~/sync/cloudDb) is what needs the gate, and the replicator imports the layout sync,
// which imports useDashboards, which reaches most of the app's composables. An import
// edge from the store to the replicator therefore drags the entire client graph into
// every program that touches the store — including the Nitro server's, which typechecks
// without the DOM lib and bundles what it imports. A leaf module that holds a
// registered function instead of importing one cannot do that to anyone.
//
// Defaults to OPEN: privacy mode, unit tests and any boot that never split its pull
// have nothing to wait for.

let _armed = false
let _hydrator: (() => Promise<void>) | null = null

/** The replicator registers its deferred pull here at module load. */
export function setDeferredHydrator(fn: () => Promise<void>): void {
  _hydrator = fn
}

/** The replicator, once a hydration has actually held collections back. */
export function armDeferredHydration(): void {
  _armed = true
}

/** The replicator, once the deferred pull has landed — or given up. Both are "stop
 *  waiting": a caller blocked on a pull that will never arrive is worse than one
 *  acting on the cache it has. */
export function releaseDeferredHydration(): void {
  _armed = false
}

/**
 * Resolves when the deferred collections are in the cache — kicking off the pull if
 * nothing has yet. A no-op (already-resolved) when there is no deferred half.
 */
export async function whenDeferredHydrated(): Promise<void> {
  if (!_armed || !_hydrator) return
  try {
    await _hydrator()
  } catch {
    // The pull retries on its own backoff and gives up loudly; a caller waiting on it
    // degrades to reading the cache it has rather than failing.
  }
}

/** True while a deferred half is outstanding. */
export function deferredHydrationPending(): boolean {
  return _armed
}

/** Test hook: open the gate between cases. */
export function __resetHydrationGate(): void {
  _armed = false
}
