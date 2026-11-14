// This device's copy of the shared "sites that refuse to be framed" list.
//
// The list itself lives server-side (web_embed_sites, see
// server/utils/webBrowserMemory.ts) and answers /api/embeds/web/check. That answer
// still takes a round trip, and in that time an <iframe> would already be mounted and
// painting the browser's own "refused to connect" page. So every host the server
// calls `blocked` is noted here too, and MediaEmbed reads this SYNCHRONOUSLY when a
// widget points at a page: a known-blocked host goes straight to the cloud browser
// and never mounts the iframe at all. The live check still runs and corrects this
// copy, so a host that starts framing (or turns out `mixed`) is dropped again.
//
// Hosts only — the same thing the server already holds. Best-effort storage: a
// private window or blocked storage just means every check is a live one.

const STORAGE_KEY = 'nexow-known-blocked-sites'
/** Most-recent-first; the oldest fall off. Plenty for one person's sites. */
const MAX_HOSTS = 300

export type HostVerdict = 'blocked' | 'framable' | 'mixed'

let memory: string[] | null = null

function load(): string[] {
  if (memory) return memory
  memory = []
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (Array.isArray(parsed)) memory = parsed.filter((h): h is string => typeof h === 'string').slice(0, MAX_HOSTS)
  } catch {
    // Unreadable or unavailable storage: start empty.
  }
  return memory
}

function save(hosts: string[]): void {
  memory = hosts
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(hosts))
  } catch {
    // Quota, private mode, disabled storage — the in-memory copy still works.
  }
}

/** The host a page URL lives on, lower-cased; null for anything that isn't a URL. */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase() || null
  } catch {
    return null
  }
}

/** True when the shared list has told this device that `url`'s host refuses framing. */
export function isKnownBlocked(url: string): boolean {
  const host = hostOf(url)
  return !!host && load().includes(host)
}

/** Record what /api/embeds/web/check said about a host. Only `blocked` is kept; any
 *  other answer removes the host. */
export function rememberHostVerdict(url: string, verdict: HostVerdict | undefined): void {
  const host = hostOf(url)
  if (!host || !verdict) return
  const hosts = load()
  const without = hosts.filter((h) => h !== host)
  if (verdict === 'blocked') {
    if (hosts[0] === host) return
    save([host, ...without].slice(0, MAX_HOSTS))
  } else if (without.length !== hosts.length) {
    save(without)
  }
}

/** Test seam: forget the in-memory copy so the next read goes back to storage. */
export function resetKnownBlockedSitesForTests(): void {
  memory = null
}
