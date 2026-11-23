import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import WidgetRuntime from '~/components/widgets/Runtime.vue'
import { useWidgetStats } from '~/composables/widgets/useWidgetStats'
import type { EmbeddedMedia } from '~/widgets/embedMedia'
import type { WidgetPerfProbe } from '~/widgets/stats/types'
import { setPremiumTier } from '~/billing/entitlements'
import { __resetWidgetMountQueue, pendingWidgetMounts, settleWidgetMount } from '~/widgets/mountQueue'
import { bootGateState, __resetBootGate } from '~/widgets/bootGate'

// The bridge owns the postMessage protocol and adds a window 'message' listener;
// stub it so the mount stays inert and deterministic (no real protocol, no
// listener leaking across tests). We only assert that WidgetRuntime renders the
// sandbox iframe and wires the bridge in.
const onMessage = vi.fn()
const clearSubs = vi.fn()
const pauseData = vi.fn()
const resumeData = vi.fn()
const holdFrame = vi.fn()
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
// "Is this widget still waiting on something to draw?" — the boot poster's hand-over
// reads it. False by default so every case that is not about the poster behaves like a
// widget with nothing outstanding.
const awaitingContent = vi.fn(() => false)
const authMock = vi.hoisted(() => ({
  isAuthenticated: { value: true },
  openAuth: vi.fn()
}))
vi.mock('~/composables/widgets/useWidgetBridge', () => ({
  useWidgetBridge: vi.fn(() => ({ onMessage, clearSubs, pauseData, resumeData, holdFrame, postTheme, capture, perfProbe, dispose, awaitingContent }))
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
    awaitingContent.mockReturnValue(false)
    // The render queue is module-global and its slots are handed back on a 1500ms
    // REAL timer (or on unmount, which most cases here never do). Several cases assert
    // on `mounted` — an iframe count, a loader that must NOT be up yet — and those only
    // hold when the queue grants synchronously, so start every case with it empty
    // rather than depending on how fast the file happened to run.
    __resetWidgetMountQueue()
    // The paid rungs of the web-embed ladder (server preview, remote browser) are
    // Sponsor. Most cases here are about the EMBED, not the paywall, so start
    // entitled; the tests that are about the paywall set their own tier.
    setPremiumTier('sponsor')
  })

  it('native health checks never promote a public viewer to private state endpoints', async () => {
    const previous = window.location.href
    window.history.replaceState({}, '', '/embed/p/public-post')
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'community:public-post', fillViewport: true },
    })
    try {
      const host = window as unknown as import('~/widgets/mobileRuntime').MobileRuntimeHost
      expect(host.__nexowMobileHost).toBeDefined()
      const beforeResume = resumeData.mock.calls.length
      document.dispatchEvent(new Event('visibilitychange'))
      expect(resumeData.mock.calls.length).toBe(beforeResume)
      await host.__nexowMobileHost!.check('native-owner-token').catch(() => false)
      const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
      const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
      expect(opts.mobileAuthToken?.()).toBeNull()
    } finally {
      wrapper.unmount()
      window.history.replaceState({}, '', previous)
    }
  })

  // Mounted ahead of being seen (the vertical feed's next slides): data live, frame held.
  it('holds a frame mounted ahead without pausing its data, and releases it in place', async () => {
    pauseData.mockClear()
    holdFrame.mockClear()
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w-held', held: true }
    })
    try {
      expect(holdFrame).toHaveBeenLastCalledWith(true)
      expect(pauseData).not.toHaveBeenCalled()
      await wrapper.setProps({ held: false })
      expect(holdFrame).toHaveBeenLastCalledWith(false)
      expect(pauseData).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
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

  it('defers native cached modules until the init import map instead of resolving CDN preloads first', async () => {
    const url = 'https://esm.sh/chart.js@4.4.8'
    const imports = { [url]: 'data:text/javascript;base64,ZXhwb3J0IHt9Ow==' }
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: `import { Chart } from '${url}'; export function render(){}`, widgetId: 'native-cached', mobileModuleImports: imports }
    })
    try {
      const srcdoc = wrapper.find('iframe').attributes('srcdoc')!
      expect(srcdoc).not.toContain('rel="modulepreload"')
      expect(srcdoc).not.toContain('rel="preconnect"')
      expect(wrapper.find('iframe').attributes('sandbox')).toBe('allow-scripts')
      const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
      expect(vi.mocked(useWidgetBridge).mock.calls.at(-1)![0].mobileModuleImports?.()).toEqual(imports)
    } finally { wrapper.unmount() }
  })

  it.each([undefined, null, {}])('retains CDN preload hints for normal and empty-map online fallback hosts: %j', async mobileModuleImports => {
    const url = 'https://esm.sh/chart.js@4.4.8'
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: `import { Chart } from '${url}'; export function render(){}`, widgetId: 'online-preload', mobileModuleImports }
    })
    try {
      const srcdoc = wrapper.find('iframe').attributes('srcdoc')!
      expect(srcdoc).toContain(`<link rel="modulepreload" href="${url}">`)
      expect(srcdoc).toContain('<link rel="preconnect" href="https://esm.sh" crossorigin>')
    } finally { wrapper.unmount() }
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
    // A page that frames fine stays in its iframe; the cloud browser is one press away
    // for when it misbehaves (a bot check, a sign-in that won't stick).
    expect(wrapper.findAll('button').some((button) => button.text() === 'Cloud browser')).toBe(true)
    // Left mounted, the runtime goes on to open its cloud browser after the case ends —
    // into the next case's fetch stub, which then counts a call it never made.
    wrapper.unmount()
  })

  const VIEWER = 'https://viewer.example.com/s/1'
  const FOREX: EmbeddedMedia = {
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
  }

  /** Answer the embed routes: a `check` that says blocked, a cloud browser that opens
   *  (or fails, with `remoteFails`), and a server copy. Records each call with its
   *  JSON body; restores whatever fetch was there when the case ends. */
  function stubEmbedRoutes(opts: { remoteFails?: boolean, html?: string } = {}) {
    const g = globalThis as Record<string, unknown>
    const previousFetch = g.fetch
    const calls: Array<{ url: string, body: Record<string, any> }> = []
    g.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} })
      if (url === '/api/embeds/web/remote-browser') {
        return opts.remoteFails
          ? { ok: false, status: 400, statusText: 'Bad Request', json: async () => ({ statusMessage: 'This site blocked the cloud browser' }) }
          : { ok: true, json: async () => ({ viewerUrl: VIEWER, sessionId: 'sess-1' }) }
      }
      if (url === '/api/embeds/web/server') return { ok: true, json: async () => ({ html: opts.html ?? '<p>served for you</p>' }) }
      if (url === '/api/embeds/web/release') return { ok: true, json: async () => ({ released: true }) }
      return {
        ok: true,
        json: async () => ({
          finalUrl: 'https://blocked.example/',
          embeddable: false,
          block: {
            reason: 'x-frame-options',
            message: 'This site blocks browser embeds with X-Frame-Options.',
            header: 'x-frame-options',
            headerValue: 'DENY'
          }
        })
      }
    })
    const restore = () => {
      if (previousFetch === undefined) delete g.fetch
      else g.fetch = previousFetch
    }
    return { calls, restore }
  }

  async function mountWithEmbed(media: EmbeddedMedia, props: Record<string, unknown> = {}) {
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1', ...props }
    })
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    opts.onEmbed(media)
    return wrapper
  }

  // A paying account owns the cloud browser, so a page that refuses to be framed is
  // SHOWN in the widget's own browser rather than parked behind a panel whose only
  // purpose was to be pressed — and the session is keyed by this widget, so its
  // sign-ins come back next time.
  it('opens a blocked web embed in the widget\'s cloud browser, unprompted', async () => {
    const { calls, restore } = stubEmbedRoutes()
    try {
      const wrapper = await mountWithEmbed(FOREX)
      await vi.waitFor(() => expect(wrapper.find(`iframe[src="${VIEWER}"]`).exists()).toBe(true))
      expect(calls.map((c) => c.url)).toEqual(['/api/embeds/web/remote-browser'])
      expect(calls[0]!.body).toMatchObject({ url: 'https://www.forexfactory.com/', widgetId: 'w1' })
      expect(wrapper.text()).not.toContain('This site blocks browser embeds.')
      expect(wrapper.text()).not.toContain('Included with')
      expect(wrapper.find('a[href="https://www.forexfactory.com/"]').text()).toBe('Open original')
    } finally {
      restore()
    }
  })

  it('opens it the same way when the generic preflight is what finds the block', async () => {
    const { calls, restore } = stubEmbedRoutes()
    try {
      const wrapper = await mountWithEmbed({
        kind: 'iframe',
        provider: 'web',
        url: 'https://blocked.example/',
        title: 'Blocked site',
        allow: 'fullscreen',
        sandbox: 'allow-scripts allow-same-origin'
      })
      await vi.waitFor(() => expect(wrapper.find(`iframe[src="${VIEWER}"]`).exists()).toBe(true))
      expect(calls.map((c) => c.url)).toEqual(['/api/embeds/web/check', '/api/embeds/web/remote-browser'])
    } finally {
      restore()
    }
  })

  it('falls back to the server copy when the cloud browser cannot get in', async () => {
    const { calls, restore } = stubEmbedRoutes({ remoteFails: true })
    try {
      const wrapper = await mountWithEmbed(FOREX)
      await vi.waitFor(() => expect(wrapper.find('iframe[srcdoc*="served for you"]').exists()).toBe(true))
      expect(calls.map((c) => c.url)).toEqual(['/api/embeds/web/remote-browser', '/api/embeds/web/server'])
    } finally {
      restore()
    }
  })

  it('gives a Lite account the cloud browser too', async () => {
    setPremiumTier('supporter')
    const { restore } = stubEmbedRoutes()
    try {
      const wrapper = await mountWithEmbed(FOREX)
      await vi.waitFor(() => expect(wrapper.find(`iframe[src="${VIEWER}"]`).exists()).toBe(true))
    } finally {
      restore()
    }
  })

  it('does not start a browser on its own for a room spectator', async () => {
    // Their session would run on someone else's screen; one press opens it instead.
    const { calls, restore } = stubEmbedRoutes()
    try {
      const wrapper = await mountWithEmbed(FOREX, { spectator: true })
      await nextTick()
      await new Promise((r) => setTimeout(r, 50))
      expect(calls).toEqual([])
      expect(wrapper.findAll('button').some((button) => button.text() === 'Open in cloud browser')).toBe(true)
    } finally {
      restore()
    }
  })

  it('blocks advanced web embeds for signed-out users and opens auth', async () => {
    authMock.isAuthenticated.value = false
    const { calls, restore } = stubEmbedRoutes()
    try {
      const wrapper = await mountWithEmbed(FOREX)
      await nextTick()

      expect(wrapper.text()).toContain('Sign in to open this site in a cloud browser.')
      expect(calls).toEqual([])
      const signInButton = wrapper.findAll('button').find((button) => button.text() === 'Sign in to continue')
      expect(signInButton).toBeTruthy()
      await signInButton!.trigger('click')
      expect(authMock.openAuth).toHaveBeenCalledWith('email')
    } finally {
      restore()
    }
  })

  it('offers the plan, not the tool, to a Free account — with no tier badge', async () => {
    // Nothing is fetched on their behalf, and the panel says what opens the page
    // rather than showing a button that would come back 402 from the route.
    setPremiumTier('free')
    const { calls, restore } = stubEmbedRoutes()
    try {
      const wrapper = await mountWithEmbed(FOREX)
      await nextTick()

      expect(calls).toEqual([])
      expect(wrapper.text()).toContain('This site blocks browser embeds.')
      expect(wrapper.text()).toContain('It opens in a cloud browser on the Lite plan.')
      expect(wrapper.text()).not.toContain('Included with')
      // A lock that leads somewhere, not a dead end.
      expect(wrapper.findAll('button').some((button) => button.text() === 'See plans')).toBe(true)
      expect(wrapper.find('iframe[srcdoc*="served for you"]').exists()).toBe(false)
      expect(wrapper.find('a[href="https://www.forexfactory.com/"]').text()).toBe('Open original')
    } finally {
      restore()
    }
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

  // A widget box is blank from the moment the canvas mounts until its sandbox has
  // parsed a document, imported a module graph and run render(). With a stored preview
  // the box stands the widget's own last render in for it — under the same theme loader
  // — and hands over when the widget actually has something to show.
  describe('the boot poster', () => {
    const POSTER = 'data:image/jpeg;base64,AAAA'
    // Unlike the cases above, these hold their runtimes across fake-timer switches. A
    // wrapper left mounted keeps a mount-queue slot (its BOOT_HOLD_MS release timer is
    // discarded with the fake clock) and keeps re-rendering against shared appearance
    // state a later case changes — so this block cleans up after itself, the same way
    // CommunityWidgetPreview's suite does.
    const live: { unmount: () => void }[] = []
    const mount = async (props: Record<string, unknown> = {}) => {
      const wrapper = await mountSuspended(WidgetRuntime, {
        props: { code: 'export function render(){}', widgetId: 'w1', poster: POSTER, ...props }
      })
      live.push(wrapper)
      return wrapper
    }
    afterEach(() => {
      while (live.length) live.pop()!.unmount()
    })
    const still = (w: Awaited<ReturnType<typeof mount>>) => w.find('[data-widget-poster] img')
    const loader = (w: Awaited<ReturnType<typeof mount>>) =>
      w.findComponent({ name: 'ThemesActiveLoader' })
    const bootedOpts = async () => {
      const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
      return vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    }

    // The whole point: no 140ms hole at the front. The still and the loader are both
    // there in the first frame, so a canvas comes up looking like itself.
    it('shows the still and the loader together from the first frame', async () => {
      const wrapper = await mount()
      expect(still(wrapper).attributes('src')).toBe(POSTER)
      expect(loader(wrapper).exists()).toBe(true)
    })

    it('hands over once the widget has painted and is waiting on nothing', async () => {
      vi.useFakeTimers()
      try {
        const wrapper = await mount()
        const opts = await bootedOpts()
        opts.onBooted!()
        await vi.advanceTimersByTimeAsync(400)
        expect(still(wrapper).exists()).toBe(false)
        expect(loader(wrapper).exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    // 'boot:done' only means render() returned — for a widget that draws from a feed
    // that is the EMPTY chart. Dissolving there would hand a full-looking still over to
    // a blank widget, which is the opposite of what the poster is for.
    it('keeps the still up past first paint while the widget is still waiting on data', async () => {
      vi.useFakeTimers()
      try {
        awaitingContent.mockReturnValue(true)
        const wrapper = await mount()
        const opts = await bootedOpts()
        opts.onBooted!()
        await vi.advanceTimersByTimeAsync(400)
        expect(still(wrapper).exists()).toBe(true)

        // The data lands: the widget draws it, then the still leaves.
        awaitingContent.mockReturnValue(false)
        opts.onContent!()
        await vi.advanceTimersByTimeAsync(400)
        expect(still(wrapper).exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    // ...but a feed that never answers must not park the box behind a picture.
    it('hands over anyway when the data never arrives', async () => {
      vi.useFakeTimers()
      try {
        awaitingContent.mockReturnValue(true)
        const wrapper = await mount()
        const opts = await bootedOpts()
        opts.onBooted!()
        await vi.advanceTimersByTimeAsync(2_000)
        expect(still(wrapper).exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    // A widget hidden behind a stale picture of itself, with no loader and no error, is
    // worse than the blank box the poster replaced.
    it('takes the still down with the loader when the sandbox never reports back', async () => {
      vi.useFakeTimers()
      try {
        const wrapper = await mount()
        expect(still(wrapper).exists()).toBe(true)
        await vi.advanceTimersByTimeAsync(11_000)
        expect(still(wrapper).exists()).toBe(false)
        expect(loader(wrapper).exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    // Nobody is looking at an off-view screen, and one decoded bitmap per widget per
    // screen is the cost of pretending otherwise.
    it('renders no still for a parked widget', async () => {
      vi.useFakeTimers()
      try {
        const wrapper = await mount({ paused: true })
        // It still gets the plain boot loader once the wait is worth showing — just
        // not the picture.
        await vi.advanceTimersByTimeAsync(200)
        expect(loader(wrapper).exists()).toBe(true)
        expect(still(wrapper).exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    // The previews are a deferred sync collection, so one can land seconds late.
    it('refuses a still that arrives after the widget painted', async () => {
      vi.useFakeTimers()
      try {
        const wrapper = await mount({ poster: null })
        const opts = await bootedOpts()
        opts.onBooted!()
        await vi.advanceTimersByTimeAsync(400)

        await wrapper.setProps({ poster: POSTER })
        await vi.advanceTimersByTimeAsync(400)
        expect(still(wrapper).exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    // A rebuild asks "what does it look like NOW"; a still of the code (or the theme)
    // it just left is the wrong answer.
    it('shows the loader but not the still when the document is rebuilt', async () => {
      vi.useFakeTimers()
      try {
        const wrapper = await mount()
        const opts = await bootedOpts()
        opts.onBooted!()
        await vi.advanceTimersByTimeAsync(400)
        expect(still(wrapper).exists()).toBe(false)

        await wrapper.setProps({ code: 'export function render(){ /* v2 */ }' })
        await vi.advanceTimersByTimeAsync(200)
        expect(loader(wrapper).exists()).toBe(true)
        expect(still(wrapper).exists()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  // Reading order comes from the box's rect. The queue asks again on every later
  // grant; a reading kept from the first ask sends a box that reflowed, scrolled
  // into view, or was reused to the back of the line it has already left.
  describe('mount order follows where the box is now', () => {
    const live: { unmount: () => void }[] = []
    // DOMRect's fields are readonly; the reflow case below moves a box by assigning to them.
    type MutableRect = { -readonly [K in keyof DOMRect]: DOMRect[K] }
    const rects = new WeakMap<Element, MutableRect>()
    let restoreRect: (() => void) | null = null

    function isRuntimeRoot(el: Element): boolean {
      const c = el.classList
      return c.contains('h-full') && c.contains('w-full') && c.contains('overflow-hidden') && c.contains('bg-default')
    }

    function place(top: number): MutableRect {
      const height = 180
      const width = 320
      return {
        top, left: 0, bottom: top + height, right: width,
        width, height, x: 0, y: top,
        toJSON() { return { top: this.top, left: this.left } }
      } as MutableRect
    }

    afterEach(() => {
      restoreRect?.()
      restoreRect = null
      while (live.length) live.pop()!.unmount()
      vi.useRealTimers()
    })

    async function mountAt(widgetId: string) {
      const wrapper = await mountSuspended(WidgetRuntime, {
        props: { code: 'export function render(){}', widgetId }
      })
      live.push(wrapper)
      return wrapper
    }

    it('grants a widget that moves up ahead of one that is still below it', async () => {
      __resetWidgetMountQueue(1)
      const original = Element.prototype.getBoundingClientRect
      const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (!isRuntimeRoot(this)) return original.call(this)
        return rects.get(this) ?? place(0)
      })
      restoreRect = () => spy.mockRestore()

      const slot = await mountAt('slot')
      const high = await mountAt('high')
      const mid = await mountAt('mid')
      const low = await mountAt('low')

      // One slot is already taken, so these three are waiting and have not been
      // measured yet. High starts below the fold; mid is the top of the page.
      const highRect = place(2400)
      const midRect = place(80)
      const lowRect = place(400)
      rects.set(high.element, highRect)
      rects.set(mid.element, midRect)
      rects.set(low.element, lowRect)

      const hasFrame = (w: typeof slot) => w.find('iframe').exists()
      expect(hasFrame(slot)).toBe(true)
      expect(hasFrame(high)).toBe(false)
      expect(hasFrame(mid)).toBe(false)
      expect(hasFrame(low)).toBe(false)
      expect(pendingWidgetMounts()).toBe(3)

      vi.useFakeTimers()
      settleWidgetMount('slot')
      await vi.advanceTimersByTimeAsync(200)
      await nextTick()

      expect(hasFrame(mid)).toBe(true)
      expect(hasFrame(high)).toBe(false)
      expect(hasFrame(low)).toBe(false)

      // Still the same instance — a reflow, a scroll, or Nuxt reusing it — now at
      // the top of the viewport, and still waiting on a slot.
      highRect.top = 0
      highRect.y = 0
      highRect.bottom = highRect.height
      settleWidgetMount('mid')
      await vi.advanceTimersByTimeAsync(200)
      await nextTick()

      expect({ high: hasFrame(high), low: hasFrame(low) }).toEqual({ high: true, low: false })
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

  // The boot splash stays up until the widgets of the screen the user booted onto have
  // painted (see ~/widgets/bootGate) — this is the half of that contract the runtime
  // owns: registering while it is still a blank box, and reporting when it is not.
  describe('the boot splash gate', () => {
    beforeEach(__resetBootGate)
    afterEach(__resetBootGate)

    it('is something the boot splash waits for, until it hands over', async () => {
      const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
      const wrapper = await mountSuspended(WidgetRuntime, {
        props: { code: 'export function render(){}', widgetId: 'w-gate' }
      })
      expect(bootGateState()).toMatchObject({ total: 1, done: 0 })

      vi.mocked(useWidgetBridge).mock.calls.at(-1)![0].onBooted!()
      await nextTick()
      expect(bootGateState()).toMatchObject({ total: 1, done: 1 })
      wrapper.unmount()
    })

    it('stops being one when its box goes away mid-boot', async () => {
      const wrapper = await mountSuspended(WidgetRuntime, {
        props: { code: 'export function render(){}', widgetId: 'w-gone' }
      })
      expect(bootGateState().done).toBe(0)
      wrapper.unmount()
      expect(bootGateState()).toMatchObject({ total: 1, done: 1 })
    })

    it('does not hold the splash for a screen nobody is looking at', async () => {
      // Off-screen screens of the visible workspace mount too (warm-up), a couple of
      // seconds behind. Waiting for those would keep the loading screen up long after
      // the screen the user booted onto was ready.
      const wrapper = await mountSuspended(WidgetRuntime, {
        props: { code: 'export function render(){}', widgetId: 'w-parked', paused: true }
      })
      expect(bootGateState().total).toBe(0)
      wrapper.unmount()
    })
  })
})
