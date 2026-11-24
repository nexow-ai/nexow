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
// Mock set mirrors ProfileSurface.test.ts's mockNuxtImport pattern, NOT
// Runtime.test.ts's plain vi.mock — a plain vi.mock only intercepts the literal
// import path MediaEmbed.vue's own <script setup> resolves to; the app's
// client plugins (supabase-auth.client.ts, the AI-provider-prompt watcher…)
// that mountSuspended also boots resolve the SAME composable through Nuxt's
// auto-import binding, which only mockNuxtImport patches — a bare vi.mock left
// those plugins holding the REAL composable and threw deep in Vue's watcher
// during app init, breaking ref timing for every test after it.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import MediaEmbed from '~/components/widgets/MediaEmbed.vue'
import { cloudBrowserFor, liveByGroup, pendingJoin } from '~/widgets/cloudBrowserRegistry'
import { useDashboards } from '~/composables/widgets/useDashboards'
import type { EmbeddedMedia } from '~/widgets/embedMedia'
import { resolveMediaEmbed } from '~/widgets/embedMedia'
import { setPremiumTier } from '~/billing/entitlements'
import { resetKnownBlockedSitesForTests } from '~/widgets/knownBlockedSites'

const authMock = vi.hoisted(() => ({
  isAuthenticated: { value: true },
  userId: { value: 'u1' as string | null },
  profile: { value: null as Record<string, unknown> | null }
}))
const authModalMock = vi.hoisted(() => ({
  open: { value: false },
  openAuth: vi.fn()
}))
mockNuxtImport('useAuth', () => () => authMock)
mockNuxtImport('useAuthModal', () => () => authModalMock)
mockNuxtImport('useConnections', () => () => ({ ensureLoaded: vi.fn(), runtimeConnFor: vi.fn(() => null) }))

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

/** Drain the async chain setupDirectVideo() runs through: the immediate
 *  watcher's nextTick().then(...), the dynamic import('hls.js') (a REAL module
 *  resolution through Vite's transform pipeline — takes real macrotask turns,
 *  not just a couple of microtasks), and the loading/error state updates that
 *  follow. Generous by design — this suite cares about the end state, not the
 *  exact tick count, and vitest's default 30s test timeout leaves plenty of
 *  room even under load. */
async function flush(): Promise<void> {
  // 12 × 30 ms outlasts MediaEmbed's 250 ms wait for the viewport observer's first
  // report before a website widget opens its cloud browser on its own.
  for (let i = 0; i < 12; i++) {
    await nextTick()
    await new Promise((r) => setTimeout(r, 30))
  }
}

let canPlayTypeSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  authMock.isAuthenticated.value = true
  authModalMock.openAuth.mockClear()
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
    // teardownDirectVideo() destroys whatever player was running before starting
    // the relay attempt — this is the OLD (now-broken) instance getting cleaned
    // up, not a sign the retry gave up.
    expect(first.destroy).toHaveBeenCalledTimes(1)
    expect(hlsInstances.length).toBe(2) // a fresh Hls instance for the relay attempt
    const second = hlsInstances[1]!
    const relayArg = second.loadSource.mock.calls[0]![0] as string
    expect(relayArg).toContain('/api/connections/video-relay')
    expect(relayArg).toContain(encodeURIComponent(HLS_URL))
  })

  it('a NON-fatal error is ignored — no retry, no error state', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    const hls = hlsInstances[0]!
    hls.trigger('hlsError', { fatal: false, type: 'mediaError', details: 'bufferStalledError' })
    await flush()
    expect(hlsInstances.length).toBe(1)
    expect(hls.destroy).not.toHaveBeenCalled()
    expect(wrapper.find('[name="i-lucide-video-off"]').exists()).toBe(false)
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
    // Error icon (not the loading spinner) is the marker that this is a
    // terminal failure, not still-in-progress.
    expect(wrapper.find('[name="i-lucide-video-off"]').exists()).toBe(true)
    expect(wrapper.find('[name="i-lucide-loader-2"]').exists()).toBe(false)
    const retryBtn = wrapper.findAll('button').find((b) => b.find('[name="i-lucide-refresh-cw"]').exists())
    expect(retryBtn).toBeTruthy()
  })

  it('the retry button starts a fresh, non-relay attempt', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    hlsInstances[0]!.trigger('hlsError', { fatal: true, type: 'networkError', details: 'x' })
    await flush()
    hlsInstances[1]!.trigger('hlsError', { fatal: true, type: 'networkError', details: 'x' })
    await flush()
    const retryBtn = wrapper.findAll('button').find((b) => b.find('[name="i-lucide-refresh-cw"]').exists())!
    await retryBtn.trigger('click')
    await flush()
    expect(hlsInstances.length).toBe(3)
    const retried = hlsInstances[2]!
    expect(retried.loadSource.mock.calls[0]![0]).toBe(HLS_URL) // fresh, direct — not the relay URL
    expect(wrapper.find('[name="i-lucide-video-off"]').exists()).toBe(false)
  })

  it('reports "unsupported" when hls.js itself has no MSE support and there is no native fallback', async () => {
    isSupportedMock.mockReturnValue(false)
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: hlsMedia() } })
    await flush()
    expect(hlsInstances.length).toBe(0)
    expect(wrapper.find('[name="i-lucide-video-off"]').exists()).toBe(true)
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

// A cross-origin frame is opaque, so the ONLY way the host learns that YouTube
// is showing its "Video unavailable" card instead of a player is the IFrame
// API's postMessage channel. These tests drive that channel directly.
describe('WidgetsMediaEmbed — YouTube playability', () => {
  const VIDEO_ID = 'M7lc1UVf-VE'

  function youtubeMedia(source = `https://www.youtube.com/watch?v=${VIDEO_ID}`): EmbeddedMedia {
    return resolveMediaEmbed(source, { title: 'Stream' })
  }

  /** A player event as YouTube itself sends it: JSON string, from the frame's
   *  own window, tagged with a youtube.com origin. */
  function playerSays(
    frame: HTMLIFrameElement,
    payload: Record<string, unknown>,
    origin = 'https://www.youtube-nocookie.com'
  ): void {
    const event = new MessageEvent('message', { data: JSON.stringify(payload) })
    Object.defineProperty(event, 'source', { value: frame.contentWindow })
    Object.defineProperty(event, 'origin', { value: origin })
    window.dispatchEvent(event)
  }

  it('asks YouTube to talk back, without changing the canonical embed URL', async () => {
    const media = youtubeMedia()
    const wrapper = await mountSuspended(MediaEmbed, { props: { media } })
    await flush()
    const src = new URL(wrapper.find('iframe').attributes('src')!)
    expect(src.pathname).toBe(`/embed/${VIDEO_ID}`)
    expect(src.searchParams.get('enablejsapi')).toBe('1')
    expect(src.searchParams.get('origin')).toBe(window.location.origin)
    expect(media.url).not.toContain('enablejsapi')
  })

  it('replaces a refused video with a reason and a link to YouTube', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: youtubeMedia() } })
    await flush()
    // 150 is what an ended live stream reports — the state every stale
    // "NASA live" video id is in.
    playerSays(wrapper.find('iframe').element as HTMLIFrameElement, { event: 'onError', info: 150 })
    await flush()
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.text()).toContain('live stream that has ended')
    const link = wrapper.find('a[target="_blank"]')
    expect(link.attributes('href')).toBe(`https://www.youtube.com/watch?v=${VIDEO_ID}`)
  })

  it('sends a channel live stream back to the channel, not to a video id', async () => {
    const channel = 'UCLA_DiR1FfKNvjuUpBHmylQ'
    const wrapper = await mountSuspended(MediaEmbed, {
      props: { media: youtubeMedia(`https://www.youtube.com/channel/${channel}/live`) }
    })
    await flush()
    playerSays(wrapper.find('iframe').element as HTMLIFrameElement, { event: 'onError', info: 100 })
    await flush()
    expect(wrapper.find('a[target="_blank"]').attributes('href'))
      .toBe(`https://www.youtube.com/channel/${channel}/live`)
  })

  it('ignores messages that did not come from the YouTube frame', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: youtubeMedia() } })
    await flush()
    const frame = wrapper.find('iframe').element as HTMLIFrameElement
    playerSays(frame, { event: 'onError', info: 150 }, 'https://evil.example.com')
    await flush()
    expect(wrapper.find('iframe').exists()).toBe(true)
  })

  it('retry puts the player back', async () => {
    const wrapper = await mountSuspended(MediaEmbed, { props: { media: youtubeMedia() } })
    await flush()
    playerSays(wrapper.find('iframe').element as HTMLIFrameElement, { event: 'onError', info: 150 })
    await flush()
    const retry = wrapper.findAll('button').find((b) => b.find('[name="i-lucide-refresh-cw"]').exists())!
    await retry.trigger('click')
    await flush()
    expect(wrapper.find('iframe').exists()).toBe(true)
  })
})

// A site that refuses to be framed is the whole reason the cloud browser exists.
// What this suite pins down is who has to press what: a paying account (Lite or
// Elite) gets the page in its widget's own cloud browser without pressing anything,
// with the server copy as the fallback; everyone else gets a small panel that shows
// the way in — and nobody sees a tier badge.
describe('WidgetsMediaEmbed — a page that refuses to be framed', () => {
  const BLOCKED_URL = 'https://news.example.com/story'
  const VIEWER = 'https://viewer.example.com/s/1'

  function webPage(blocked = true): EmbeddedMedia {
    return {
      kind: 'iframe',
      provider: 'web',
      url: BLOCKED_URL,
      title: 'news.example.com',
      allow: '',
      sandbox: 'allow-scripts',
      referrerPolicy: 'strict-origin-when-cross-origin',
      ...(blocked ? { blocked: { reason: 'x-frame-options' as const, message: 'This site blocks browser embeds.' } } : {})
    }
  }

  // Unmounted between cases, unlike the suites above: these components WATCH the
  // account's tier, so one left mounted on the free tier would wake up and open a
  // browser the moment the next case upgrades the plan.
  const mounted: Array<{ unmount: () => void }> = []
  beforeEach(() => {
    localStorage.removeItem('nexow-known-blocked-sites')
    resetKnownBlockedSitesForTests()
  })
  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
    vi.unstubAllGlobals()
  })

  async function mountWeb(opts: { blocked?: boolean, autoBrowser?: boolean, widgetId?: string | null } = {}) {
    const wrapper = await mountSuspended(MediaEmbed, {
      props: {
        media: webPage(opts.blocked ?? true),
        autoBrowser: opts.autoBrowser ?? true,
        widgetId: opts.widgetId === undefined ? 'w-1' : opts.widgetId
      }
    })
    mounted.push(wrapper)
    return wrapper
  }

  type Answer = { ok: boolean, status?: number, body?: unknown }
  /** Answers each embed route from `routes` (default: a working browser and copy),
   *  recording every call with its JSON body. */
  function stubEmbedRoutes(routes: Partial<Record<'check' | 'server' | 'remote-browser' | 'release' | 'pages', Answer | (() => Answer)>> = {}) {
    const calls: Array<{ url: string, body: Record<string, any> }> = []
    const defaults: Record<string, Answer> = {
      check: { ok: true, body: { embeddable: false, block: { reason: 'x-frame-options', message: 'x' }, hostVerdict: 'blocked' } },
      server: { ok: true, body: { html: '<p>the page, rendered on our side</p>' } },
      'remote-browser': { ok: true, body: { viewerUrl: VIEWER, sessionId: 'sess-1' } },
      release: { ok: true, body: { released: true } }
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} })
      const route = url.replace('/api/embeds/web/', '')
      const scripted = routes[route as keyof typeof routes]
      const answer = (typeof scripted === 'function' ? scripted() : scripted) ?? defaults[route] ?? { ok: true, body: {} }
      return {
        ok: answer.ok,
        status: answer.status ?? (answer.ok ? 200 : 400),
        statusText: answer.ok ? 'OK' : 'Bad Request',
        json: async () => answer.body ?? {}
      }
    }) as unknown as typeof fetch)
    return calls
  }

  const urls = (calls: Array<{ url: string }>) => calls.map((c) => c.url)

  for (const tier of ['supporter', 'sponsor'] as const) {
    it(`opens the widget's own cloud browser at once for a ${tier === 'supporter' ? 'Lite' : 'Elite'} account`, async () => {
      setPremiumTier(tier)
      const calls = stubEmbedRoutes()
      const wrapper = await mountWeb()
      await flush()

      // Straight to the browser — the static server copy is not tried first.
      expect(urls(calls)).toEqual(['/api/embeds/web/remote-browser'])
      // Keyed by the widget, so its sign-ins and last page come back next time.
      expect(calls[0]!.body).toMatchObject({ url: BLOCKED_URL, widgetId: 'w-1' })
      expect(wrapper.find(`iframe[src="${VIEWER}"]`).exists()).toBe(true)
      expect(wrapper.text()).not.toContain('Included with')
      expect(wrapper.text()).not.toContain('This site blocks browser embeds.')
    })
  }

  it('shows "opening" while the browser starts — no badge, no buttons to press', async () => {
    setPremiumTier('supporter')
    let answer: (a: Answer) => void = () => {}
    const pending = new Promise<Answer>((resolve) => { answer = resolve })
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url)
      const a = url.endsWith('remote-browser') ? await pending : { ok: true, body: {} }
      return { ok: a.ok, status: 200, json: async () => a.body }
    }) as unknown as typeof fetch)

    const wrapper = await mountWeb()
    await flush()
    const panel = wrapper.find('[data-state="opening"]')
    expect(panel.exists()).toBe(true)
    expect(panel.text()).toContain('news.example.com')
    expect(panel.findAll('button')).toHaveLength(0)
    expect(wrapper.text()).not.toContain('Included with')

    answer({ ok: true, body: { viewerUrl: VIEWER, sessionId: 'sess-1' } })
    await flush()
    expect(wrapper.find(`iframe[src="${VIEWER}"]`).exists()).toBe(true)
  })

  it('falls back to the server copy when even the proxied cloud browser cannot get in', async () => {
    setPremiumTier('supporter')
    const calls = stubEmbedRoutes({ 'remote-browser': { ok: false, status: 400, body: { statusMessage: 'This site blocked the cloud browser' } } })
    const wrapper = await mountWeb()
    await flush()

    expect(urls(calls)).toEqual(['/api/embeds/web/remote-browser', '/api/embeds/web/server'])
    expect(wrapper.find('iframe[srcdoc]').attributes('srcdoc')).toContain('rendered on our side')
    // …with the real thing one press away.
    expect(wrapper.findAll('button').some((b) => b.text() === 'Cloud browser')).toBe(true)
  })

  it('says so, with Try again, when both fail — and asks once rather than looping', async () => {
    setPremiumTier('supporter')
    const calls = stubEmbedRoutes({
      'remote-browser': { ok: false, status: 400, body: { statusMessage: 'This site blocked the cloud browser' } },
      server: { ok: false, status: 502, body: {} }
    })
    const wrapper = await mountWeb()
    await flush()
    await flush()

    expect(urls(calls)).toEqual(['/api/embeds/web/remote-browser', '/api/embeds/web/server'])
    const panel = wrapper.find('[data-state="failed"]')
    expect(panel.exists()).toBe(true)
    expect(panel.text()).toContain('This site blocked the cloud browser')
    expect(panel.find('a[target="_blank"]').attributes('href')).toBe(BLOCKED_URL)

    const retry = panel.findAll('button').find((b) => b.text() === 'Try again')!
    await retry.trigger('click')
    await flush()
    expect(urls(calls).filter((u) => u.endsWith('remote-browser'))).toHaveLength(2)
  })

  it('leaves a Free account on a plain panel that shows the way in', async () => {
    setPremiumTier('free')
    const calls = stubEmbedRoutes()
    const wrapper = await mountWeb()
    await flush()

    expect(calls).toEqual([])
    const panel = wrapper.find('[data-state="locked"]')
    expect(panel.exists()).toBe(true)
    expect(panel.text()).toContain('Lite')
    expect(panel.findAll('button').map((b) => b.text())).toEqual(['See plans'])
    expect(panel.find('a[target="_blank"]').attributes('href')).toBe(BLOCKED_URL)
    expect(wrapper.text()).not.toContain('Included with')
  })

  it('asks a signed-out reader to sign in, and opens nothing', async () => {
    authMock.isAuthenticated.value = false
    setPremiumTier('sponsor')
    const calls = stubEmbedRoutes()
    const wrapper = await mountWeb()
    await flush()

    expect(calls).toEqual([])
    await wrapper.find('[data-state="locked"] button').trigger('click')
    expect(authModalMock.openAuth).toHaveBeenCalledWith('email')
  })

  it('never starts a browser unasked on a surface that did not ask for it', async () => {
    setPremiumTier('sponsor')
    const calls = stubEmbedRoutes()
    const wrapper = await mountWeb({ autoBrowser: false })
    await flush()

    expect(calls).toEqual([])
    const open = wrapper.find('[data-state="idle"] button')
    expect(open.text()).toBe('Open in cloud browser')
    await open.trigger('click')
    await flush()
    expect(urls(calls)).toEqual(['/api/embeds/web/remote-browser'])
    expect(wrapper.find(`iframe[src="${VIEWER}"]`).exists()).toBe(true)
  })

  it('never mounts the iframe for a host this device already knows refuses framing', async () => {
    localStorage.setItem('nexow-known-blocked-sites', JSON.stringify(['news.example.com']))
    resetKnownBlockedSitesForTests()
    setPremiumTier('supporter')
    const calls = stubEmbedRoutes()
    const wrapper = await mountWeb({ blocked: false })

    // Before any answer has come back: no iframe pointed at the site, ever.
    expect(wrapper.find(`iframe[src="${BLOCKED_URL}"]`).exists()).toBe(false)
    await flush()
    expect(wrapper.find(`iframe[src="${BLOCKED_URL}"]`).exists()).toBe(false)
    expect(urls(calls)).toContain('/api/embeds/web/remote-browser')
    expect(wrapper.find(`iframe[src="${VIEWER}"]`).exists()).toBe(true)
  })

  it('learns a blocked host from the shared list, for the next widget on this device', async () => {
    setPremiumTier('supporter')
    stubEmbedRoutes()
    await mountWeb({ blocked: false })
    await flush()
    expect(JSON.parse(localStorage.getItem('nexow-known-blocked-sites') ?? '[]')).toEqual(['news.example.com'])
  })

  it('gives a page its iframe back when this device\'s copy of the list was wrong', async () => {
    localStorage.setItem('nexow-known-blocked-sites', JSON.stringify(['news.example.com']))
    resetKnownBlockedSitesForTests()
    setPremiumTier('supporter')
    stubEmbedRoutes({ check: { ok: true, body: { embeddable: true, hostVerdict: 'mixed' } } })
    const wrapper = await mountWeb({ blocked: false, autoBrowser: false })
    await flush()

    expect(wrapper.find(`iframe[src="${BLOCKED_URL}"]`).exists()).toBe(true)
    expect(JSON.parse(localStorage.getItem('nexow-known-blocked-sites') ?? '[]')).toEqual([])
  })

  it('hands the browser back, naming the widget, when the widget goes away', async () => {
    setPremiumTier('supporter')
    const calls = stubEmbedRoutes()
    const wrapper = await mountWeb()
    await flush()
    wrapper.unmount()
    mounted.splice(mounted.indexOf(wrapper), 1)
    await flush()

    const release = calls.find((c) => c.url === '/api/embeds/web/release')
    expect(release?.body).toEqual({ sessionId: 'sess-1', widgetId: 'w-1' })
  })

  it('opens a page that frames fine in the cloud browser too, and Close goes back to the iframe for good', async () => {
    // Every website widget is a cloud browser — its sign-ins kept server-side — not only
    // the ones a site refuses to frame. The plain iframe is the fallback.
    setPremiumTier('supporter')
    const calls = stubEmbedRoutes({ check: { ok: true, body: { embeddable: true, hostVerdict: 'framable' } } })
    const wrapper = await mountWeb({ blocked: false })
    await flush()
    expect(urls(calls)).toEqual(['/api/embeds/web/check', '/api/embeds/web/remote-browser'])
    expect(wrapper.find(`iframe[src="${VIEWER}"]`).exists()).toBe(true)

    await wrapper.find('button[aria-label="Close cloud browser"]').trigger('click')
    await flush()
    expect(wrapper.find(`iframe[src="${BLOCKED_URL}"]`).exists()).toBe(true)
    expect(urls(calls)).toContain('/api/embeds/web/release')
    // Closed means closed: the automatic open does not come back for the same page.
    await flush()
    expect(urls(calls).filter((u) => u.endsWith('remote-browser'))).toHaveLength(1)
  })

  it('gives a link\'s new tab a widget of its own beside this one, on the same browser', async () => {
    setPremiumTier('supporter')
    const NEXT = 'https://news.example.com/next'
    const calls = stubEmbedRoutes({
      'remote-browser': { ok: true, body: { viewerUrl: VIEWER, sessionId: 'sess-1', pageId: 'PAGE-1' } },
      pages: { ok: true, body: { pages: [
        { id: 'PAGE-1', url: BLOCKED_URL, title: 'Story', viewerUrl: VIEWER },
        { id: 'PAGE-2', url: NEXT, title: 'Next', viewerUrl: 'https://viewer.example.com/s/2' }
      ] } }
    })
    const before = new Set(useDashboards().activeDashboard.value!.widgets.map((w) => w.id))
    const wrapper = await mountWeb()
    await flush()
    const frame = wrapper.find(`iframe[src="${VIEWER}"]`).element

    // Someone presses inside the live view: focus leaves the app for the frame.
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => frame })
    try {
      window.dispatchEvent(new Event('blur'))
      await flush()
    } finally {
      // Back to the DOM's own getter.
      delete (document as unknown as Record<string, unknown>).activeElement
    }

    expect(calls.filter((c) => c.url.endsWith('/pages'))[0]!.body).toMatchObject({ sessionId: 'sess-1' })
    const added = useDashboards().activeDashboard.value!.widgets.filter((w) => !before.has(w.id))
    expect(added).toHaveLength(1)
    const child = added[0]!.id
    // It will show PAGE-2 of the SAME session, with the opener's sign-ins…
    expect(pendingJoin.get(child)).toEqual({ sessionId: 'sess-1', pageId: 'PAGE-2', parentWidgetId: 'w-1' })
    // …and the tab is known now: the next poll does not place it twice.
    expect(liveByGroup.get('w-1')!.pages.get(child)).toBe('PAGE-2')
    pendingJoin.delete(child)
    useDashboards().removeWidget(useDashboards().activeDashboard.value!.id, child, { archive: false })
  })

  it('a Copilot open while the automatic one is in flight starts no second browser', async () => {
    setPremiumTier('supporter')
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const opens: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('remote-browser')) {
        opens.push(url)
        await gate
        return { ok: true, status: 200, json: async () => ({ viewerUrl: VIEWER, sessionId: 'sess-1' }) }
      }
      return { ok: true, status: 200, json: async () => ({ embeddable: false, hostVerdict: 'blocked' }) }
    }) as unknown as typeof fetch)
    await mountWeb()
    await flush()
    expect(opens).toHaveLength(1)

    await cloudBrowserFor('w-1')!.open()
    release()
    await flush()
    expect(opens).toHaveLength(1)
  })
})
