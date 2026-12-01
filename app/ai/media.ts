// Client side of Nexow image / video generation (/api/ai/media, credits): start, poll a
// video until it is rendered, hand back the stored URL. Used by the canvas "Generate…"
// dialog and the Copilot's browser-loop generate_media tool.

import { proxyErrorMessage } from '~/connections/providers/lib/ai'

export interface MediaGenerationRequest {
  kind: 'image' | 'video'
  model: string
  prompt: string
  aspectRatio?: string
  duration?: number
}

export interface GeneratedMedia {
  url: string
  mediaType: string
  /** What it cost (settled at the provider's real price). */
  credits: number
}

/** Durations every Nexow video model takes (server/utils/openrouterMedia.ts). */
export const MEDIA_VIDEO_DURATIONS = [4, 6, 8] as const

type State = ({ status: 'completed' } & GeneratedMedia) | { status: 'pending'; token: string; progress: number }

const POLL_MS = 8000

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new DOMException('Stopped waiting', 'AbortError'))
    }, { once: true })
  })
}

async function call(body: Record<string, unknown>, signal?: AbortSignal): Promise<State> {
  try {
    return await $fetch<State>('/api/ai/media', { method: 'POST', body, signal })
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') throw err
    throw new Error(proxyErrorMessage(err))
  }
}

export async function generateMedia(
  req: MediaGenerationRequest,
  opts: { signal?: AbortSignal; onProgress?: (percent: number) => void } = {}
): Promise<GeneratedMedia> {
  let state = await call({ op: 'start', ...req }, opts.signal)
  while (state.status === 'pending') {
    opts.onProgress?.(state.progress)
    await wait(POLL_MS, opts.signal)
    state = await call({ op: 'poll', token: state.token }, opts.signal)
  }
  return { url: state.url, mediaType: state.mediaType, credits: state.credits }
}
