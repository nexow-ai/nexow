// A room's live session on screen: the bar that offers Watch while the room is live, the
// stage (host controls vs a viewer's), a camera-only session filling the stage, the card
// after it ends, the `live` message in the thread, and the LIVE badge on the room's card.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, ref, shallowRef } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import RoomLiveStage from '~/components/community/RoomLiveStage.vue'
import RoomLiveMessage from '~/components/community/RoomLiveMessage.vue'
import RoomCard from '~/components/community/RoomCard.vue'
import type { ChatRoomSummary } from '~/composables/community/useChatRooms'

const fake = vi.hoisted(() => ({ state: null as any }))
vi.mock('~/composables/community/useRoomLive', () => ({
  useRoomLive: () => fake.state,
  roomLiveConfigured: () => true
}))

function makeState() {
  const remote = shallowRef<{ id: string, source: string, track: unknown, muted: boolean }[]>([])
  return {
    phase: ref('idle'),
    role: ref<string | null>(null),
    roomId: ref<string | null>(null),
    sessionId: ref<string | null>(null),
    startedAt: ref<number | null>(null),
    viewers: ref(0),
    error: ref<string | null>(null),
    notice: ref<string | null>(null),
    audioBlocked: ref(false),
    local: shallowRef({ screen: null as unknown, screenAudio: null, camera: null as unknown, mic: null as unknown }),
    muted: ref({ camera: false, mic: false }),
    remote,
    screenTrack: computed(() => remote.value.find((m) => m.source === 'screen' && !m.muted) ?? null),
    cameraTrack: computed(() => remote.value.find((m) => m.source === 'camera' && !m.muted) ?? null),
    audioTracks: computed(() => remote.value.filter((m) => m.source === 'audio')),
    endedInfo: ref<{ durationMs: number } | null>(null),
    recording: shallowRef<Record<string, unknown>>({ state: 'off' }),
    hostElsewhere: ref<{ roomId: string, sessionId: string } | null>(null),
    hostId: ref<string | null>('host'),
    isCohost: ref(false),
    myStage: ref<{ state: string } | null>(null),
    raisedHands: ref<{ profileId: string, state: string, name: string | null }[]>([]),
    onStage: ref<{ profileId: string, state: string, name: string | null }[]>([]),
    cohostCameras: computed(() => remote.value.filter((m) => m.source === 'camera' && (m as { participantId?: string }).participantId === 'guest')),
    bursts: ref<{ id: number, emoji: string, count: number }[]>([]),
    raiseHand: vi.fn(async () => ({})),
    inviteToStage: vi.fn(async () => ({})),
    answerStage: vi.fn(async () => ({})),
    leaveStage: vi.fn(async () => ({})),
    sendReaction: vi.fn(),
    prepare: vi.fn(async () => ({})),
    goLive: vi.fn(async () => true),
    toggleMic: vi.fn(),
    toggleCamera: vi.fn(),
    toggleScreen: vi.fn(),
    end: vi.fn(async () => {}),
    watch: vi.fn(async () => {}),
    leave: vi.fn(),
    startAudio: vi.fn(async () => {}),
    endElsewhere: vi.fn(async () => {}),
    dismiss: vi.fn()
  }
}

const room = (over: Partial<ChatRoomSummary> = {}): ChatRoomSummary => ({
  id: 'r1',
  kind: 'public',
  title: 'Crypto night',
  description: null,
  creatorId: 'host',
  memberCount: 3,
  coverUrl: null,
  coverKind: null,
  messageCount: 0,
  assetCount: 0,
  onlineCount: 0,
  createdAt: '2026-11-13T00:00:00Z',
  lastMessageAt: '2026-11-13T00:00:00Z',
  lastMessagePreview: null,
  lastMessageMine: false,
  unread: false,
  liveStartedAt: null,
  liveSessionId: null,
  viewerRole: null,
  slowModeSeconds: 0,
  notifyLevel: 'all',
  category: null,
  nextLiveAt: null,
  nextLiveScheduleId: null,
  screenSessionId: null,
  ...over
})

const fakeTrack = () => ({ attach: vi.fn(), detach: vi.fn() })

describe('CommunityRoomLiveStage', () => {
  beforeEach(() => {
    fake.state = makeState()
  })

  it('shows nothing in a room that is not live', async () => {
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room() } })
    expect(wrapper.find('[data-testid="room-live-stage"]').exists()).toBe(false)
  })

  it('offers Watch while the room is live, and watching is the click', async () => {
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }), hostName: 'Ana' } })
    expect(wrapper.text()).toContain('Ana is live')
    await wrapper.find('[data-testid="room-live-watch"]').trigger('click')
    expect(fake.state.watch).toHaveBeenCalledWith('r1')
  })

  it('gives a viewer the picture and a way out, not the host\'s controls', async () => {
    Object.assign(fake.state, {})
    fake.state.phase.value = 'live'
    fake.state.role.value = 'viewer'
    fake.state.roomId.value = 'r1'
    fake.state.remote.value = [
      { id: 's', source: 'screen', track: fakeTrack(), muted: false },
      { id: 'c', source: 'camera', track: fakeTrack(), muted: false }
    ]
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }) } })
    expect(wrapper.findAll('video')).toHaveLength(2)
    expect(wrapper.find('[data-testid="room-live-camera"]').classes()).toContain('rounded-full')
    expect(wrapper.find('[data-testid="room-live-end"]').exists()).toBe(false)
    await wrapper.find('[data-testid="room-live-leave"]').trigger('click')
    expect(fake.state.leave).toHaveBeenCalled()
  })

  it('lets the camera fill the stage when there is no screen', async () => {
    fake.state.phase.value = 'live'
    fake.state.role.value = 'viewer'
    fake.state.roomId.value = 'r1'
    fake.state.remote.value = [{ id: 'c', source: 'camera', track: fakeTrack(), muted: false }]
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }) } })
    expect(wrapper.find('[data-testid="room-live-camera"]').classes()).toContain('inset-0')
  })

  it('stops watching when the thread closes', async () => {
    fake.state.phase.value = 'live'
    fake.state.role.value = 'viewer'
    fake.state.roomId.value = 'r1'
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }) } })
    wrapper.unmount()
    expect(fake.state.leave).toHaveBeenCalled()
  })

  it('gives the host mic / camera / screen and an End that asks first', async () => {
    fake.state.phase.value = 'live'
    fake.state.role.value = 'host'
    fake.state.roomId.value = 'r1'
    fake.state.local.value = { screen: {}, screenAudio: null, camera: {}, mic: {} }
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }) } })
    await wrapper.find('button[aria-label="Mute microphone"]').trigger('click')
    expect(fake.state.toggleMic).toHaveBeenCalled()
    const end = wrapper.find('[data-testid="room-live-end"]')
    await end.trigger('click')
    expect(fake.state.end).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('End the live session for everyone?')
    await wrapper.find('[data-testid="room-live-end"]').trigger('click')
    expect(fake.state.end).toHaveBeenCalled()
  })

  it('says how long it ran, and offers the recording as a download when it could not be posted', async () => {
    fake.state.phase.value = 'ended'
    fake.state.role.value = 'host'
    fake.state.roomId.value = 'r1'
    fake.state.endedInfo.value = { durationMs: 23 * 60_000 + 10_000 }
    fake.state.recording.value = { state: 'failed', blobUrl: 'blob:x', fileName: 'live.webm' }
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room() } })
    expect(wrapper.find('[data-testid="room-live-ended"]').text()).toContain('Live ended · 23:10')
    expect(wrapper.find('a[download="live.webm"]').attributes('href')).toBe('blob:x')
  })

  it('offers to end the user\'s own session left open elsewhere', async () => {
    fake.state.hostElsewhere.value = { roomId: 'r1', sessionId: 's' }
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }) } })
    expect(wrapper.text()).toContain('still open from another tab')
    await wrapper.findAll('button').find((b) => b.text() === 'End it')!.trigger('click')
    expect(fake.state.endElsewhere).toHaveBeenCalled()
  })
})

describe('CommunityRoomLiveMessage', () => {
  it('invites to watch while its session is the room\'s open one', async () => {
    const wrapper = await mountSuspended(RoomLiveMessage, { props: { meta: { sessionId: 's1' }, authorName: 'Ana', current: true } })
    expect(wrapper.text()).toContain('LIVE')
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('watch')).toHaveLength(1)
  })

  it('shows the duration and the recording once it ended', async () => {
    const wrapper = await mountSuspended(RoomLiveMessage, {
      props: { meta: { sessionId: 's1', endedAt: '2026-11-13T21:00:00Z', durationMs: 65_000, recordingUrl: 'https://x.io/r.webm' }, authorName: 'Ana', current: false }
    })
    expect(wrapper.text()).toContain('Live session · 01:05')
    expect(wrapper.find('video').attributes('src')).toBe('https://x.io/r.webm')
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('never plays a recording URL that is not https', async () => {
    const wrapper = await mountSuspended(RoomLiveMessage, {
      props: { meta: { endedAt: 'x', durationMs: 1000, recordingUrl: 'javascript:alert(1)' }, current: false }
    })
    expect(wrapper.find('video').exists()).toBe(false)
  })
})

describe('CommunityRoomCard while live', () => {
  it('says LIVE instead of the kind, and invites in', async () => {
    const wrapper = await mountSuspended(RoomCard, { props: { room: { ...room(), liveStartedAt: '2026-11-13T20:00:00Z', lastMessagePreview: '[live]' } } })
    expect(wrapper.find('[data-testid="room-card-live"]').text()).toBe('LIVE')
    expect(wrapper.text()).toContain('Live now — tap to watch')
  })

  it('names a past live session in the preview instead of the raw token', async () => {
    const wrapper = await mountSuspended(RoomCard, { props: { room: { ...room(), lastMessagePreview: '[live]' } } })
    expect(wrapper.find('[data-testid="room-card-live"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Live session')
    expect(wrapper.text()).not.toContain('[live]')
  })
})

describe('CommunityRoomLiveSetupModal', () => {
  beforeEach(() => {
    fake.state = makeState()
  })

  it('previews the camera, lets it go when switched off, and frees it before going live', async () => {
    const { default: RoomLiveSetupModal } = await import('~/components/community/RoomLiveSetupModal.vue')
    const previewTrack = { stop: vi.fn() }
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [previewTrack] }))
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia, getDisplayMedia: vi.fn() },
      configurable: true
    })
    const wrapper = await mountSuspended(RoomLiveSetupModal, { props: { open: true, roomId: 'r1', roomTitle: 'Crypto night' }, attachTo: document.body })
    try {
      await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1))
      expect((getUserMedia.mock.calls[0] as unknown as [MediaStreamConstraints])[0].audio).toBe(false)
      await vi.waitFor(() => expect(fake.state.prepare).toHaveBeenCalled())

      // Camera off: the preview lets the camera go.
      const cameraSwitch = document.body.querySelector('[data-testid="room-live-toggle-camera"]') as HTMLElement
      cameraSwitch.click()
      await vi.waitFor(() => expect(previewTrack.stop).toHaveBeenCalled())

      // Back on, then Go live: the preview is released first, and the session gets the choices.
      previewTrack.stop.mockClear()
      cameraSwitch.click()
      await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2))
      await new Promise((r) => setTimeout(r, 0))
      const start = document.body.querySelector('[data-testid="room-live-start"]') as HTMLButtonElement
      await vi.waitFor(() => expect(start.disabled).toBe(false))
      start.click()
      expect(previewTrack.stop).toHaveBeenCalled()
      expect(fake.state.goLive).toHaveBeenCalledWith({ roomId: 'r1', screen: true, camera: true, mic: true, record: false })
    } finally {
      wrapper.unmount()
    }
  })
})

describe('CommunityRoomLiveStage — the stage (0211)', () => {
  beforeEach(() => {
    fake.state = makeState()
    fake.state.phase.value = 'live'
    fake.state.roomId.value = 'r1'
  })

  it('lets a viewer react and raise a hand', async () => {
    fake.state.role.value = 'viewer'
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }) } })
    await wrapper.find('button[aria-label="React 🔥"]').trigger('click')
    expect(fake.state.sendReaction).toHaveBeenCalledWith('🔥')
    await wrapper.find('[data-testid="room-live-raise-hand"]').trigger('click')
    expect(fake.state.raiseHand).toHaveBeenCalledWith(true)
  })

  it('asks an invited viewer to join the stage', async () => {
    fake.state.role.value = 'viewer'
    fake.state.myStage.value = { state: 'invited' }
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }) } })
    expect(wrapper.find('[data-testid="room-live-invited"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="room-live-raise-hand"]').exists()).toBe(false)
    await wrapper.find('[data-testid="room-live-join-stage"]').trigger('click')
    expect(fake.state.answerStage).toHaveBeenCalledWith(true)
  })

  it('shows the host the raised hands', async () => {
    fake.state.role.value = 'host'
    fake.state.raisedHands.value = [{ profileId: 'fan', state: 'raised', name: 'Fan' }]
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }) } })
    expect(wrapper.find('[data-testid="room-live-hands"]').text()).toContain('1')
    const vm = wrapper.vm as unknown as { stageItems: { label: string }[][] }
    expect(vm.stageItems.flat().map((i) => i.label)).toEqual(['Bring Fan on stage'])
  })

  it('floats reactions over the stream', async () => {
    fake.state.role.value = 'viewer'
    fake.state.bursts.value = [{ id: 1, emoji: '🎉', count: 3 }]
    const wrapper = await mountSuspended(RoomLiveStage, { props: { room: room({ liveStartedAt: '2026-11-13T20:00:00Z' }) } })
    expect(wrapper.find('.live-burst').text()).toContain('🎉')
    expect(wrapper.find('.live-burst').text()).toContain('×3')
  })
})

describe('CommunityRoomCard — next live', () => {
  it('counts down to an announced live', async () => {
    const wrapper = await mountSuspended(RoomCard, {
      props: { room: { ...room(), nextLiveAt: new Date(Date.now() + 3 * 3600_000).toISOString() } }
    })
    expect(wrapper.find('[data-testid="room-card-next-live"]').text()).toContain('Live in 3 h')
  })

  it('says LIVE instead once it\'s on', async () => {
    const wrapper = await mountSuspended(RoomCard, {
      props: { room: { ...room(), liveStartedAt: new Date().toISOString(), nextLiveAt: new Date(Date.now() + 3600_000).toISOString() } }
    })
    expect(wrapper.find('[data-testid="room-card-next-live"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="room-card-live"]').exists()).toBe(true)
  })
})
