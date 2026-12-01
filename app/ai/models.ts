// The models Nexow serves on its own (OpenRouter) account — one curated catalog shared by
// the selector, every server allow-list and the billing estimates. DOM-free and SDK-free.
//
// Ids are OpenRouter slugs (`vendor/model`). Users never see "OpenRouter": this list is
// the "Nexow" section of the model selector. Prices are NOT here — text models are priced
// live from OpenRouter's /models (server/utils/platformAi.ts → setModelRates); `estUsd` on
// media models only sizes the credit hold before a job whose real cost OpenRouter reports.
//
// A SELECTION is a ref string: `nexow:<slug>` runs on the platform (credits), and
// `<venueId>:<model>` runs on the user's own key from Connectors → AI (no credits).

export type AiCategory = 'text' | 'image' | 'video'

export interface AiModel {
  id: string
  label: string
  vendor: string
  category: AiCategory
  /** Media only: USD per image (image) or per second (video), rounded UP — the hold. */
  estUsd?: number
  /** Input context window when under 1M tokens (drives Copilot compaction). */
  context?: number
}

export const NEXOW_MODELS: AiModel[] = [
  { id: 'anthropic/claude-opus-5.5', label: 'Claude Opus 5.5', vendor: 'Claude', category: 'text' },
  { id: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5', vendor: 'Claude', category: 'text' },
  { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', vendor: 'Claude', category: 'text' },
  { id: 'google/gemini-4-neon', label: 'Gemini 4 Neon', vendor: 'Gemini', category: 'text' },
  { id: 'google/gemini-4-carbon', label: 'Gemini 4 Carbon', vendor: 'Gemini', category: 'text' },
  { id: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash', vendor: 'Gemini', category: 'text' },
  { id: 'openai/gpt-6.2-astra', label: 'GPT-6.2 Astra', vendor: 'OpenAI', category: 'text' },
  { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', vendor: 'OpenAI', category: 'text' },
  { id: 'openai/gpt-6-luna', label: 'GPT-6 Luna', vendor: 'OpenAI', category: 'text' },
  { id: 'deepseek/deepseek-v4-pro-0813', label: 'DeepSeek V4 Pro', vendor: 'DeepSeek', category: 'text' },
  { id: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', vendor: 'DeepSeek', category: 'text' },
  { id: 'moonshotai/kimi-k3.1-pro', label: 'Kimi K3.1 Pro', vendor: 'Kimi', category: 'text' },
  { id: 'moonshotai/kimi-k2.6', label: 'Kimi K2.6', vendor: 'Kimi', category: 'text', context: 262_144 },
  { id: 'x-ai/grok-4.7', label: 'Grok 4.7', vendor: 'Others', category: 'text', context: 500_000 },
  { id: 'qwen/qwen4-max', label: 'Qwen 4 Max', vendor: 'Others', category: 'text' },
  { id: 'z-ai/glm-5.3', label: 'GLM 5.3', vendor: 'Others', category: 'text' },
  { id: 'minimax/minimax-m3', label: 'MiniMax M3', vendor: 'Others', category: 'text' },

  { id: 'google/gemini-nano-banana-2.1', label: 'Nano Banana 2.1', vendor: 'Gemini', category: 'image', estUsd: 0.08 },
  { id: 'openai/gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare', vendor: 'OpenAI', category: 'image', estUsd: 0.25 },
  { id: 'black-forest-labs/flux-3-image', label: 'FLUX 3', vendor: 'Black Forest Labs', category: 'image', estUsd: 0.1 },
  { id: 'bytedance-seed/seedream-5-5', label: 'Seedream 5.5', vendor: 'ByteDance', category: 'image', estUsd: 0.035 },
  { id: 'qwen/qwen-image-2.1-turbo', label: 'Qwen Image 2.1 Turbo', vendor: 'Qwen', category: 'image', estUsd: 0.02 },

  { id: 'google/veo-3.1-lite', label: 'Veo 3.1 Lite', vendor: 'Gemini', category: 'video', estUsd: 0.08 },
  { id: 'google/veo-3.1-fast', label: 'Veo 3.1 Fast', vendor: 'Gemini', category: 'video', estUsd: 0.3 },
  { id: 'bytedance/seedance-2.5-flash', label: 'Seedance 2.5 Flash', vendor: 'ByteDance', category: 'video', estUsd: 0.15 },
  { id: 'x-ai/grok-imagine-video-1.5-lite', label: 'Grok Imagine Video 1.5 Lite', vendor: 'xAI', category: 'video', estUsd: 0.14 },
  { id: 'alibaba/wan-3.0', label: 'Wan 3.0', vendor: 'Alibaba', category: 'video', estUsd: 0.2 },
  { id: 'runway/gen-4.5', label: 'Runway Gen-4.5', vendor: 'Runway', category: 'video', estUsd: 0.12 }
]

export const DEFAULT_MODELS: Record<AiCategory, string> = {
  text: 'anthropic/claude-haiku-5.5',
  image: 'google/gemini-nano-banana-2.1',
  video: 'google/veo-3.1-lite'
}

const BY_ID = new Map(NEXOW_MODELS.map((m) => [m.id, m]))

export function nexowModel(id: string): AiModel | undefined {
  return BY_ID.get(id)
}

export function isNexowModel(id: unknown, category: AiCategory = 'text'): id is string {
  return typeof id === 'string' && BY_ID.get(id)?.category === category
}

export function nexowModels(category: AiCategory): AiModel[] {
  return NEXOW_MODELS.filter((m) => m.category === category)
}

/** A Claude id in either form (`claude-opus-5-5`, `claude-haiku-4-5-20251001`,
 *  `anthropic/claude-opus-5.5`) as its exact slug — null when it is not a Claude id. */
export function claudeSlug(id: string): string | null {
  const m = /^(?:anthropic\/)?claude-(opus|sonnet|haiku|fable)-(\d+)(?:[-.](\d))?(?:-\d{8})?$/.exec(id.trim())
  return m ? `anthropic/claude-${m[1]}-${m[2]}${m[3] ? `.${m[3]}` : ''}` : null
}

/**
 * A model id as the platform knows it. Claude API ids from before OpenRouter become the
 * slug, and a retired Claude keeps its family (`claude-sonnet-4-6` → Sonnet 5.5) so a
 * deployed app or a saved pick keeps running on the nearest model we still serve.
 * Anything else is returned as given.
 */
export function normalizeModelId(id: string): string {
  const slug = claudeSlug(id)
  if (!slug) return id.trim()
  if (BY_ID.has(slug)) return slug
  const family = slug.split('-')[1]
  return NEXOW_MODELS.find((x) => x.id.startsWith(`anthropic/claude-${family}-`))?.id ?? slug
}

/** A platform model for `category`: the given id when we serve it, else the default. */
export function resolveNexowModel(id: unknown, category: AiCategory = 'text'): string {
  const norm = typeof id === 'string' ? normalizeModelId(id) : ''
  return isNexowModel(norm, category) ? norm : DEFAULT_MODELS[category]
}

export const NEXOW_SOURCE = 'nexow'

export interface ModelRef {
  /** 'nexow' (platform) or the Connections venue whose key runs it. */
  source: string
  model: string
}

/** Split on the FIRST ':' — OpenRouter slugs may carry their own (`…:free`). A bare id
 *  (a value saved before refs existed) is a platform model. */
export function parseModelRef(ref: string): ModelRef {
  const i = ref.indexOf(':')
  const head = i > 0 ? ref.slice(0, i) : ''
  if (head && !head.includes('/')) return { source: head, model: ref.slice(i + 1) }
  return { source: NEXOW_SOURCE, model: normalizeModelId(ref) }
}

export function modelRef(source: string, model: string): string {
  return `${source}:${model}`
}

export function nexowRef(category: AiCategory, id?: string): string {
  return modelRef(NEXOW_SOURCE, resolveNexowModel(id ?? DEFAULT_MODELS[category], category))
}
