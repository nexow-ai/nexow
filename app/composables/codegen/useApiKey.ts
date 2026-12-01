// The widget builder's model and how it runs — derived from the builder surface's pick
// (useAiModel('builder'), the shared model selector):
//   - 'platform': a Nexow model — the Nitro proxy routes run it on Nexow's account,
//     metered in credits (enabled by default; NEXOW_PLATFORM_CODEGEN=0 opts out, see
//     server/middleware/0.guard.ts).
//   - 'private': a model on the user's OWN key from Connectors → AI — the browser talks
//     to that provider directly and the key never touches our server (useBuilderProvider).
// Kept under its old name: every codegen transport branches on `mode`.

import { computed } from 'vue'
import { reloadAiDefaults, useAiModel } from '~/composables/ai/useAiModel'

export type AiMode = 'platform' | 'private'

export function useApiKey() {
  const sel = useAiModel('builder', 'text')
  return {
    mode: computed<AiMode>(() => (sel.isPlatform.value ? 'platform' : 'private')),
    /** The model id the turn sends: a catalog slug (platform) or the provider's own id. */
    model: sel.model,
    /** Resolves at once: the pick is a plain pref, there is no stored key to wait for. */
    whenHydrated: (): Promise<void> => Promise.resolve(),
    /** Re-read the synced defaults (account switch, a change on another device). */
    reloadFromStorage: (_opts?: { keepSecretsCache?: boolean }): void => reloadAiDefaults()
  }
}
