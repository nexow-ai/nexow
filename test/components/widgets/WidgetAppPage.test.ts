import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import WidgetAppPage from '~/pages/widget-app/[id]/index.vue'

const state = vi.hoisted(() => ({
  session: null as null | { access_token: string; user: { id: string } },
  api: vi.fn(),
  openAuth: vi.fn(),
  register: vi.fn(),
  verifyOtp: vi.fn(),
  restore: vi.fn(),
  standalone: false,
  cache: new Map<string, unknown>(),
  lastUser: null as string | null,
  remember: vi.fn(),
  drop: vi.fn(),
  dismiss: vi.fn(),
  splash: null as null | { accent: string; icon: string; name: string }
}))

const liveSession = ref<unknown>(null)
mockNuxtImport('useSupabaseClient', () => () => ({
  auth: {
    getSession: async () => ({ data: { session: state.session } }),
    verifyOtp: state.verifyOtp
  },
  storage: { from: () => ({}) }
}))
mockNuxtImport('useSupabaseSession', () => () => liveSession)
mockNuxtImport('useAuthModal', () => () => ({ openAuth: state.openAuth }))
mockNuxtImport('useAccounts', () => () => ({ restoreSealedSession: state.restore }))
mockNuxtImport('useCredits', () => () => ({ load: async () => undefined }))
vi.mock('~/widgets/pwa/register', () => ({ registerWidgetApp: state.register }))
vi.mock('~/native/capabilities', async (original) => ({
  ...await original<typeof import('~/native/capabilities')>(),
  isStandalonePwa: () => state.standalone,
  isIos: () => false
}))
vi.mock('~/widgets/pwa/payloadCache', () => ({
  readCachedWidgetApp: async (userId: string, id: string) => state.cache.get(`${userId}:${id}`) ?? null,
  writeCachedWidgetApp: async (userId: string, payload: { id: string }) => { state.cache.set(`${userId}:${payload.id}`, payload) },
  dropCachedWidgetApp: state.drop,
  lastWidgetAppUser: () => state.lastUser,
  rememberWidgetAppUser: state.remember,
  readWidgetAppSplash: () => state.splash,
  saveWidgetAppSplash: () => undefined,
  dismissWidgetAppSplash: state.dismiss
}))
// Drawing icons needs a real canvas. It's exercised in the browser check, not here.
vi.mock('~/widgets/pwa/iconRender', async (original) => ({
  ...await original<typeof import('~/widgets/pwa/iconRender')>(),
  renderWidgetIcons: vi.fn().mockRejectedValue(new Error('no canvas in tests')),
  uploadWidgetIcons: vi.fn()
}))

const pwa = {
  name: 'My chart', shortName: 'My chart', accent: '#0D9488',
  icons: { any192: 'https://x/192.png', any512: 'https://x/512.png', maskable512: 'https://x/m.png', apple180: 'https://x/a.png' },
  source: undefined, installedAt: 1, updatedAt: 2
}
const payload = (over: Record<string, unknown> = {}) => ({
  id: 'widget-123', title: 'My chart', versionId: 'v1', code: 'render()', state: {}, storeItems: [],
  manifestUrl: '/widget-app/widget-123/manifest.webmanifest?u=u1&sig=s', pwa, ...over
})
const signedIn = (id = 'u1') => ({ access_token: `token-${id}`, user: { id } })

let wrapper: VueWrapper | undefined
/** Lets the launch's chain of awaits finish. Fake timers stall mountSuspended, so these are real. */
async function settle(ms = 30) {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, ms))
  await flushPromises()
}
/** Just past CACHED_START_GRACE_MS, when a launch gives up waiting and shows its copy. */
const pastGrace = () => settle(700)
const Runtime = {
  props: ['widgetId', 'mobileAuthToken', 'writeGate', 'code'],
  template: '<div data-runtime>{{ code }}|{{ mobileAuthToken }}</div>'
}

async function mount(url = '/widget-app/widget-123/') {
  window.history.replaceState({}, '', url)
  wrapper = await mountSuspended(WidgetAppPage, {
    route: url,
    global: { stubs: { WidgetsRuntime: Runtime } }
  })
  await settle()
  return wrapper
}
const runtime = (page: VueWrapper) => page.find('[data-runtime]')
const apiCalls = (path: string) => state.api.mock.calls.filter((call) => String(call[0]).startsWith(path))
const httpError = (status: number, data?: unknown) => Object.assign(new Error('nope'), { statusCode: status, data: data ? { data } : undefined })

beforeEach(() => {
  state.session = signedIn()
  liveSession.value = state.session
  state.standalone = true
  state.cache.clear()
  state.lastUser = 'u1'
  state.splash = null
  state.dismiss.mockReset()
  state.restore.mockReset().mockResolvedValue(false)
  state.register.mockReset().mockResolvedValue(undefined)
  state.verifyOtp.mockReset().mockImplementation(async () => {
    state.session = signedIn()
    liveSession.value = state.session
    return { error: null }
  })
  state.openAuth.mockReset()
  state.remember.mockReset().mockResolvedValue(undefined)
  state.drop.mockReset().mockResolvedValue(undefined)
  state.api.mockReset().mockImplementation(async (path: string) => {
    if (String(path).startsWith('/api/widget-app/widget-123')) return payload()
    throw new Error(`unexpected ${path}`)
  })
  vi.stubGlobal('$fetch', state.api)
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
})
afterEach(() => {
  wrapper?.unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('installed widget launch', () => {
  it('runs the widget, with nothing else on screen, when opened installed', async () => {
    const page = await mount()
    expect(runtime(page).text()).toBe('render()|token-u1')
    expect(page.find('.install-card').exists()).toBe(false)
  })

  it('keeps the launch splash up until the widget itself has appeared', async () => {
    const page = await mount()
    expect(runtime(page).exists()).toBe(true)
    expect(state.dismiss).not.toHaveBeenCalled()
    page.findComponent(Runtime).vm.$emit('revealed')
    await flushPromises()
    expect(state.dismiss).toHaveBeenCalled()
  })

  it('takes the splash down straight away for the install page, whose card is on top', async () => {
    state.standalone = false
    await mount('/widget-app/widget-123/?install=1')
    expect(state.dismiss).toHaveBeenCalled()
  })

  it('offers the install in a browser, with the widget running behind the card', async () => {
    state.standalone = false
    const page = await mount('/widget-app/widget-123/?install=1')
    expect(page.find('.install-card').text()).toContain('My chart')
    expect(runtime(page).exists()).toBe(true)
  })

  it('only offers the button once the browser has sent its prompt', async () => {
    state.standalone = false
    const page = await mount('/widget-app/widget-123/?install=1')
    const installButton = () => page.findAll('.install-card button').find((b) => b.text() === 'Install')
    expect(installButton()).toBeUndefined()
    const prompt = vi.fn().mockResolvedValue(undefined)
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' }) })
    window.dispatchEvent(event)
    await flushPromises()
    await installButton()!.trigger('click')
    await flushPromises()
    expect(prompt).toHaveBeenCalledOnce()
    expect(page.find('.install-card').text()).toContain('home screen')
  })

  it('tells the sheet on the other host when the install is accepted', async () => {
    state.standalone = false
    const opener = { postMessage: vi.fn() }
    vi.stubGlobal('opener', opener)
    await mount('/widget-app/widget-123/?install=1')
    window.dispatchEvent(new Event('appinstalled'))
    await flushPromises()
    expect(opener.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'nexow:widget-app-installed', widgetId: 'widget-123' }), expect.any(String))
  })

  describe('a widget that arrives with no icons drawn, as from the mobile app', () => {
    async function installPage(still: { ok: boolean; redirected: boolean; blob?: () => Promise<Blob> }, over: Record<string, unknown> = {}) {
      state.standalone = false
      const { renderWidgetIcons } = await import('~/widgets/pwa/iconRender')
      vi.mocked(renderWidgetIcons).mockClear()
      const fetchStill = vi.fn().mockResolvedValue(still)
      vi.stubGlobal('fetch', fetchStill)
      // happy-dom's object URLs don't take Node's Blob.
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:still')
      vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined)
      state.api.mockImplementation(async (path: string) => {
        if (String(path).startsWith('/api/widget-app/widget-123')) return payload({ pwa: null, ...over })
        throw new Error(`unexpected ${path}`)
      })
      const page = await mount('/widget-app/widget-123/?install=1')
      await settle()
      return { page, fetchStill, render: vi.mocked(renderWidgetIcons) }
    }

    it('draws them from its last still, the picture the mobile grid shows', async () => {
      const jpeg = new Blob([new Uint8Array([0xFF, 0xD8, 0xFF])], { type: 'image/jpeg' })
      const { fetchStill, render } = await installPage({ ok: true, redirected: false, blob: async () => jpeg })
      expect(fetchStill).toHaveBeenCalledWith('/widget-app/widget-123/icon', expect.objectContaining({ credentials: 'same-origin' }))
      expect(render).toHaveBeenCalledWith({ kind: 'image', url: 'blob:still' })
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:still')
    })

    it('uses a symbol on a colour when there is no still', async () => {
      const { render } = await installPage({ ok: true, redirected: true })
      expect(render).toHaveBeenCalledWith(expect.objectContaining({ kind: 'glyph' }))
    })

    it('uses the icon chosen on the phone without fetching the still', async () => {
      const { fetchStill, render } = await installPage({ ok: true, redirected: false }, { icon: { kind: 'image', url: 'https://cdn.example/phone.png' } })
      expect(fetchStill).not.toHaveBeenCalled()
      expect(render).toHaveBeenCalledWith({ kind: 'image', url: 'https://cdn.example/phone.png' })
    })
  })

  it('never mounts the runtime without a token, because its writes would vanish', async () => {
    state.session = null
    liveSession.value = null
    state.lastUser = null
    const page = await mount()
    expect(runtime(page).exists()).toBe(false)
    expect(apiCalls('/api/widget-app')).toHaveLength(0)
    expect(page.find('.install-card').text()).toContain('Sign in')
  })

  it('does not remount or refetch on a token refresh', async () => {
    const page = await mount()
    const before = apiCalls('/api/widget-app').length
    const element = runtime(page).element
    liveSession.value = { access_token: 'rotated', user: { id: 'u1' } }
    await flushPromises()
    expect(runtime(page).text()).toBe('render()|rotated')
    expect(runtime(page).element).toBe(element)
    expect(apiCalls('/api/widget-app')).toHaveLength(before)
  })

  it('brings a sealed session back when the 8-hour cookie has gone', async () => {
    state.session = null
    liveSession.value = null
    state.restore.mockImplementation(async () => {
      state.session = signedIn()
      liveSession.value = state.session
      return true
    })
    const page = await mount()
    expect(state.restore).toHaveBeenCalledWith('u1')
    expect(runtime(page).exists()).toBe(true)
  })

  it('asks for the second factor instead of calling the widget unavailable', async () => {
    state.api.mockRejectedValue(httpError(403, { stepUp: 'mfa' }))
    const page = await mount()
    expect(state.openAuth).toHaveBeenCalledWith('mfa')
    expect(page.find('.install-card').text()).toContain('authenticator')
    expect(runtime(page).exists()).toBe(false)
  })

  it('still knows whose app this is on a screen with no payload', async () => {
    state.session = null
    liveSession.value = null
    state.splash = { accent: '#0D9488', icon: 'data:image/png;base64,AAAA', name: 'Saved name' }
    const page = await mount()
    const card = page.find('.install-card')
    expect(card.text()).toContain('Saved name')
    expect(card.find('img').attributes('src')).toBe('data:image/png;base64,AAAA')
  })

  it('says so when the widget is gone, and forgets the on-device copy', async () => {
    state.cache.set('u1:widget-123', payload())
    state.api.mockRejectedValue(httpError(404))
    const page = await mount()
    expect(page.find('.install-card').text()).toContain("isn't available")
    expect(state.drop).toHaveBeenCalledWith('u1', 'widget-123')
    expect(runtime(page).exists()).toBe(false)
  })
})

describe('coming back to the foreground', () => {
  function foreground() {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  it('brings in a version edited elsewhere, by remounting', async () => {
    const page = await mount()
    const element = runtime(page).element
    const real = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(real + 61_000)
    state.api.mockImplementation(async (path: string) => {
      if (String(path).endsWith('?head=1')) return { versionId: 'v2' }
      return payload({ versionId: 'v2', code: 'edited()' })
    })
    foreground()
    await settle()
    expect(runtime(page).text()).toContain('edited()')
    expect(runtime(page).element).not.toBe(element)
  })

  it('does nothing when the version has not changed', async () => {
    const page = await mount()
    const element = runtime(page).element
    const real = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(real + 61_000)
    state.api.mockReset().mockImplementation(async () => ({ versionId: 'v1' }))
    foreground()
    await settle()
    expect(apiCalls('/api/widget-app').filter((call) => !String(call[0]).endsWith('?head=1'))).toHaveLength(0)
    expect(runtime(page).element).toBe(element)
  })

  it('asks at most once a minute', async () => {
    await mount()
    state.api.mockClear()
    foreground()
    await settle()
    expect(state.api).not.toHaveBeenCalled()
  })
})

describe('starting from the on-device copy', () => {
  /** A fetch that stays pending until the test decides. */
  function deferredFetch() {
    let resolve!: (value: unknown) => void
    let reject!: (reason: unknown) => void
    state.api.mockImplementation(() => new Promise((res, rej) => { resolve = res; reject = rej }))
    return { resolve: (value: unknown) => resolve(value), reject: (reason: unknown) => reject(reason) }
  }

  it('prefers fresh data when it arrives quickly, so there is no restart', async () => {
    state.cache.set('u1:widget-123', payload({ code: 'old()', versionId: 'v0' }))
    const page = await mount()
    expect(runtime(page).text()).toContain('render()')
  })

  it('shows the copy once the network takes too long, then swaps in newer data', async () => {
    state.cache.set('u1:widget-123', payload({ code: 'old()', versionId: 'v0' }))
    const fetch = deferredFetch()
    const page = await mount()
    expect(runtime(page).exists()).toBe(false)
    await pastGrace()
    expect(runtime(page).text()).toContain('old()')
    fetch.resolve(payload())
    await flushPromises()
    expect(runtime(page).text()).toContain('render()')
  })

  it('holds writes until the server has answered, then lets them through', async () => {
    state.cache.set('u1:widget-123', payload())
    const fetch = deferredFetch()
    const page = await mount()
    await pastGrace()
    const gate = page.findComponent(Runtime).props('writeGate') as Promise<void>
    expect(gate).toBeInstanceOf(Promise)
    const released = vi.fn()
    void gate.then(released)
    await flushPromises()
    expect(released).not.toHaveBeenCalled()
    const element = runtime(page).element
    fetch.resolve(payload())
    await flushPromises()
    expect(released).toHaveBeenCalledOnce()
    expect(runtime(page).element).toBe(element)
  })

  it('drops what was waiting when the server has newer state', async () => {
    state.cache.set('u1:widget-123', payload({ stateUpdatedAt: '2026-01-01' }))
    const fetch = deferredFetch()
    const page = await mount()
    await pastGrace()
    const gate = page.findComponent(Runtime).props('writeGate') as Promise<void>
    const dropped = vi.fn()
    gate.catch(dropped)
    const element = runtime(page).element
    fetch.resolve(payload({ stateUpdatedAt: '2026-06-01' }))
    await flushPromises()
    expect(dropped).toHaveBeenCalledOnce()
    // Remounted, so the fresh state is what's actually running.
    expect(runtime(page).element).not.toBe(element)
  })

  it('keeps running from the copy when the network fails, and says it is offline', async () => {
    state.cache.set('u1:widget-123', payload())
    state.api.mockRejectedValue(new TypeError('network down'))
    const page = await mount()
    await pastGrace()
    expect(runtime(page).exists()).toBe(true)
    expect(page.text()).toContain('Offline')
  })

  it('opens offline without asking the network at all', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    state.session = null
    liveSession.value = null
    state.cache.set('u1:widget-123', payload())
    const page = await mount()
    expect(runtime(page).text()).toContain('offline')
    expect(apiCalls('/api/widget-app')).toHaveLength(0)
    expect(page.text()).toContain('Offline')
  })

  it('says so honestly when it is offline with nothing on the device', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    const page = await mount()
    expect(runtime(page).exists()).toBe(false)
    expect(page.find('.install-card').text()).toContain('offline')
  })

  it('never shows one account the copy of another', async () => {
    state.cache.set('someone-else:widget-123', payload({ code: 'secret()' }))
    const fetch = deferredFetch()
    const page = await mount()
    await pastGrace()
    expect(page.text()).not.toContain('secret()')
    fetch.resolve(payload())
  })
})

describe('sign-in links', () => {
  const ticket = 'a'.repeat(43)
  const peek = (over: Record<string, unknown> = {}) => ({
    widgetId: 'widget-123', ownerId: 'u1', kind: 'same-device', expiresAt: '2026-11-06T12:02:00Z',
    title: 'My chart', accent: '#0D9488', iconUrl: null, account: 'a***@example.com', ...over
  })
  function routes(details: unknown) {
    state.api.mockImplementation(async (path: string) => {
      if (path === '/api/widget-app/tickets/peek') {
        if (details instanceof Error) throw details
        return details
      }
      if (path === '/api/widget-app/tickets/redeem') return { widgetId: 'widget-123', tokenHash: 'hash-1', type: 'magiclink' }
      if (String(path).startsWith('/api/widget-app/widget-123')) return payload()
      throw new Error(`unexpected ${path}`)
    })
  }
  const signedOut = () => {
    state.session = null
    liveSession.value = null
    state.lastUser = null
  }

  it('clears the link from the address bar as soon as it is read', async () => {
    signedOut()
    routes(peek())
    await mount(`/widget-app/widget-123/?install=1#t=${ticket}&c=1&d=device-key-1234`)
    expect(window.location.href).not.toContain(ticket)
    expect(window.location.href).not.toContain('device-key-1234')
    expect(window.location.search).toBe('?install=1')
    expect(window.location.hash).toBe('')
  })

  it('reads a link moved into the query for Android, and clears that too', async () => {
    signedOut()
    state.lastUser = 'u1'
    state.standalone = false
    routes(peek())
    await mount(`/widget-app/widget-123/?install=1&t=${ticket}&c=1&d=device-key-1234`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(1)
    expect(window.location.search).toBe('?install=1')
  })

  it('asks the first time on a browser, even for a link that calls itself same-device', async () => {
    // Whoever makes a link chooses its kind, so a stranger's link could say this too.
    signedOut()
    state.standalone = false
    routes(peek())
    const page = await mount(`/widget-app/widget-123/?install=1#t=${ticket}`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
    expect(page.find('.install-card').text()).toContain('a***@example.com')
  })

  it('goes straight through when this is the account already used here, with an expired cookie', async () => {
    signedOut()
    state.lastUser = 'u1'
    state.standalone = false
    routes(peek())
    const page = await mount(`/widget-app/widget-123/?install=1#t=${ticket}`)
    expect(state.verifyOtp).toHaveBeenCalledWith({ token_hash: 'hash-1', type: 'magiclink' })
    expect(page.find('.install-card').text()).not.toContain('Continue as')
  })

  it('asks when a different account was last used here, so nobody is switched unasked', async () => {
    signedOut()
    state.lastUser = 'someone-else'
    state.standalone = false
    routes(peek())
    await mount(`/widget-app/widget-123/?install=1#t=${ticket}`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
  })

  it('asks when an installed app that already has a user gets a launch link for another', async () => {
    signedOut()
    state.lastUser = 'someone-else'
    routes(peek({ kind: 'launch' }))
    await mount(`/widget-app/widget-123/?launch=${ticket}`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
  })

  it('asks before a link from another device signs this one in', async () => {
    signedOut()
    state.standalone = false
    routes(peek({ kind: 'other-device' }))
    const page = await mount(`/widget-app/widget-123/?install=1#t=${ticket}`)
    expect(page.find('.install-card').text()).toContain('a***@example.com')
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
    await page.findAll('.install-card button').find((b) => b.text().includes('Continue as'))!.trigger('click')
    await flushPromises()
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(1)
    expect(state.verifyOtp).toHaveBeenCalledOnce()
  })

  it('does not redeem at all if they decline', async () => {
    signedOut()
    state.standalone = false
    routes(peek({ kind: 'other-device' }))
    const page = await mount(`/widget-app/widget-123/?install=1#t=${ticket}`)
    await page.findAll('.install-card button').find((b) => b.text().includes("Don't sign in"))!.trigger('click')
    await flushPromises()
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
    expect(page.find('.install-card').text()).toContain('Sign in')
  })

  it('never replaces another account automatically, whatever the kind', async () => {
    state.session = signedIn('someone-else')
    liveSession.value = state.session
    state.standalone = false
    routes(peek({ kind: 'same-device' }))
    const page = await mount(`/widget-app/widget-123/?install=1#t=${ticket}`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
    expect(page.find('.install-card').text()).toContain('a***@example.com')
  })

  it('leaves a link unused when the owner is already signed in here', async () => {
    state.standalone = false
    routes(peek())
    await mount(`/widget-app/widget-123/?install=1#t=${ticket}`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
  })

  it('redeems a launch link on first launch of the installed iOS app', async () => {
    signedOut()
    routes(peek({ kind: 'launch' }))
    await mount(`/widget-app/widget-123/?launch=${ticket}`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(1)
  })

  it('asks if a launch link is opened in a browser instead of the installed app', async () => {
    signedOut()
    state.standalone = false
    routes(peek({ kind: 'launch' }))
    const page = await mount(`/widget-app/widget-123/?launch=${ticket}`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
    expect(page.find('.install-card').text()).toContain('a***@example.com')
  })

  it('falls through to normal sign-in on a dead link, which an old iOS start_url always is', async () => {
    signedOut()
    routes(httpError(410))
    const page = await mount(`/widget-app/widget-123/?launch=${ticket}`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
    expect(page.find('.install-card').text()).toContain('Sign in')
  })

  it('shows the refusal when the owner blocked this network', async () => {
    signedOut()
    state.lastUser = 'u1'
    state.standalone = false
    state.api.mockImplementation(async (path: string) => {
      if (path === '/api/widget-app/tickets/peek') return peek()
      if (path === '/api/widget-app/tickets/redeem') throw httpError(403, { blocked: true, reason: 'ip' })
      throw new Error(`unexpected ${path}`)
    })
    const page = await mount(`/widget-app/widget-123/?install=1#t=${ticket}`)
    expect(page.find('.install-card').text()).toContain("isn't allowed")
    expect(state.verifyOtp).not.toHaveBeenCalled()
  })

  it('ignores a link meant for a different widget', async () => {
    signedOut()
    state.standalone = false
    routes(peek({ widgetId: 'widget-999' }))
    await mount(`/widget-app/widget-123/?install=1#t=${ticket}`)
    expect(apiCalls('/api/widget-app/tickets/redeem')).toHaveLength(0)
  })
})
