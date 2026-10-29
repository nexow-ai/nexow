// Higgsfield Cloud API — generate an image or a video on the user's own credential
// (Connections → AI → Higgsfield). What /api/connections/higgsfield runs.
//
// Generation is asynchronous on Higgsfield's side: submit returns a request id, the
// status endpoint reports queued → in_progress → completed / failed / nsfw /
// canceled, and a completed request carries the output URL. Two fixed models, one
// per medium, so the route never forwards a caller-chosen path:
//   image → Soul (higgsfield-ai/soul/standard)
//   video → Kling 2.5 Turbo Pro text-to-video (kling-video/v2.5-turbo/pro/text-to-video)
//
// Higgsfield deletes outputs seven days after a request finishes, so the app copies
// the file into its own storage; `download` streams it through here because the
// file's URL comes from Higgsfield's status answer, never from the caller.

import { proxyErrorResponse } from './proxyError'

export const HIGGSFIELD_API = 'https://api.higgsfield.ai'

export type HiggsfieldKind = 'image' | 'video'

export const HIGGSFIELD_MODEL_PATHS: Record<HiggsfieldKind, string> = {
  image: '/higgsfield-ai/soul/standard',
  video: '/kling-video/v2.5-turbo/pro/text-to-video'
}

/** Soul's aspect ratios (its schema's enum). */
export const HIGGSFIELD_ASPECT_RATIOS = ['1:1', '4:3', '3:4', '3:2', '2:3', '5:4', '4:5', '16:9', '9:16', '21:9'] as const
/** Kling 2.5 Turbo's clip lengths, seconds. */
export const HIGGSFIELD_VIDEO_DURATIONS = [5, 10] as const
export const HIGGSFIELD_PROMPT_MAX = 2000
/** The storage bucket the copy lands in takes 50 MB; refuse more up front. */
export const HIGGSFIELD_MAX_MEDIA_BYTES = 50 * 1024 * 1024

export type HiggsfieldStatus = 'queued' | 'in_progress' | 'completed' | 'failed' | 'nsfw' | 'canceled'

const STATUSES = new Set<HiggsfieldStatus>(['queued', 'in_progress', 'completed', 'failed', 'nsfw', 'canceled'])

export function isHiggsfieldRequestId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
}

/** The validated submit body for one medium; throws a readable Error on bad input. */
export function higgsfieldSubmitBody(
  kind: unknown,
  input: { prompt?: unknown; aspectRatio?: unknown; duration?: unknown }
): { kind: HiggsfieldKind; body: Record<string, unknown> } {
  if (kind !== 'image' && kind !== 'video') throw new Error('kind must be "image" or "video"')
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) throw new Error('A prompt is required')
  if (prompt.length > HIGGSFIELD_PROMPT_MAX) throw new Error(`The prompt is over ${HIGGSFIELD_PROMPT_MAX} characters`)
  if (kind === 'image') {
    const aspect = input.aspectRatio ?? '1:1'
    if (!(HIGGSFIELD_ASPECT_RATIOS as readonly unknown[]).includes(aspect)) throw new Error(`Unsupported aspect ratio "${String(aspect)}"`)
    return { kind, body: { prompt, num_images: 1, aspect_ratio: aspect, resolution: '2K' } }
  }
  const duration = Number(input.duration ?? 5)
  if (!(HIGGSFIELD_VIDEO_DURATIONS as readonly number[]).includes(duration)) throw new Error(`Unsupported duration "${String(input.duration)}"`)
  return { kind, body: { prompt, duration } }
}

interface RawStatus {
  status?: unknown
  error?: unknown
  images?: { url?: unknown }[]
  video?: { url?: unknown }
}

export interface HiggsfieldState {
  status: HiggsfieldStatus
  /** The output's location — kept server-side; the client downloads through us. */
  mediaUrl: string | null
  mediaKind: HiggsfieldKind | null
  error: string | null
}

export function normalizeHiggsfieldStatus(raw: RawStatus | null | undefined): HiggsfieldState {
  const status = STATUSES.has(raw?.status as HiggsfieldStatus) ? (raw!.status as HiggsfieldStatus) : 'failed'
  const videoUrl = typeof raw?.video?.url === 'string' ? raw.video.url : null
  const imageUrl = typeof raw?.images?.[0]?.url === 'string' ? (raw.images[0].url as string) : null
  const mediaUrl = videoUrl ?? imageUrl
  const error =
    typeof raw?.error === 'string' ? raw.error
    : raw?.error && typeof raw.error === 'object' ? String((raw.error as { message?: unknown }).message ?? 'Generation failed')
    : status === 'nsfw' ? 'Higgsfield’s moderation rejected this prompt or its output'
    : null
  return {
    status: status === 'completed' && !mediaUrl ? 'failed' : status,
    mediaUrl: mediaUrl && /^https:\/\//i.test(mediaUrl) ? mediaUrl : null,
    mediaKind: videoUrl ? 'video' : imageUrl ? 'image' : null,
    error: status === 'completed' && !mediaUrl ? 'Higgsfield finished without an output file' : error
  }
}

export class HiggsfieldError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'HiggsfieldError'
  }
}

function authHeaders(apiKey: string, secret: string): Record<string, string> {
  return {
    Authorization: `Key ${apiKey}:${secret}`,
    Accept: 'application/json',
    'User-Agent': 'Nexow/1.0'
  }
}

/** fetch, with a dropped connection or a timeout reported as Higgsfield being
 *  unreachable rather than escaping as a bare 500. */
async function reach(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (err) {
    const timedOut = (err as { name?: string })?.name === 'TimeoutError'
    throw new HiggsfieldError(timedOut ? 504 : 502, timedOut ? 'Higgsfield did not answer in time' : 'Could not reach Higgsfield')
  }
}

async function failure(res: Response): Promise<HiggsfieldError> {
  let data: unknown = await res.json().catch(() => null)
  const detail = (data as { detail?: unknown } | null)?.detail
  if (typeof detail === 'string') data = { message: detail }
  const { statusMessage } = proxyErrorResponse({ statusCode: res.status, data }, 'Higgsfield')
  return new HiggsfieldError(res.status, statusMessage)
}

export async function submitHiggsfield(apiKey: string, secret: string, kind: HiggsfieldKind, body: Record<string, unknown>): Promise<string> {
  const res = await reach(`${HIGGSFIELD_API}${HIGGSFIELD_MODEL_PATHS[kind]}`, {
    method: 'POST',
    headers: { ...authHeaders(apiKey, secret), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000)
  })
  if (!res.ok) throw await failure(res)
  const json = (await res.json().catch(() => null)) as { request_id?: unknown } | null
  if (!isHiggsfieldRequestId(json?.request_id)) throw new HiggsfieldError(502, 'Higgsfield accepted the request but returned no request id')
  return json.request_id
}

export async function higgsfieldStatus(apiKey: string, secret: string, requestId: string): Promise<HiggsfieldState> {
  const res = await reach(`${HIGGSFIELD_API}/requests/${requestId}/status`, {
    headers: authHeaders(apiKey, secret),
    signal: AbortSignal.timeout(15_000)
  })
  if (!res.ok) throw await failure(res)
  return normalizeHiggsfieldStatus((await res.json().catch(() => null)) as RawStatus | null)
}
