// The builder provider for PRIVATE mode — Claude (the default) or a model from
// DeepSeek, Grok or OpenRouter on the user's own key for it (Connections → AI). See
// ~/codegen/builderProviders for which providers qualify and what the compatibility
// client strips, and ~/codegen/builderProviderState for the stored choice.
//
// The KEY for a non-Claude provider is that provider's stored Connection, so it is
// sealed, synced and removed exactly like any other connection.
//
// Platform mode is untouched: it always runs Claude through Nexow's servers, and
// `createPrivateClient` is only reached from private-mode branches.

import { computed } from 'vue'
import { BUILDER_PROVIDERS, builderClientOptions, compatClient } from '~/codegen/builderProviders'
import {
  builderModels,
  builderProvider,
  builderProviderModel,
  initBuilderProviderState,
  setBuilderModel,
  setBuilderProvider
} from '~/codegen/builderProviderState'
import { createBrowserAnthropic, useApiKey } from '~/composables/codegen/useApiKey'
import { useConnections } from '~/composables/connections/useConnections'

type BrowserAnthropic = Awaited<ReturnType<typeof createBrowserAnthropic>>

export function useBuilderProvider() {
  initBuilderProviderState()
  const { hasKey } = useApiKey()
  const { connectionsForVenue, runtimeConnFor, ensureLoaded } = useConnections()

  const spec = computed(() => (builderProvider.value === 'anthropic' ? null : BUILDER_PROVIDERS[builderProvider.value]))

  /** The model a non-Claude provider runs (Claude's model is useApiKey().model). */
  const providerModel = computed(() => {
    // Read the refs so the computed tracks them; the helper resolves the default.
    void builderProvider.value
    void builderModels.value
    return builderProviderModel()
  })

  /** Private mode can send a turn: Claude has a key, or the chosen provider has a
   *  stored connection this device can read. */
  const privateReady = computed(() => {
    const s = spec.value
    if (!s) return hasKey.value
    const conn = connectionsForVenue(s.venueId)[0]
    return !!conn && !conn.credentialsUnavailable && !!conn.credentials.apiKey
  })

  /** Before reading privateReady for a non-Claude provider: its key is a stored
   *  connection, which may not have loaded yet on a fresh tab. */
  async function whenProviderReady(): Promise<void> {
    if (spec.value) await ensureLoaded()
  }

  /**
   * The client a PRIVATE-mode turn talks to. Claude: the Anthropic SDK on the user's
   * Anthropic key, exactly as before. Another provider: the SDK pointed at that
   * provider's Anthropic-compatible endpoint, behind the compatibility wrapper.
   */
  async function createPrivateClient(anthropicKey: string): Promise<BrowserAnthropic> {
    const s = spec.value
    if (!s) return createBrowserAnthropic(anthropicKey)
    const conn = runtimeConnFor(s.venueId)
    if (!conn?.apiKey || conn.credentialsUnavailable) {
      throw new Error(`No readable ${s.label} key — add one in Connectors → AI → ${s.label}`)
    }
    const { default: Anthropic } = await import('@anthropic-ai/sdk')
    const inner = new Anthropic(builderClientOptions(s, conn.apiKey) as ConstructorParameters<typeof Anthropic>[0])
    // Typed as the SDK client its callers already use: the wrapper forwards to one,
    // so `stream()` hands back the SDK's own MessageStream and `create()` its Message.
    return compatClient(inner as never, s, providerModel.value ?? s.defaultModel) as unknown as BrowserAnthropic
  }

  return {
    builderProvider,
    providerModel,
    providerModels: builderModels,
    privateReady,
    setBuilderProvider,
    setProviderModel: setBuilderModel,
    whenProviderReady,
    createPrivateClient,
    /** Claude-only work (the prompt-cache prewarm) is worth sending. */
    isClaude: computed(() => builderProvider.value === 'anthropic')
  }
}
