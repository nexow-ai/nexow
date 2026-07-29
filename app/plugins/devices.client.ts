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
//   * the heartbeat is refused with 403 by one of the connection guards — the IP
//     deny list, or the trusted-country location guard → same, with a message that
//     says which one, because "your network is blocked" and "your account does not
//     allow connections from this country" send someone to two different fixes.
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
import { platformLabel } from '~/devices/userAgent'
import {
  decideNewDeviceAlerts,
  describeDevice,
  readDevicesWatermark,
  writeDevicesWatermark
} from '~/devices/newDeviceAlert'
import {
  HEARTBEAT_INTERVAL_MS,
  type HeartbeatReason,
  type HeartbeatResponse
} from '~/devices/deviceContract'

/** Why this device is being signed out — picks the message the user sees. */
type Eviction = 'revoked' | 'ip_blocked' | 'country_blocked'

export default defineNuxtPlugin((nuxtApp) => {
  const user = useSupabaseUser()
  const devices = useDevices()
  const { openSettings } = useSettings()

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
    const EVICTION_COPY: Record<Eviction, { title: [string, string]; body: [string, string] }> = {
      ip_blocked: {
        title: ['settings.devices.evicted.blockedTitle', 'This network is blocked for your account'],
        body: ['settings.devices.evicted.blockedBody', 'Your account blocks connections from this IP address.']
      },
      country_blocked: {
        title: ['settings.devices.evicted.countryTitle', 'This country is not on your trusted list'],
        body: [
          'settings.devices.evicted.countryBody',
          'Your account only allows connections from its trusted countries. Sign in from one of them, or add this one with your authenticator code.'
        ]
      },
      revoked: {
        title: ['settings.devices.evicted.revokedTitle', 'This device was signed out'],
        body: ['settings.devices.evicted.revokedBody', 'Someone signed this device out from your account settings.']
      }
    }
    const copy = EVICTION_COPY[reason]
    notify({
      level: 'warn',
      title: t(copy.title[0], copy.title[1]),
      description: t(copy.body[0], copy.body[1]),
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
        // Which guard refused it rides on the error body (HeartbeatBlocked). An
        // older server that doesn't send `reason` falls back to the deny list —
        // the message it has always shown.
        const reason = (e as { data?: { data?: { reason?: string } } })?.data?.data?.reason
        await evict(reason === 'country' ? 'country_blocked' : 'ip_blocked')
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
    // Check in, THEN read the ledger: the boot heartbeat is what registers this
    // browser, so loading first would miss it. The read is also what gives the
    // new-device alert something to compare against (a device that appeared while
    // every device of the account was closed is announced here, not over realtime),
    // and it leaves the Devices panel already populated when it is opened.
    void heartbeat('boot').then((alive) => {
      if (alive) void devices.load()
    })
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

  /**
   * Tell the account when a device it has never seen signs in.
   *
   * Runs off the same device list the panel renders, so it covers both paths
   * without a second subscription: a row arriving live over Realtime, and a row
   * that appeared while every device was closed (announced on the next boot).
   * decideNewDeviceAlerts owns "is this new, and is it me"; the replicated
   * watermark it returns is what keeps three devices from raising three notices.
   */
  function announceNewDevices(): void {
    if (evicting || !devices.loaded.value) return
    const { announce, nextWatermark } = decideNewDeviceAlerts(
      devices.devices.value,
      readDevicesWatermark(),
      deviceKey(),
      Date.now()
    )
    // Persist BEFORE notifying: a toast that throws must not leave the watermark
    // behind, or the same device is announced again on every subsequent pass.
    writeDevicesWatermark(nextWatermark)
    for (const device of announce) {
      notify({
        level: 'warn',
        title: t('settings.devices.newDevice.title', 'New sign-in on a device you have not used before'),
        description: describeDevice(device, platformLabel),
        kind: 'alert',
        source: 'devices',
        meta: {
          deviceId: device.id,
          platform: device.platform,
          browser: device.browser ?? 'unknown',
          ...(device.ip ? { ip: device.ip } : {}),
          ...(device.countryCode ? { country: device.countryCode } : {})
        },
        // Security alerts must not be missed by someone who looked away, and two
        // devices appearing at once must produce two notices — the identical-title
        // throttle would otherwise swallow the second one.
        duration: 0,
        force: true,
        actions: [
          {
            label: t('settings.devices.newDevice.review', 'Review devices'),
            onClick: () => openSettings('devices')
          }
        ]
      })
    }
  }

  // The realtime revoke path: this device's own row arriving with revoked_at set.
  // Guarded on the id the heartbeat learned, so a row for another device (or a
  // stale one from a previous account) can never evict this one.
  watch(
    () => devices.devices.value,
    (list) => {
      if (evicting || !myDeviceId) return
      const mine = list.find((d) => d.id === myDeviceId)
      if (mine?.revokedAt) {
        void evict(mine.revokedReason === 'ip_blocked' ? 'ip_blocked' : 'revoked')
        return
      }
      announceNewDevices()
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
