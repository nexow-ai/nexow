// The client a PRIVATE-mode turn talks to: the model a surface picked on the user's own
// key from Connections → AI. See ~/codegen/builderProviders for which providers qualify
// (an Anthropic-compatible Messages API a browser may call) and what the compatibility
// client strips. Platform mode never comes here.
//
// The KEY is that provider's stored Connection, so it is sealed, synced and removed
// exactly like any other connection.

import { computed } from 'vue'
import type Anthropic from '@anthropic-ai/sdk'
import { BUILDER_PROVIDERS, builderClientOptions, compatClient, isBuilderProviderId } from '~/codegen/builderProviders'
import { useAiModel } from '~/composables/ai/useAiModel'
import { useConnections } from '~/composables/connections/useConnections'

/** `surface` is the useAiModel surface whose pick runs ('builder' by default). */
export function useBuilderProvider(surface = 'builder') {
  const sel = useAiModel(surface, 'text')
  const { connectionsForVenue, runtimeConnFor, ensureLoaded } = useConnections()

  const spec = computed(() => (isBuilderProviderId(sel.source.value) ? BUILDER_PROVIDERS[sel.source.value] : null))

  /** The pick is an own-key model and this device can read that key. */
  const privateReady = computed(() => {
    const s = spec.value
    if (!s) return false
    const conn = connectionsForVenue(s.venueId)[0]
    return !!conn && !conn.credentialsUnavailable && !!conn.credentials.apiKey
  })

  /** Before reading privateReady: the key is a stored connection, which may not have
   *  loaded yet on a fresh tab. */
  async function whenProviderReady(): Promise<void> {
    if (spec.value) await ensureLoaded()
  }

  /**
   * The SDK pointed at the provider's Anthropic-compatible endpoint. On Claude's own API
   * each request keeps its model (titles stay on the small one); elsewhere every request
   * runs the picked model.
   */
  async function createPrivateClient(): Promise<Anthropic> {
    const s = spec.value
    if (!s) throw new Error('No own-key model is selected')
    const conn = runtimeConnFor(s.venueId)
    if (!conn?.apiKey || conn.credentialsUnavailable) {
      throw new Error(`No readable ${s.label} key — add one in Connectors → AI → ${s.label}`)
    }
    const { default: AnthropicSdk } = await import('@anthropic-ai/sdk')
    const inner = new AnthropicSdk(builderClientOptions(s, conn.apiKey) as ConstructorParameters<typeof AnthropicSdk>[0])
    // Typed as the SDK client its callers already use: the wrapper forwards to one,
    // so `stream()` hands back the SDK's own MessageStream and `create()` its Message.
    return compatClient(inner as never, s, s.native ? undefined : sel.model.value) as unknown as Anthropic
  }

  return {
    privateReady,
    whenProviderReady,
    createPrivateClient,
    /** Claude's own API — Claude-only work (the prompt-cache prewarm) is worth sending. */
    isClaude: computed(() => !!spec.value?.native)
  }
}
