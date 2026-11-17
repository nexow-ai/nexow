// useCall — the DM call state machine. LiveKit and the HTTP layer are faked; what must hold:
//   * the caller sits in 'ringing' until someone else is in the room, and an unanswered ring is
//     cancelled by hanging up (end for a 1:1, leave in a group when you did not start it);
//   * a refused call lands in 'error' with the code the UI translates, and no media is left open;
//   * answering connects and goes active; the mic/camera toggles reach LiveKit;
//   * Kwami's private replies arrive over the data channel and nothing else is trusted there;
//   * a second start while a call is open does nothing.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  startCall: vi.fn(), answerCall: vi.fn(), callToken: vi.fn(), endCall: vi.fn(), leaveCall: vi.fn(),
  heartbeatCall: vi.fn(async () => ({ live: true })), setKwami: vi.fn(), leaveCallBeacon: vi.fn()
}))
vi.mock('~/community/calls/callApi', () => {
  class CallApiError extends Error {
    code: string
    constructor(code: string) { super(code); this.code = code }
  }
  return { ...api, CallApiError }
})

const lk = vi.hoisted(() => ({ rooms: [] as any[] }))
vi.mock('livekit-client', () => {
  const RoomEvent = Object.fromEntries(['TrackSubscribed', 'TrackUnsubscribed', 'ParticipantConnected', 'ParticipantDisconnected',
    'ActiveSpeakersChanged', 'TrackMuted', 'TrackUnmuted', 'LocalTrackPublished', 'LocalTrackUnpublished', 'DataReceived', 'Disconnected'].map((k) => [k, k]))
  class Room {
    handlers = new Map<string, (...a: any[]) => void>()
    remoteParticipants = new Map<string, any>()
    localParticipant = {
      identity: 'me', isSpeaking: false, getTrackPublication: () => undefined,
      setMicrophoneEnabled: vi.fn(async () => {}), setCameraEnabled: vi.fn(async () => {}), setScreenShareEnabled: vi.fn(async () => {})
    }
    connect = vi.fn(async () => {})
    disconnect = vi.fn(async () => {})
    constructor() { lk.rooms.push(this) }
    on(ev: string, fn: (...a: any[]) => void) { this.handlers.set(ev, fn); return this }
    emit(ev: string, ...a: any[]) { this.handlers.get(ev)?.(...a) }
  }
  return { Room, RoomEvent, Track: { Kind: { Audio: 'audio' } } }
})

vi.stubGlobal('useRuntimeConfig', () => ({ public: { livekitUrl: 'wss://x' } }))
vi.stubGlobal('useSupabaseClient', () => ({ from: () => ({ select: () => ({ in: async () => ({ data: [] }) }) }) }))

const { useCall } = await import('~/composables/community/useCall')

const join = { callId: 'c1', kind: 'dm', media: 'audio', status: 'ringing', kwamiMode: 'off', url: 'wss://x', token: 't' }
const PEER = '44444444-4444-4444-8444-444444444444'

beforeEach(() => {
  vi.clearAllMocks()
  lk.rooms.length = 0
  useCall().dismiss()
  api.startCall.mockResolvedValue({ id: 'c1', status: 'ringing', existing: false })
  api.callToken.mockResolvedValue(join)
  api.answerCall.mockResolvedValue({ id: 'c1' })
  api.endCall.mockResolvedValue({ ok: true })
  api.leaveCall.mockResolvedValue({ ok: true })
})

describe('useCall', () => {
  it('rings until someone else is in the room, then goes active', async () => {
    const call = useCall()
    await call.start({ peerId: PEER }, 'audio')
    expect(call.phase.value).toBe('ringing')
    expect(call.callId.value).toBe('c1')
    const room = lk.rooms[0]
    room.remoteParticipants.set(PEER, { identity: PEER, isSpeaking: false, getTrackPublication: () => undefined })
    room.emit('ParticipantConnected')
    expect(call.phase.value).toBe('active')
    expect(call.startedAt.value).not.toBeNull()
  })

  it('hanging up an unanswered 1:1 ring ends the call', async () => {
    const call = useCall()
    await call.start({ peerId: PEER }, 'audio')
    await call.hangup()
    expect(api.endCall).toHaveBeenCalledWith('c1')
    expect(call.phase.value).toBe('ended')
    expect(lk.rooms[0].disconnect).toHaveBeenCalled()
  })

  it('a group member who did not start the call leaves instead of ending it', async () => {
    const call = useCall()
    await call.accept('c1', false, [], 'group')
    await call.hangup()
    expect(api.leaveCall).toHaveBeenCalledWith('c1')
    expect(api.endCall).not.toHaveBeenCalled()
  })

  it('a refused call is an error with the translatable code, and nothing stays open', async () => {
    const { CallApiError } = await import('~/community/calls/callApi') as unknown as { CallApiError: new (c: string) => Error }
    api.startCall.mockRejectedValueOnce(new CallApiError('cannotCall'))
    const call = useCall()
    await call.start({ peerId: PEER }, 'video')
    expect(call.phase.value).toBe('error')
    expect(call.error.value).toBe('cannotCall')
    expect(lk.rooms).toHaveLength(0)
    expect(call.busy.value).toBe(false)
  })

  it('answering connects, turns the camera on for a video answer, and toggles reach LiveKit', async () => {
    const call = useCall()
    await call.accept('c1', true)
    expect(api.answerCall).toHaveBeenCalledWith('c1', true)
    expect(call.phase.value).toBe('active')
    const lp = lk.rooms[0].localParticipant
    expect(lp.setCameraEnabled).toHaveBeenCalledWith(true)
    await call.toggleMic()
    expect(lp.setMicrophoneEnabled).toHaveBeenLastCalledWith(false)
    expect(call.micOn.value).toBe(false)
  })

  it('takes Kwami\'s private replies from the data channel, only on its topic', async () => {
    const call = useCall()
    await call.accept('c1', false)
    const room = lk.rooms[0]
    const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o))
    room.emit('DataReceived', enc({ text: 'Added the task.' }), undefined, undefined, 'kwami-reply')
    room.emit('DataReceived', enc({ text: 'ignore me' }), undefined, undefined, 'other')
    room.emit('DataReceived', new TextEncoder().encode('not json'), undefined, undefined, 'kwami-reply')
    expect(call.kwamiReplies.value.map((r) => r.text)).toEqual(['Added the task.'])
  })

  it('does nothing when a call is already open', async () => {
    const call = useCall()
    await call.start({ peerId: PEER }, 'audio')
    await call.start({ peerId: PEER }, 'audio')
    expect(api.startCall).toHaveBeenCalledTimes(1)
  })

  it('reverts the Kwami mode when the server refuses it', async () => {
    const call = useCall()
    await call.accept('c1', false)
    api.setKwami.mockRejectedValueOnce(new Error('nope'))
    await call.setKwamiMode('notes')
    expect(call.kwamiMode.value).toBe('off')
    expect(call.error.value).toBe('failed')
  })
})
