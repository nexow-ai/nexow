// Remote-apply hook for the 'connection' collection: when the replicator applies
// connection docs another device wrote (add / relabel / delete), re-read the
// reactive connections store so the catalog, header and widget runtimes update
// live. Registered from a plugin because the reload needs Nuxt context (useState)
// which the replicator deliberately doesn't have.
//
// The metadata doc carries NO credentials, so a newly-added connection would list
// with an empty credentials map until this tab re-reads the vault. The refresh
// below is what fetches it. It is deliberately a refresh and not a cache RESET:
// a reset empties the map for the whole round trip, and every already-connected
// venue would momentarily read as credential-less. refreshVaultCache is
// single-flight, so this and the vault-marker path (see the 'meta' applier in
// supabase-auth.client.ts) share one request when both fire on the same batch.

import { registerCollectionApplier } from '~/sync/replicator'
import { refreshVaultCache } from '~/sync/vaultCache'

export default defineNuxtPlugin((nuxtApp) => {
  registerCollectionApplier('connection', () => {
    void nuxtApp.runWithContext(async () => {
      try {
        await refreshVaultCache()
      } catch (err) {
        // Keep going with the stale-but-working cache: the metadata change (a
        // relabel, a delete) still deserves to land, and credentials re-fetch on
        // the next marker or boot.
        console.warn('[nexow] could not refresh the vault for remote connection changes', err)
      }
      try {
        await useConnections().reloadFromStorage({ keepSecretsCache: true })
      } catch (err) {
        // A failed live re-read self-heals on the next list/boot.
        console.warn('[nexow] could not apply remote connection changes live', err)
      }
    })
  })
})
