// Web Push, from the browser's side: permission, subscription, topic opt-ins.
//
// The chain has five links and any one of them can be the broken one, so this
// composable reports WHICH: the deployment has no VAPID key / the browser has no
// push / iOS needs the app installed first / permission was denied / the
// subscription never reached the server. A single `enabled` boolean would hide
// all five behind "it doesn't work".
//
// iOS note: Safari 16.4+ has push, but ONLY inside a home-screen install, and
// `Notification.requestPermission()` there must be called from a user gesture.
// Both are why subscribe() is never called automatically — it is always a button.

import { DEFAULT_PUSH_TOPICS, PUSH_TOPICS, isPushTopic, type PushTopic } from '~/native/pushContract'
import { deviceKey } from '~/devices/deviceIdentity'

/** base64url → the Uint8Array applicationServerKey wants. */
function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(padded)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

/** PushSubscription.getKey() gives ArrayBuffers; the API wants base64url. */
function keyToBase64Url(sub: PushSubscription, name: 'p256dh' | 'auth'): string {
  const raw = sub.getKey(name)
  if (!raw) return ''
  const bytes = new Uint8Array(raw)
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export type PushBlockReason = 'none' | 'unsupported' | 'install' | 'denied' | 'unconfigured' | 'signedOut'

export function usePushNotifications() {
  const auth = useAuth()
  const { isSupported, standalone, ios, unavailableReason } = useNativeCapabilities()

  const pushSupported = computed(() => isSupported('push'))
  /** Whether this browser currently holds a subscription we've stored. */
  const pushSubscribed = useState<boolean>('native-push-subscribed', () => false)
  const pushPermission = useState<NotificationPermission | 'unknown'>('native-push-permission', () => 'unknown')
  /** The server's VAPID public key, or null when push isn't configured here. */
  const pushServerKey = useState<string | null>('native-push-server-key', () => null)
  const pushKeyLoaded = useState<boolean>('native-push-key-loaded', () => false)
  const pushTopics = usePersistedJsonState<PushTopic[]>(
    'nexow-push-topics',
    () => [...DEFAULT_PUSH_TOPICS],
    (v): v is PushTopic[] => Array.isArray(v) && v.every(isPushTopic)
  )
  const pushBusy = ref(false)

  /** Why push is unavailable, if it is. Drives what the UI offers instead. */
  const pushBlockedBy = computed<PushBlockReason>(() => {
    if (!pushSupported.value) return unavailableReason('push') === 'install' ? 'install' : 'unsupported'
    if (pushKeyLoaded.value && !pushServerKey.value) return 'unconfigured'
    if (pushPermission.value === 'denied') return 'denied'
    if (!auth.isAuthenticated.value) return 'signedOut'
    return 'none'
  })

  const pushAvailable = computed(() => pushBlockedBy.value === 'none')

  async function loadServerKey(): Promise<string | null> {
    if (pushKeyLoaded.value) return pushServerKey.value
    try {
      const res = await $fetch<{ publicKey: string | null }>('/api/push/key')
      pushServerKey.value = res.publicKey
    } catch {
      // Treated as "not configured" — an unreachable key route and an absent key
      // leave the user in the same place.
      pushServerKey.value = null
    }
    pushKeyLoaded.value = true
    return pushServerKey.value
  }

  async function registration(): Promise<ServiceWorkerRegistration | null> {
    if (!import.meta.client || !('serviceWorker' in navigator)) return null
    try {
      // `ready` never rejects but can hang forever if no worker is registered
      // (dev without devOptions). Race it so the UI isn't stuck on "checking…".
      return await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>(resolve => setTimeout(() => resolve(null), 5000))
      ])
    } catch {
      return null
    }
  }

  /** Reflect reality into state: what the browser says, not what we last stored. */
  async function refreshPushState(): Promise<void> {
    if (!import.meta.client || !pushSupported.value) return
    pushPermission.value = Notification.permission
    const reg = await registration()
    const sub = await reg?.pushManager.getSubscription()
    pushSubscribed.value = !!sub
  }

  /**
   * Ask for permission, subscribe, and register the endpoint with the server.
   * MUST be called from a user gesture (iOS enforces it, Chrome warns).
   */
  async function subscribePush(): Promise<{ ok: boolean, reason?: PushBlockReason }> {
    if (!import.meta.client || !pushSupported.value) return { ok: false, reason: 'unsupported' }
    if (!auth.isAuthenticated.value) return { ok: false, reason: 'signedOut' }

    pushBusy.value = true
    try {
      const serverKey = await loadServerKey()
      if (!serverKey) return { ok: false, reason: 'unconfigured' }

      let permission = Notification.permission
      if (permission === 'default') permission = await Notification.requestPermission()
      pushPermission.value = permission
      if (permission !== 'granted') return { ok: false, reason: 'denied' }

      const reg = await registration()
      if (!reg) return { ok: false, reason: 'unsupported' }

      // An existing subscription created with a DIFFERENT server key can't be
      // reused — the push service would reject our signature — so replace it.
      const existing = await reg.pushManager.getSubscription()
      if (existing) {
        const same = existing.options.applicationServerKey
          && keyBytesEqual(new Uint8Array(existing.options.applicationServerKey), urlBase64ToUint8Array(serverKey))
        if (!same) await existing.unsubscribe()
      }

      const sub = await reg.pushManager.getSubscription()
        ?? await reg.pushManager.subscribe({
          // Non-negotiable: every push MUST show a notification. Chrome revokes
          // the permission of origins that receive silent pushes.
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(serverKey) as BufferSource
        })

      await $fetch<unknown>('/api/push/subscribe', {
        method: 'POST',
        body: {
          endpoint: sub.endpoint,
          keys: { p256dh: keyToBase64Url(sub, 'p256dh'), auth: keyToBase64Url(sub, 'auth') },
          deviceKey: deviceKey(),
          userAgent: navigator.userAgent,
          topics: pushTopics.value
        }
      })
      pushSubscribed.value = true
      return { ok: true }
    } catch {
      // Subscription can fail for reasons the browser doesn't explain (an
      // AbortError from a push service that's down). Leave state as it is.
      await refreshPushState()
      return { ok: false, reason: 'unsupported' }
    } finally {
      pushBusy.value = false
    }
  }

  /** Stop push on THIS browser: drop the server row, then the local subscription. */
  async function unsubscribePush(): Promise<void> {
    if (!import.meta.client) return
    pushBusy.value = true
    try {
      const reg = await registration()
      const sub = await reg?.pushManager.getSubscription()
      if (sub) {
        // Server first: if the local unsubscribe succeeds and the API call then
        // fails, the row lives on and the user keeps getting notifications they
        // just turned off. The reverse leaves a dead row the reaper collects.
        await $fetch<unknown>('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {})
        await sub.unsubscribe()
      }
      pushSubscribed.value = false
    } finally {
      pushBusy.value = false
    }
  }

  /** Re-send the topic opt-ins for this browser's existing subscription. */
  async function savePushTopics(topics: PushTopic[]): Promise<void> {
    pushTopics.value = topics.filter(isPushTopic)
    if (!pushSubscribed.value) return
    const reg = await registration()
    const sub = await reg?.pushManager.getSubscription()
    if (!sub) return
    await $fetch<unknown>('/api/push/subscribe', {
      method: 'POST',
      body: {
        endpoint: sub.endpoint,
        keys: { p256dh: keyToBase64Url(sub, 'p256dh'), auth: keyToBase64Url(sub, 'auth') },
        deviceKey: deviceKey(),
        userAgent: navigator.userAgent,
        topics: pushTopics.value
      }
    }).catch(() => {})
  }

  /** Round-trip a real notification through the push service. */
  async function sendTestPush(): Promise<void> {
    const reg = await registration()
    const sub = await reg?.pushManager.getSubscription()
    await $fetch<unknown>('/api/push/test', { method: 'POST', body: { endpoint: sub?.endpoint } })
  }

  return {
    pushSupported,
    pushAvailable,
    pushBlockedBy,
    pushSubscribed,
    pushPermission,
    pushTopics,
    pushBusy,
    pushServerKey,
    standalone,
    ios,
    allTopics: PUSH_TOPICS,
    loadServerKey,
    refreshPushState,
    subscribePush,
    unsubscribePush,
    savePushTopics,
    sendTestPush
  }
}

function keyBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
