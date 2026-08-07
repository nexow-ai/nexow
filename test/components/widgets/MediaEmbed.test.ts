// WidgetsMediaEmbed's direct-video path (kind: 'video') — a plain MP4/WebM/Ogg
// plays natively off a <source> element (untouched by this suite's changes), but
// a live HLS (.m3u8) stream needs real handling: Safari plays it natively off a
// bare `src`, every other engine has no native HLS support and needs hls.js, and
// a stream whose CORS policy blocks the browser gets ONE retry through the server
// relay (see server/utils/hlsRelay.ts) before it's reported as a real failure.
//
// hls.js is mocked so ERROR events can be triggered deterministically — under
// happy-dom (no MediaSource), the real library would just report unsupported.
//
// Mock set mirrors Runtime.test.ts (the closest existing MediaEmbed-adjacent
// suite): useAuth/useAuthModal/useConnections are mocked; useConnectionsPanel and
// useWebEmbedAccess are left REAL (repo convention — drive tier gating with
// setPremiumTier). Video/camera embeds are deliberately NOT tier-gated, so none
// of these tests depend on the premium tier either way.

import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import MediaEmbed from '~/components/widgets/MediaEmbed.vue'
import type { EmbeddedMedia } from '~/widgets/embedMedia'
import { setPremiumTier } from '~/billing/entitlements'

const authMock = vi.hoisted(() => ({
  isAuthenticated: { value: true },
  openAuth: vi.fn()
}))
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: vi.fn(() => ({ isAuthenticated: authMock.isAuthenticated }))
}))
vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: vi.fn(() => ({ openAuth: authMock.openAuth }))
}))
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: vi.fn(() => ({ ensureLoaded: vi.fn(), runtimeConnFor: vi.fn(() => null) }))
}))

const { hlsInstances, HLS_EVENTS, isSupportedMock } = vi.hoisted(() => ({
  hlsInstances: [] as any[],
  HLS_EVENTS: { ERROR: 'hlsError' },
  isSupportedMock: vi.fn(() => true)
}))

class MockHls {
  static isSupported = isSupportedMock
  static Events = HLS_EVENTS
  handlers: Record<string, Array<(event: string, data: unknown) => void>> = {}
  loadSource = vi.fn()
  attachMedia = vi.fn()
  destroy = vi.fn()

  constructor() {
    hlsInstances.push(this)
  }

  on(event: string, cb: (event: string, data: unknown) => void): void {
    ;(this.handlers[event] ??= []).push(cb)
  }

  trigger(event: string, data: unknown): void {
    for (const cb of this.handlers[event] ?? []) cb(event, data)
  }
}

vi.mock('hls.js', () => ({ default: MockHls }))

const HLS_URL = 'https://stream.example.com/live/master.m3u8'
const MP4_URL = 'https://cdn.example.com/clip.mp4'

function hlsMedia(url = HLS_URL): EmbeddedMedia {
  return { kind: 'video', provider: 'direct', url, title: 'Live stream', contentType: 'application/vnd.apple.mpegurl' }
}

function mp4Media(url = MP4_URL): EmbeddedMedia {
  return { kind: 'video', provider: 'direct', url, title: 'Clip', contentType: 'video/mp4' }
}

/** Drain the microtask chain setupDirectVideo() runs through: the immediate
 *  watcher's nextTick().then(...), the dynamic import('hls.js'), and the
 *  loading/error state updates that follow. Generous by design — this suite
 *  cares about the end state, not the exact tick count. */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await nextTick()
    await Promise.resolve()
  }
}

let canPlayTypeSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  authMock.isAuthenticated.value = true
  authMock.openAuth.mockClear()
  setPremiumTier('free')
  hlsInstances.length = 0
  isSupportedMock.mockReturnValue(true)
  // happy-dom's real canPlayType always returns '' — override per test so both
  // the "native HLS" (Safari) and "needs hls.js" (everyone else) branches are
  // reachable deterministically instead of relying on jsdom/happy-dom internals.
  canPlayTypeSpy = vi.spyOn(HTMLVideoElement.prototype, 'canPlayType').mockReturnValue('')
})

afterEach(() => {
  canPlayTypeSpy.mockRestore()
})

describe('WidgetsMediaEmbed — direct video', () => {
  it('plays a plain MP4 natively via <source>, without touching hls.js', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: mp4Media() } })
    await flush()
    const source = wrapper.find('video source')
    expect(source.exists()).toBe(true)
    expect(source.attributes('src')).toBe(MP4_URL)
    expect(source.attributes('type')).toBe('video/mp4')
    expect(hlsInstances.length).toBe(0)
  })

  it('Safari (native HLS support): sets src directly and never loads hls.js', async () => {
    canPlayTypeSpy.mockImplementation((type: string) => (type === 'application/vnd.apple.mpegurl' ? 'probably' : ''))
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    const video = wrapper.find('video').element as HTMLVideoElement
    expect(video.src).toBe(HLS_URL)
    expect(wrapper.find('video source').exists()).toBe(false)
    expect(hlsInstances.length).toBe(0)
  })

  it('non-Safari: loads hls.js and attaches it to the video element', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    expect(hlsInstances.length).toBe(1)
    const hls = hlsInstances[0]!
    expect(hls.loadSource).toHaveBeenCalledWith(HLS_URL)
    expect(hls.attachMedia).toHaveBeenCalledWith(wrapper.find('video').element)
    // Direct load, not yet fallen back — no relay wrapping on the first attempt.
    expect(hls.loadSource.mock.calls[0]![0]).not.toContain('/api/connections/video-relay')
  })

  it('a fatal hls.js error retries ONCE through the server relay', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    const first = hlsInstances[0]!
    first.trigger('hlsError', { fatal: true, type: 'networkError', details: 'manifestLoadError' })
    await flush()
    expect(first.destroy).not.toHaveBeenCalled() // first failure retries, doesn't give up
    expect(hlsInstances.length).toBe(2) // a fresh Hls instance for the relay attempt
    const second = hlsInstances[1]!
    const relayArg = second.loadSource.mock.calls[0]![0] as string
    expect(relayArg).toContain('/api/connections/video-relay')
    expect(relayArg).toContain(encodeURIComponent(HLS_URL))
    expect(wrapper.text()).toContain('Asking the server for help streaming this')
  })

  it('a NON-fatal error is ignored — no retry, no error state', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    const hls = hlsInstances[0]!
    hls.trigger('hlsError', { fatal: false, type: 'mediaError', details: 'bufferStalledError' })
    await flush()
    expect(hlsInstances.length).toBe(1)
    expect(hls.destroy).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('could not be loaded')
  })

  it('a second fatal error (after the relay attempt) reports a real failure with a retry button', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    hlsInstances[0]!.trigger('hlsError', { fatal: true, type: 'networkError', details: 'manifestLoadError' })
    await flush()
    const relayAttempt = hlsInstances[1]!
    relayAttempt.trigger('hlsError', { fatal: true, type: 'networkError', details: 'manifestLoadError' })
    await flush()
    expect(relayAttempt.destroy).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('This live stream could not be loaded, even through the server relay.')
    const retryBtn = wrapper.findAll('button').find((b) => b.text() === 'Try again')
    expect(retryBtn).toBeTruthy()
  })

  it('the retry button starts a fresh, non-relay attempt', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    hlsInstances[0]!.trigger('hlsError', { fatal: true, type: 'networkError', details: 'x' })
    await flush()
    hlsInstances[1]!.trigger('hlsError', { fatal: true, type: 'networkError', details: 'x' })
    await flush()
    const retryBtn = wrapper.findAll('button').find((b) => b.text() === 'Try again')!
    await retryBtn.trigger('click')
    await flush()
    expect(hlsInstances.length).toBe(3)
    const retried = hlsInstances[2]!
    expect(retried.loadSource.mock.calls[0]![0]).toBe(HLS_URL) // fresh, direct — not the relay URL
    expect(wrapper.text()).not.toContain('could not be loaded')
  })

  it('reports "unsupported" when hls.js itself has no MSE support and there is no native fallback', async () => {
    isSupportedMock.mockReturnValue(false)
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    expect(hlsInstances.length).toBe(0)
    expect(wrapper.text()).toContain('This browser cannot play a live HLS stream.')
  })

  it('tears the hls.js instance down when the embed changes away from this stream', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    const hls = hlsInstances[0]!
    await wrapper.setProps({ media: { kind: 'camera', provider: 'device', url: 'device:camera', title: 'Camera' } })
    await flush()
    expect(hls.destroy).toHaveBeenCalledTimes(1)
  })

  it('tears the hls.js instance down on unmount', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    const hls = hlsInstances[0]!
    wrapper.unmount()
    expect(hls.destroy).toHaveBeenCalledTimes(1)
  })

  it('switching between two different HLS streams tears down the old player and starts a new one', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia(HLS_URL) } })
    await flush()
    const first = hlsInstances[0]!
    const otherUrl = 'https://stream.example.com/live/other.m3u8'
    await wrapper.setProps({ media: hlsMedia(otherUrl) })
    await flush()
    expect(first.destroy).toHaveBeenCalledTimes(1)
    expect(hlsInstances.length).toBe(2)
    expect(hlsInstances[1]!.loadSource).toHaveBeenCalledWith(otherUrl)
  })
})
