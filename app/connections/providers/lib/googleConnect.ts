// Client side of the SERVER-OWNED Google flow shared by the Gmail and Google
// Calendar Fast Connectors. The popup opens /api/google/connect (same origin, so
// the session cookie rides along); the server exchanges the code and stores the
// tokens encrypted; /oauth/google reports the outcome here over a BroadcastChannel.
// No code, token or secret ever reaches the browser.

export const GOOGLE_OAUTH_CHANNEL = 'nexow:google'

/** Mirrors GoogleService in server/utils/googleOAuth.ts (one consent scope set each). */
export type GoogleFastService =
  | 'calendar'
  | 'gmail'
  | 'docs'
  | 'slides'
  | 'tasks'
  | 'contacts'
  | 'youtube'
  | 'analytics'
  | 'search_console'

export type GoogleStatus = {
  connected: boolean
  email: string | null
} & Record<GoogleFastService, boolean>

interface GooglePopupWindow {
  closed: boolean
  close: () => void
}

interface GoogleGlobals {
  open: (url?: string, target?: string, features?: string) => GooglePopupWindow | null
}

/** Open the consent popup and resolve with the outcome. Rejects with a readable
 *  message when the popup is blocked/closed, consent was refused or incomplete
 *  (`scopes`), or nothing arrives within `timeoutMs`. */
export function connectGoogle(service: GoogleFastService, timeoutMs = 180_000): Promise<void> {
  if (!import.meta.client) return Promise.reject(new Error('Google sign-in runs in the browser only'))
  const page = globalThis as unknown as GoogleGlobals
  return new Promise((resolve, reject) => {
    const channel = new BroadcastChannel(GOOGLE_OAUTH_CHANNEL)
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let poll: ReturnType<typeof setInterval> | undefined
    const finish = (fn: () => void) => {
      if (done) return
      done = true
      channel.close()
      clearTimeout(timer)
      clearInterval(poll)
      fn()
    }
    const popup = page.open(`/api/google/connect?service=${service}`, 'nexow-google', 'popup,width=520,height=720')
    if (!popup) {
      finish(() => reject(new Error('The sign-in window was blocked — allow pop-ups and try again')))
      return
    }
    channel.onmessage = (e: MessageEvent<{ result?: string; service?: string }>) => {
      const { result } = e.data ?? {}
      if (result === 'connected') finish(resolve)
      else if (result === 'scopes') {
        finish(() => reject(new Error('Some permissions were not granted — tick every box to connect')))
      } else finish(() => reject(new Error('Google sign-in failed — try again')))
    }
    // The popup closing without a message means the user backed out.
    poll = setInterval(() => {
      if (popup.closed) setTimeout(() => finish(() => reject(new Error('Google sign-in was cancelled'))), 800)
    }, 500)
    timer = setTimeout(() => {
      popup.close()
      finish(() => reject(new Error('Google sign-in timed out')))
    }, timeoutMs)
  })
}

export async function fetchGoogleStatus(): Promise<GoogleStatus> {
  return await $fetch<GoogleStatus>('/api/google/status')
}

export async function disconnectGoogle(): Promise<void> {
  await $fetch('/api/google/disconnect', { method: 'POST' })
}
