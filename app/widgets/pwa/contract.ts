/** Stable identity, independent of a widget's name, version, and install query. */
export function widgetAppPath(id: string): string {
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(id)) throw new Error('Invalid widget id')
  return `/widget-app/${encodeURIComponent(id)}/`
}

export function widgetAppManifest(id: string, title: string, icon?: string | null) {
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
      : [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
        ]
  }
}

export function isWidgetAppRoute(path: string): boolean {
  return path === '/widget-install' || path.startsWith('/widget-app/')
}
