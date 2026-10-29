// One completion on a user's OWN model key — the AI tab's OpenAI, Gemini, Grok,
// DeepSeek, Kimi and OpenRouter connections.
//
// All six speak the OpenAI chat-completions protocol (Gemini through its
// `/v1beta/openai` compatibility surface), so one transport covers them: a fixed URL
// per provider id — the caller names a provider, never a host — Bearer auth, a
// non-streaming request, and the reply mapped onto the platform's own shapes
// (`TokenUsage`, Anthropic-style stop reasons). Text only: tool_use / image blocks
// have no portable mapping across these six and are refused, not mangled.
//
// The sibling of ./aiProviderKeys (the connect-time key check), which owns the same
// provider ids.

import type { TokenUsage } from '~/codegen/usage'
import { proxyErrorResponse } from './proxyError'

interface ChatEndpoint {
  label: string
  url: string
  /** OpenAI's reasoning models reject `max_tokens`; everyone else expects it. */
  tokensField: 'max_tokens' | 'max_completion_tokens'
}

export const AI_CHAT_ENDPOINTS = {
  openai: { label: 'OpenAI', url: 'https://api.openai.com/v1/chat/completions', tokensField: 'max_completion_tokens' },
  gemini: {
    label: 'Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    tokensField: 'max_tokens'
  },
  xai: { label: 'xAI', url: 'https://api.x.ai/v1/chat/completions', tokensField: 'max_tokens' },
  deepseek: { label: 'DeepSeek', url: 'https://api.deepseek.com/chat/completions', tokensField: 'max_tokens' },
  kimi: { label: 'Moonshot', url: 'https://api.moonshot.ai/v1/chat/completions', tokensField: 'max_tokens' },
  openrouter: { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1/chat/completions', tokensField: 'max_tokens' }
} as const satisfies Record<string, ChatEndpoint>

export type AiChatProvider = keyof typeof AI_CHAT_ENDPOINTS

export const AI_CHAT_PROVIDERS = Object.keys(AI_CHAT_ENDPOINTS) as AiChatProvider[]

export function isAiChatProvider(id: unknown): id is AiChatProvider {
  return typeof id === 'string' && Object.hasOwn(AI_CHAT_ENDPOINTS, id)
}

/** Model ids across these providers: `gpt-4.1-mini`, `gemini-2.5-flash`,
 *  `openai/gpt-4o` (OpenRouter), `deepseek-chat`, `kimi-k2:free`… */
export function isProviderModelId(model: unknown): model is string {
  return typeof model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)
}

/** A provider refused the call or could not be reached. `message` is bounded and
 *  credential-free (see proxyErrorResponse). */
export class AiProviderChatError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'AiProviderChatError'
  }
}

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

interface ContentBlock {
  type?: unknown
  text?: unknown
}

/** Anthropic-shaped turns (string or content blocks) → plain text turns. A block
 *  that is not text cannot travel to these providers, so it is refused by name. */
export function toChatTurns(messages: { role: 'user' | 'assistant'; content: unknown }[]): ChatTurn[] {
  return messages.map((m) => {
    if (typeof m.content === 'string') return { role: m.role, content: m.content }
    const blocks = Array.isArray(m.content) ? (m.content as ContentBlock[]) : []
    const parts: string[] = []
    for (const block of blocks) {
      if (block?.type !== 'text' || typeof block.text !== 'string') {
        throw new AiProviderChatError(400, `only text content can be sent to this provider (got a "${String(block?.type)}" block)`)
      }
      parts.push(block.text)
    }
    return { role: m.role, content: parts.join('\n') }
  })
}

interface CompletionBody {
  choices?: { message?: { content?: unknown }; finish_reason?: unknown }[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number }
  }
}

/** `prompt_tokens` INCLUDES cached tokens here, where the platform's TokenUsage
 *  counts them apart (Anthropic's split) — subtract so totals don't double. */
export function usageFromCompletion(body: CompletionBody): TokenUsage {
  const prompt = Math.max(0, Number(body.usage?.prompt_tokens) || 0)
  const cached = Math.min(prompt, Math.max(0, Number(body.usage?.prompt_tokens_details?.cached_tokens) || 0))
  return {
    inputTokens: prompt - cached,
    outputTokens: Math.max(0, Number(body.usage?.completion_tokens) || 0),
    cacheReadTokens: cached,
    cacheWriteTokens: 0
  }
}

/** finish_reason → the Anthropic stop reasons `ctx.ai.chat` already returns. */
function stopReasonOf(reason: unknown): string | null {
  if (reason === 'stop') return 'end_turn'
  if (reason === 'length') return 'max_tokens'
  return typeof reason === 'string' ? reason : null
}

export interface ProviderCompletion {
  text: string
  stopReason: string | null
  usage: TokenUsage
}

export async function completeWithProvider(opts: {
  provider: AiChatProvider
  apiKey: string
  model: string
  system?: string
  messages: ChatTurn[]
  maxTokens: number
  timeoutMs?: number
}): Promise<ProviderCompletion> {
  const endpoint: ChatEndpoint = AI_CHAT_ENDPOINTS[opts.provider]
  const messages = [...(opts.system ? [{ role: 'system', content: opts.system }] : []), ...opts.messages]
  let res: Response
  try {
    res = await fetch(endpoint.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Nexow/1.0'
      },
      body: JSON.stringify({ model: opts.model, messages, [endpoint.tokensField]: opts.maxTokens, stream: false }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000)
    })
  } catch (err) {
    throw new AiProviderChatError(502, proxyErrorResponse({ statusCode: 502, message: (err as Error)?.message }, endpoint.label).statusMessage)
  }
  const body = (await res.json().catch(() => null)) as CompletionBody | null
  if (!res.ok) {
    const { statusMessage } = proxyErrorResponse({ statusCode: res.status, data: body }, endpoint.label)
    const detail = statusMessage === `${endpoint.label} request failed` ? `HTTP ${res.status}` : statusMessage
    throw new AiProviderChatError(res.status, `${endpoint.label}: ${detail}`)
  }
  const choice = body?.choices?.[0]
  const content = choice?.message?.content
  return {
    text: typeof content === 'string' ? content : '',
    stopReason: stopReasonOf(choice?.finish_reason),
    usage: usageFromCompletion(body ?? {})
  }
}
