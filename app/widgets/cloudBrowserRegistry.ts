// Which web widgets on this device have a cloud browser, and how to reach each one.
//
// A widget's cloud browser lives inside its MediaEmbed component (the session id is private
// to useCloudBrowser, and opening one goes through the widget's own gates: sign-in, plan,
// the user's Browserbase key). The Copilot's web_widget tool needs to find that browser by
// WIDGET ID and ask it to open, so each mounted embed registers a small handle here and
// removes it when it unmounts. A leaf module on purpose — plain state, no store imports.

export interface CloudBrowserHandle {
  /** The live Browserbase session id; '' while the browser is closed or opening. */
  sessionId: () => string
  /** The user's own Browserbase key, in the body shape the embed routes take. */
  keyBody: () => Record<string, unknown>
  /** Open the widget's cloud browser through the widget's own access gates. A no-op
   *  while it is already open or opening. */
  open: () => Promise<void>
  /** Someone is using the browser (the Copilot driving it counts): hold off the idle pause. */
  touch: () => void
  /** The tab this widget shows in its session ('' when unknown) — what the drive acts on. */
  pageId: () => string
  /** Why the last open failed, in the widget's own words ('' when it did not fail). */
  lastError: () => string
}

const handles = new Map<string, CloudBrowserHandle>()

/** Register a widget's handle; returns the function that removes it (only if still ITS handle). */
export function registerCloudBrowser(widgetId: string, handle: CloudBrowserHandle): () => void {
  handles.set(widgetId, handle)
  return () => {
    if (handles.get(widgetId) === handle) handles.delete(widgetId)
  }
}

export function cloudBrowserFor(widgetId: string): CloudBrowserHandle | null {
  return handles.get(widgetId) ?? null
}

// ---- tab groups: one browser, several widgets ----------------------------------------
//
// A link that opens a new tab inside a web widget becomes a widget of its own, showing
// that tab of the SAME Browserbase session: one browser, one bill, the same sign-ins.
// The widgets that share a browser are a GROUP, named by the widget that opened it (the
// root). Every widget is its own root until a tab makes it a member.

const GROUP_KEY = (widgetId: string) => `nexow-web-group:${widgetId}`

/** The group a widget's browser belongs to: its root's id, or its own. */
export function groupOf(widgetId: string): string {
  try {
    return localStorage.getItem(GROUP_KEY(widgetId)) || widgetId
  } catch {
    return widgetId
  }
}

export function setGroup(widgetId: string, group: string): void {
  try {
    localStorage.setItem(GROUP_KEY(widgetId), group)
  } catch {
    // ponytail: without storage a tab widget opens its own session after a reload
    // (still the opener's sign-ins, server-side) — it just stops sharing the browser.
  }
}

/** A group's running browser, on this device. */
export interface LiveGroupSession {
  sessionId: string
  /** widget id → the tab it shows. Kept for widgets that let go, so the release notes
   *  every tab's last page and the poll never mistakes a known tab for a new one. */
  pages: Map<string, string>
  /** The widgets on screen in it right now. The session is released with the last. */
  holders: Set<string>
  /** Opens in flight for this group: a poll meanwhile would see their tabs as new. */
  joining: number
}

export const liveByGroup = new Map<string, LiveGroupSession>()
/** The group's first open, while it runs: every other member waits, then joins it. */
export const groupOpening = new Map<string, Promise<void>>()

/** A widget made from a tab, before it mounts: the tab it is to show, and its opener. */
export interface PendingJoin {
  sessionId: string
  pageId: string
  parentWidgetId: string
}
export const pendingJoin = new Map<string, PendingJoin>()
/** When each tab widget was made — a tab that closes itself soon after (an OAuth
 *  popup) takes its widget with it. */
export const spawnedAt = new Map<string, number>()
