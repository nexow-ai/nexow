// GET /api/auth/desktop — where the system browser lands after a desktop-app sign-in.
// Hands the provider's code to the app's loopback server; see server/utils/desktopAuth.ts.
// Under /api/ on purpose: the PWA service worker serves its cached shell for any other
// navigation (a client-side 404 here), and /api/ is in every installed worker's denylist.

import { desktopAuthRedirect } from '../../utils/desktopAuth'

export default defineEventHandler((event) => {
  setResponseHeaders(event, {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer'
  })
  const target = desktopAuthRedirect(getQuery(event))
  if (!target) {
    setResponseStatus(event, 400)
    setResponseHeader(event, 'Content-Type', 'text/plain; charset=utf-8')
    return 'This sign-in link is not valid. Start signing in again from the Nexow desktop app.'
  }
  return sendRedirect(event, target, 302)
})
