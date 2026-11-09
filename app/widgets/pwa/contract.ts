import { isDeviceKey } from '~/devices/deviceContract'
import { WIDGET_PWA_DEFAULT_ACCENT, shortAppName, cleanAppName, type WidgetPwaIdentity } from './identity'

/** Stable identity, independent of a widget's name, version, and install query. */
export function widgetAppPath(id: string): string {
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(id)) throw new Error('Invalid widget id')
  return `/widget-app/${encodeURIComponent(id)}/`
}

/** Where the Home Screen icon is served: chosen icon, else last still, else Nexow's.
 *  The mobile install path and the install page read it. See server/routes/widget-app/[id]/icon.get.ts. */
export function widgetAppIconPath(id: string): string {
  return `${widgetAppPath(id)}icon`
}

/**
 * A one-time sign-in link to a widget's install page on the apps host. The ticket rides in the
 * fragment, so it never reaches a server log or a Referer. Consent travels too, because this
 * person already answered it on the main host. The device key goes only on a link for this
 * same browser: a real other device has to be announced as one.
 */
export function widgetAppLinkUrl(
  appsOrigin: string,
  widgetId: string,
  ticket: string,
  extras: { consent?: boolean; device?: string | null } = {}
): string {
  const device = isDeviceKey(extras.device) ? `&d=${extras.device}` : ''
  return `${appsOrigin}${widgetAppPath(widgetId)}?install=1#t=${ticket}${extras.consent ? '&c=1' : ''}${device}`
}

/** A launch ticket's shape, checked before it is echoed into a manifest. */
export const WIDGET_APP_TICKET_RE = /^[A-Za-z0-9_-]{32,128}$/

export interface WidgetAppManifestOptions {
  pwa?: WidgetPwaIdentity | null
  /**
   * The one-time launch ticket for iOS, whose Home Screen apps do not share Safari's
   * session. It only ever goes into `start_url`, never `id`, so the app's identity does
   * not depend on it. A launch after it is spent simply falls through to the session.
   */
  launch?: string | null
  /** This browser's device key, so that same first launch isn't announced as a new device. */
  device?: string | null
  /** The cookie question was already answered here, so that launch doesn't open under it. */
  consent?: boolean
  /**
   * Only read without `pwa`, for a widget nobody has drawn icons for yet (it reached the apps
   * host from the mobile app, and the page hasn't finished drawing them): the icon chosen on the
   * phone, else the widget's last still, the picture the mobile grid shows. Listed ahead of the
   * Nexow icons, which stay so the manifest always has the PNG sizes Chrome asks for.
   */
  fallbackIcon?: { src: string; type?: string } | null
}

export function widgetAppManifest(id: string, title: string, options: WidgetAppManifestOptions = {}) {
  const path = widgetAppPath(id)
  const { pwa, launch, device, consent, fallbackIcon } = options
  const launchable = !!launch && WIDGET_APP_TICKET_RE.test(launch)
  const name = pwa?.name || cleanAppName(title) || 'Nexow widget'
  const accent = pwa?.accent ?? WIDGET_PWA_DEFAULT_ACCENT
  return {
    id: path,
    start_url: launchable ? `${path}?launch=${launch}${isDeviceKey(device) ? `&d=${device}` : ''}${consent ? '&c=1' : ''}` : path,
    scope: path,
    name,
    short_name: pwa?.shortName || shortAppName(name) || 'Widget',
    display: 'standalone',
    orientation: 'any',
    background_color: accent,
    theme_color: accent,
    icons: pwa
      ? [
          { src: pwa.icons.any192, sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: pwa.icons.any512, sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: pwa.icons.maskable512, sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      : [
          ...(fallbackIcon ? [{ src: fallbackIcon.src, sizes: 'any', ...(fallbackIcon.type ? { type: fallbackIcon.type } : {}), purpose: 'any' }] : []),
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
        ]
  }
}

/**
 * The install entry carries the widget id in the fragment (`/widget-install#widget=<id>`):
 * workbox matches navigations on pathname + search, so a query string would slip
 * past the single-segment denylist of every dashboard worker already installed and
 * boot that worker's cached — possibly older — shell, which may not know this route.
 * `?widget=` stays accepted for links minted before the switch.
 */
export function widgetInstallId(hash: string, query: unknown): string {
  const fromHash = new URLSearchParams(hash.replace(/^#/, '')).get('widget')
  if (fromHash) return fromHash
  return typeof query === 'string' ? query : ''
}

export { isWidgetAppRoute } from './boot'

/** localStorage key for what the first frame of a launch paints, before any bundle runs.
 *  app/spa-loading-template.html reads the same key. */
export function widgetAppSplashKey(id: string): string {
  return `nexow-widget-app:${id}`
}
