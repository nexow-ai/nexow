// Recovering a tab that runs an older build than the one deployed.
//
// The app shell is client-routed, and the service worker answers every app
// navigation with its precached '/' (workbox navigateFallback). So after a
// deploy that adds a route — /ws/<id> was one — a tab or an installed PWA still
// on the previous build opens that link with the OLD router, which has never
// heard of the path, and shows Nuxt's "Page not found". Reloading alone does not
// help while the old worker is in control: it serves the same old shell again.
//
// The rule, kept here as pure functions so it can be tested without a browser:
//
//   * only a 404 is a candidate — a real error is a real error;
//   * only when the deployed build (/_nuxt/builds/latest.json, Nuxt's app
//     manifest) differs from the running one — a typo on the current build
//     stays a 404;
//   * at most once per path and deployed build, remembered in sessionStorage —
//     if the reload did not help, the 404 is the answer, not a loop. Without
//     sessionStorage there is no memory, so there is no reload either.

/** sessionStorage key holding the last `<path>|<build>` a reload was tried for. */
export const STALE_BUILD_RELOAD_KEY = 'nexow-stale-build-reload'

/** True for a Nuxt/H3 error that means "no such page". */
export function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { statusCode?: unknown, status?: unknown }
  return e.statusCode === 404 || e.status === 404
}

export function staleBuildMarker(path: string, latestBuildId: string): string {
  return `${path}|${latestBuildId}`
}

/**
 * Should this 404 reload the page?
 *
 * [current] is the running build's id (runtimeConfig.app.buildId), [latest] the
 * deployed one, [previous] the marker of the last reload tried in this tab
 * (null when there was none, undefined when storage is unavailable).
 */
export function shouldReloadForStaleBuild(input: {
  current: string | null | undefined
  latest: string | null | undefined
  path: string
  previous: string | null | undefined
}): boolean {
  const { current, latest, path, previous } = input
  if (!current || !latest || current === 'dev') return false
  if (current === latest) return false
  // No storage, no memory of having tried: a reload could repeat forever.
  if (previous === undefined) return false
  return previous !== staleBuildMarker(path, latest)
}

/** The deployed build id, or null when it cannot be read (dev, offline, an
 *  app manifest that is not served). */
export async function fetchLatestBuildId(
  url: string,
  fetcher: typeof fetch = fetch
): Promise<string | null> {
  try {
    const res = await fetcher(`${url}?${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return null
    const meta = await res.json() as { id?: unknown } | null
    return typeof meta?.id === 'string' && meta.id ? meta.id : null
  } catch {
    return null
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Resolves once `worker` reaches a settled state, or after `ms`. */
function settled(worker: ServiceWorker, ms: number): Promise<void> {
  if (worker.state === 'installed' || worker.state === 'activated' || worker.state === 'redundant') {
    return Promise.resolve()
  }
  return Promise.race([
    new Promise<void>((resolve) => {
      const onChange = () => {
        if (worker.state === 'installing') return
        worker.removeEventListener('statechange', onChange)
        resolve()
      }
      worker.addEventListener('statechange', onChange)
    }),
    wait(ms)
  ])
}

/**
 * Put the newest service worker in charge, so the reload that follows is served
 * the new shell rather than the precached old one. Best effort and bounded: it
 * asks the registration for an update, waits for the new worker to finish
 * installing, tells it to skip waiting (the message workbox's generated worker
 * listens for in 'prompt' mode), and waits for it to take control. Any step
 * that does not happen in time is simply skipped — the reload goes ahead.
 */
export async function activateNewestServiceWorker(
  container: ServiceWorkerContainer | undefined,
  timeoutMs = 15000
): Promise<void> {
  if (!container?.controller) return
  let reg: ServiceWorkerRegistration | undefined
  try {
    reg = await container.getRegistration()
  } catch {
    return
  }
  if (!reg) return
  if (!reg.waiting) {
    await Promise.race([reg.update().catch(() => {}), wait(timeoutMs)])
    if (reg.installing) await settled(reg.installing, timeoutMs)
  }
  const waiting = reg.waiting
  if (!waiting) return
  const controlled = new Promise<void>((resolve) => {
    container.addEventListener('controllerchange', () => resolve(), { once: true })
  })
  waiting.postMessage({ type: 'SKIP_WAITING' })
  await Promise.race([controlled, wait(5000)])
}
