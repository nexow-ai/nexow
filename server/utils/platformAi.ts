// Platform AI — every call Nexow pays for (and meters in credits) goes to OpenRouter on
// the operator's key, through its Anthropic-compatible Messages API. The shared tool
// loops keep speaking Anthropic; compatClient (~/codegen/builderProviders) passes Claude
// models through with their extensions and sanitises everything else per request.
//
// Pricing comes from the same place: OpenRouter's live /models list is merged into the
// credit rate table once an hour (refreshPlatformRates, awaited by every credit gate).

import Anthropic from '@anthropic-ai/sdk'
import type { H3Event } from 'h3'
import { BUILDER_PROVIDERS, compatClient } from '../../app/codegen/builderProviders'
import { setModelRates, type ModelRate } from '../../app/codegen/credits'
import { readEventEnv } from './runtimeEnv'

export const OPENROUTER_API = 'https://openrouter.ai/api'

/** Nexow's own OpenRouter key ('' when unset). */
export function platformAiKey(event?: H3Event): string {
  let fromConfig = ''
  try {
    fromConfig = (useRuntimeConfig(event) as { openrouterApiKey?: string }).openrouterApiKey || ''
  } catch {
    // No Nuxt instance (node tests / tasks): env only.
  }
  return fromConfig || (event ? readEventEnv(event, 'NUXT_OPENROUTER_API_KEY') : '') || process.env.NUXT_OPENROUTER_API_KEY || ''
}

/** The key, or a 500 naming the env var to set. */
export function requirePlatformAiKey(event?: H3Event): string {
  const key = platformAiKey(event)
  if (!key) throw createError({ statusCode: 500, statusMessage: 'AI platform key not configured (set NUXT_OPENROUTER_API_KEY)' })
  return key
}

/** The Anthropic SDK pointed at OpenRouter. Each request keeps its own model. Typed as
 *  the SDK client its callers already use: the wrapper forwards to one. */
// OpenRouter answers 429 when the model's shared upstream pool is momentarily full (seen on
// x-dev in 2 of 5 builds in one afternoon). The SDK's default 2 retries are spent within
// about a second and a half; 4 gives the pool ~8–15 s with backoff before a durable build
// pays a whole slice handover to resume.
const PLATFORM_MAX_RETRIES = 4

export function platformClient(key: string): Anthropic {
  const inner = new Anthropic({ baseURL: OPENROUTER_API, apiKey: null, authToken: key, maxRetries: PLATFORM_MAX_RETRIES, defaultHeaders: { 'X-Title': 'Nexow' } })
  return compatClient(inner as never, BUILDER_PROVIDERS.openrouter) as unknown as Anthropic
}

interface OpenRouterPricing {
  prompt?: string
  completion?: string
  input_cache_read?: string
  input_cache_write?: string
}

/** OpenRouter /models `pricing` (USD per token, strings) → cents per MTok. A model with
 *  no cache prices is billed its input rate for cached tokens (never under). */
export function openrouterRates(models: Array<{ id: string; pricing?: OpenRouterPricing }>): Record<string, ModelRate> {
  // Rounded to 1e-4 cent/MTok: '0.000005' × 1e8 is 500.00000000000006 in floating point.
  const cents = (v: string | undefined) => (v !== undefined && Number.isFinite(Number(v)) ? Math.round(Number(v) * 1e12) / 1e4 : NaN)
  const out: Record<string, ModelRate> = {}
  for (const m of models) {
    const input = cents(m.pricing?.prompt)
    const output = cents(m.pricing?.completion)
    if (!(input >= 0) || !(output >= 0)) continue
    const read = cents(m.pricing?.input_cache_read)
    const write = cents(m.pricing?.input_cache_write)
    out[m.id] = { input, output, cacheRead: read >= 0 ? read : input, cacheWrite: write >= 0 ? write : input }
  }
  return out
}

const RATES_TTL_MS = 60 * 60_000
const RATES_RETRY_MS = 5 * 60_000
let ratesAt = 0

/** Merge OpenRouter's live prices into the credit table, at most hourly per isolate. A
 *  failed fetch keeps the last prices (or the snapshot) and retries in 5 minutes.
 *  NEXOW_OPENROUTER_LIVE_RATES=0 pins the snapshot (tests; an operator freezing prices). */
export async function refreshPlatformRates(): Promise<void> {
  if (process.env.NEXOW_OPENROUTER_LIVE_RATES === '0') return
  if (Date.now() - ratesAt < RATES_TTL_MS) return
  ratesAt = Date.now()
  try {
    const res = await fetch(`${OPENROUTER_API}/v1/models`, { signal: AbortSignal.timeout(5_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = (await res.json()) as { data?: Array<{ id: string; pricing?: OpenRouterPricing }> }
    setModelRates(openrouterRates(body.data ?? []))
  } catch (err) {
    ratesAt = Date.now() - RATES_TTL_MS + RATES_RETRY_MS
    console.warn('[ai] OpenRouter price refresh failed; keeping the last known rates', err)
  }
}
