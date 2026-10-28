// Client side of "Generate with Higgsfield…": submit a prompt, wait for the
// asynchronous request, then fetch the finished file so the canvas can keep its own
// copy. Every call goes through /api/connections/higgsfield with the user's stored
// credential (key ID as apiKey, key secret as meta.secret) — see
// server/utils/higgsfield.ts for the two models and the request lifecycle.

import type { ProviderConnection } from '~/connections/providers/lib/types'
import { proxyErrorMessage } from '~/connections/providers/lib/ai'
import { DASHBOARD_IMAGE_MIME_EXT, DASHBOARD_VIDEO_MIME_EXT } from '~/utils/dashboard/mediaInput'

export type HiggsfieldKind = 'image' | 'video'
export type HiggsfieldStatus = 'queued' | 'in_progress' | 'completed' | 'failed' | 'nsfw' | 'canceled'

/** Mirrors server/utils/higgsfield.ts (Soul's aspect ratios, Kling's clip lengths). */
export const HIGGSFIELD_ASPECT_RATIOS = ['1:1', '4:3', '3:4', '3:2', '2:3', '5:4', '4:5', '16:9', '9:16', '21:9'] as const
export const HIGGSFIELD_VIDEO_DURATIONS = [5, 10] as const

export interface GenerationRequest {
  kind: HiggsfieldKind
  prompt: string
  aspectRatio?: string
  duration?: number
}

export interface GenerationState {
  status: HiggsfieldStatus
  error: string | null
}

const ROUTE = '/api/connections/higgsfield'

function credentials(conn: ProviderConnection) {
  return { apiKey: conn.apiKey, secret: conn.meta?.secret ?? '' }
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  try {
    return (await $fetch<unknown>(ROUTE, { method: 'POST', body })) as T
  } catch (err) {
    throw new Error(proxyErrorMessage(err))
  }
}

export async function submitGeneration(conn: ProviderConnection, req: GenerationRequest): Promise<string> {
  const res = await call<{ requestId: string }>({ op: 'submit', ...credentials(conn), ...req })
  return res.requestId
}

export function generationStatus(conn: ProviderConnection, requestId: string): Promise<GenerationState> {
  return call<GenerationState>({ op: 'status', ...credentials(conn), requestId })
}

/** Poll until the request finishes. Resolves on `completed`; rejects with
 *  Higgsfield's reason on failed / nsfw / canceled, on timeout, or on abort. */
export async function waitForGeneration(
  conn: ProviderConnection,
  requestId: string,
  opts: { signal?: AbortSignal; intervalMs?: number; timeoutMs?: number; onStatus?: (s: HiggsfieldStatus) => void } = {}
): Promise<void> {
  const interval = opts.intervalMs ?? 4000
  const deadline = Date.now() + (opts.timeoutMs ?? 15 * 60_000)
  for (;;) {
    if (opts.signal?.aborted) throw new DOMException('Stopped waiting', 'AbortError')
    const state = await generationStatus(conn, requestId)
    opts.onStatus?.(state.status)
    if (state.status === 'completed') return
    if (state.status === 'failed' || state.status === 'nsfw' || state.status === 'canceled') {
      throw new Error(state.error ?? `Higgsfield reported the generation as ${state.status}`)
    }
    if (Date.now() > deadline) throw new Error('Higgsfield is still working on it — try again later')
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, interval)
      opts.signal?.addEventListener('abort', () => {
        clearTimeout(timer)
        reject(new DOMException('Stopped waiting', 'AbortError'))
      }, { once: true })
    })
  }
}

/** The finished file, as a File the dashboard upload path takes like a picked one. */
export async function downloadGeneration(
  conn: ProviderConnection,
  requestId: string,
  kind: HiggsfieldKind,
  signal?: AbortSignal
): Promise<File> {
  const res = await fetch(ROUTE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'download', ...credentials(conn), requestId }),
    signal
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string; statusMessage?: string } | null
    throw new Error(data?.message || data?.statusMessage || `Could not fetch the generated file (HTTP ${res.status})`)
  }
  const blob = await res.blob()
  const type = blob.type || (kind === 'video' ? 'video/mp4' : 'image/png')
  const ext = (kind === 'video' ? DASHBOARD_VIDEO_MIME_EXT : DASHBOARD_IMAGE_MIME_EXT)[type] ?? (kind === 'video' ? 'mp4' : 'png')
  return new File([blob], `higgsfield-${kind}-${requestId.slice(0, 8)}.${ext}`, { type })
}
