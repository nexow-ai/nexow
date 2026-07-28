// Remote-apply hook for the 'connection' collection, and the one place that knows how
// to re-read everything holding vault plaintext.
//
// When the replicator applies connection docs another device wrote (add / relabel /
// delete), the reactive connections store is re-read so the catalog, header and widget
// runtimes update live. Registered from a plugin because the reload needs Nuxt context
// (useState), which the replicator and the vault cache deliberately don't have.
//
// The metadata doc carries NO credentials, so a newly-added connection would list with
// an empty credentials map until this tab re-reads the vault. syncVaultNow() is what
// fetches it — a refresh, never a cache RESET (a reset empties the map for the whole
// round trip, and every already-connected venue would momentarily read as
// credential-less). It also owns the retry: a dropped refresh used to leave the new
// connection permanently flagged `credentialsUnavailable`, because the marker that
// triggered it had already been consumed and nothing ever asked again.
//
// Both remote signals — a 'connection' doc and the 'meta/vault-rev' marker (see the
// 'meta' applier in supabase-auth.client.ts) — funnel into the same function, so a
// batch carrying both costs one request.

import { registerCollectionApplier } from '~/sync/replicator'
import { registerVaultConsumersReload, syncVaultNow } from '~/sync/vaultCache'

export default defineNuxtPlugin((nuxtApp) => {
  // What "the vault moved" means for the UI: connection credentials and the BYOK key
  // are the two consumers holding plaintext. Both are told the cache already refreshed
  // (`keepSecretsCache`), so neither drops it for another round trip.
  registerVaultConsumersReload(() =>
    nuxtApp.runWithContext(async () => {
      useApiKey().reloadFromStorage({ keepSecretsCache: true })
      await useConnections().reloadFromStorage({ keepSecretsCache: true })
    })
  )

  registerCollectionApplier('connection', () => {
    void syncVaultNow()
  })
})
