// The browser's side of server/api/rooms/[id]/live/*: four POSTs, and the errors they can
// answer turned into the i18n codes the live UI shows (community.chat.live.errors.*).

export interface LiveSources {
  camera: boolean
  screen: boolean
  mic: boolean
}

export interface LiveJoin {
  sessionId: string
  url: string
  token: string
}

export interface LiveViewerJoin extends LiveJoin {
  hostId: string
  startedAt: string
  sources: Partial<LiveSources> | null
  recording: boolean
  // cohost: a viewer the host brought on stage (0211) — the token publishes camera + mic.
  role: 'host' | 'cohost' | 'viewer'
}

export type LiveErrorCode =
  | 'unavailable'
  | 'notSignedIn'
  | 'notOwner'
  | 'mainRoom'
  | 'noSources'
  | 'rateLimited'
  | 'notLive'
  | 'roomNotFound'
  | 'failed'

const BY_STATUS_MESSAGE: Record<string, LiveErrorCode> = {
  live_unavailable: 'unavailable',
  not_signed_in: 'notSignedIn',
  not_owner: 'notOwner',
  not_host: 'notOwner',
  main_room: 'mainRoom',
  invalid_sources: 'noSources',
  rate_limited: 'rateLimited',
  not_live: 'notLive',
  room_not_found: 'roomNotFound'
}

/** The i18n code for whatever a live route threw. Pure. */
export function liveErrorCode(e: unknown): LiveErrorCode {
  const err = e as { statusMessage?: string; data?: { statusMessage?: string }; statusCode?: number; status?: number } | null
  const message = err?.data?.statusMessage ?? err?.statusMessage ?? ''
  const mapped = BY_STATUS_MESSAGE[message]
  if (mapped) return mapped
  const status = err?.statusCode ?? err?.status
  if (status === 401) return 'notSignedIn'
  if (status === 429) return 'rateLimited'
  if (status === 503) return 'unavailable'
  return 'failed'
}

export class LiveApiError extends Error {
  constructor(readonly code: LiveErrorCode) {
    super(code)
  }
}

async function post<T>(roomId: string, action: string, body: Record<string, unknown>): Promise<T> {
  try {
    // `$fetch<unknown>` + a cast: Nitro's typed `$fetch<T>(route)` stops resolving to T once the
    // app has enough routes (TS2322), so the response type is asserted instead.
    return await ($fetch<unknown>(`/api/rooms/${encodeURIComponent(roomId)}/live/${action}`, { method: 'POST', body }) as Promise<T>)
  } catch (e) {
    throw new LiveApiError(liveErrorCode(e))
  }
}

export function startLive(roomId: string, sources: LiveSources, record: boolean): Promise<LiveJoin> {
  return post<LiveJoin>(roomId, 'start', { sources, record })
}

export function joinLive(roomId: string): Promise<LiveViewerJoin> {
  return post<LiveViewerJoin>(roomId, 'token', {})
}

export async function heartbeatLive(roomId: string, sessionId: string): Promise<boolean> {
  const res = await post<{ live: boolean }>(roomId, 'heartbeat', { sessionId })
  return res.live
}

export function endLive(roomId: string, sessionId: string, extra: { recordingUrl?: string; peakViewers?: number } = {}): Promise<{ ended: boolean }> {
  return post<{ ended: boolean }>(roomId, 'end', { sessionId, ...extra })
}

/**
 * End from `pagehide`: the tab is going away, so no awaited fetch will finish. A beacon
 * carries the session cookie (same origin) and the route reads a text body as JSON.
 */
export function endLiveBeacon(roomId: string, sessionId: string, peakViewers: number): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return false
  const body = new Blob([JSON.stringify({ sessionId, peakViewers })], { type: 'text/plain' })
  return navigator.sendBeacon(`/api/rooms/${encodeURIComponent(roomId)}/live/end`, body)
}
