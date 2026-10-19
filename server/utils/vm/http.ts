// One authenticated, time-bounded JSON call to a VM provider's REST API. Mirrors the
// cfCall shape in server/utils/widgetApps/wfpEngine.ts: bearer auth, AbortSignal.timeout,
// a parsed body plus the raw text for error messages. Network/timeout failures throw a
// retryable VmProviderError; the caller decides what a given HTTP status means.

import { VmProviderError } from '~/widgets/vm/types'

export type VmFetchLike = (input: string, init?: Record<string, unknown>) => Promise<Response>

export const VM_API_TIMEOUT_MS = 30_000

export interface VmApiResult {
  status: number
  json: unknown
  text: string
}

export async function vmApi(opts: {
  fetch?: VmFetchLike
  provider: string
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  url: string
  token: string
  body?: unknown
  timeoutMs?: number
}): Promise<VmApiResult> {
  const doFetch: VmFetchLike =
    opts.fetch ?? ((input, init) => (globalThis as unknown as { fetch: VmFetchLike }).fetch(input, init))
  const timeoutMs = opts.timeoutMs ?? VM_API_TIMEOUT_MS
  const signal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined
  let res: Response
  try {
    res = await doFetch(opts.url, {
      method: opts.method,
      headers: {
        authorization: `Bearer ${opts.token}`,
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal
    })
  } catch (err) {
    const name = (err as { name?: string } | undefined)?.name
    const message =
      name === 'TimeoutError'
        ? `${opts.provider} API timed out after ${timeoutMs / 1000}s`
        : name === 'AbortError'
          ? `${opts.provider} API request was aborted`
          : err instanceof Error
            ? err.message
            : String(err)
    throw new VmProviderError(message, { retryable: true })
  }
  const text = await res.text()
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}

/** Build a VmProviderError from a non-2xx response, picking a legible provider message
 *  and marking 5xx/429 retryable. */
export function vmHttpError(provider: string, r: VmApiResult, fallback: string): VmProviderError {
  const body = r.json as { error?: string; message?: string; errors?: Array<{ message?: string }> } | null
  const msg =
    (body && (body.error || body.message || body.errors?.[0]?.message)) ||
    r.text.replace(/\s+/g, ' ').trim().slice(0, 200) ||
    fallback
  return new VmProviderError(`${provider}: ${msg} (HTTP ${r.status})`, {
    status: r.status,
    retryable: r.status >= 500 || r.status === 429
  })
}
