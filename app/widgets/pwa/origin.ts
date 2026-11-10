// Where installed widgets run.
//
// An installed widget lives on a sibling host of the app (x.nexow.ai → apps.nexow.ai),
// served by the same Worker. It cannot stay under x.nexow.ai: Nexow's own PWA has scope
// '/', and browsers do not fire `beforeinstallprompt` for an app nested inside an installed
// outer app — so the people most likely to want this would get no one-click install.
//
// Hosts with no sibling (workers.dev, previews, plain localhost) map to themselves, and the
// feature runs on the one origin. `x.localhost` / `apps.localhost` exercise the real
// two-host flow locally, because browsers resolve *.localhost and treat it as secure.
//
// Pure and derived from the host rather than from public runtimeConfig: `ssr:false` routes
// inline that config at build time, which is empty on Workers.
//
// app/spa-loading-template.html repeats WIDGET_APP_HOST_RE, because it runs before any
// bundle. test/widgets/widgetPwaOrigin.test.ts keeps the two in step.

export const WIDGET_APP_HOST_RE = /^(x|apps)(-dev|-stg)?\.(nexow\.ai|localhost)$/

function parts(hostname: string): { role: string; env: string; parent: string } | null {
  const match = WIDGET_APP_HOST_RE.exec(hostname.toLowerCase())
  return match ? { role: match[1]!, env: match[2] ?? '', parent: match[3]! } : null
}

/** The apps host itself, as opposed to the main app. */
export function isWidgetAppHost(hostname: string): boolean {
  return parts(hostname)?.role === 'apps'
}

export function widgetAppHostname(hostname: string): string {
  const host = parts(hostname)
  return host ? `apps${host.env}.${host.parent}` : hostname
}

export function mainAppHostname(hostname: string): string {
  const host = parts(hostname)
  return host ? `x${host.env}.${host.parent}` : hostname
}

/** Both names of this deployment, for checks that mean "is this URL us?". A host with no
 *  sibling answers with itself alone. */
export function firstPartyHostnames(hostname: string): string[] {
  return [...new Set([hostname.toLowerCase(), widgetAppHostname(hostname).toLowerCase(), mainAppHostname(hostname).toLowerCase()])]
}

function withHostname(origin: string, hostname: string): string {
  const url = new URL(origin)
  url.hostname = hostname
  return url.origin
}

export function widgetAppOrigin(origin: string): string {
  return withHostname(origin, widgetAppHostname(new URL(origin).hostname))
}

export function mainAppOrigin(origin: string): string {
  return withHostname(origin, mainAppHostname(new URL(origin).hostname))
}

/** Which requests the apps host hands back to the main app. Only pages: APIs, build assets
 *  and public files are served on either host, and a widget's own backend routes
 *  (/<user>/api, /<user>/apps) must not bounce, because a redirect loses a POST body. */
export function appsHostRedirectsPath(path: string): boolean {
  if (path === '/widget-install' || path === '/widget-app' || path.startsWith('/widget-app/')) return false
  if (path.startsWith('/api/') || path.startsWith('/_') || path.startsWith('/.well-known/')) return false
  if (/^\/[^/]+\/(api|apps)(\/|$)/.test(path)) return false
  return !/\.[a-z0-9]+$/i.test(path)
}

/**
 * Which requests the main app hands over to the apps host. Not /widget-install: its widget id is
 * in the fragment, which the server never sees, and the page first hands over a session this
 * browser has here (app/widgets/pwa/installEntry.ts), then moves on by itself.
 */
export function mainHostRedirectsPath(path: string): boolean {
  return path.startsWith('/widget-app/')
}
