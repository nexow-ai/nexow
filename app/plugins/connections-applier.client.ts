// Remote-apply hook for the 'connection' collection: when the replicator applies
// connection docs another device wrote (add / relabel / delete), re-read the
// reactive connections store so the catalog, header and widget runtimes update
// live. Registered from a plugin because the reload needs Nuxt context (useState)
// which the replicator deliberately doesn't have.
//
// The reload path (useConnections.reloadFromStorage) also resets the tab's vault
// cache, so credentials the other device just saved are re-fetched rather than
// served stale from this tab's map.

import { registerCollectionApplier } from '~/sync/replicator'

export default defineNuxtPlugin((nuxtApp) => {
  registerCollectionApplier('connection', () => {
    void nuxtApp.runWithContext(async () => {
      try {
        await useConnections().reloadFromStorage()
      } catch (err) {
        // A failed live re-read self-heals on the next list/boot.
        console.warn('[nexow] could not apply remote connection changes live', err)
      }
    })
  })
})
