// "Open this URL" requests from the service worker to a window that is ALREADY running.
//
// Tapping a notification (a bot alert, a DM, Copilot finishing) used to make the worker
// call client.navigate(url) on the open window. That is a brand-new document load: the
// splash, a 25s+ cold boot, every widget sandbox rebuilt and all in-memory state gone —
// just to bring a window forward. And it fired almost every time, because the address
// bar of a live dashboard is never the payload URL: useDeepLinks keeps `?x=1&y=3` (and
// whichever panel is open) on it, so `client.url !== url` held for every click.
//
// Now the worker (public/sw-push.js) posts `{ type: OPEN_MESSAGE_TYPE, url }` and the page
// opens the target IN PLACE: a query on the dashboard goes through the deep-link engine
// (the same code a pasted link or the Back button reaches), a different page is an
// ordinary client-side navigation. The message carries a reply port; the worker only
// falls back to the old hard navigation when nothing answers — a tab left open across a
// deploy that predates this message.
//
// Pure on purpose: the worker cannot import this file (it is plain JS served verbatim),
// so it re-states OPEN_MESSAGE_TYPE and the reply shape; keep the two in step, exactly
// as app/native/pushContract.ts asks for the push payload.

/** Message `type` the worker posts to the window. */
export const OPEN_MESSAGE_TYPE = 'nexow:open'

/** A URL longer than this is not a link the app wrote. */
const MAX_URL_LENGTH = 2048

export type OpenPlan =
  /** Stay on the dashboard and apply these query keys through the deep-link engine. */
  | { kind: 'query'; query: Record<string, string> }
  /** Go to another page of the app by ordinary client-side navigation. */
  | { kind: 'route'; to: string }

/**
 * What the page should do with a requested URL, or null when it is not one of ours
 * (malformed, another origin) and must simply be ignored.
 *
 * `currentPath` is where the window is now: a request for `/…?query` only counts as
 * "apply in place" while the dashboard is what is showing — on a profile or docs page
 * the same request is a navigation back to it.
 */
export function planOpenRequest(raw: unknown, origin: string, currentPath: string): OpenPlan | null {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_URL_LENGTH) return null

  let url: URL
  try {
    url = new URL(raw, origin)
  } catch {
    return null
  }
  if (url.origin !== origin) return null

  if (url.pathname === '/' && currentPath === '/') {
    const query: Record<string, string> = {}
    url.searchParams.forEach((value, key) => {
      query[key] = value
    })
    return { kind: 'query', query }
  }

  return { kind: 'route', to: `${url.pathname}${url.search}${url.hash}` }
}
