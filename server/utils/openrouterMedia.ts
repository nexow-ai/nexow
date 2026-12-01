// Image and video generation on Nexow's OpenRouter account, metered in credits — what
// /api/ai/media (the canvas "Generate…" dialog) and the Copilot's generate_media tool run.
//
//   image: POST /v1/images — synchronous, the picture comes back in the response.
//   video: POST /v1/videos — a job; poll GET /v1/videos/{id} until `completed`, then
//          download /v1/videos/{id}/content.
//
// Credits: the model's catalog estimate (estUsd) is HELD before the call and the real
// OpenRouter `usage.cost` is settled when the media lands. Finished media is copied to
// the `profile-posts` bucket (where canvas uploads live), so the URL never expires.
// A video's state between polls travels in an encrypted token (job, hold, owner), so
// nothing is stored for a job and only its owner can poll it.

import type { H3Event } from 'h3'
import { isNexowModel, nexowModel } from '~/ai/models'
import { creditsForCostUsd } from '~/codegen/credits'
import { holdFlatCredits, settleFlatHold, type FlatHold } from './billing/credits'
import { OPENROUTER_API } from './platformAi'
import { decryptSecret, encryptSecret } from './secretBox'
import { serviceRoleClient } from './supabaseService'
import { AI_PROVIDER_UNAVAILABLE } from './aiProviderError'

export type MediaKind = 'image' | 'video'

export interface MediaRequest {
  kind: MediaKind
  model: string
  prompt: string
  aspectRatio: string
  /** Seconds (video only). */
  duration: number
}

export type MediaState =
  | { status: 'completed'; url: string; mediaType: string; credits: number }
  | { status: 'pending'; token: string; progress: number }

/** The canvas dialog's list (Higgsfield's too); a model that takes fewer answers 400
 *  naming the ones it does. */
export const MEDIA_ASPECT_RATIOS = ['1:1', '4:3', '3:4', '3:2', '2:3', '5:4', '4:5', '16:9', '9:16', '21:9'] as const
/** Durations every catalog video model takes. */
export const MEDIA_VIDEO_DURATIONS = [4, 6, 8] as const
const PROMPT_MAX = 4000
/** A video renders for minutes; its hold must outlive the render. */
const VIDEO_HOLD_TTL_S = 30 * 60
const MAX_BYTES = 200 * 1024 * 1024

/** Validate a request body (400 on anything off-contract). */
export function mediaRequest(body: Record<string, unknown>): MediaRequest {
  const kind = body.kind === 'video' ? 'video' : body.kind === 'image' ? 'image' : null
  if (!kind) throw createError({ statusCode: 400, statusMessage: 'kind must be "image" or "video"' })
  const model = typeof body.model === 'string' ? body.model : ''
  if (!isNexowModel(model, kind)) throw createError({ statusCode: 400, statusMessage: `model "${model}" is not a ${kind} model` })
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, PROMPT_MAX) : ''
  if (!prompt) throw createError({ statusCode: 400, statusMessage: 'A prompt is required' })
  const aspectRatio = (MEDIA_ASPECT_RATIOS as readonly unknown[]).includes(body.aspectRatio) ? String(body.aspectRatio) : kind === 'video' ? '16:9' : '1:1'
  const duration = (MEDIA_VIDEO_DURATIONS as readonly unknown[]).includes(Number(body.duration)) ? Number(body.duration) : 6
  return { kind, model, prompt, aspectRatio, duration }
}

/** The credits held for a request (the catalog estimate, rounded up). */
export function mediaEstimate(req: MediaRequest): number {
  const per = nexowModel(req.model)?.estUsd ?? 1
  return creditsForCostUsd(req.kind === 'video' ? per * req.duration : per)
}

async function openrouter<T>(key: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${OPENROUTER_API}/v1${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Nexow', ...init?.headers },
    signal: init?.signal ?? AbortSignal.timeout(120_000)
  })
  if (res.ok) return (await res.json()) as T
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null
  const message = body?.error?.message ?? `HTTP ${res.status}`
  // The operator's account (out of credits, bad key) or OpenRouter itself: not the user's doing.
  if (res.status === 401 || res.status === 402 || res.status === 403 || res.status >= 500) {
    console.error(`[ai/media] OpenRouter ${path} failed (${res.status}): ${message}. No user credits were charged.`)
    throw createError({ statusCode: 503, statusMessage: AI_PROVIDER_UNAVAILABLE })
  }
  throw createError({ statusCode: res.status === 429 ? 429 : 400, statusMessage: message.slice(0, 300) })
}

async function store(userId: string, name: string, bytes: Uint8Array, mediaType: string): Promise<string> {
  const ext = mediaType.split('/')[1]?.replace('jpeg', 'jpg') || 'bin'
  const path = `${userId}/dashboard-media/${name}.${ext}`
  const bucket = serviceRoleClient().storage.from('profile-posts')
  const { error } = await bucket.upload(path, bytes, { contentType: mediaType, upsert: true, cacheControl: '3600' })
  if (error) throw createError({ statusCode: 502, statusMessage: `Could not store the generated ${mediaType.split('/')[0]}` })
  return bucket.getPublicUrl(path).data.publicUrl
}

/** Settle at OpenRouter's real cost (the estimate when it reported none). */
async function settle(hold: FlatHold, req: MediaRequest, costUsd: number | undefined): Promise<number> {
  const credits = costUsd !== undefined && costUsd >= 0 ? creditsForCostUsd(costUsd) : hold.granted
  await settleFlatHold(serviceRoleClient(), hold, credits, {
    model: req.model,
    kind: 'media',
    label: req.prompt,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...(costUsd !== undefined ? { costUsd } : {}), media: req.kind }
  })
  return Math.min(credits, hold.granted)
}

async function hold(userId: string, req: MediaRequest): Promise<FlatHold> {
  const credits = mediaEstimate(req)
  const held = await holdFlatCredits(serviceRoleClient(), userId, {
    credits,
    min: credits,
    kind: 'media',
    model: req.model,
    label: req.prompt,
    route: '/api/ai/media',
    idempotencyKey: crypto.randomUUID()
  }, req.kind === 'video' ? VIDEO_HOLD_TTL_S : undefined)
  if (!held) throw createError({ statusCode: 402, statusMessage: 'insufficient_credits', data: { error: 'insufficient_credits' } })
  return held
}

interface JobToken { u: string; j: string; h: string; g: number; r: MediaRequest }

async function sealToken(t: JobToken, event?: H3Event): Promise<string> {
  const { ciphertext, iv } = await encryptSecret(JSON.stringify(t), event)
  return `${iv}.${ciphertext}`
}

async function openToken(userId: string, token: string, event?: H3Event): Promise<JobToken> {
  try {
    const [iv, ciphertext] = token.split('.')
    const t = JSON.parse(await decryptSecret(ciphertext ?? '', iv ?? '', event)) as JobToken
    if (t.u === userId) return t
  } catch {
    // falls through: a forged, foreign or corrupt token reads the same
  }
  throw createError({ statusCode: 404, statusMessage: 'Unknown generation' })
}

/** Start a generation: an image comes back finished, a video as a job to poll. */
export async function startMedia(userId: string, req: MediaRequest, key: string, event?: H3Event): Promise<MediaState> {
  const held = await hold(userId, req)
  try {
    if (req.kind === 'image') {
      const res = await openrouter<{ data?: Array<{ b64_json?: string; url?: string; media_type?: string }>; usage?: { cost?: number } }>(key, '/images', {
        method: 'POST',
        body: JSON.stringify({ model: req.model, prompt: req.prompt, aspect_ratio: req.aspectRatio, n: 1, response_format: 'b64_json' })
      })
      const img = res.data?.[0]
      const bytes = img?.b64_json
        ? Uint8Array.from(atob(img.b64_json), (c) => c.charCodeAt(0))
        : img?.url ? new Uint8Array(await (await fetch(img.url)).arrayBuffer()) : null
      if (!bytes?.length) throw createError({ statusCode: 502, statusMessage: 'The model returned no image' })
      const mediaType = img?.media_type || 'image/png'
      const url = await store(userId, `ai-${crypto.randomUUID()}`, bytes, mediaType)
      return { status: 'completed', url, mediaType, credits: await settle(held, req, res.usage?.cost) }
    }
    const job = await openrouter<{ id: string }>(key, '/videos', {
      method: 'POST',
      body: JSON.stringify({ model: req.model, prompt: req.prompt, aspect_ratio: req.aspectRatio, duration: req.duration })
    })
    return { status: 'pending', progress: 0, token: await sealToken({ u: userId, j: job.id, h: held.holdId, g: held.granted, r: req }, event) }
  } catch (err) {
    await settleFlatHold(serviceRoleClient(), held, 0, { model: req.model, kind: 'media', label: req.prompt, usage: {} }).catch(() => {})
    throw err
  }
}

/** One poll of a video job. Finished: stored, settled, URL returned. Failed: released. */
export async function pollMedia(userId: string, token: string, key: string, event?: H3Event): Promise<MediaState> {
  const t = await openToken(userId, token, event)
  const held: FlatHold = { holdId: t.h, granted: t.g }
  const job = await openrouter<{ status: string; progress?: number; usage?: { cost?: number }; error?: string | { message?: string } }>(key, `/videos/${encodeURIComponent(t.j)}`)
  if (job.status === 'completed') {
    const res = await fetch(`${OPENROUTER_API}/v1/videos/${encodeURIComponent(t.j)}/content`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(120_000)
    })
    const length = Number(res.headers.get('content-length') ?? 0)
    if (!res.ok || length > MAX_BYTES) throw createError({ statusCode: 502, statusMessage: 'Could not download the generated video' })
    const mediaType = res.headers.get('content-type')?.split(';')[0] || 'video/mp4'
    // Named by the job: a repeated poll overwrites the same file instead of adding one.
    const url = await store(userId, `ai-video-${t.j.replace(/[^\w-]/g, '')}`, new Uint8Array(await res.arrayBuffer()), mediaType)
    return { status: 'completed', url, mediaType, credits: await settle(held, t.r, job.usage?.cost) }
  }
  if (['failed', 'cancelled', 'expired'].includes(job.status)) {
    await settleFlatHold(serviceRoleClient(), held, 0, { model: t.r.model, kind: 'media', label: t.r.prompt, usage: {} })
    const reason = typeof job.error === 'string' ? job.error : job.error?.message
    throw createError({ statusCode: 422, statusMessage: reason?.slice(0, 300) || `The video generation ${job.status}` })
  }
  return { status: 'pending', token, progress: Math.max(0, Math.min(100, Number(job.progress ?? 0))) }
}

/** Start and wait to the end — for server-side callers (a Copilot run's generate_media). */
export async function generateMedia(userId: string, req: MediaRequest, key: string, signal?: AbortSignal): Promise<Extract<MediaState, { status: 'completed' }>> {
  let state = await startMedia(userId, req, key)
  const deadline = Date.now() + 15 * 60_000
  while (state.status === 'pending') {
    if (signal?.aborted || Date.now() > deadline) throw createError({ statusCode: 504, statusMessage: 'The video is still rendering — try again later' })
    await new Promise((r) => setTimeout(r, 10_000))
    state = await pollMedia(userId, state.token, key)
  }
  return state
}
