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
