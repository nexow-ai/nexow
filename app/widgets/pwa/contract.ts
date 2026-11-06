/** Stable identity, independent of a widget's name, version, and install query. */
export function widgetAppPath(id: string): string {
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(id)) throw new Error('Invalid widget id')
  return `/widget-app/${encodeURIComponent(id)}/`
}

/** Where the Home Screen icon is served: chosen icon, else last still, else Nexow's. */
export function widgetAppIconPath(id: string): string {
  return `${widgetAppPath(id)}icon`
}

export function widgetAppManifest(id: string, title: string, icon?: string | null, thumbnailType?: string | null) {
  const path = widgetAppPath(id)
  return {
    id: path,
    start_url: path,
    scope: path,
    name: title.slice(0, 80) || 'Nexow widget',
    short_name: title.slice(0, 32) || 'Widget',
    display: 'standalone',
    background_color: '#18181b',
    theme_color: '#18181b',
    icons: icon
      ? [{ src: icon, sizes: 'any', purpose: 'any' }]
      : thumbnailType
        ? [{ src: widgetAppIconPath(id), sizes: 'any', type: thumbnailType, purpose: 'any' }]
        : [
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

export function isWidgetAppRoute(path: string): boolean {
  return path === '/widget-install' || path.startsWith('/widget-app/')
}
