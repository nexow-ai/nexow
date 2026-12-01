// Connect-time key check for the AI tab's model providers (Claude, OpenAI, Gemini,
// Grok, DeepSeek, Kimi, OpenRouter, Higgsfield) — what /api/connections/ai runs.
//
// The security boundary is the table below: the caller names a provider ID, never a
// URL, so every request goes to that provider's one fixed host. Each check is a
// single free, read-only GET (a model list, a key-info lookup) — nothing is
// generated, no credits are spent, and the key is the caller's own, used once and
// dropped. Done server-side rather than from the browser because not every provider
// sends CORS headers, and Higgsfield explicitly asks that its credential never be
// used from browser code.

import { proxyErrorResponse } from './proxyError'

interface AiKeyCheck {
  label: string
  url: string
  headers: (apiKey: string, secret: string) => Record<string, string>
  /** A second credential part the check cannot run without (Higgsfield's secret). */
  needsSecret?: boolean
  /** Only these statuses mean "credential rejected"; any other answer proves the
   *  provider authenticated it. For Higgsfield, which has no account endpoint: the
   *  check asks for the status of a request that cannot exist, so a 404/422 is
   *  "authenticated, nothing there". Unset → any non-2xx is a failure. */
  rejectOnly?: number[]
}

const bearer = (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` })

export const AI_KEY_CHECKS: Record<string, AiKeyCheck> = {
  anthropic: {
    label: 'Anthropic',
    url: 'https://api.anthropic.com/v1/models?limit=1',
    headers: (apiKey) => ({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' })
  },
  openai: { label: 'OpenAI', url: 'https://api.openai.com/v1/models', headers: bearer },
  gemini: {
    label: 'Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
    // Header, not the `?key=` query param: a query-string key would ride in the URL
    // that upstream errors (and logs) echo back.
    headers: (apiKey) => ({ 'x-goog-api-key': apiKey })
  },
  xai: { label: 'xAI', url: 'https://api.x.ai/v1/models', headers: bearer },
  deepseek: { label: 'DeepSeek', url: 'https://api.deepseek.com/models', headers: bearer },
  kimi: { label: 'Moonshot', url: 'https://api.moonshot.ai/v1/models', headers: bearer },
  // /models is public on OpenRouter and would accept any key; /key reads the key's
  // own label and limit, so it actually authenticates.
  openrouter: { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1/key', headers: bearer },
  higgsfield: {
    label: 'Higgsfield',
    url: 'https://api.higgsfield.ai/requests/00000000-0000-0000-0000-000000000000/status',
    headers: (apiKey, secret) => ({ Authorization: `Key ${apiKey}:${secret}` }),
    needsSecret: true,
    rejectOnly: [401, 403]
  }
}

/** Check one credential against its provider. Resolves `{ ok: true }` when the
 *  provider accepted it; throws an h3 error carrying the provider's own (bounded,
 *  credential-free) message when it did not. */
export async function checkAiProviderKey(provider: string, apiKey: string, secret = ''): Promise<{ ok: true }> {
  const spec = Object.hasOwn(AI_KEY_CHECKS, provider) ? AI_KEY_CHECKS[provider] : undefined
  if (!spec) throw createError({ statusCode: 400, statusMessage: 'Unknown AI provider' })
  const key = apiKey.trim()
  const sec = secret.trim()
  if (!key) throw createError({ statusCode: 400, statusMessage: `Missing ${spec.label} API key` })
  if (spec.needsSecret && !sec) throw createError({ statusCode: 400, statusMessage: `Missing ${spec.label} API key secret` })

  let res: Response
  try {
    res = await fetch(spec.url, {
      headers: { Accept: 'application/json', 'User-Agent': 'Nexow/1.0', ...spec.headers(key, sec) },
      signal: AbortSignal.timeout(10_000)
    })
  } catch (err) {
    throw createError(proxyErrorResponse({ statusCode: 502, message: (err as Error)?.message }, spec.label))
  }

  const accepted = spec.rejectOnly ? !spec.rejectOnly.includes(res.status) && res.status < 500 : res.ok
  if (accepted) return { ok: true }

  let data: unknown = await res.json().catch(() => null)
  // Higgsfield answers FastAPI-style `{ detail }`, a field proxyErrorResponse doesn't read.
  const detailField = (data as { detail?: unknown } | null)?.detail
  if (typeof detailField === 'string') data = { message: detailField }
  const { statusCode, statusMessage } = proxyErrorResponse({ statusCode: res.status, data }, spec.label)
  // A bad key comes back as 401/403 from most providers but 400 from Gemini and xAI;
  // all of them mean the same thing to the person pasting it.
  const rejected = res.status === 400 || res.status === 401 || res.status === 403
  if (!rejected) throw createError({ statusCode, statusMessage })
  // proxyErrorResponse falls back to "<label> request failed" for a body it can't
  // read — redundant after "rejected the key", so only a real upstream reason is kept.
  const detail = statusMessage === `${spec.label} request failed` ? '' : statusMessage
  throw createError({ statusCode, statusMessage: `${spec.label} rejected the key${detail ? ` — ${detail}` : ''}` })
}
