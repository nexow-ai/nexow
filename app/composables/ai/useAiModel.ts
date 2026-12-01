// Which model each AI surface runs. The account keeps a DEFAULT per category (Settings →
// General; a synced pref like any other) and every surface — the Copilot, the widget
// builder, the media generator — can switch away from it at any time with the shared
// selector. A surface's pick lives for the session; untouched, it follows the default.
//
// Values are model refs (~/ai/models): `nexow:<slug>` runs on the platform (credits),
// `<venueId>:<model>` on the user's own key from Connectors → AI.

import { computed, reactive, type Ref } from 'vue'
import { NEXOW_SOURCE, isNexowModel, nexowRef, parseModelRef, type AiCategory } from '~/ai/models'
import { isBuilderModelId, isBuilderProviderId } from '~/codegen/builderProviders'
import { reloadPersistedStringState, usePersistedStringState } from '~/composables/ui-chrome/usePersistedState'

export const AI_DEFAULT_KEYS: Record<AiCategory, string> = {
  text: 'nexow-ai-default-text',
  image: 'nexow-ai-default-image',
  video: 'nexow-ai-default-video'
}

/** Own-key media providers (no Anthropic-compatible API needed: one REST call). */
export const MEDIA_KEY_SOURCES = ['higgsfield'] as const

/** A ref a selector may hold for `category`: a catalog model, or a model on an own key —
 *  an Anthropic-compatible provider for text, a media provider for image/video. */
export function isModelRef(value: string, category: AiCategory): boolean {
  const { source, model } = parseModelRef(value)
  if (source === NEXOW_SOURCE) return isNexowModel(model, category)
  if (category === 'text') return isBuilderProviderId(source) && isBuilderModelId(model)
  return (MEDIA_KEY_SOURCES as readonly string[]).includes(source) && !!model
}

const validator = (category: AiCategory) => (s: string): s is string => isModelRef(s, category)

/** Per-surface picks for this session ('' / absent = follow the default). */
const picks = reactive<Record<string, string>>({})

export function useAiDefaults(): Record<AiCategory, Ref<string>> {
  return {
    text: usePersistedStringState(AI_DEFAULT_KEYS.text, nexowRef('text'), validator('text')),
    image: usePersistedStringState(AI_DEFAULT_KEYS.image, nexowRef('image'), validator('image')),
    video: usePersistedStringState(AI_DEFAULT_KEYS.video, nexowRef('video'), validator('video'))
  }
}

/** Re-read the defaults after an account switch or a change made on another device. */
export function reloadAiDefaults(): void {
  for (const category of ['text', 'image', 'video'] as const) {
    reloadPersistedStringState(AI_DEFAULT_KEYS[category], nexowRef(category), validator(category))
  }
}

export function useAiModel(surface: string, category: AiCategory = 'text') {
  const defaults = useAiDefaults()
  const ref = computed<string>({
    get: () => picks[surface] || defaults[category].value,
    set: (v) => {
      if (isModelRef(v, category)) picks[surface] = v
    }
  })
  const parsed = computed(() => parseModelRef(ref.value))
  return {
    /** The selector's v-model. */
    ref,
    source: computed(() => parsed.value.source),
    model: computed(() => parsed.value.model),
    /** Runs on Nexow's account (credits), not an own key. */
    isPlatform: computed(() => parsed.value.source === NEXOW_SOURCE)
  }
}
