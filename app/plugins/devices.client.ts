// Device check-in and the enforcement half of session revocation.
//
// Registers this browser in the account's device ledger at boot, keeps it marked
// as connected while a tab is open, and — the part that matters — acts on what
// comes back:
//
//   * the row flips to revoked (realtime, from another device hitting "sign out") →
//     this device signs itself out immediately;
//   * the heartbeat is refused because the row was revoked while this device was
//     closed → same, before any of the account's data is touched;
//   * the heartbeat is refused with 403 because the caller's IP is on the account's
//     deny list → same, with a different message.
//
// That is why the app-level flag exists at all: GoTrue can only end a session from
// the session itself (scope local/others/global — no per-session admin API), so
// "sign this device out" is a marker the target device has to honour. Both halves
// run: the marker is what the UI and an offline device read, and the signOut() here
// is the real token kill.
//
// Ordering: the heartbeat runs BEFORE the workspace is trusted, so a revoked device
// never gets as far as hydrating the account's data.

import { notify } from '~/utils/notify'
import { onWake } from '~/sync/wake'
import { isCloudMode } from '~/sync/mode'
import { signOutAndClean } from '~/accounts/logout'
import { deviceKey, collectDeviceHints } from '~/devices/deviceIdentity'
import {
  HEARTBEAT_INTERVAL_MS,
  type HeartbeatReason,
  type HeartbeatResponse
} from '~/devices/deviceContract'

/** Why this device is being signed out — picks the message the user sees. */
type Eviction = 'revoked' | 'ip_blocked'

export default defineNuxtPlugin((nuxtApp) => {
  const user = useSupabaseUser()
  const devices = useDevices()

  let timer: ReturnType<typeof setInterval> | null = null
  let unwake: (() => void) | null = null
  let evicting = false
  let currentUid: string | null = null
  /** This device's row id, learned from the first successful heartbeat. */
  let myDeviceId: string | null = null

  const i18n = nuxtApp.$i18n as { t?: (key: string) => string } | undefined
  const t = (key: string, fallback: string) => i18n?.t?.(key) ?? fallback

  /**
   * End this device's session because the account said so.
   *
   * In cloud mode the local copy is disposable (the cloud is the home), so the
   * device is wiped — "sign this device out" should not leave the workspace sitting
   * on it. In privacy mode the device holds the ONLY copy, so the session ends and
   * the data stays: destroying it over a revoke that might have been a mistake is
   * unrecoverable, and App Lock is the tool for a device that left your hands.
   */
  async function evict(reason: Eviction): Promise<void> {
    if (evicting) return
    evicting = true
    stop()
    notify({
      level: 'warn',
      title:
        reason === 'ip_blocked'
          ? t('settings.devices.evicted.blockedTitle', 'This network is blocked for your account')
          : t('settings.devices.evicted.revokedTitle', 'This device was signed out'),
      description:
        reason === 'ip_blocked'
          ? t('settings.devices.evicted.blockedBody', 'Your account blocks connections from this IP address.')
          : t('settings.devices.evicted.revokedBody', 'Someone signed this device out from your account settings.'),
      kind: 'alert',
      source: 'devices',
      duration: 0
    })
    try {
      await signOutAndClean({ keepLocalData: !isCloudMode() })
    } catch {
      // signOutAndClean ends in a reload; if it threw before that, fall back to a
      // plain reload so the app at least lands on the auth wall rather than
      // continuing to run under a session the account has revoked.
      window.location.reload()
    }
  }

  /** One check-in. Returns false when the device was evicted. */
  async function heartbeat(reason: HeartbeatReason): Promise<boolean> {
    const key = deviceKey()
    if (!key || evicting) return true
    try {
      const hints = await collectDeviceHints()
      const res = await $fetch<HeartbeatResponse>('/api/devices/heartbeat', {
        method: 'POST',
        body: { deviceKey: key, reason, ...hints }
      })
      myDeviceId = res.deviceId
      if (res.revoked) {
        await evict('revoked')
        return false
      }
      return true
    } catch (e) {
      const status = (e as { statusCode?: number; status?: number })?.statusCode ?? (e as { status?: number })?.status
      if (status === 403) {
        await evict('ip_blocked')
        return false
      }
      // 401 (session already gone), a network blip, or a 5xx: the auth layer and
      // the next heartbeat own those. A device ledger that can't be reached must
      // never take the app down with it.
      return true
    }
  }

  function start(uid: string): void {
    stop()
    currentUid = uid
    devices.startLive(uid)
    void heartbeat('boot')
    // A slow tick: it advances last_seen_at (so a device that is present but idle
    // doesn't read as "3 hours ago") and re-tests the deny list for a session that
    // has been open since before an address was blocked.
    timer = setInterval(() => void heartbeat('tick'), HEARTBEAT_INTERVAL_MS)
    // A frozen mobile tab thaws with stale everything — including, possibly, a
    // revocation that landed while the socket was dead.
    unwake = onWake(() => {
      void heartbeat('wake')
    })
  }

  function stop(): void {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    unwake?.()
    unwake = null
    currentUid = null
    myDeviceId = null
    devices.stopLive()
  }

  // The realtime revoke path: this device's own row arriving with revoked_at set.
  // Guarded on the id the heartbeat learned, so a row for another device (or a
  // stale one from a previous account) can never evict this one.
  watch(
    () => devices.devices.value,
    (list) => {
      if (evicting || !myDeviceId) return
      const mine = list.find((d) => d.id === myDeviceId)
      if (mine?.revokedAt) void evict(mine.revokedReason === 'ip_blocked' ? 'ip_blocked' : 'revoked')
    },
    { deep: false }
  )

  watch(
    user,
    (u) => {
      const uid = u?.sub ?? (u as { id?: string } | null)?.id ?? null
      if (!uid) {
        stop()
        devices.reset()
        return
      }
      if (uid === currentUid) return
      // A different account on the same browser is the same DEVICE — the key is
      // per-browser by design — but a whole new ledger.
      devices.reset()
      start(uid)
    },
    { immediate: true }
  )

  if (import.meta.hot) import.meta.hot.dispose(() => stop())
})
