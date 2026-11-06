import { isDeviceKey } from '~/devices/deviceContract'
import { WIDGET_PWA_DEFAULT_ACCENT, shortAppName, cleanAppName, type WidgetPwaIdentity } from './identity'

/** Stable identity, independent of a widget's name, version, and install query. */
export function widgetAppPath(id: string): string {
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(id)) throw new Error('Invalid widget id')
  return `/widget-app/${encodeURIComponent(id)}/`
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
}

export function widgetAppManifest(id: string, title: string, options: WidgetAppManifestOptions = {}) {
  const path = widgetAppPath(id)
  const { pwa, launch, device, consent } = options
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
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
        ]
  }
}

export function isWidgetAppRoute(path: string): boolean {
  return path === '/widget-install' || path.startsWith('/widget-app/')
}

/** localStorage key for what the first frame of a launch paints, before any bundle runs.
 *  app/spa-loading-template.html reads the same key. */
export function widgetAppSplashKey(id: string): string {
  return `nexow-widget-app:${id}`
}
