// The builder-provider choice itself — which provider private-mode builds run on and
// the model picked for each — as a leaf module (vue + ./builderProviders only), so the
// usage recorder can label a row without importing the connections layer. The
// composable that acts on it is ~/composables/codegen/useBuilderProvider.

import { ref } from 'vue'
import {
  BUILDER_PROVIDERS,
  isBuilderModelId,
  isBuilderProviderId,
  type BuilderProviderId
} from './builderProviders'

const PROVIDER_KEY = 'nexow-ai-builder-provider'
const MODELS_KEY = 'nexow-ai-builder-models'

export const builderProvider = ref<BuilderProviderId>('anthropic')
export const builderModels = ref<Partial<Record<BuilderProviderId, string>>>({})
let _initialized = false

function readModels(): Partial<Record<BuilderProviderId, string>> {
  try {
    const raw = JSON.parse(localStorage.getItem(MODELS_KEY) || '{}') as Record<string, unknown>
    const out: Partial<Record<BuilderProviderId, string>> = {}
    for (const [k, v] of Object.entries(raw)) if (isBuilderProviderId(k) && isBuilderModelId(v)) out[k] = v
    return out
  } catch {
    return {}
  }
}

/** Load the saved choice once per tab (client only). */
export function initBuilderProviderState(): void {
  if (_initialized || !import.meta.client) return
  _initialized = true
  try {
    const saved = localStorage.getItem(PROVIDER_KEY)
    if (isBuilderProviderId(saved)) builderProvider.value = saved
  } catch {
    /* storage blocked: stay on Claude */
  }
  builderModels.value = readModels()
}

export function setBuilderProvider(id: BuilderProviderId): void {
  if (!isBuilderProviderId(id)) return
  builderProvider.value = id
  try {
    localStorage.setItem(PROVIDER_KEY, id)
  } catch {
    /* in-memory only */
  }
}

export function setBuilderModel(id: BuilderProviderId, model: string): void {
  const trimmed = model.trim()
  if (id === 'anthropic' || !isBuilderModelId(trimmed)) return
  builderModels.value = { ...builderModels.value, [id]: trimmed }
  try {
    localStorage.setItem(MODELS_KEY, JSON.stringify(builderModels.value))
  } catch {
    /* in-memory only */
  }
}

/** The model a non-Claude provider runs, or null while Claude is chosen. */
export function builderProviderModel(): string | null {
  initBuilderProviderState()
  const id = builderProvider.value
  if (id === 'anthropic') return null
  return builderModels.value[id] ?? BUILDER_PROVIDERS[id].defaultModel
}

/** "deepseek:deepseek-chat" — what a private-mode usage row records instead of the
 *  Claude id the caller passed; null while Claude is chosen. */
export function builderUsageModel(): string | null {
  const model = builderProviderModel()
  return model ? `${builderProvider.value}:${model}` : null
}
