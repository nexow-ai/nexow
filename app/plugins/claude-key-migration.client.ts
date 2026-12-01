// One-time move: the Claude key that used to live apart from every other key (the old
// private-mode `anthropic` secret) becomes an ordinary Anthropic connection in
// Connectors → AI, where its models then show up in every model selector.
//
// Runs whenever the app is ready; a no-op once the secret is gone.

import { watch } from 'vue'
import { useAppBoot } from '~/composables/account/useAppBoot'
import { AddConnectionError, useConnections } from '~/composables/connections/useConnections'
import { deleteSecret, getSecret } from '~/utils/persistence/settingsDb'

const LEGACY_SECRET = 'anthropic'

export default defineNuxtPlugin((nuxtApp) => {
  const { bootState } = useAppBoot()
  watch(bootState, (state) => {
    if (state !== 'ready') return
    void nuxtApp.runWithContext(async () => {
      const key = await getSecret(LEGACY_SECRET).catch(() => undefined)
      if (!key) return
      try {
        await useConnections().addConnection('anthropic', { credentials: { apiKey: key } })
      } catch (err) {
        // Already saved there: just drop the old copy. Anything else (offline, a
        // provider hiccup, a revoked key) keeps it for the next boot.
        // ponytail: a revoked key is re-tried once per boot; prune it if that ever shows up.
        if (!(err instanceof AddConnectionError && err.code === 'duplicateApiKey')) {
          console.warn('[nexow] could not move the saved Claude key to Connectors → AI yet', err)
          return
        }
      }
      await deleteSecret(LEGACY_SECRET)
    })
  }, { immediate: true })
})
