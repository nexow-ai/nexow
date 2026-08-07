// Shared helper for the guided OAuth connect flow (currently Strava). The
// connect form opens the venue's consent page in a POPUP; the venue redirects to
// our same-origin landing page at /oauth/<venue> with a one-time ?code=, which
// hands it back here over a BroadcastChannel and closes itself. The code is then
// exchanged SERVER-SIDE by the venue's proxy route — no long-lived secret is
// minted in, or ever passes through, browser-visible URLs.
//
// Same shape as pairWallet: a provider that implements `authorizeOAuth` gets an
// "Authorize with <venue>" button in the connect form (see VenueDetail).

/** The same-origin channel the /oauth/<venue> landing page reports back on. */
export const OAUTH_CHANNEL = 'nexow:oauth'

/** What the landing page posts: the venue id it landed for, the anti-forgery
 *  state echoed by the venue, and either the one-time code or the denial error. */
export interface OAuthCallbackMessage {
  venue?: string
  state?: string
  code?: string
  error?: string
}

// The pieces of the browser page this helper touches, locally typed so the file
// also compiles under the server tsconfig (same approach as injectedWallets —
// no `window` global here).
interface OAuthPopupWindow {
  closed: boolean
  close: () => void
}

interface OAuthPageGlobals {
  location: { origin: string }
  open: (url?: string, target?: string, features?: string) => OAuthPopupWindow | null
}

function pageGlobals(): OAuthPageGlobals | null {
  return import.meta.client ? (globalThis as unknown as OAuthPageGlobals) : null
}

/** The redirect_uri a venue must send the user back to — our landing page. The
 *  venue's app settings must whitelist this host (e.g. Strava's "Authorization
 *  Callback Domain"). */
export function oauthRedirectUri(venue: string): string {
  const page = pageGlobals()
  if (!page) throw new Error('OAuth authorization runs in the browser only')
  return `${page.location.origin}/oauth/${venue}`
}

/**
 * Open the venue's consent page and resolve with the one-time authorization
 * code. Rejects with a human-readable message when the popup is blocked, the
 * user closes it without approving, access is denied, or nothing arrives within
 * `timeoutMs`. Messages for other venues or with a stale `state` are ignored.
 */
export function openOAuthPopup(opts: {
  venue: string
  url: string
  state: string
  timeoutMs?: number
}): Promise<string> {
  const { venue, url, state, timeoutMs = 5 * 60_000 } = opts
  return new Promise<string>((resolve, reject) => {
    let channel: BroadcastChannel
    try {
      channel = new BroadcastChannel(OAUTH_CHANNEL)
    } catch {
      reject(new Error('This browser cannot complete the authorization popup flow'))
      return
    }

    const page = pageGlobals()
    const popup = page?.open(url, `nexow-oauth-${venue}`, 'popup,width=600,height=760')
    if (!popup) {
      channel.close()
      reject(new Error('The authorization popup was blocked — allow popups for this site and try again'))
      return
    }

    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      clearInterval(closedPoll)
      channel.close()
    }
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      try {
        popup.close()
      } catch {
        // The popup may already be closed (the landing page closes itself).
      }
      fn()
    }

    const timer = setTimeout(
      () => settle(() => reject(new Error('Authorization timed out — try again'))),
      timeoutMs
    )

    // The landing page posts, then closes ITSELF — so on close, give its message
    // a beat to arrive before concluding the user abandoned the popup.
    const closedPoll = setInterval(() => {
      if (!popup.closed) return
      clearInterval(closedPoll)
      setTimeout(
        () => settle(() => reject(new Error('The authorization window was closed before approval'))),
        400
      )
    }, 500)

    channel.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as OAuthCallbackMessage
      if (!msg || msg.venue !== venue) return
      if (state && msg.state !== state) return
      settle(() => {
        if (msg.code) resolve(msg.code)
        else {
          reject(
            new Error(
              msg.error
                ? `Authorization was denied (${msg.error})`
                : 'Authorization failed — the venue returned no code'
            )
          )
        }
      })
    }
  })
}
