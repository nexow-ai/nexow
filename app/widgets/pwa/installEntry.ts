// Where /widget-install sends the browser next.
//
// nexow-mobile opens /widget-install#widget=<id> on the main host. The widget installs and runs
// on the apps host, where this browser has no session yet, because cookies are per host. When
// the browser is already signed in here, a same-device sign-in link carries that session across,
// so nobody signs in twice. The id is in the fragment, which never reaches the server, so this
// page is the only place it can happen.
//
// Anything that stops the link (signed out, a different account than the widget's owner, a
// second factor still owed, offline) falls through to the apps host's own sign-in. That's where
// the browser would have gone before the link existed.

import { widgetAppLinkUrl, widgetAppPath } from './contract'
import { widgetAppOrigin } from './origin'

export interface WidgetInstallHandoff {
  /** window.location.origin */
  origin: string
  /** window.location.hash: whatever else the link carried. */
  hash: string
  signedIn: () => Promise<boolean>
  /** A same-device ticket for this widget; throws when the server refuses one. */
  mintTicket: (widgetId: string) => Promise<string>
  consent: boolean
  /** Read only once a link is minted, so a signed-out visit never creates a device key. */
  device: () => string | null
}

/** The URL to leave for, or null when this already is the apps host and the page carries on. */
export async function widgetInstallHandoff(widgetId: string, context: WidgetInstallHandoff): Promise<string | null> {
  widgetAppPath(widgetId)
  const apps = widgetAppOrigin(context.origin)
  if (apps === context.origin) return null
  try {
    if (await context.signedIn()) {
      const ticket = await context.mintTicket(widgetId)
      return widgetAppLinkUrl(apps, widgetId, ticket, { consent: context.consent, device: context.device() })
    }
  } catch {
    // Signing in on the apps host still works.
  }
  const rest = new URLSearchParams(context.hash.replace(/^#/, ''))
  rest.set('widget', widgetId)
  if (context.consent) rest.set('c', '1')
  return `${apps}/widget-install#${rest}`
}
