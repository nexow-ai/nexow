// Sign-in for the desktop app (desktop/), through the system browser.
//
// Google refuses OAuth inside embedded browsers, and the desktop app is one (Qt
// WebEngine). So the app does not follow the provider's authorize URL itself: it opens
// it in the system browser, with Supabase's redirect_to pointed here:
//
//   /api/auth/desktop?port=<loopback port>&state=<nonce>&next=<path to return to>
//
// Supabase appends `code` (or `error`) and the browser lands on this route, which
// hands the result to the app's one-shot server on 127.0.0.1:<port>. The app then
// loads `<origin><next>?code=…` in its own window, where supabase-js finishes the PKCE
// exchange with the verifier it stored before leaving. A code that reaches anyone else
// is useless without that verifier, which never leaves the app's window.
//
// This route is the only new redirect target, so the Supabase redirect allowlist needs
// nothing beyond the app's own origin. It only ever redirects to 127.0.0.1.

const PORT_RE = /^\d{1,5}$/
const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/
const CODE_RE = /^[A-Za-z0-9_.-]{1,512}$/
const MAX_NEXT = 2048
const MAX_ERROR = 500

type Query = Record<string, unknown>

function one(query: Query, key: string): string | null {
  const value = query[key]
  if (Array.isArray(value)) return null
  return typeof value === 'string' ? value : null
}

/** The path to return to: same-origin and path-absolute ("/x", never "//host" or "/\host"). */
function safeNext(next: string | null): string {
  if (!next) return '/'
  if (next.length > MAX_NEXT || !next.startsWith('/') || next.startsWith('//')) return '/'
  if (/[\\\s]/.test(next)) return '/'
  return next
}

/**
 * The loopback URL to send the browser to, or null when the link is not a valid
 * desktop sign-in return (bad port or state, or neither a code nor an error).
 */
export function desktopAuthRedirect(query: Query): string | null {
  const port = one(query, 'port')
  const state = one(query, 'state')
  if (!port || !PORT_RE.test(port)) return null
  const portNumber = Number(port)
  if (portNumber < 1024 || portNumber > 65535) return null
  if (!state || !STATE_RE.test(state)) return null

  const params = new URLSearchParams({ state, next: safeNext(one(query, 'next')) })
  const code = one(query, 'code')
  const error = one(query, 'error')
  if (code && CODE_RE.test(code)) {
    params.set('code', code)
  } else if (error) {
    params.set('error', error.slice(0, MAX_ERROR))
    const description = one(query, 'error_description')
    if (description) params.set('error_description', description.slice(0, MAX_ERROR))
  } else {
    return null
  }
  return `http://127.0.0.1:${portNumber}/callback?${params.toString()}`
}
