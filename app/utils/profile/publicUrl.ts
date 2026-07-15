// Canonical public URL for a profile. The /<username> SSR page is served by the
// same worker at any bound origin; `publicProfileOrigin` (runtime config) pins
// share links + og:url to the canonical one (e.g. https://x.nexow.ai) once that
// custom domain is bound at deploy time. Empty config = current origin, and on
// the server (no window) the path-only form keeps links origin-relative.

export function publicProfilePath(username: string): string {
  return `/${username}`
}

export function publicProfileUrl(username: string): string {
  const configured = String(useRuntimeConfig().public.publicProfileOrigin || '').replace(/\/+$/, '')
  const origin = configured || (import.meta.client ? window.location.origin : '')
  return `${origin}${publicProfilePath(username)}`
}
