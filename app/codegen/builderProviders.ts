// The providers a turn can run on with the user's OWN key from Connections → AI
// (private mode) — and, for `openrouter`, the transport the PLATFORM itself uses
// (server/utils/platformAi.ts) with Nexow's key.
//
// Only providers that serve an ANTHROPIC-COMPATIBLE Messages API that a browser may
// call (CORS) qualify, because the builder, wires and the Copilot all run the
// Anthropic SDK's streaming tool loop: DeepSeek (/anthropic), xAI (/v1/messages)
// and OpenRouter (/api/v1/messages — which in turn reaches GPT, Gemini, Kimi, …).
// Kimi's own Anthropic endpoint sends no CORS headers, and OpenAI / Gemini have
// no Anthropic surface at all — reach those through OpenRouter.
//
// Those endpoints implement the core protocol (messages, streaming, tool use,
// input_json deltas), not Anthropic's extensions. `compatClient` therefore wraps
// the SDK client and strips what they would reject or misread: extended thinking
// and effort, fast mode, prompt-cache breakpoints, eager tool-input streaming,
// server tools (web search) and their result blocks, thinking blocks echoed from
// earlier Claude turns — and a `max_tokens: 0` prewarm, which is answered locally.
// Every request also gets the provider model in place of whatever Claude id the
// caller named (codegen, title and summary models alike).

export type BuilderProviderId = 'anthropic' | 'deepseek' | 'xai' | 'openrouter'

export interface BuilderProviderSpec {
  label: string
  /** The Connections venue whose key the provider uses. */
  venueId: string
  baseURL: string
  /** 'key' → x-api-key (the SDK's apiKey); 'bearer' → Authorization (authToken). */
  auth: 'key' | 'bearer'
  /** Default headers to send as null (removed): OpenRouter's CORS allow-list has no
   *  `anthropic-version` / `anthropic-dangerous-direct-browser-access`, so a browser
   *  preflight carrying them is refused. */
  dropHeaders?: string[]
  /** The Claude API itself: every Anthropic extension is accepted, so nothing is
   *  stripped — only catalog slugs (`anthropic/claude-…`) become native ids. */
  native?: boolean
  defaultModel: string
  /** Suggestions for the model field — ids change too often to pin a closed list. */
  models: string[]
  /** Output ceilings the provider enforces per model (a request above one is a 400).
   *  Models not listed are sent the caller's max_tokens unchanged. */
  maxOutputTokens?: Record<string, number>
}

export const BUILDER_PROVIDERS: Record<BuilderProviderId, BuilderProviderSpec> = {
  anthropic: {
    label: 'Claude',
    venueId: 'anthropic',
    baseURL: 'https://api.anthropic.com',
    auth: 'key',
    native: true,
    defaultModel: 'claude-sonnet-5-5',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']
  },
  deepseek: {
    label: 'DeepSeek',
    venueId: 'deepseek',
    baseURL: 'https://api.deepseek.com/anthropic',
    auth: 'key',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    maxOutputTokens: { 'deepseek-chat': 8192, 'deepseek-reasoner': 65536 }
  },
  xai: {
    label: 'Grok',
    venueId: 'xai',
    baseURL: 'https://api.x.ai',
    auth: 'key',
    defaultModel: 'grok-4.7',
    models: ['grok-4.7', 'grok-build-0.1']
  },
  openrouter: {
    label: 'OpenRouter',
    venueId: 'openrouter',
    baseURL: 'https://openrouter.ai/api',
    auth: 'bearer',
    dropHeaders: ['anthropic-version', 'anthropic-dangerous-direct-browser-access'],
    defaultModel: 'anthropic/claude-sonnet-5.5',
    models: [
      'anthropic/claude-sonnet-5.5',
      'openai/gpt-6.2-sol',
      'google/gemini-4-carbon',
      'x-ai/grok-4.7',
      'deepseek/deepseek-v4-pro-0813',
      'moonshotai/kimi-k3.1-pro'
    ]
  }
}

export const BUILDER_PROVIDER_IDS: BuilderProviderId[] = ['anthropic', 'deepseek', 'xai', 'openrouter']

export function isBuilderProviderId(id: unknown): id is BuilderProviderId {
  return typeof id === 'string' && (BUILDER_PROVIDER_IDS as string[]).includes(id)
}

export function isBuilderModelId(model: unknown): model is string {
  return typeof model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)
}

/** The SDK constructor options for a provider's client. */
export function builderClientOptions(spec: BuilderProviderSpec, key: string): Record<string, unknown> {
  return {
    baseURL: spec.baseURL,
    dangerouslyAllowBrowser: true,
    ...(spec.auth === 'bearer' ? { apiKey: null, authToken: key } : { apiKey: key }),
    ...(spec.dropHeaders?.length ? { defaultHeaders: Object.fromEntries(spec.dropHeaders.map((h) => [h, null])) } : {})
  }
}

// ── request sanitising ─────────────────────────────────────────────────────

/** The core Messages API fields every compatible endpoint takes. Anything else
 *  (thinking, output_config, speed, betas, context_management, container, …) is an
 *  Anthropic extension and is dropped. */
const KEPT_PARAMS = new Set([
  'model', 'max_tokens', 'system', 'messages', 'tools', 'tool_choice',
  'temperature', 'top_p', 'top_k', 'stop_sequences', 'stream', 'metadata'
])

/** Content blocks an Anthropic-only feature produced: a thinking trace (with its
 *  signature) or a server-side web search and its results. */
const DROPPED_BLOCKS = new Set(['thinking', 'redacted_thinking', 'server_tool_use', 'web_search_tool_result'])

function stripBlock(block: unknown): unknown {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return block
  const { cache_control: _cache, citations: _citations, ...rest } = block as Record<string, unknown>
  if (Array.isArray(rest.content)) rest.content = rest.content.map(stripBlock)
  return rest
}

function sanitizeContent(content: unknown): unknown {
  if (!Array.isArray(content)) return content
  const kept = content
    .filter((b) => !(b && typeof b === 'object' && DROPPED_BLOCKS.has(String((b as { type?: unknown }).type))))
    .map(stripBlock)
  // A turn that was ONLY a thinking trace or a web search must still say something.
  return kept.length ? kept : [{ type: 'text', text: '…' }]
}

function sanitizeTools(tools: unknown): unknown[] | undefined {
  if (!Array.isArray(tools)) return undefined
  const custom = tools
    // Server tools (web_search_*) carry a dated `type` and no input_schema.
    .filter((t) => t && typeof t === 'object' && 'input_schema' in t)
    .map((t) => {
      const { name, description, input_schema } = t as Record<string, unknown>
      return { name, ...(description ? { description } : {}), input_schema }
    })
  return custom.length ? custom : undefined
}

export function sanitizeRequest(params: Record<string, unknown>, spec: BuilderProviderSpec, model: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(params)) if (KEPT_PARAMS.has(k)) out[k] = v
  out.model = model
  const max = Number(out.max_tokens)
  const ceiling = spec.maxOutputTokens?.[model]
  if (ceiling && Number.isFinite(max)) out.max_tokens = Math.min(max, ceiling)
  if (Array.isArray(out.system)) out.system = out.system.map(stripBlock)
  if (Array.isArray(out.messages)) {
    out.messages = (out.messages as { role: string; content: unknown }[]).map((m) => ({ ...m, content: sanitizeContent(m.content) }))
  }
  const tools = sanitizeTools(out.tools)
  if (tools) out.tools = tools
  else {
    delete out.tools
    delete out.tool_choice
  }
  return out
}

// ── the wrapped client ─────────────────────────────────────────────────────

interface MessagesSurface {
  create(params: Record<string, unknown>, options?: unknown): Promise<unknown>
  stream(params: Record<string, unknown>, options?: unknown): unknown
}

export interface CompatClient {
  messages: MessagesSurface
  /** Same surface: fast mode lives on `beta`, and a compatible endpoint has none —
   *  so beta requests take the plain path with their betas stripped. */
  beta: { messages: MessagesSurface }
}

/** A prewarm only writes Anthropic's prompt cache; elsewhere it would be a wasted
 *  (or refused) request, so it is answered here with an empty, zero-usage message. */
function prewarmReply(model: string) {
  return {
    id: 'compat-prewarm',
    type: 'message',
    role: 'assistant',
    model,
    content: [],
    stop_reason: 'max_tokens',
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  }
}

/** `anthropic/claude-opus-5.5` → `claude-opus-5-5` (the Claude API's own id). */
export function anthropicNativeId(model: string): string {
  return model.startsWith('anthropic/') ? model.slice('anthropic/'.length).replace(/\./g, '-') : model
}

/** Claude through OpenRouter's Messages API takes thinking, effort, speed, cache_control
 *  and server tools as-is. Only the beta flags (sent as a header OpenRouter's CORS and
 *  router do not take) and Anthropic's string `fallbacks` (OpenRouter's is a model list)
 *  are dropped. */
function claudeOverRouter(params: Record<string, unknown>, model: string): Record<string, unknown> {
  const { betas: _betas, fallbacks: _fallbacks, ...rest } = params
  return { ...rest, model }
}

/**
 * Wrap an SDK client pointed at `spec`. With `model`, every request runs that model (a
 * private turn on a non-Claude provider: codegen, title and summary alike). Without it,
 * each request keeps its own model — the platform, where the planner and titles stay on
 * their small model.
 */
export function compatClient(
  inner: { messages: MessagesSurface; beta?: { messages: MessagesSurface } },
  spec: BuilderProviderSpec,
  model?: string
): CompatClient {
  if (spec.native) {
    const native = (params: Record<string, unknown>) => ({ ...params, model: anthropicNativeId(String(model ?? params.model)) })
    const wrap = (s: MessagesSurface): MessagesSurface => ({
      create: (params, options) => s.create(native(params), options),
      stream: (params, options) => s.stream(native(params), options)
    })
    return { messages: wrap(inner.messages), beta: { messages: wrap(inner.beta?.messages ?? inner.messages) } }
  }
  const prep = (params: Record<string, unknown>) => {
    const m = model ?? String(params.model)
    return spec.venueId === 'openrouter' && m.startsWith('anthropic/') ? claudeOverRouter(params, m) : sanitizeRequest(params, spec, m)
  }
  const surface: MessagesSurface = {
    create(params, options) {
      if (params.max_tokens === 0) return Promise.resolve(prewarmReply(model ?? String(params.model)))
      return inner.messages.create(prep(params), options)
    },
    stream(params, options) {
      return inner.messages.stream(prep(params), options)
    }
  }
  return { messages: surface, beta: { messages: surface } }
}
