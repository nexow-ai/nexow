// @vitest-environment nuxt
//
// Web Push has five links and any one of them can be the broken one: the
// deployment may have no VAPID key, the browser may have no push at all, iOS has
// it only inside a home-screen install, the user may have said no, and the
// subscription may never have reached the server. The composable's real product
// is `pushBlockedBy` — WHICH link broke — because a single `enabled` boolean
// hides all five behind "it doesn't work". Most of this file is that state
// machine, one test per reason, in the order the source resolves them.
//
// The rest pins the parts that go wrong silently:
//   * a subscription created with a DIFFERENT server key cannot be reused — the
//     push service rejects our signature — so it has to be replaced, not kept;
//   * unsubscribe talks to the SERVER FIRST: the reverse order leaves a live row
//     sending notifications the user just switched off;
//   * `navigator.serviceWorker.ready` never rejects but can hang forever, so it
//     is raced against a timeout — without which the UI sits on "checking…";
//   * every push MUST be userVisibleOnly, or Chrome revokes the origin's
//     permission outright;
//   * refreshPushState reports what the BROWSER says, not what we last stored.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'

// Signed-in state is read through a computed inside the composable, and each test
// mounts a fresh instance, so a plain box is enough (and is the only thing that
// can exist above the imports).
const { auth } = vi.hoisted(() => ({
  auth: { isAuthenticated: { value: true }, userId: { value: 'uid-1' as string | null } }
}))
mockNuxtImport('useAuth', () => () => auth)

import { usePushNotifications, type PushBlockReason } from '~/composables/native/usePushNotifications'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'
import { resetDeviceKeyCache } from '~/devices/deviceIdentity'
import { DEFAULT_PUSH_TOPICS, type PushTopic } from '~/native/pushContract'

type Api = ReturnType<typeof usePushNotifications>

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

/** Class globals are referenced bare (`Notification.permission`) AND probed via
 *  `'Notification' in window`; under vitest those are not always the same object. */
function stubGlobalClass(key: string, value: unknown) {
  stub(window, key, value)
  if ((globalThis as unknown as object) !== (window as unknown as object)) stub(globalThis, key, value)
}

// --- the server -----------------------------------------------------------

/** A real base64url VAPID public key: urlBase64ToUint8Array runs atob on it. */
const SERVER_KEY = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U'
/** The same key with its first character changed: same length, different bytes. */
const OTHER_KEY = `C${SERVER_KEY.slice(1)}`

const server = {
  publicKey: SERVER_KEY as string | null,
  keyRouteFails: false,
  subscribeFails: false,
  unsubscribeFails: false
}

/** Ordered log of everything that crosses a boundary, so "server first, then the
 *  local unsubscribe" can be asserted as an ORDER and not just as two calls. */
let trace: string[] = []

const fetchMock = vi.fn(async (
  url: string,
  options?: { method?: string, body?: Record<string, unknown> }
): Promise<unknown> => {
  trace.push(`fetch ${url}`)
  void options
  if (url === '/api/push/key') {
    if (server.keyRouteFails) throw new Error('502')
    return { publicKey: server.publicKey }
  }
  if (url === '/api/push/subscribe' && server.subscribeFails) throw new Error('500')
  if (url === '/api/push/unsubscribe' && server.unsubscribeFails) throw new Error('500')
  return {}
})

function bodyOf(url: string): Record<string, unknown> | undefined {
  const call = fetchMock.mock.calls.find(c => c[0] === url)
  return call?.[1]?.body
}

// --- the browser ----------------------------------------------------------

let permissionAnswer: NotificationPermission = 'granted'
const requestPermission = vi.fn(async (): Promise<NotificationPermission> => permissionAnswer)

function withNotifications(current: NotificationPermission) {
  stubGlobalClass('Notification', class {
    static permission = current
    static requestPermission = requestPermission
  })
}

interface FakeSubscription {
  endpoint: string
  options: { applicationServerKey: ArrayBuffer | null }
  getKey: (name: 'p256dh' | 'auth') => ArrayBuffer | null
  unsubscribe: () => Promise<boolean>
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(padded)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

function makeSubscription(endpoint: string, key: string | null): FakeSubscription {
  return {
    endpoint,
    options: { applicationServerKey: key ? base64UrlToBytes(key).buffer as ArrayBuffer : null },
    getKey: (name) => new Uint8Array(name === 'p256dh' ? [1, 2, 3, 4] : [250, 251, 252]).buffer as ArrayBuffer,
    unsubscribe: vi.fn(async () => {
      trace.push('sub.unsubscribe')
      // A real browser answers null from getSubscription() afterwards.
      existingSubscription = null
      return true
    })
  }
}

let existingSubscription: FakeSubscription | null = null
let subscribeThrows = false
/** Held open by the "ready never resolves" test. */
let readyHangs = false

const getSubscription = vi.fn(async (): Promise<FakeSubscription | null> => existingSubscription)
const subscribe = vi.fn(async (_options: PushSubscriptionOptionsInit): Promise<FakeSubscription> => {
  trace.push('pushManager.subscribe')
  if (subscribeThrows) throw new DOMException('push service unavailable', 'AbortError')
  existingSubscription = makeSubscription('https://push.example/new', SERVER_KEY)
  return existingSubscription
})

function withServiceWorker() {
  const registration = { pushManager: { getSubscription, subscribe } }
  stub(navigator, 'serviceWorker', {
    get ready() {
      return readyHangs ? new Promise(() => {}) : Promise.resolve(registration)
    }
  })
}

/** Everything present and healthy — the browser most users are on. */
function withWorkingPush(permission: NotificationPermission = 'granted') {
  stubGlobalClass('PushManager', class {})
  withNotifications(permission)
  withServiceWorker()
}

// --- harness --------------------------------------------------------------

let wrapper: VueWrapper | null = null

async function withPush(): Promise<Api> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      useNativeCapabilities().refresh()
      // Every field below is app-scoped useState that outlives a mount.
      useState<boolean>('native-push-key-loaded', () => false).value = false
      api = usePushNotifications()
      return () => null
    }
  }))
  api.pushSubscribed.value = false
  api.pushPermission.value = 'unknown'
  api.pushServerKey.value = null
  api.pushTopics.value = [...DEFAULT_PUSH_TOPICS]
  fetchMock.mockClear()
  trace = []
  return api
}

beforeEach(() => {
  server.publicKey = SERVER_KEY
  server.keyRouteFails = false
  server.subscribeFails = false
  server.unsubscribeFails = false
  permissionAnswer = 'granted'
  existingSubscription = null
  subscribeThrows = false
  readyHangs = false
  trace = []
  fetchMock.mockClear()
  requestPermission.mockClear()
  getSubscription.mockClear()
  subscribe.mockClear()
  localStorage.clear()
  localStorage.setItem('nexow-sync-device', 'device-abc')
  resetDeviceKeyCache()
  ;(globalThis as Record<string, unknown>).$fetch = fetchMock
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('why push is unavailable', () => {
  it('says "unsupported" on a browser with no push at all', async () => {
    const api = await withPush()
    expect(api.pushSupported.value).toBe(false)
    expect(api.pushBlockedBy.value).toBe<PushBlockReason>('unsupported')
    expect(api.pushAvailable.value).toBe(false)
  })

  it('says "install" on iOS Safari, where push exists only once installed', async () => {
    // The one blocked reason the user can actually fix, so it must never be
    // flattened into "your browser can't do this".
    stub(navigator, 'userAgent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari')
    stub(window, 'matchMedia', () => ({ matches: false }))
    const api = await withPush()

    expect(api.ios.value).toBe(true)
    expect(api.standalone.value).toBe(false)
    expect(api.pushBlockedBy.value).toBe<PushBlockReason>('install')
  })

  it('says "unconfigured" once the server admits it has no VAPID key', async () => {
    withWorkingPush()
    server.publicKey = null
    const api = await withPush()

    await api.loadServerKey()

    expect(api.pushBlockedBy.value).toBe<PushBlockReason>('unconfigured')
  })

  it('says "denied" when the user has refused notifications', async () => {
    withWorkingPush('denied')
    const api = await withPush()

    await api.refreshPushState()

    expect(api.pushPermission.value).toBe('denied')
    expect(api.pushBlockedBy.value).toBe<PushBlockReason>('denied')
  })

  it('says "signedOut" when there is no account to attach the endpoint to', async () => {
    withWorkingPush()
    auth.isAuthenticated.value = false
    try {
      const api = await withPush()
      expect(api.pushBlockedBy.value).toBe<PushBlockReason>('signedOut')
    } finally {
      auth.isAuthenticated.value = true
    }
  })

  it('says "none" when every link in the chain is intact', async () => {
    withWorkingPush()
    const api = await withPush()

    await api.loadServerKey()
    await api.refreshPushState()

    expect(api.pushBlockedBy.value).toBe<PushBlockReason>('none')
    expect(api.pushAvailable.value).toBe(true)
  })
})

describe('the VAPID key', () => {
  it('is fetched once and then remembered', async () => {
    withWorkingPush()
    const api = await withPush()

    await expect(api.loadServerKey()).resolves.toBe(SERVER_KEY)
    await expect(api.loadServerKey()).resolves.toBe(SERVER_KEY)

    expect(fetchMock.mock.calls.filter(c => c[0] === '/api/push/key')).toHaveLength(1)
  })

  it('treats an unreachable key route exactly like an absent key', async () => {
    // Both leave the user in the same place, and a network blip must not read as
    // "denied" — that would send them to browser settings for nothing.
    withWorkingPush()
    server.keyRouteFails = true
    const api = await withPush()

    await expect(api.loadServerKey()).resolves.toBeNull()
    expect(api.pushBlockedBy.value).toBe<PushBlockReason>('unconfigured')
  })
})

describe('reading the browser back', () => {
  it('overwrites what we stored with what the browser actually says', async () => {
    // A subscription can be revoked from the browser's own UI; trusting our
    // stored flag would show a lit switch over nothing.
    withWorkingPush('granted')
    const api = await withPush()
    api.pushSubscribed.value = true

    await api.refreshPushState()

    expect(api.pushPermission.value).toBe('granted')
    expect(api.pushSubscribed.value).toBe(false)
  })

  it('sees an existing subscription', async () => {
    withWorkingPush('granted')
    existingSubscription = makeSubscription('https://push.example/kept', SERVER_KEY)
    const api = await withPush()

    await api.refreshPushState()

    expect(api.pushSubscribed.value).toBe(true)
  })

  it('does nothing at all where push is unsupported', async () => {
    const api = await withPush()
    await api.refreshPushState()
    expect(api.pushPermission.value).toBe('unknown')
    expect(getSubscription).not.toHaveBeenCalled()
  })

  it('gives up on a service worker that never becomes ready', async () => {
    // `ready` never rejects, and in dev without a registered worker it hangs
    // forever. Racing it is what keeps the panel from sitting on "checking…".
    withWorkingPush('granted')
    readyHangs = true
    const api = await withPush()
    api.pushSubscribed.value = true

    vi.useFakeTimers()
    try {
      const pending = api.refreshPushState()
      await vi.advanceTimersByTimeAsync(5000)
      await pending
    } finally {
      vi.useRealTimers()
    }

    expect(api.pushSubscribed.value).toBe(false)
  })
})

describe('subscribing', () => {
  it('refuses before touching the browser when nobody is signed in', async () => {
    withWorkingPush()
    auth.isAuthenticated.value = false
    try {
      const api = await withPush()
      await expect(api.subscribePush()).resolves.toEqual({ ok: false, reason: 'signedOut' })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      auth.isAuthenticated.value = true
    }
  })

  it('refuses on a browser with no push', async () => {
    const api = await withPush()
    await expect(api.subscribePush()).resolves.toEqual({ ok: false, reason: 'unsupported' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stops at the missing VAPID key without prompting the user', async () => {
    // Asking for notification permission on a deployment that cannot send any is
    // how an origin gets permanently blocked for nothing.
    withWorkingPush('default')
    server.publicKey = null
    const api = await withPush()

    await expect(api.subscribePush()).resolves.toEqual({ ok: false, reason: 'unconfigured' })
    expect(requestPermission).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('asks for permission and stops when the user says no', async () => {
    withWorkingPush('default')
    permissionAnswer = 'denied'
    const api = await withPush()

    await expect(api.subscribePush()).resolves.toEqual({ ok: false, reason: 'denied' })
    expect(requestPermission).toHaveBeenCalled()
    expect(api.pushPermission.value).toBe('denied')
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('does not re-prompt when permission was already granted', async () => {
    withWorkingPush('granted')
    const api = await withPush()

    await api.subscribePush()

    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('subscribes userVisibleOnly and registers the endpoint with the server', async () => {
    // userVisibleOnly is non-negotiable: Chrome revokes the permission of origins
    // that receive silent pushes.
    withWorkingPush('granted')
    const api = await withPush()

    await expect(api.subscribePush()).resolves.toEqual({ ok: true })

    const options = subscribe.mock.calls[0]![0]
    expect(options.userVisibleOnly).toBe(true)
    const sentKey = options.applicationServerKey as unknown as Uint8Array
    expect(Array.from(sentKey)).toEqual(Array.from(base64UrlToBytes(SERVER_KEY)))

    expect(bodyOf('/api/push/subscribe')).toEqual({
      endpoint: 'https://push.example/new',
      // getKey() hands back ArrayBuffers; the API wants base64url.
      keys: { p256dh: 'AQIDBA', auth: '-vv8' },
      deviceKey: 'device-abc',
      userAgent: navigator.userAgent,
      topics: [...DEFAULT_PUSH_TOPICS]
    })
    expect(api.pushSubscribed.value).toBe(true)
    expect(api.pushBusy.value).toBe(false)
  })

  it('replaces a subscription created with a different server key', async () => {
    // The push service would reject our signature against the old key, so the
    // endpoint would look healthy and deliver nothing.
    withWorkingPush('granted')
    existingSubscription = makeSubscription('https://push.example/stale', OTHER_KEY)
    const api = await withPush()

    await expect(api.subscribePush()).resolves.toEqual({ ok: true })

    expect(trace).toContain('sub.unsubscribe')
    expect(subscribe).toHaveBeenCalled()
    expect(bodyOf('/api/push/subscribe')?.endpoint).toBe('https://push.example/new')
  })

  it('keeps a subscription that already matches the server key', async () => {
    withWorkingPush('granted')
    existingSubscription = makeSubscription('https://push.example/kept', SERVER_KEY)
    const api = await withPush()

    await expect(api.subscribePush()).resolves.toEqual({ ok: true })

    expect(trace).not.toContain('sub.unsubscribe')
    expect(subscribe).not.toHaveBeenCalled()
    expect(bodyOf('/api/push/subscribe')?.endpoint).toBe('https://push.example/kept')
  })

  it('reports a failed subscribe without claiming to be subscribed', async () => {
    // Push services go down and answer with an unexplained AbortError. State has
    // to be re-read from the browser rather than optimistically flipped.
    withWorkingPush('granted')
    subscribeThrows = true
    const api = await withPush()

    await expect(api.subscribePush()).resolves.toEqual({ ok: false, reason: 'unsupported' })
    expect(api.pushSubscribed.value).toBe(false)
    expect(api.pushBusy.value).toBe(false)
  })

  it('reports a failed server registration the same way', async () => {
    withWorkingPush('granted')
    server.subscribeFails = true
    const api = await withPush()

    const result = await api.subscribePush()

    expect(result.ok).toBe(false)
    expect(api.pushBusy.value).toBe(false)
  })
})

describe('unsubscribing', () => {
  it('drops the server row BEFORE the local subscription', async () => {
    // The other order leaves a live row pushing notifications the user has just
    // switched off; this order leaves at worst a dead row the reaper collects.
    withWorkingPush('granted')
    existingSubscription = makeSubscription('https://push.example/kept', SERVER_KEY)
    const api = await withPush()
    api.pushSubscribed.value = true

    await api.unsubscribePush()

    expect(trace).toEqual(['fetch /api/push/unsubscribe', 'sub.unsubscribe'])
    expect(bodyOf('/api/push/unsubscribe')).toEqual({ endpoint: 'https://push.example/kept' })
    expect(api.pushSubscribed.value).toBe(false)
    expect(api.pushBusy.value).toBe(false)
  })

  it('still drops the local subscription when the server call fails', async () => {
    // Otherwise a server blip means the switch can never be turned off.
    withWorkingPush('granted')
    existingSubscription = makeSubscription('https://push.example/kept', SERVER_KEY)
    server.unsubscribeFails = true
    const api = await withPush()
    api.pushSubscribed.value = true

    await expect(api.unsubscribePush()).resolves.toBeUndefined()

    expect(trace).toContain('sub.unsubscribe')
    expect(api.pushSubscribed.value).toBe(false)
  })

  it('is a no-op with nothing subscribed, and still clears the flag', async () => {
    withWorkingPush('granted')
    const api = await withPush()
    api.pushSubscribed.value = true

    await api.unsubscribePush()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(api.pushSubscribed.value).toBe(false)
  })
})

describe('topic opt-ins', () => {
  it('keeps only real topics, and persists them', async () => {
    withWorkingPush('granted')
    const api = await withPush()

    await api.savePushTopics(['alerts', 'nonsense' as unknown as PushTopic, 'community'])
    await nextTick()

    expect(api.pushTopics.value).toEqual<PushTopic[]>(['alerts', 'community'])
    expect(localStorage.getItem('nexow-push-topics')).toBe('["alerts","community"]')
  })

  it('does not talk to the server when this browser has no subscription', async () => {
    withWorkingPush('granted')
    const api = await withPush()

    await api.savePushTopics(['alerts'])

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('re-registers the existing endpoint with the new topics', async () => {
    withWorkingPush('granted')
    existingSubscription = makeSubscription('https://push.example/kept', SERVER_KEY)
    const api = await withPush()
    api.pushSubscribed.value = true

    await api.savePushTopics(['alerts', 'system'])

    expect(bodyOf('/api/push/subscribe')).toEqual({
      endpoint: 'https://push.example/kept',
      keys: { p256dh: 'AQIDBA', auth: '-vv8' },
      deviceKey: 'device-abc',
      userAgent: navigator.userAgent,
      topics: ['alerts', 'system']
    })
  })

  it('keeps the local preference when the server rejects the update', async () => {
    withWorkingPush('granted')
    existingSubscription = makeSubscription('https://push.example/kept', SERVER_KEY)
    server.subscribeFails = true
    const api = await withPush()
    api.pushSubscribed.value = true

    await expect(api.savePushTopics(['alerts'])).resolves.toBeUndefined()

    expect(api.pushTopics.value).toEqual<PushTopic[]>(['alerts'])
  })

  it('offers every topic in the contract', async () => {
    const api = await withPush()
    // 'community' (likes, follows) is the one deliberately left out of the
    // defaults — it is the topic that becomes noise.
    expect(api.allTopics).toContain('community')
    expect(DEFAULT_PUSH_TOPICS).not.toContain('community')
    expect(api.allTopics.length).toBeGreaterThan(DEFAULT_PUSH_TOPICS.length)
  })
})

describe('the test notification', () => {
  it('round-trips through the current endpoint', async () => {
    withWorkingPush('granted')
    existingSubscription = makeSubscription('https://push.example/kept', SERVER_KEY)
    const api = await withPush()

    await api.sendTestPush()

    expect(bodyOf('/api/push/test')).toEqual({ endpoint: 'https://push.example/kept' })
  })
})
