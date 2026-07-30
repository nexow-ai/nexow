// Bind the URL contract for the whole app: every panel, the dock's popups, the
// active workspace/screen and the open marketplace listing are readable from and
// writable to the query string.
//
//   /?marketplace                 /?connectors=binance        /?account=plans
//   /?w=Forex&screen=Oanda        /?market=<asset-id>         /?notifications
//
// The contract itself is app/deeplink/params.ts; the wiring is
// composables/ui-chrome/useDeepLinks.ts. This file only decides WHERE and WHEN it
// runs.
//
// WHERE: the dashboard route, where the chrome those keys address actually exists.
// The public pages (/community, /p/<id>, /<username>) have their own URLs and must
// never have panel state written into them.
//
// WHEN: `app:mounted`, not plugin time. The engine reads the workspace list, and
// touching that store before the app has booted would mint it from localStorage
// ahead of the account-restore plugins that decide WHOSE workspaces those are. One
// tick later everything it needs is standing up, and the link still lands before
// anyone can interact with the page.
//
// It replaced a one-shot `?panel=<id>` reader, whose form still works — readDeepLink
// folds it into the same result and the writer rewrites it into the bare key — and
// absorbed the separate `?signup` plugin, which was a second thing rewriting the
// same query string on the same route.
import { bindDeepLinks } from '~/composables/ui-chrome/useDeepLinks'

export default defineNuxtPlugin((nuxtApp) => {
  if (!import.meta.client) return

  const route = useRoute()
  const router = useRouter()
  if (route.path !== '/') return

  nuxtApp.hook('app:mounted', () => {
    // A DETACHED scope: these watchers live as long as the app does, and a plugin
    // has no component scope to hang them on — one that died with a component
    // would silently stop mirroring the URL.
    nuxtApp.runWithContext(() => {
      effectScope(true).run(() => {
        bindDeepLinks(route, router)
      })
    })
  })
})
