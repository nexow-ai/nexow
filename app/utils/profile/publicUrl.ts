// Canonical public URL for a profile. The /<username> SSR page is served by the
// same worker at any bound origin; `publicProfileOrigin` (runtime config) pins
// share links + og:url to the canonical one (e.g. https://x.nexow.ai) once that
// custom domain is bound at deploy time. Empty config = current origin, and on
// the server (no window) the path-only form keeps links origin-relative.

export function publicProfilePath(username: string): string {
  return `/${username}`
}

/** Configured canonical origin, or '' when unset — guarded because callers run
 *  outside the Nuxt instance too (unhead resolves reactive useHead entries in a
 *  later tick during SSR, where useRuntimeConfig throws). */
export function publicShareOrigin(): string {
  try {
    return String(useRuntimeConfig().public.publicProfileOrigin || '').replace(/\/+$/, '')
  } catch {
    return ''
  }
}

export function publicProfileUrl(username: string): string {
  const origin = publicShareOrigin() || (import.meta.client ? window.location.origin : '')
  return `${origin}${publicProfilePath(username)}`
}

/** Deep-link into a public profile Boards tab (optionally a specific board). */
export function publicProfileBoardsUrl(username: string, boardId?: string | null): string {
  const base = publicProfileUrl(username)
  const params = new URLSearchParams({ tab: 'boards' })
  if (boardId) params.set('board', boardId)
  return `${base}?${params.toString()}`
}
