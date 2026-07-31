// @vitest-environment happy-dom
//
// useOsNotifications: the LOCAL OS banners this tab raises for itself while it is
// open but backgrounded (the other half — alerts while the app is closed — is Web
// Push).
//
// Everything here is a gate, and each gate exists because of a platform fact the
// source calls out:
//   * "feature absent" is the common path — a browser with no Notification API
//     must degrade to a silent no-op, never a throw;
//   * turning the pref ON must ask the browser first, and stay OFF unless the
//     answer is 'granted';
//   * a VISIBLE tab gets nothing (the in-app inbox already covered it);
//   * delivery goes through the SERVICE WORKER when there is one — page-scoped
//     `new Notification()` is rejected outright on Android Chrome and installed
//     iOS PWAs — with the constructor kept only as a no-worker fallback;
//   * a platform that refuses the call must not take the caller down with it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'

const enabled = ref(false)
vi.mock('~/composables/ui-chrome/usePersistedState', () => ({
  usePersistedBooleanState: () => enabled
}))

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown): void {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

interface NotificationStub {
  (title: string, options?: NotificationOptions): void
  permission: NotificationPermission
  requestPermission: () => Promise<NotificationPermission>
}

const constructed: Array<{ title: string, options?: NotificationOptions }> = []
let requestResult: NotificationPermission = 'granted'
const requestPermission = vi.fn(async () => requestResult)

function installNotification(permission: NotificationPermission): NotificationStub {
  const ctor = function (this: unknown, title: string, options?: NotificationOptions) {
    constructed.push({ title, options })
  } as unknown as NotificationStub
  ctor.permission = permission
  ctor.requestPermission = requestPermission
  stub(window, 'Notification', ctor)
  return ctor
}

const showNotification = vi.fn(async (_title: string, _options?: NotificationOptions) => {})

function installServiceWorker(registration: unknown): void {
  stub(navigator, 'serviceWorker', { getRegistration: async () => registration })
}

async function osNotifications() {
  const { useOsNotifications } = await import('~/composables/community/useOsNotifications')
  return useOsNotifications()
}

describe('useOsNotifications', () => {
  beforeEach(() => {
    enabled.value = false
    constructed.length = 0
    requestResult = 'granted'
    requestPermission.mockClear()
    showNotification.mockClear()
    // Backgrounded tab is the case this feature exists for; tests that care about
    // the visible one re-stub it.
    stub(document, 'visibilityState', 'hidden')
    // happy-dom ships no Notification; make the absence explicit and reversible.
    if ('Notification' in window) stub(window, 'Notification', undefined)
  })

  afterEach(() => {
    while (added.length) {
      const { target, key } = added.pop()!
      delete target[key]
    }
    vi.restoreAllMocks()
  })

  it('degrades to a silent no-op on a browser with no Notification API', async () => {
    while (added.length) {
      const { target, key } = added.pop()!
      delete target[key]
    }
    const api = await osNotifications()

    expect(api.supported).toBe(false)
    expect(api.permission.value).toBeNull()

    await api.toggle()
    expect(enabled.value).toBe(false)
    expect(requestPermission).not.toHaveBeenCalled()

    // And raising one must not throw on the way out.
    expect(() => api.notifyOs('hi')).not.toThrow()
  })

  it('turning the pref on asks the browser, and enables only when granted', async () => {
    installNotification('default')
    const api = await osNotifications()
    expect(api.supported).toBe(true)
    expect(api.permission.value).toBe('default')

    requestResult = 'granted'
    await api.toggle()

    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(api.permission.value).toBe('granted')
    expect(enabled.value).toBe(true)
  })

  it('a refused prompt leaves the pref off', async () => {
    installNotification('default')
    const api = await osNotifications()

    requestResult = 'denied'
    await api.toggle()

    expect(api.permission.value).toBe('denied')
    expect(enabled.value).toBe(false)
  })

  it('does not re-prompt when permission was already decided', async () => {
    installNotification('granted')
    const api = await osNotifications()

    await api.toggle()

    expect(requestPermission).not.toHaveBeenCalled()
    expect(enabled.value).toBe(true)
  })

  it('a previously denied browser can never be switched on', async () => {
    installNotification('denied')
    const api = await osNotifications()

    await api.toggle()

    expect(requestPermission).not.toHaveBeenCalled()
    expect(enabled.value).toBe(false)
  })

  it('turning the pref off never touches the browser permission', async () => {
    installNotification('granted')
    enabled.value = true
    const api = await osNotifications()

    await api.toggle()

    expect(enabled.value).toBe(false)
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('delivers through the service worker, in the same shape the push handler builds', async () => {
    installNotification('granted')
    installServiceWorker({ showNotification })
    enabled.value = true
    const api = await osNotifications()

    api.notifyOs('New message', 'from Ada', { tag: 'dm-u1', url: '/?community=messages' })
    await vi.waitFor(() => expect(showNotification).toHaveBeenCalled())

    expect(showNotification.mock.calls[0]![0]).toBe('New message')
    expect(showNotification.mock.calls[0]![1]).toEqual({
      body: 'from Ada',
      icon: '/pwa-192x192.png',
      badge: '/favicon-black.png',
      tag: 'dm-u1',
      // The SW owns click-to-focus, so the url has to travel in `data`.
      data: { url: '/?community=messages', topic: 'system' }
    })
    expect(constructed).toHaveLength(0)
  })

  it('defaults the click target to the app root when none is given', async () => {
    installNotification('granted')
    installServiceWorker({ showNotification })
    enabled.value = true
    const api = await osNotifications()

    api.notifyOs('Ping')
    await vi.waitFor(() => expect(showNotification).toHaveBeenCalled())

    expect(showNotification.mock.calls[0]![1]).toMatchObject({ data: { url: '/', topic: 'system' } })
  })

  it('falls back to the page constructor only when there is no worker registered', async () => {
    installNotification('granted')
    installServiceWorker(null)
    enabled.value = true
    const api = await osNotifications()

    api.notifyOs('Ping', 'body')
    await vi.waitFor(() => expect(constructed).toHaveLength(1))

    expect(constructed[0]).toEqual({ title: 'Ping', options: { body: 'body' } })
    expect(showNotification).not.toHaveBeenCalled()
  })

  it('swallows a platform that refuses to show the banner', async () => {
    installNotification('granted')
    installServiceWorker({ showNotification: async () => { throw new Error('not allowed') } })
    enabled.value = true
    const api = await osNotifications()

    expect(() => api.notifyOs('Ping')).not.toThrow()
    // Nothing downstream depends on a banner having appeared.
    await vi.waitFor(() => expect(constructed).toHaveLength(0))
  })

  it('says nothing over a tab the user is already looking at', async () => {
    installNotification('granted')
    installServiceWorker({ showNotification })
    stub(document, 'visibilityState', 'visible')
    enabled.value = true
    const api = await osNotifications()

    api.notifyOs('Ping')
    await vi.waitFor(() => expect(showNotification).not.toHaveBeenCalled())
  })

  it('stays silent when the pref is off, or when permission was revoked behind the app\'s back', async () => {
    const ctor = installNotification('granted')
    installServiceWorker({ showNotification })
    const api = await osNotifications()

    enabled.value = false
    api.notifyOs('Ping')

    enabled.value = true
    ctor.permission = 'denied'
    api.notifyOs('Ping')

    await vi.waitFor(() => expect(showNotification).not.toHaveBeenCalled())
    expect(constructed).toHaveLength(0)
  })
})
