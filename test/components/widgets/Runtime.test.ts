import { beforeEach, describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import WidgetRuntime from '~/components/widgets/Runtime.vue'
import { useWidgetStats } from '~/composables/widgets/useWidgetStats'
import type { EmbeddedMedia } from '~/widgets/embedMedia'
import type { WidgetPerfProbe } from '~/widgets/stats/types'
import { setPremiumTier } from '~/billing/entitlements'

// The bridge owns the postMessage protocol and adds a window 'message' listener;
// stub it so the mount stays inert and deterministic (no real protocol, no
// listener leaking across tests). We only assert that WidgetRuntime renders the
// sandbox iframe and wires the bridge in.
const onMessage = vi.fn()
const clearSubs = vi.fn()
const pauseData = vi.fn()
const resumeData = vi.fn()
const postTheme = vi.fn()
const dispose = vi.fn()
const capture = vi.fn()
// Rejects by default so the 5s background sampler stays inert in tests that
// advance fake timers for other reasons — Runtime treats a failed probe as a
// skipped tick. Sampler tests override with a resolved probe.
// Typed to the probe shape, or the default rejection narrows the fn to
// Promise<never> and mockResolvedValue({...}) fails vue-tsc with "not
// assignable to parameter of type 'never'".
const perfProbe = vi.fn<() => Promise<WidgetPerfProbe>>(() => Promise.reject(new Error('not running')))
const authMock = vi.hoisted(() => ({
  isAuthenticated: { value: true },
  openAuth: vi.fn()
}))
vi.mock('~/composables/widgets/useWidgetBridge', () => ({
  useWidgetBridge: vi.fn(() => ({ onMessage, clearSubs, pauseData, resumeData, postTheme, capture, perfProbe, dispose }))
}))

// Keep the connectors side effect (onMounted(ensureLoaded)) a no-op so the test
// never touches the IndexedDB-backed connector store.
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: vi.fn(() => ({ ensureLoaded: vi.fn(), runtimeConnFor: vi.fn(() => null) }))
}))

vi.mock('~/composables/account/useAuth', () => ({
  useAuth: vi.fn(() => ({ isAuthenticated: authMock.isAuthenticated }))
}))

vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: vi.fn(() => ({ openAuth: authMock.openAuth }))
}))

describe('WidgetRuntime', () => {
  beforeEach(() => {
    authMock.isAuthenticated.value = true
    authMock.openAuth.mockClear()
    // The paid rungs of the web-embed ladder (server preview, remote browser) are
    // Sponsor. Most cases here are about the EMBED, not the paywall, so start
    // entitled; the tests that are about the paywall set their own tier.
    setPremiumTier('sponsor')
  })

  it('renders a sandboxed iframe with a non-empty srcdoc', async () => {
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const iframe = wrapper.find('iframe')
    expect(iframe.exists()).toBe(true)
    // The sandbox must allow scripts (and nothing else) for the widget to run.
    expect(iframe.attributes('sandbox')).toBe('allow-scripts')
    const srcdoc = iframe.attributes('srcdoc')
    expect(srcdoc).toBeTruthy()
    expect(srcdoc!.length).toBeGreaterThan(0)
    // The srcdoc is the static sandbox document, not the widget code itself.
    expect(srcdoc).toContain('<!doctype html>')
  })

  it('wires the bridge: registers its message handler and exposes clearSubs', async () => {
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    await mountSuspended(WidgetRuntime, { props: { code: 'export function render(){}', widgetId: 'w1' } })
    // The component constructs the bridge with the accessor/callback options.
    expect(vi.mocked(useWidgetBridge)).toHaveBeenCalled()
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    // A legacy single-string widget reaches the bridge as a one-file repo.
    expect(typeof opts.files).toBe('function')
    expect(opts.files()).toEqual([{ path: 'index.js', code: 'export function render(){}' }])
    expect(typeof opts.onContextMenu).toBe('function')
    expect(typeof opts.onLog).toBe('function')
    expect(typeof opts.onEmbed).toBe('function')
  })

  it('renders host-provided iframe embeds over the sandbox', async () => {
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    opts.onEmbed({
      kind: 'iframe',
      provider: 'youtube',
      url: 'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE',
      title: 'Demo',
      allow: 'encrypted-media'
    } satisfies EmbeddedMedia)
    await nextTick()

    const players = wrapper.findAll('iframe')
    expect(players).toHaveLength(2)
    // The player src carries the IFrame API handshake parameters MediaEmbed
    // needs to hear about an unplayable video; the video it points at is what
    // matters here.
    const src = new URL(players[1]!.attributes('src')!)
    expect(`${src.origin}${src.pathname}`).toBe('https://www.youtube-nocookie.com/embed/M7lc1UVf-VE')
    expect(players[1]!.attributes('allow')).toBe('encrypted-media')
  })

  it('applies sandbox attributes to host-provided web embeds', async () => {
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    opts.onEmbed({
      kind: 'iframe',
      provider: 'web',
      url: 'https://tvgd.roundshot.com/bretaye/#/',
      title: 'Villars livecam',
      allow: 'fullscreen',
      sandbox: 'allow-scripts allow-same-origin'
    } satisfies EmbeddedMedia)
    await nextTick()

    const players = wrapper.findAll('iframe')
    expect(players[1]!.attributes('src')).toBe('https://tvgd.roundshot.com/bretaye/#/')
    expect(players[1]!.attributes('sandbox')).toBe('allow-scripts allow-same-origin')
    expect(players[1]!.attributes('allowfullscreen')).toBeUndefined()
    const fallback = wrapper.find('a[href="https://tvgd.roundshot.com/bretaye/#/"]')
    expect(fallback.exists()).toBe(true)
    expect(fallback.text()).toBe('Open original')
    expect(wrapper.findAll('button').some((button) => button.text() === 'Server service')).toBe(true)
  })

  /** Answer the embed routes: a `check` that says blocked, and a server rung that
   *  returns a page. Restores whatever fetch was there when the case ends. */
  function stubEmbedRoutes(html = '<p>served for you</p>') {
    const g = globalThis as Record<string, unknown>
    const previousFetch = g.fetch
    g.fetch = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (url === '/api/embeds/web/server'
        ? { html }
        : {
            finalUrl: 'https://blocked.example/',
            embeddable: false,
            block: {
              reason: 'x-frame-options',
              message: 'This site blocks browser embeds with X-Frame-Options.',
              header: 'x-frame-options',
              headerValue: 'DENY'
            }
          })
    }))
    return () => {
      if (previousFetch === undefined) delete g.fetch
      else g.fetch = previousFetch
    }
  }

  // A Sponsor owns the server rung, so a page that refuses to be framed is SHOWN
  // through it rather than parked behind a button whose only purpose was to be
  // pressed. The remote browser stays idle while that cheaper rung is enough.
  it('serves a blocked web embed through the server service, unprompted', async () => {
    const restoreFetch = stubEmbedRoutes()
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    try {
      const wrapper = await mountSuspended(WidgetRuntime, {
        props: { code: 'export function render(){}', widgetId: 'w1' }
      })
      const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
      opts.onEmbed({
        kind: 'iframe',
        provider: 'web',
        url: 'https://www.forexfactory.com/',
        title: 'Forex Factory Calendar',
        allow: 'fullscreen',
        sandbox: 'allow-scripts allow-same-origin',
        blocked: {
          reason: 'frame-ancestors',
          message: 'This site blocks browser embeds with its Content Security Policy.',
          header: 'content-security-policy',
          headerValue: "frame-ancestors 'self'"
        }
      } satisfies EmbeddedMedia)

      await vi.waitFor(() => expect(wrapper.find('iframe[srcdoc*="served for you"]').exists()).toBe(true))
      // The refusal panel is gone, and the way out to the real site is still there.
      expect(wrapper.text()).not.toContain('This site blocks browser embeds.')
      expect(wrapper.find('a[href="https://www.forexfactory.com/"]').text()).toBe('Open original')
    } finally {
      restoreFetch()
    }
  })

  it('serves it the same way when the generic preflight is what finds the block', async () => {
    const restoreFetch = stubEmbedRoutes()
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    try {
      const wrapper = await mountSuspended(WidgetRuntime, {
        props: { code: 'export function render(){}', widgetId: 'w1' }
      })
      const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
      opts.onEmbed({
        kind: 'iframe',
        provider: 'web',
        url: 'https://blocked.example/',
        title: 'Blocked site',
        allow: 'fullscreen',
        sandbox: 'allow-scripts allow-same-origin'
      } satisfies EmbeddedMedia)

      await vi.waitFor(() => expect(wrapper.find('iframe[srcdoc*="served for you"]').exists()).toBe(true))
    } finally {
      restoreFetch()
    }
  })

  it('opens the remote browser when the server preview fails, unprompted', async () => {
    const g = globalThis as Record<string, unknown>
    const previousFetch = g.fetch
    g.fetch = vi.fn(async (url: string) => {
      if (url === '/api/embeds/web/server') {
        return { ok: false, status: 502, statusText: 'Bad Gateway', json: async () => ({}) }
      }
      if (url === '/api/embeds/web/remote-browser') {
        return {
          ok: true,
          json: async () => ({ viewerUrl: 'https://viewer.example.com/s/1', sessionId: 'sess-1' })
        }
      }
      return {
        ok: true,
        json: async () => ({
          finalUrl: 'https://www.forexfactory.com/',
          embeddable: false,
          block: {
            reason: 'frame-ancestors',
            message: 'This site blocks browser embeds with its Content Security Policy.',
            header: 'content-security-policy',
            headerValue: "frame-ancestors 'self'"
          }
        })
      }
    })
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    try {
      const wrapper = await mountSuspended(WidgetRuntime, {
        props: { code: 'export function render(){}', widgetId: 'w1' }
      })
      const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
      opts.onEmbed({
        kind: 'iframe',
        provider: 'web',
        url: 'https://www.forexfactory.com/',
        title: 'Forex Factory Calendar',
        allow: 'fullscreen',
        sandbox: 'allow-scripts allow-same-origin',
        blocked: {
          reason: 'frame-ancestors',
          message: 'This site blocks browser embeds with its Content Security Policy.',
          header: 'content-security-policy',
          headerValue: "frame-ancestors 'self'"
        }
      } satisfies EmbeddedMedia)

      await vi.waitFor(() => expect(wrapper.find('iframe[src="https://viewer.example.com/s/1"]').exists()).toBe(true))
      expect(wrapper.text()).not.toContain('This site blocks browser embeds.')
    } finally {
      if (previousFetch === undefined) delete g.fetch
      else g.fetch = previousFetch
    }
  })

  it('leaves an account without the server rung on the panel that sells it', async () => {
    // Supporter buys the plain iframe, not the two rungs behind it — so nothing is
    // fetched on their behalf and the refusal panel keeps its upgrade path.
    setPremiumTier('supporter')
    const restoreFetch = stubEmbedRoutes()
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    try {
      const wrapper = await mountSuspended(WidgetRuntime, {
        props: { code: 'export function render(){}', widgetId: 'w1' }
      })
      const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
      opts.onEmbed({
        kind: 'iframe',
        provider: 'web',
        url: 'https://www.forexfactory.com/',
        title: 'Forex Factory Calendar',
        allow: 'fullscreen',
        sandbox: 'allow-scripts allow-same-origin',
        blocked: {
          reason: 'frame-ancestors',
          message: 'This site blocks browser embeds with its Content Security Policy.',
          header: 'content-security-policy',
          headerValue: "frame-ancestors 'self'"
        }
      } satisfies EmbeddedMedia)
      await nextTick()

      expect(wrapper.text()).toContain('This site blocks browser embeds.')
      expect(wrapper.findAll('button').some((button) => button.text() === 'Unlock server service')).toBe(true)
      expect(wrapper.find('iframe[srcdoc*="served for you"]').exists()).toBe(false)
      expect(wrapper.find('a[href="https://www.forexfactory.com/"]').text()).toBe('Open original')
    } finally {
      restoreFetch()
    }
  })

  it('blocks advanced web embeds for signed-out users and opens auth', async () => {
    authMock.isAuthenticated.value = false
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    opts.onEmbed({
      kind: 'iframe',
      provider: 'web',
      url: 'https://www.forexfactory.com/',
      title: 'Forex Factory Calendar',
      allow: 'fullscreen',
      sandbox: 'allow-scripts allow-same-origin',
      blocked: {
        reason: 'frame-ancestors',
        message: 'This site blocks browser embeds with its Content Security Policy.',
        header: 'content-security-policy',
        headerValue: "frame-ancestors 'self'"
      }
    } satisfies EmbeddedMedia)
    await nextTick()

    expect(wrapper.text()).toContain('Sign in to load this site through the server or a remote browser.')
    expect(wrapper.findAll('button').some((button) => button.text() === 'Use server service')).toBe(false)
    const signInButton = wrapper.findAll('button').find((button) => button.text() === 'Sign in to continue')
    expect(signInButton).toBeTruthy()
    await signInButton!.trigger('click')
    expect(authMock.openAuth).toHaveBeenCalledWith('email')
  })

  it('offers the plan, not the tool, to an account whose tier does not reach it', async () => {
    // Signed in and on a paid plan, but a Supporter: the direct iframe is theirs, the
    // two rungs that spend money are not. The panel must say what it costs rather
    // than showing a button that would come back 402 from the route.
    setPremiumTier('supporter')
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    opts.onEmbed({
      kind: 'iframe',
      provider: 'web',
      url: 'https://www.forexfactory.com/',
      title: 'Forex Factory Calendar',
      allow: 'fullscreen',
      sandbox: 'allow-scripts allow-same-origin',
      blocked: {
        reason: 'frame-ancestors',
        message: 'This site blocks browser embeds with its Content Security Policy.',
        header: 'content-security-policy',
        headerValue: "frame-ancestors 'self'"
      }
    } satisfies EmbeddedMedia)
    await nextTick()

    expect(wrapper.text()).toContain('Unlock this with the Elite plan.')
    // The button is still there — a lock that leads somewhere, not a dead end.
    expect(wrapper.findAll('button').some((button) => button.text() === 'Unlock server service')).toBe(true)
    expect(wrapper.findAll('button').some((button) => button.text() === 'Use server service')).toBe(false)
  })

  it('renders host-provided camera embeds without using an iframe source', async () => {
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    opts.onEmbed({
      kind: 'camera',
      provider: 'device',
      url: 'device:camera',
      title: 'Camera',
      facingMode: 'user'
    } satisfies EmbeddedMedia)
    await nextTick()

    expect(wrapper.text()).toContain('Camera stays local to this browser.')
    expect(wrapper.findAll('button').some((button) => button.text() === 'Start camera')).toBe(true)
    const players = wrapper.findAll('iframe')
    expect(players).toHaveLength(1)
  })

  // A sandbox paints nothing until the widget's render() has run, so the wait is
  // covered by the loader the user picked for the boot splash instead of an empty
  // box — and it is the SANDBOX that says when to stop ('boot:done' → onBooted).
  describe('the boot loader', () => {
    const mount = () => mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const loader = (w: Awaited<ReturnType<typeof mount>>) =>
      w.findComponent({ name: 'ThemesActiveLoader' })

    it('appears once the wait is long enough to be worth showing, then leaves on boot', async () => {
      vi.useFakeTimers()
      try {
        const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
        const wrapper = await mount()
        // A widget that paints in a frame or two must not flash a loader.
        expect(loader(wrapper).exists()).toBe(false)

        await vi.advanceTimersByTimeAsync(200)
        expect(loader(wrapper).exists()).toBe(true)

        const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
        opts.onBooted!()
        await vi.advanceTimersByTimeAsync(400)
        expect(loader(wrapper).exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    // A boot that never reports back (hung on a top-level await, a message lost to a
    // frame swap) must not leave the widget behind a loader for good.
    it('gives up on its own when the sandbox never reports back', async () => {
      vi.useFakeTimers()
      try {
        const wrapper = await mount()
        await vi.advanceTimersByTimeAsync(200)
        expect(loader(wrapper).exists()).toBe(true)

        await vi.advanceTimersByTimeAsync(11_000)
        expect(loader(wrapper).exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('mounts and unmounts without error for empty code', async () => {
    const wrapper = await mountSuspended(WidgetRuntime, { props: { code: '', widgetId: 'w1' } })
    expect(wrapper.find('iframe').exists()).toBe(true)
    // Unmount disposes the bridge (clears subscriptions, deregisters from the hub,
    // and removes the message listener).
    wrapper.unmount()
    expect(dispose).toHaveBeenCalled()
  })

  // The Stats tab's metrics sampler: background mounts pull a perf probe every 5s
  // and feed the shared stats store; 'off' mounts (thumbnails, previews) never
  // sample; a paused widget skips its ticks instead of recording flat zeros.
  describe('stats sampler', () => {
    it('pulls a probe on the background cadence and records the sample', async () => {
      vi.useFakeTimers()
      try {
        perfProbe.mockClear()
        perfProbe.mockResolvedValue({
          winMs: 1000, rafMs: 250, rafFrames: 60, rafMaxMs: 12, loopLagMs: 2,
          heapBytes: null, domNodes: 10, stateBytes: 0, resCount: 0, resMs: 0,
          netReqs: 0, netInBytes: 0, netOutBytes: 0, netLatMs: null, paused: false
        })
        await mountSuspended(WidgetRuntime, { props: { code: 'x', widgetId: 'w-stats' } })
        await vi.advanceTimersByTimeAsync(5000)
        expect(perfProbe).toHaveBeenCalledTimes(1)
        expect(useWidgetStats().latestFor('w-stats')!.cpuPct).toBeCloseTo(25)
      } finally {
        vi.useRealTimers()
        perfProbe.mockReset()
        perfProbe.mockImplementation(() => Promise.reject(new Error('not running')))
      }
    })

    it('never samples with stats="off"', async () => {
      vi.useFakeTimers()
      try {
        perfProbe.mockClear()
        await mountSuspended(WidgetRuntime, { props: { code: 'x', widgetId: 'w-off', stats: 'off' as const } })
        await vi.advanceTimersByTimeAsync(15_000)
        expect(perfProbe).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })

    it('skips ticks while the widget is paused off-screen', async () => {
      vi.useFakeTimers()
      try {
        perfProbe.mockClear()
        await mountSuspended(WidgetRuntime, { props: { code: 'x', widgetId: 'w-paused', paused: true } })
        await vi.advanceTimersByTimeAsync(15_000)
        expect(perfProbe).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
