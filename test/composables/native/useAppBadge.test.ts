// @vitest-environment nuxt
//
// The number on the app icon is the one native affordance that pays off while
// Nexow is CLOSED, and its whole claim is "one source, three renderers": the
// badge is the union of every unread counter already shown inside the app, so the
// dock can never disagree with the UI.
//
// So what these tests protect is the aggregation and the gating, not the OS call:
//  - the badge is the SUM of unread alert notices + community notifications +
//    friend unreads + DM groups, and it follows any one of them changing;
//  - the user's switch wins — off means the OS badge is CLEARED, not merely left
//    stale, and turning it back on restores the real count;
//  - a platform that refuses the call (iOS outside an installed PWA) must be a
//    silent no-op, because nothing in the app may depend on the badge;
//  - a zero goes through clearAppBadge, not setAppBadge(0), which is what the API
//    actually requires to remove the dot;
//  - the sync binds once, so a second call cannot double-subscribe.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, effectScope, nextTick, ref, type EffectScope } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises, type VueWrapper } from '@vue/test-utils'

// The four counters the badge unions. They are auth-gated composables with live
// Supabase subscriptions behind them; the badge's own logic is what is under test.
const inboxUnread = ref(0)
const notificationsUnread = ref(0)
const friendsUnread = ref(0)
const dmUnread = ref(0)
const noticesLoad = vi.fn(() => Promise.resolve())

mockNuxtImport('useNoticeHistory', () => () => ({ unreadAlerts: inboxUnread, load: noticesLoad }))
mockNuxtImport('useCommunityNotifications', () => () => ({ unreadCount: notificationsUnread }))
mockNuxtImport('useCommunityFriends', () => () => ({ totalUnread: friendsUnread }))
mockNuxtImport('useDmGroups', () => () => ({ unreadGroupCount: dmUnread }))

import { useAppBadge, resetAppBadgeSyncForTests } from '~/composables/native/useAppBadge'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useAppBadge>

const setAppBadge = vi.fn(async (_count?: number) => {})
const clearAppBadge = vi.fn(async () => {})

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

function withBadgingApi() {
  stub(navigator, 'setAppBadge', setAppBadge)
  stub(navigator, 'clearAppBadge', clearAppBadge)
}

let wrapper: VueWrapper | null = null
const scopes: EffectScope[] = []

/**
 * Mount a harness holding the composable.
 *
 * The shared useState (the preference, the last pushed count) outlives a mount,
 * so every case normalises it — but only AFTER the mount has settled. Writing
 * app-scoped state from inside setup() makes this harness run setup a SECOND
 * time, which silently doubles every subscriber and every count asserted below.
 */
async function withBadge(options: { enabled?: boolean } = {}): Promise<Api> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      useNativeCapabilities().refresh()
      api = useAppBadge()
      return () => null
    }
  }))
  api.badgeEnabled.value = options.enabled ?? true
  api.badgeCount.value = 0
  await settle()
  return api
}

/**
 * Start following the app's unread counters, in a scope this file owns and stops
 * after every case — the real caller is a plugin whose watcher lives for the
 * whole app, and one survivor would silently double the next case's pushes.
 */
function bindSync(api: Api, times = 1): void {
  const scope = effectScope(true)
  scopes.push(scope)
  scope.run(() => {
    for (let i = 0; i < times; i++) api.startAppBadgeSync()
  })
}

async function withSync(options: { enabled?: boolean, times?: number } = {}): Promise<Api> {
  const api = await withBadge(options)
  bindSync(api, options.times ?? 1)
  await settle()
  return api
}

/** Let the watcher flush AND let setBadge's await of the OS promise land, so
 *  `badgeCount` (assigned after that await) is settled before we assert. */
async function settle(): Promise<void> {
  await nextTick()
  await flushPromises()
}

beforeEach(() => {
  // The native plugin starts sync at Nuxt boot; drop that latch so each case
  // owns a fresh bind through withSync / bindSync.
  resetAppBadgeSyncForTests()
  setAppBadge.mockReset()
  setAppBadge.mockResolvedValue(undefined)
  clearAppBadge.mockReset()
  clearAppBadge.mockResolvedValue(undefined)
  inboxUnread.value = 0
  notificationsUnread.value = 0
  friendsUnread.value = 0
  dmUnread.value = 0
  localStorage.clear()
})

afterEach(() => {
  while (scopes.length) scopes.pop()!.stop()
  wrapper?.unmount()
  wrapper = null
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('capability gate', () => {
  it('is unsupported where the Badging API is absent — Chrome Android, a browser tab on iOS', async () => {
    const api = await withBadge()
    expect(api.badgeSupported.value).toBe(false)

    await api.setBadge(4)
    expect(setAppBadge).not.toHaveBeenCalled()
    expect(clearAppBadge).not.toHaveBeenCalled()
    expect(api.badgeCount.value).toBe(0)
  })

  it('is supported once navigator.setAppBadge exists', async () => {
    withBadgingApi()
    const api = await withBadge()
    expect(api.badgeSupported.value).toBe(true)
  })
})

describe('setBadge', () => {
  beforeEach(withBadgingApi)

  it('pushes a count to the OS and remembers what it pushed', async () => {
    const api = await withBadge()
    await api.setBadge(3)

    expect(setAppBadge).toHaveBeenCalledWith(3)
    expect(clearAppBadge).not.toHaveBeenCalled()
    expect(api.badgeCount.value).toBe(3)
  })

  it('removes the dot through clearAppBadge, not setAppBadge(0)', async () => {
    // setAppBadge(0) shows a dot with no number on some platforms; clearing is
    // the only call that takes the badge off the icon.
    const api = await withBadge()
    await api.setBadge(7)
    await api.setBadge(0)

    expect(clearAppBadge).toHaveBeenCalledTimes(1)
    expect(setAppBadge).toHaveBeenCalledTimes(1)
    expect(api.badgeCount.value).toBe(0)
  })

  it('clearBadge is the same thing, said once', async () => {
    const api = await withBadge()
    await api.setBadge(2)
    await api.clearBadge()

    expect(clearAppBadge).toHaveBeenCalledTimes(1)
    expect(api.badgeCount.value).toBe(0)
  })

  it('swallows a platform that refuses the call at runtime', async () => {
    // iOS only allows badging for an installed app, and rejects otherwise. The
    // remembered count stays at what the OS last accepted.
    const api = await withBadge()
    await api.setBadge(1)
    expect(api.badgeCount.value).toBe(1)

    setAppBadge.mockImplementationOnce(() => Promise.reject(new DOMException('not installed', 'NotAllowedError')))
    await expect(api.setBadge(5)).resolves.toBeUndefined()
    expect(api.badgeCount.value).toBe(1)
  })
})

describe('startAppBadgeSync', () => {
  beforeEach(withBadgingApi)

  it('badges the union of every unread counter as soon as it binds', async () => {
    inboxUnread.value = 2
    notificationsUnread.value = 3
    friendsUnread.value = 1
    dmUnread.value = 4

    const api = await withSync()
    expect(setAppBadge).toHaveBeenLastCalledWith(10)
    expect(api.badgeCount.value).toBe(10)
  })

  it('follows any one source changing', async () => {
    const api = await withSync()
    expect(clearAppBadge).toHaveBeenCalledTimes(1)

    dmUnread.value = 1
    await settle()
    expect(setAppBadge).toHaveBeenLastCalledWith(1)

    notificationsUnread.value = 2
    await settle()
    expect(setAppBadge).toHaveBeenLastCalledWith(3)

    dmUnread.value = 0
    notificationsUnread.value = 0
    await settle()
    expect(api.badgeCount.value).toBe(0)
  })

  it('clears the icon when the user turns badging off, and restores it when they turn it back on', async () => {
    inboxUnread.value = 6
    const api = await withSync()
    expect(setAppBadge).toHaveBeenLastCalledWith(6)

    api.badgeEnabled.value = false
    await settle()
    expect(clearAppBadge).toHaveBeenCalled()
    expect(api.badgeCount.value).toBe(0)

    api.badgeEnabled.value = true
    await settle()
    expect(setAppBadge).toHaveBeenLastCalledWith(6)
  })

  it('keeps the icon clear while badging is off, however loud the app gets', async () => {
    const api = await withSync({ enabled: false })
    inboxUnread.value = 9
    await settle()

    expect(setAppBadge).not.toHaveBeenCalled()
    expect(api.badgeCount.value).toBe(0)
  })

  it('binds only once, so a second call cannot double-subscribe', async () => {
    inboxUnread.value = 4
    // A second subscription would push again on the spot (the watch is
    // immediate), then push twice for every later change.
    await withSync({ times: 2 })
    expect(setAppBadge).toHaveBeenCalledTimes(1)

    setAppBadge.mockClear()
    friendsUnread.value = 5
    await settle()
    expect(setAppBadge).toHaveBeenCalledTimes(1)
  })

  it('persists the user preference across loads', async () => {
    const api = await withBadge()
    api.badgeEnabled.value = false
    await settle()
    expect(localStorage.getItem('nexow-app-badge')).toBe('false')

    api.badgeEnabled.value = true
    await settle()
    expect(localStorage.getItem('nexow-app-badge')).toBe('true')
  })
})
