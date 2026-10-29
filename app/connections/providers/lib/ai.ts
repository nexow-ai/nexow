// Shared factory for the AI tab's model providers (OpenAI, Gemini, Grok, DeepSeek,
// Kimi, OpenRouter, Higgsfield). These venues hold a MODEL credential, not a data
// source: no candles, no ctx.data surface, and the widget builder never sees them
// (see ~/connections/providerCards). What they add over a bare key holder like
// Tavily is a real connect-time check — server/api/connections/ai makes one free,
// read-only call to the provider's fixed host with the key, so a typo or a revoked
// key fails at Add rather than whenever something first tries to use it.

import type { Candle, DataParams } from '~/connections/contract'
import type { MarketProvider, ValidateResult } from './types'

export interface AiProviderOpts {
  /** Venue id — also the provider id server/utils/aiProviderKeys.ts checks against. */
  id: string
  name: string
  description: string
  /** The credential has a second part stored as the `secret` field (Higgsfield's
   *  key ID + key secret); the check refuses to run without it. */
  secretLabel?: string
}

function notData(name: string): string {
  return `${name} is an AI model provider connection — it holds a model API key, not market data; there is no ctx.data surface for it.`
}

/** The provider's own reason, out of the Nitro error a proxy returned, instead
 *  of ofetch's `[POST] "/api/connections/ai": 401 …` wrapper. */
export function proxyErrorMessage(err: unknown): string {
  const e = err as { data?: { message?: string; statusMessage?: string }; statusMessage?: string; message?: string }
  return e?.data?.message || e?.data?.statusMessage || e?.statusMessage || e?.message || String(err)
}

export function aiProvider(opts: AiProviderOpts): MarketProvider {
  return {
    id: opts.id,
    name: opts.name,
    description: opts.description,
    requiresKey: true,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    async validate({ apiKey, meta }): Promise<ValidateResult> {
      const key = apiKey?.trim()
      if (!key) throw new Error(`${opts.name} API key is required`)
      const secret = meta.secret?.trim() ?? ''
      if (opts.secretLabel && !secret) throw new Error(`${opts.name} ${opts.secretLabel} is required`)
      try {
        await $fetch<unknown>('/api/connections/ai', {
          method: 'POST',
          body: { provider: opts.id, apiKey: key, ...(opts.secretLabel ? { secret } : {}) }
        })
      } catch (err) {
        throw new Error(proxyErrorMessage(err))
      }
      return {}
    },
    fetchHistory: (_params: DataParams): Promise<Candle[]> => {
      throw new Error(notData(opts.name))
    },
    subscribe: (_params, _conn, _cb, onError) => {
      onError?.(notData(opts.name))
      return () => {}
    }
  }
}
