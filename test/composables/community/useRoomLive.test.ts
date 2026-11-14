// useRoomLive — a room live session in the browser, against a fake LiveKit Room and fake
// devices. What must hold:
//   host:   the screen picker comes FIRST (the click's activation), then mic, then camera;
//           the session opens, the tracks go out as separate sources, the tab holds the
//           capture lock + a wake lock; a cancelled picker is silent; a busy recorder or a
//           refused start leaves nothing open; "Stop sharing" keeps a camera session going;
//           End disconnects everyone, frees everything and posts the recording to the room
//           (or offers it as a download when the upload is refused);
//   viewer: Watch connects subscribe-only, maps screen / camera / audio, hides a muted
//           camera, follows the viewer count, and ends when the host does; the host's own
//           session from another tab is offered for ending instead of watched.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { isRoomLiveBusy, registerRecorderIdle } from '~/capture/captureLock'

// ── Fake LiveKit ──────────────────────────────────────────────────────────────────────────
const lk = vi.hoisted(() => {
  const RoomEvent = {
    TrackSubscribed: 'trackSubscribed',
    TrackUnsubscribed: 'trackUnsubscribed',
    TrackMuted: 'trackMuted',
    TrackUnmuted: 'trackUnmuted',
    ParticipantConnected: 'participantConnected',
    ParticipantDisconnected: 'participantDisconnected',
    AudioPlaybackStatusChanged: 'audioPlaybackChanged',
    Disconnected: 'disconnected'
  }
  const Source = { Camera: 'camera', Microphone: 'microphone', ScreenShare: 'screen_share', ScreenShareAudio: 'screen_share_audio' }
  const rooms: any[] = []
  class Room {
    handlers = new Map<string, ((...a: unknown[]) => void)[]>()
    remoteParticipants = new Map<string, unknown>()
    /** The server's count (hidden viewers included). */
    numParticipants = 0
    canPlaybackAudio = true
    published: { track: unknown, source: string }[] = []
    pubs = new Map<string, { mute: () => Promise<void>, unmute: () => Promise<void> }>()
    localParticipant = {
      publishTrack: vi.fn(async (track: unknown, opts: { source: string }) => {
        this.published.push({ track, source: opts.source })
        const pub = { mute: vi.fn(async () => {}), unmute: vi.fn(async () => {}) }
        this.pubs.set(opts.source, pub)
        return pub
      }),
      unpublishTrack: vi.fn(async () => undefined),
      getTrackPublication: vi.fn((source: string) => this.pubs.get(source))
    }
    connect = vi.fn(async () => {})
    disconnect = vi.fn(async () => {})
    startAudio = vi.fn(async () => { this.canPlaybackAudio = true })
    constructor(public opts: unknown) {
      rooms.push(this)
    }
    on(event: string, fn: (...a: unknown[]) => void) {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn])
      return this
    }
    emit(event: string, ...args: unknown[]) {
      for (const fn of this.handlers.get(event) ?? []) fn(...args)
    }
  }
  return { rooms, Room, RoomEvent, Track: { Source } }
})
vi.mock('livekit-client', () => lk)

// ── The server routes ─────────────────────────────────────────────────────────────────────
const api = vi.hoisted(() => ({
  startLive: vi.fn(),
  joinLive: vi.fn(),
  heartbeatLive: vi.fn(async () => true),
  endLive: vi.fn(async () => ({ ended: true })),
  endLiveBeacon: vi.fn(() => true)
}))
vi.mock('~/community/live/liveApi', async (orig) => ({ ...(await orig<object>()), ...api }))

const rec = vi.hoisted(() => ({
  handle: null as null | { stop: ReturnType<typeof vi.fn>, setSources: ReturnType<typeof vi.fn> },
  start: vi.fn()
}))
vi.mock('~/community/live/liveRecording', () => ({ startLiveRecording: rec.start }))

// ── Nuxt context ──────────────────────────────────────────────────────────────────────────
const wake = vi.hoisted(() => ({ requestHold: vi.fn(), releaseHold: vi.fn() }))
const storage = vi.hoisted(() => ({
  getPublicUrl: vi.fn((path: string) => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/profile-posts/${path}` } }))
}))
const upload = vi.hoisted(() => ({ resumable: vi.fn() }))
vi.mock('~/capture/resumableUpload', () => ({ uploadResumable: upload.resumable }))
// The stage (0211): rows over postgres_changes; reactions: a private broadcast topic.
const rt = vi.hoisted(() => ({
  stageRows: [] as { profile_id: string, state: string }[],
  stageHandler: null as null | ((p: { new: Record<string, unknown> }) => void),
  reactionHandler: null as null | ((p: { payload: Record<string, unknown> }) => void),
  topics: [] as { name: string, opts?: unknown }[],
  rpc: vi.fn(async () => ({ data: null, error: null }))
}))
function rtChannel(name: string, opts?: unknown) {
  rt.topics.push({ name, opts })
  const ch = {
    on: (type: string, _filter: unknown, fn: (p: never) => void) => {
      if (type === 'postgres_changes') rt.stageHandler = fn as never
      if (type === 'broadcast') rt.reactionHandler = fn as never
      return ch
    },
    subscribe: () => ch,
    unsubscribe: async () => 'ok'
  }
  return ch
}
function rtFrom(table: string) {
  const c: Record<string, unknown> = {}
  c.select = () => c
  c.eq = () => c
  c.in = () => Promise.resolve({ data: table === 'profiles' ? [{ id: 'fan', username: 'fan', display_name: 'Fan', avatar_url: null }] : [], error: null })
  c.then = (resolve: (v: unknown) => void) => resolve({ data: table === 'chat_room_live_stage' ? rt.stageRows : [], error: null })
  return c
}
mockNuxtImport('useSupabaseClient', () => () => ({
  storage: { from: () => storage },
  auth: { getSession: async () => ({ data: { session: { access_token: 'user-jwt' } } }) },
  from: rtFrom,
  channel: rtChannel,
  rpc: rt.rpc
}))
mockNuxtImport('useAuth', () => () => ({ userId: ref('me') }))
mockNuxtImport('useWakeLock', () => () => wake)

const { useRoomLive, prepareRoomLive, abortRoomLive } = await import('~/composables/community/useRoomLive')

// ── Fake devices ──────────────────────────────────────────────────────────────────────────
function fakeTrack(kind: 'audio' | 'video', label: string) {
  const listeners = new Map<string, () => void>()
  return {
    kind,
    label,
    readyState: 'live',
    enabled: true,
    contentHint: '',
    stop: vi.fn(),
    addEventListener: vi.fn((e: string, fn: () => void) => { listeners.set(e, fn) }),
    removeEventListener: vi.fn((e: string) => { listeners.delete(e) }),
    fire: (e: string) => listeners.get(e)?.()
  }
}
const calls: string[] = []
let screen = fakeTrack('video', 'screen')
let camera = fakeTrack('video', 'camera')
let mic = fakeTrack('audio', 'mic')
const devices = {
  getDisplayMedia: vi.fn(async () => {
    calls.push('screen')
    return { getVideoTracks: () => [screen], getAudioTracks: () => [] }
  }),
  getUserMedia: vi.fn(async (c: MediaStreamConstraints) => {
    calls.push(c.audio ? 'mic' : 'camera')
    return c.audio
      ? { getAudioTracks: () => [mic], getVideoTracks: () => [] }
      : { getAudioTracks: () => [], getVideoTracks: () => [camera] }
  })
}

const JOIN = { sessionId: 'sess-1', url: 'wss://lk.test', token: 'tok-host' }
const all = { roomId: 'room-1', screen: true, camera: true, mic: true, record: false }

beforeEach(async () => {
  abortRoomLive()
  useRoomLive().dismiss()
  lk.rooms.length = 0
  calls.length = 0
  screen = fakeTrack('video', 'screen')
  camera = fakeTrack('video', 'camera')
  mic = fakeTrack('audio', 'mic')
  Object.defineProperty(navigator, 'mediaDevices', { value: devices, configurable: true })
  devices.getDisplayMedia.mockClear()
  devices.getUserMedia.mockClear()
  for (const fn of Object.values(api)) fn.mockClear()
  api.startLive.mockReset().mockResolvedValue(JOIN)
  api.joinLive.mockReset()
  api.heartbeatLive.mockReset().mockResolvedValue(true)
  wake.requestHold.mockClear()
  wake.releaseHold.mockClear()
  upload.resumable.mockReset().mockImplementation(async (input: { onProgress?: (s: number, t: number) => void, file: Blob }) => {
    input.onProgress?.(input.file.size, input.file.size)
  })
  Object.assign(useRuntimeConfig().public, { supabase: { url: 'https://x.supabase.co', key: 'anon-key' } })
  rec.handle = null
  rec.start.mockReset().mockImplementation(() => {
    rec.handle = { stop: vi.fn(async () => new Blob(['x'], { type: 'video/webm' })), setSources: vi.fn() }
    return rec.handle
  })
  registerRecorderIdle(() => true)
  await prepareRoomLive()
})

describe('going live (host)', () => {
  it('asks for the screen first, then the mic, then the camera, and publishes each as its own source', async () => {
    const live = useRoomLive()
    expect(await live.goLive(all)).toBe(true)
    expect(calls).toEqual(['screen', 'mic', 'camera'])
    expect(api.startLive).toHaveBeenCalledWith('room-1', { screen: true, camera: true, mic: true }, false)
    const room = lk.rooms[0]
    expect(room.connect).toHaveBeenCalledWith('wss://lk.test', 'tok-host')
    expect(room.published.map((p: { source: string }) => p.source)).toEqual(['screen_share', 'camera', 'microphone'])
    expect(live.phase.value).toBe('live')
    expect(live.role.value).toBe('host')
    expect(live.sessionId.value).toBe('sess-1')
    expect(isRoomLiveBusy()).toBe(true)
    expect(wake.requestHold).toHaveBeenCalledWith('room-live')
  })

  it('goes back quietly when the screen picker is cancelled', async () => {
    devices.getDisplayMedia.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'))
    const live = useRoomLive()
    expect(await live.goLive(all)).toBe(false)
    expect(api.startLive).not.toHaveBeenCalled()
    expect(live.phase.value).toBe('idle')
    expect(live.error.value).toBeNull()
    expect(isRoomLiveBusy()).toBe(false)
  })

  it('refuses while a screen recording is running, before opening any device', async () => {
    registerRecorderIdle(() => false)
    const live = useRoomLive()
    expect(await live.goLive(all)).toBe(false)
    expect(live.error.value).toBe('recorderBusy')
    expect(devices.getDisplayMedia).not.toHaveBeenCalled()
  })

  it('closes every device when the server refuses', async () => {
    const { LiveApiError } = await import('~/community/live/liveApi')
    api.startLive.mockRejectedValueOnce(new LiveApiError('notOwner'))
    const live = useRoomLive()
    expect(await live.goLive(all)).toBe(false)
    expect(live.error.value).toBe('notOwner')
    expect(screen.stop).toHaveBeenCalled()
    expect(camera.stop).toHaveBeenCalled()
    expect(mic.stop).toHaveBeenCalled()
    expect(lk.rooms).toHaveLength(0)
    expect(isRoomLiveBusy()).toBe(false)
  })

  it('goes on without a mic the browser won\'t give, and says so', async () => {
    devices.getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.audio) throw new DOMException('no', 'NotAllowedError')
      return { getAudioTracks: () => [], getVideoTracks: () => [camera] }
    })
    const live = useRoomLive()
    expect(await live.goLive(all)).toBe(true)
    expect(live.notice.value).toBe('micUnavailable')
    expect(api.startLive).toHaveBeenCalledWith('room-1', { screen: true, camera: true, mic: false }, false)
    devices.getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => (c.audio
      ? { getAudioTracks: () => [mic], getVideoTracks: () => [] }
      : { getAudioTracks: () => [], getVideoTracks: () => [camera] }))
  })

  it('keeps a camera session going when the browser\'s "Stop sharing" ends the screen', async () => {
    const live = useRoomLive()
    await live.goLive(all)
    screen.fire('ended')
    await vi.waitFor(() => expect(lk.rooms[0].localParticipant.unpublishTrack).toHaveBeenCalledWith(screen, true))
    expect(live.phase.value).toBe('live')
    expect(live.local.value.screen).toBeNull()
  })

  it('ends when the screen was all there was', async () => {
    const live = useRoomLive()
    await live.goLive({ ...all, camera: false })
    screen.fire('ended')
    await vi.waitFor(() => expect(live.phase.value).toBe('ended'))
    expect(api.endLive).toHaveBeenCalledWith('room-1', 'sess-1', { peakViewers: 0 })
  })

  it('mutes and unmutes the mic through its publication', async () => {
    const live = useRoomLive()
    await live.goLive(all)
    await live.toggleMic()
    expect(live.muted.value.mic).toBe(true)
    expect(lk.rooms[0].pubs.get('microphone').mute).toHaveBeenCalled()
    await live.toggleMic()
    expect(live.muted.value.mic).toBe(false)
  })

  it('ends: drops everyone, frees the devices and the locks', async () => {
    const live = useRoomLive()
    await live.goLive(all)
    const room = lk.rooms[0]
    // Viewers are hidden: the count is the server's, host included.
    room.numParticipants = 3
    room.emit('participantConnected', {})
    expect(live.viewers.value).toBe(2)
    await live.end()
    expect(room.disconnect).toHaveBeenCalled()
    expect(api.endLive).toHaveBeenCalledWith('room-1', 'sess-1', { peakViewers: 2 })
    expect(screen.stop).toHaveBeenCalled()
    expect(camera.stop).toHaveBeenCalled()
    expect(mic.stop).toHaveBeenCalled()
    expect(live.phase.value).toBe('ended')
    expect(isRoomLiveBusy()).toBe(false)
    expect(wake.releaseHold).toHaveBeenCalledWith('room-live')
  })

  it('posts the recording to the room when it ends', async () => {
    const live = useRoomLive()
    await live.goLive({ ...all, record: true })
    expect(live.recording.value.state).toBe('recording')
    await live.end()
    expect(upload.resumable).toHaveBeenCalledWith(expect.objectContaining({
      supabaseUrl: 'https://x.supabase.co',
      apiKey: 'anon-key',
      accessToken: 'user-jwt',
      bucket: 'profile-posts',
      objectName: 'me/room-live/sess-1.webm',
      contentType: 'video/webm',
      upsert: true
    }))
    expect(api.endLive).toHaveBeenLastCalledWith('room-1', 'sess-1', {
      recordingUrl: 'https://x.supabase.co/storage/v1/object/public/profile-posts/me/room-live/sess-1.webm'
    })
    expect(live.recording.value).toEqual({ state: 'posted', url: expect.stringContaining('/room-live/sess-1.webm') })
  })

  it('offers the recording as a download when the upload is refused', async () => {
    upload.resumable.mockRejectedValueOnce(new Error('413'))
    const createObjectURL = vi.fn(() => 'blob:rec')
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }))
    const live = useRoomLive()
    await live.goLive({ ...all, record: true })
    await live.end()
    expect(live.recording.value).toMatchObject({ state: 'failed', blobUrl: 'blob:rec' })
    expect(api.endLive).toHaveBeenCalledTimes(1)
  })

  it('stops when the server says the session is over', async () => {
    vi.useFakeTimers()
    try {
      const live = useRoomLive()
      await live.goLive(all)
      api.heartbeatLive.mockResolvedValueOnce(false)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(api.heartbeatLive).toHaveBeenCalledWith('room-1', 'sess-1')
      await vi.waitFor(() => expect(live.phase.value).toBe('ended'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends on an account switch, without uploading anything', async () => {
    const live = useRoomLive()
    await live.goLive({ ...all, record: true })
    abortRoomLive()
    expect(api.endLive).toHaveBeenCalledWith('room-1', 'sess-1', { peakViewers: 0 })
    expect(upload.resumable).not.toHaveBeenCalled()
    expect(live.phase.value).toBe('idle')
    expect(isRoomLiveBusy()).toBe(false)
  })
})

describe('watching (viewer)', () => {
  const VIEW = { sessionId: 'sess-9', url: 'wss://lk.test', token: 'tok-viewer', hostId: 'host', startedAt: '2026-11-13T20:00:00Z', sources: { screen: true }, recording: false, role: 'viewer' as const }

  function track(sid: string) {
    return { sid, detach: vi.fn(), attach: vi.fn() }
  }

  it('connects, and sorts what it receives into screen, camera and sound', async () => {
    api.joinLive.mockResolvedValueOnce(VIEW)
    const live = useRoomLive()
    await live.watch('room-2')
    const room = lk.rooms[0]
    expect(room.connect).toHaveBeenCalledWith('wss://lk.test', 'tok-viewer')
    expect(live.phase.value).toBe('live')
    room.emit('trackSubscribed', track('t1'), { trackSid: 't1', source: 'screen_share', isMuted: false })
    room.emit('trackSubscribed', track('t2'), { trackSid: 't2', source: 'camera', isMuted: false })
    room.emit('trackSubscribed', track('t3'), { trackSid: 't3', source: 'microphone', isMuted: false })
    expect(live.screenTrack.value?.id).toBe('t1')
    expect(live.cameraTrack.value?.id).toBe('t2')
    expect(live.audioTracks.value.map((a) => a.id)).toEqual(['t3'])

    room.emit('trackMuted', { trackSid: 't2' }, { identity: 'host' })
    expect(live.cameraTrack.value).toBeNull()
    room.emit('trackUnmuted', { trackSid: 't2' }, { identity: 'host' })
    expect(live.cameraTrack.value?.id).toBe('t2')
  })

  it('counts the audience from the server (viewers are hidden from each other)', async () => {
    vi.useFakeTimers()
    try {
      api.joinLive.mockResolvedValueOnce(VIEW)
      const live = useRoomLive()
      await live.watch('room-2')
      // Before the server's first room update, a viewer counts themself.
      expect(live.viewers.value).toBe(1)
      const room = lk.rooms[0]
      room.numParticipants = 4 // host + me + two others
      await vi.advanceTimersByTimeAsync(5000)
      expect(live.viewers.value).toBe(3)
      live.leave()
      room.numParticipants = 9
      await vi.advanceTimersByTimeAsync(10_000)
      expect(live.viewers.value).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends with the host', async () => {
    api.joinLive.mockResolvedValueOnce(VIEW)
    const live = useRoomLive()
    await live.watch('room-2')
    lk.rooms[0].emit('disconnected')
    expect(live.phase.value).toBe('ended')
    expect(live.roomId.value).toBe('room-2')
  })

  it('leaves without ending anything', async () => {
    api.joinLive.mockResolvedValueOnce(VIEW)
    const live = useRoomLive()
    await live.watch('room-2')
    live.leave()
    expect(lk.rooms[0].disconnect).toHaveBeenCalled()
    expect(live.phase.value).toBe('idle')
    expect(api.endLive).not.toHaveBeenCalled()
  })

  it('needs a click for the sound when the browser holds it', async () => {
    api.joinLive.mockResolvedValueOnce(VIEW)
    const live = useRoomLive()
    await live.watch('room-2')
    const room = lk.rooms[0]
    room.canPlaybackAudio = false
    room.emit('audioPlaybackChanged')
    expect(live.audioBlocked.value).toBe(true)
    await live.startAudio()
    expect(room.startAudio).toHaveBeenCalled()
    expect(live.audioBlocked.value).toBe(false)
  })

  it('stays idle, without an error, when the room is not live', async () => {
    const { LiveApiError } = await import('~/community/live/liveApi')
    api.joinLive.mockRejectedValueOnce(new LiveApiError('notLive'))
    const live = useRoomLive()
    await live.watch('room-2')
    expect(live.phase.value).toBe('idle')
    expect(live.error.value).toBeNull()
    expect(lk.rooms).toHaveLength(0)
  })

  it('offers to end the user\'s own session from another tab instead of watching it', async () => {
    api.joinLive.mockResolvedValueOnce({ ...VIEW, role: 'host' })
    const live = useRoomLive()
    await live.watch('room-2')
    expect(lk.rooms).toHaveLength(0)
    expect(live.hostElsewhere.value).toEqual({ roomId: 'room-2', sessionId: 'sess-9' })
    await live.endElsewhere()
    expect(api.endLive).toHaveBeenCalledWith('room-2', 'sess-9')
    expect(live.hostElsewhere.value).toBeNull()
  })
})

describe('the stage and reactions (0211)', () => {
  const VIEW = { sessionId: 'sess-9', url: 'wss://lk.test', token: 'tok', hostId: 'host', startedAt: '2026-11-13T20:00:00Z', sources: { camera: true }, recording: false, role: 'viewer' as const }

  beforeEach(() => {
    rt.stageRows = []
    rt.stageHandler = null
    rt.reactionHandler = null
    rt.topics = []
    rt.rpc.mockReset().mockResolvedValue({ data: null, error: null })
  })

  it('subscribes to the session\'s stage and the room\'s private reaction topic', async () => {
    api.joinLive.mockResolvedValueOnce(VIEW)
    const live = useRoomLive()
    await live.watch('room-2')
    expect(rt.topics.map((t) => t.name)).toEqual(['room-live-stage-sess-9', 'room-live:room-2'])
    expect(rt.topics[1]!.opts).toEqual({ config: { private: true } })
  })

  it('puts the host\'s picture first and a co-host\'s camera in a tile', async () => {
    api.joinLive.mockResolvedValueOnce(VIEW)
    const live = useRoomLive()
    await live.watch('room-2')
    const room = lk.rooms[0]
    room.emit('trackSubscribed', { sid: 'c2', detach: vi.fn() }, { trackSid: 'c2', source: 'camera', isMuted: false }, { identity: 'guest' })
    room.emit('trackSubscribed', { sid: 'c1', detach: vi.fn() }, { trackSid: 'c1', source: 'camera', isMuted: false }, { identity: 'host' })
    expect(live.cameraTrack.value?.id).toBe('c1')
    expect(live.cohostCameras.value.map((m) => m.id)).toEqual(['c2'])
  })

  it('raises a hand and follows the stage as it changes', async () => {
    api.joinLive.mockResolvedValueOnce(VIEW)
    const live = useRoomLive()
    await live.watch('room-2')
    await live.raiseHand(true)
    expect(rt.rpc).toHaveBeenCalledWith('raise_live_hand', { p_session: 'sess-9', p_raised: true })
    rt.stageHandler!({ new: { profile_id: 'fan', state: 'raised' } })
    await vi.waitFor(() => expect(live.raisedHands.value.map((e) => e.name)).toEqual(['Fan']))
  })

  it('joins the stage with a publishing token when the host\'s invite is accepted', async () => {
    api.joinLive.mockResolvedValueOnce(VIEW)
    const live = useRoomLive()
    await live.watch('room-2')
    api.joinLive.mockResolvedValueOnce({ ...VIEW, role: 'cohost' })
    await live.answerStage(true)
    expect(rt.rpc).toHaveBeenCalledWith('respond_live_stage', { p_session: 'sess-9', p_accept: true })
    await vi.waitFor(() => expect(live.isCohost.value).toBe(true))
    const room = lk.rooms.at(-1)
    await vi.waitFor(() => expect(room.published.map((p: { source: string }) => p.source)).toEqual(['camera', 'microphone']))
  })

  it('batches quick taps into one reaction, and floats the ones that arrive', async () => {
    vi.useFakeTimers()
    try {
      api.joinLive.mockResolvedValueOnce(VIEW)
      const live = useRoomLive()
      await live.watch('room-2')
      live.sendReaction('🔥')
      live.sendReaction('🔥')
      live.sendReaction('🔥')
      await vi.advanceTimersByTimeAsync(450)
      expect(rt.rpc).toHaveBeenCalledTimes(1)
      expect(rt.rpc).toHaveBeenCalledWith('send_live_reaction', { p_session: 'sess-9', p_emoji: '🔥', p_count: 3 })

      rt.reactionHandler!({ payload: { emoji: '🎉', count: 2 } })
      expect(live.bursts.value.map((b) => [b.emoji, b.count])).toEqual([['🎉', 2]])
      await vi.advanceTimersByTimeAsync(3000)
      expect(live.bursts.value).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})
