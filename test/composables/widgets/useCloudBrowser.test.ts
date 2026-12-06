// One widget's cloud browser, on its own: what it sends, when it hands the session
// back, and how it keeps a visible widget's browser alive without ever keeping one
// running for a tab nobody is looking at.
//
// The renewal is the part a component test can't reach — it runs off the session's
// expiresAt, an hour out — so it is pinned here with fake timers.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import {
  CLOUD_BROWSER_IDLE_MS,
  CLOUD_BROWSER_OFFSCREEN_MS,
  CLOUD_BROWSER_RENEW_LEAD_MS,
  useCloudBrowser
} from '~/composables/widgets/useCloudBrowser'
import { liveByGroup, setGroup } from '~/widgets/cloudBrowserRegistry'

type Calls = Array<{ url: string, body: Record<string, any>, keepalive?: boolean }>

let calls: Calls
let sessions = 0
let expiresInMs = 60 * 60 * 1000
let openAnswer: () => { ok: boolean, status?: number, body?: unknown } = () => {
  sessions++
  return { ok: true, body: { viewerUrl: `https://viewer.example.com/${sessions}`, sessionId: `sess-${sessions}`, expiresAt: new Date(Date.now() + expiresInMs).toISOString() } }
}

function stubFetch() {
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {}, keepalive: init?.keepalive })
    const answer = url.endsWith('/remote-browser') ? openAnswer() : { ok: true, body: { released: true } }
    return {
      ok: answer.ok,
      status: answer.status ?? (answer.ok ? 200 : 400),
      statusText: '',
      json: async () => answer.body ?? {}
    }
  }))
}

/** On screen in a foregrounded tab — what MediaEmbed feeds in from useInViewport. */
const visible = ref(true)
function setVisible(value: boolean) {
  visible.value = value
}

function harness(opts: { widgetId?: string | null, ownKey?: { apiKey: string, projectId?: string } | null } = {}) {
  let api!: ReturnType<typeof useCloudBrowser>
  const wrapper = mount(defineComponent({
    setup() {
      api = useCloudBrowser({
        url: () => 'https://news.example.com/',
        widgetId: () => (opts.widgetId === undefined ? 'w-1' : opts.widgetId),
        viewport: () => ({ width: 1280, height: 900 }),
        ownKey: () => opts.ownKey ?? null,
        visible,
        reopen: () => api.open()
      })
      return () => null
    }
  }))
  return { api, wrapper }
}

async function settle() {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

const opens = () => calls.filter((c) => c.url === '/api/embeds/web/remote-browser')
const releases = () => calls.filter((c) => c.url === '/api/embeds/web/release')

const wrappers: VueWrapper[] = []

beforeEach(() => {
  sessions = 0
  expiresInMs = 60 * 60 * 1000
  visible.value = true
  stubFetch()
})

afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  openAnswer = () => {
    sessions++
    return { ok: true, body: { viewerUrl: `https://viewer.example.com/${sessions}`, sessionId: `sess-${sessions}`, expiresAt: new Date(Date.now() + expiresInMs).toISOString() } }
  }
})

function track<T extends { wrapper: VueWrapper }>(h: T): T {
  wrappers.push(h.wrapper)
  return h
}

describe('useCloudBrowser', () => {
  it('opens for the widget, and names it on the way back', async () => {
    const { api } = track(harness())
    await expect(api.open()).resolves.toBe('ok')
    expect(api.viewerUrl.value).toBe('https://viewer.example.com/1')
    expect(opens()[0]!.body).toEqual({ url: 'https://news.example.com/', widgetId: 'w-1', viewport: { width: 1280, height: 900 } })

    await api.close()
    expect(releases()).toEqual([{ url: '/api/embeds/web/release', body: { sessionId: 'sess-1', widgetId: 'w-1' }, keepalive: true }])
    expect(api.viewerUrl.value).toBe('')
  })

  it('opens a forgetful session when there is no widget', async () => {
    const { api } = track(harness({ widgetId: null }))
    await api.open()
    expect(opens()[0]!.body).not.toHaveProperty('widgetId')
  })

  it('spends the user\'s own key when they have one, on the way in and out', async () => {
    const { api } = track(harness({ ownKey: { apiKey: 'mine', projectId: 'p' } }))
    await api.open()
    await api.close()
    expect(opens()[0]!.body.browserbase).toEqual({ apiKey: 'mine', projectId: 'p' })
    expect(releases()[0]!.body.browserbase).toEqual({ apiKey: 'mine', projectId: 'p' })
  })

  it('holds one browser at a time: reopening hands the old one back first', async () => {
    const { api } = track(harness())
    await api.open()
    await api.open()
    expect(calls.map((c) => c.url)).toEqual([
      '/api/embeds/web/remote-browser',
      '/api/embeds/web/release',
      '/api/embeds/web/remote-browser'
    ])
    expect(releases()[0]!.body.sessionId).toBe('sess-1')
    expect(api.viewerUrl.value).toBe('https://viewer.example.com/2')
  })

  it('releases a session that arrives after the widget already closed', async () => {
    let answer!: () => void
    const late = new Promise<void>((resolve) => { answer = resolve })
    const inner = openAnswer
    openAnswer = () => inner()
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} })
      if (url.endsWith('/remote-browser')) await late
      const a = url.endsWith('/remote-browser') ? openAnswer() : { ok: true, body: { released: true } }
      return { ok: a.ok, status: 200, json: async () => a.body }
    }))
    const { api } = track(harness())
    const opening = api.open()
    await settle()
    await api.close()
    answer()
    await expect(opening).resolves.toBe('superseded')
    expect(api.viewerUrl.value).toBe('')
    expect(releases().map((c) => c.body.sessionId)).toEqual(['sess-1'])
  })

  it('tells a plan refusal and an unconfigured deployment apart from a failure', async () => {
    const { api } = track(harness())
    openAnswer = () => ({ ok: false, status: 402, body: { statusMessage: 'Remote browser needs the Lite plan' } })
    await expect(api.open()).resolves.toBe('plan')
    openAnswer = () => ({ ok: false, status: 503, body: { statusMessage: 'Remote browser is not configured' } })
    await expect(api.open()).resolves.toBe('unconfigured')
    expect(api.needsOwnKey.value).toBe(true)
    openAnswer = () => ({ ok: false, status: 400, body: { statusMessage: 'This site blocked the cloud browser' } })
    await expect(api.open()).resolves.toBe('failed')
    expect(api.error.value).toBe('This site blocked the cloud browser')
  })

  it('renews a visible widget\'s browser shortly before it times out', async () => {
    vi.useFakeTimers()
    // Inside the idle window: a session left untouched longer is paused, not renewed.
    expiresInMs = CLOUD_BROWSER_IDLE_MS - 5 * 60 * 1000
    const { api } = track(harness())
    await api.open()
    expect(opens()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(expiresInMs - CLOUD_BROWSER_RENEW_LEAD_MS - 1000)
    expect(opens()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2000)
    await settle()
    expect(opens()).toHaveLength(2)
    expect(releases()[0]!.body.sessionId).toBe('sess-1')
    expect(api.viewerUrl.value).toBe('https://viewer.example.com/2')
  })

  it('lets go a minute after the widget leaves the screen, and reopens the moment it is back', async () => {
    vi.useFakeTimers()
    const { api } = track(harness())
    await api.open()
    setVisible(false)
    await settle()

    // A quick look elsewhere costs nothing: still the same browser.
    await vi.advanceTimersByTimeAsync(CLOUD_BROWSER_OFFSCREEN_MS - 1000)
    expect(releases()).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(2000)
    await settle()
    // Handed back rather than kept: nobody is looking.
    expect(opens()).toHaveLength(1)
    expect(releases().map((c) => c.body.sessionId)).toEqual(['sess-1'])
    expect(api.viewerUrl.value).toBe('')

    setVisible(true)
    await settle()
    expect(opens()).toHaveLength(2)
    await settle()
    expect(api.viewerUrl.value).toBe('https://viewer.example.com/2')
  })

  it('keeps the browser when the widget comes back within the minute', async () => {
    vi.useFakeTimers()
    const { api } = track(harness())
    await api.open()
    setVisible(false)
    await settle()
    await vi.advanceTimersByTimeAsync(CLOUD_BROWSER_OFFSCREEN_MS / 2)
    setVisible(true)
    await settle()
    await vi.advanceTimersByTimeAsync(CLOUD_BROWSER_OFFSCREEN_MS)
    expect(releases()).toHaveLength(0)
    expect(api.viewerUrl.value).toBe('https://viewer.example.com/1')
  })

  it('does not reopen on coming back after an ordinary close', async () => {
    const { api } = track(harness())
    await api.open()
    await api.close()
    setVisible(false)
    await settle()
    setVisible(true)
    await settle()
    expect(opens()).toHaveLength(1)
  })

  it('pauses after a long stretch untouched, and only a press resumes it', async () => {
    vi.useFakeTimers()
    const { api } = track(harness())
    await api.open()

    await vi.advanceTimersByTimeAsync(CLOUD_BROWSER_IDLE_MS / 2)
    api.touch()
    await vi.advanceTimersByTimeAsync(CLOUD_BROWSER_IDLE_MS - 1000)
    // Touched halfway: the clock started over.
    expect(releases()).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(2000)
    await settle()
    expect(releases().map((c) => c.body.sessionId)).toEqual(['sess-1'])
    expect(api.paused.value).toBe(true)

    // Coming back on screen is not a press.
    setVisible(false)
    await settle()
    setVisible(true)
    await settle()
    expect(opens()).toHaveLength(1)

    await api.resume()
    await settle()
    expect(opens()).toHaveLength(2)
    expect(api.paused.value).toBe(false)
  })

  it('hands the browser back on pagehide, with keepalive', async () => {
    const { api } = track(harness())
    await api.open()
    window.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(releases()).toEqual([{ url: '/api/embeds/web/release', body: { sessionId: 'sess-1', widgetId: 'w-1' }, keepalive: true }])
    expect(api.viewerUrl.value).toBe('')
  })

  it('renews off screen by letting go, not by buying a fresh browser', async () => {
    vi.useFakeTimers()
    // A short-lived session: its renewal (no sooner than 30 s) falls due before the
    // off-screen minute is up.
    expiresInMs = 100_000
    const { api } = track(harness())
    await api.open()
    setVisible(false)
    await settle()
    await vi.advanceTimersByTimeAsync(31_000)
    await settle()
    expect(opens()).toHaveLength(1)
    expect(releases().map((c) => c.body.sessionId)).toEqual(['sess-1'])
    expect(api.viewerUrl.value).toBe('')
  })

  it('hands the browser back when the widget unmounts', async () => {
    const { api, wrapper } = harness()
    await api.open()
    wrapper.unmount()
    await settle()
    expect(releases().map((c) => c.body.sessionId)).toEqual(['sess-1'])
  })

  it('two widgets of one group share one browser: one create, one join, one release naming both tabs', async () => {
    localStorage.removeItem('nexow-web-group:tab-1')
    setGroup('tab-1', 'root-1')
    let gate!: () => void
    const firstOpen = new Promise<void>((resolve) => { gate = resolve })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      calls.push({ url, body, keepalive: init?.keepalive })
      let answer: unknown = { released: true }
      if (url.endsWith('/remote-browser')) {
        if (body.join) answer = { viewerUrl: 'https://viewer.example.com/tab', sessionId: body.join.sessionId, pageId: 'PAGE-2' }
        else {
          await firstOpen
          answer = { viewerUrl: 'https://viewer.example.com/root', sessionId: 'sess-shared', pageId: 'PAGE-1' }
        }
      }
      return { ok: true, status: 200, statusText: 'OK', json: async () => answer }
    }))
    const root = track(harness({ widgetId: 'root-1' }))
    const tab = track(harness({ widgetId: 'tab-1' }))

    // Both ask at once; the tab waits for the root's browser instead of starting its own.
    const opening = [root.api.open(), tab.api.open()]
    await settle()
    expect(opens()).toHaveLength(1)
    gate()
    await expect(Promise.all(opening)).resolves.toEqual(['ok', 'ok'])
    expect(opens().map((c) => c.body.join ?? null)).toEqual([null, { sessionId: 'sess-shared' }])
    expect(tab.api.viewerUrl.value).toBe('https://viewer.example.com/tab')

    // Letting go is per widget; the browser goes back with the last, naming every tab.
    await root.api.close()
    expect(releases()).toHaveLength(0)
    await tab.api.close()
    expect(releases().map((c) => c.body)).toEqual([{
      sessionId: 'sess-shared',
      widgetId: 'tab-1',
      pages: [{ widgetId: 'root-1', pageId: 'PAGE-1' }, { widgetId: 'tab-1', pageId: 'PAGE-2' }]
    }])
    expect(liveByGroup.has('root-1')).toBe(false)
    localStorage.removeItem('nexow-web-group:tab-1')
  })
})
