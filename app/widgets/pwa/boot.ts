// What the boot path asks about installed widgets, in a leaf module of its own.
//
// app.vue and every entry plugin ask isWidgetAppRoute on the first visit of any page. Importing
// it from contract.ts would put manifests and identity parsing in the first-visit bundle, which
// has a size budget (perf-budget.json), for one string check. Same for who last opened a widget
// app: the session plugin reads it before mount, and payloadCache.ts brings IndexedDB with it.

/** localStorage key for who last signed in on the apps host. payloadCache.ts writes it. */
export const WIDGET_APP_LAST_USER_KEY = 'nexow-widget-app-user'

export function isWidgetAppRoute(path: string): boolean {
  return path === '/widget-install' || path.startsWith('/widget-app/')
}

/** Who last signed in on this host. Only ever an id: nothing here authorises anything. */
export function lastWidgetAppUser(): string | null {
  try {
    return localStorage.getItem(WIDGET_APP_LAST_USER_KEY)
  } catch {
    return null
  }
}
