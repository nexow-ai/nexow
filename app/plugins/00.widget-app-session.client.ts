// Lets an installed widget mount without waiting on the network.
//
// @nuxtjs/supabase's plugin awaits getSession() before the app can mount. With an expired
// access token, which is every launch more than an hour after the last, that await is a token
// refresh, and offline it retries for up to 30 seconds. That would hold the on-device copy of
// the widget behind a stalled network call, which is exactly when it's most wanted.
//
// That await only happens while session state is empty, so a returning app seeds it with a
// placeholder and the plugin moves on. It has no token, so it authorises nothing and the page
// can't mistake it for a session. The auth client still initialises by itself, and its first
// event replaces the placeholder with the real session or with null.
//
// test/widgets/widgetAppSession.test.ts pins the state key. If a module upgrade renames it,
// this stops seeding and launches just get slower again.

import { adoptDeviceKey } from '~/devices/deviceIdentity'
import { isWidgetAppRoute } from '~/widgets/pwa/contract'
import { lastWidgetAppUser } from '~/widgets/pwa/payloadCache'

export default defineNuxtPlugin({
  name: 'nexow:widget-app-session',
  // Ahead of the module's enforce:'pre' plugin (-20), which is the one that would wait.
  order: -50,
  setup() {
    if (!isWidgetAppRoute(window.location.pathname)) return
    // A link from this same browser says which device this is. It has to land before anything
    // asks for the device key, because the first ask mints one (see adoptDeviceKey).
    const url = new URL(window.location.href)
    adoptDeviceKey(new URLSearchParams(url.hash.slice(1)).get('d') ?? url.searchParams.get('d'))

    if (!lastWidgetAppUser()) return
    const session = useState<unknown>('supabase_session', () => null)
    if (!session.value) session.value = { access_token: '', refresh_token: '', expires_in: 0, token_type: 'bearer' }
  }
})
