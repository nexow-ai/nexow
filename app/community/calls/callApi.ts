// The browser's side of server/api/calls/*: plain POSTs, and the errors they can answer turned
// into the i18n codes the call UI shows (account.messages.calls.errors.*).

export type CallMedia = 'audio' | 'video'
export type KwamiMode = 'off' | 'talk' | 'notes' | 'silent'

export interface CallJoin {
  callId: string
  kind: 'dm' | 'group'
  media: CallMedia
  status: 'ringing' | 'active'
  kwamiMode: KwamiMode
  url: string
  token: string
}

export type CallErrorCode =
  | 'unavailable' | 'notSignedIn' | 'cannotCall' | 'notMember' | 'notParticipant'
  | 'ended' | 'rateLimited' | 'unsupported' | 'mediaDenied' | 'connectFailed' | 'failed'

const BY_MESSAGE: Record<string, CallErrorCode> = {
  calls_unavailable: 'unavailable',
  not_signed_in: 'notSignedIn',
  cannot_call: 'cannotCall',
  not_member: 'notMember',
  not_participant: 'notParticipant',
  not_initiator: 'notParticipant',
  call_ended: 'ended',
  call_not_found: 'ended',
  rate_limited: 'rateLimited'
}

/** The i18n code for whatever a call route threw. Pure. */
export function callErrorCode(e: unknown): CallErrorCode {
  const err = e as { statusMessage?: string, data?: { statusMessage?: string }, statusCode?: number, status?: number } | null
  const mapped = BY_MESSAGE[err?.data?.statusMessage ?? err?.statusMessage ?? '']
  if (mapped) return mapped
  const status = err?.statusCode ?? err?.status
  if (status === 401) return 'notSignedIn'
  if (status === 429) return 'rateLimited'
  if (status === 503) return 'unavailable'
  return 'failed'
}

export class CallApiError extends Error {
  code: CallErrorCode
  constructor(cause: unknown) {
    const code = callErrorCode(cause)
    super(code)
    this.code = code
  }
}

async function post<T>(url: string, body?: Record<string, unknown>): Promise<T> {
  try {
    // <unknown>: a typed $fetch over ~190 Nitro routes overflows tsc (TS2321).
    return (await $fetch<unknown>(url, { method: 'POST', body })) as T
  } catch (e) {
    throw new CallApiError(e)
  }
}

export const startCall = (target: { peerId: string } | { groupId: string }, media: CallMedia) =>
  post<{ id: string, status: string, existing: boolean }>('/api/calls/start', { ...target, media })
export const answerCall = (id: string, video: boolean) => post<{ id: string }>(`/api/calls/${id}/answer`, { video })
export const declineCall = (id: string) => post(`/api/calls/${id}/decline`)
export const leaveCall = (id: string) => post(`/api/calls/${id}/leave`)
export const endCall = (id: string) => post(`/api/calls/${id}/end`)
export const heartbeatCall = (id: string) => post<{ live: boolean }>(`/api/calls/${id}/heartbeat`)
export const callToken = (id: string) => post<CallJoin>(`/api/calls/${id}/token`)
export const setKwami = (id: string, mode: KwamiMode, locale?: string) => post(`/api/calls/${id}/kwami`, { mode, locale })

/** Best-effort leave on tab close (a beacon survives pagehide; fetch may not). */
export function leaveCallBeacon(id: string): void {
  try {
    navigator.sendBeacon?.(`/api/calls/${id}/leave`, new Blob(['{}'], { type: 'application/json' }))
  } catch { /* the 90 s heartbeat timeout closes it anyway */ }
}

/** The caller's finished calls, newest first (cursor = oldest started_at already shown). */
export async function getCallHistory<T>(before?: string, scope?: { peer?: string, group?: string, limit?: number }): Promise<{ calls: T[], hasMore: boolean }> {
  try {
    const query: Record<string, string | number> = {}
    if (before) query.before = before
    if (scope?.peer) query.peer = scope.peer
    if (scope?.group) query.group = scope.group
    if (scope?.limit) query.limit = scope.limit
    return (await $fetch<unknown>('/api/calls/history', { query })) as { calls: T[], hasMore: boolean }
  } catch (e) {
    throw new CallApiError(e)
  }
}
