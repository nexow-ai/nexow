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
import { isWidgetAppRoute } from '~/widgets/pwa/contract'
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
  readHeartbeatRefusal,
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

  const i18n = nuxtApp.$i18n as
    | { t?: (key: string, params?: Record<string, unknown>) => string }
    | undefined
  const t = (key: string, fallback: string, params?: Record<string, unknown>) =>
    i18n?.t?.(key, params) ?? fallback

  // The account's durable notice log (Account → Notices). Written to directly so a
  // backlog keeps one row per device while the screen only gets one card — see
  // announceNewDevices.
  const history = useNoticeHistory()

  // How long the new-device alert stays up. It used to be sticky (duration 0), on
  // the grounds that a security notice must not be missed by someone who looked
  // away. But sticky cards STACK: a phone that comes back to three of them finds
  // the app behind a wall of warnings with no way past but three taps. Nothing is
  // lost when the card goes — the notice is in the history above and the device is
  // in Settings → Devices — so only the interruption ends.
  const NEW_DEVICE_TOAST_MS = 20_000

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
      // A widget app runs outside cloud mode, but its on-device copy is a cache of cloud data
      // and has no business surviving a remote sign-out.
      await signOutAndClean({ keepLocalData: !isCloudMode() && !isWidgetAppRoute(window.location.pathname) })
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
      // Which guard refused it rides on the error body (HeartbeatBlocked). Only the
      // APP's own refusal evicts: a 403 from a CDN / WAF / proxy in front of the worker
      // carries no such body, and ending the session for it is the "suddenly reloaded
      // and logged me out" bug (see readHeartbeatRefusal).
      const refusal = readHeartbeatRefusal(e)
      if (refusal) {
        await evict(refusal.reason === 'country' ? 'country_blocked' : 'ip_blocked')
        return false
      }
      // 401 (session already gone), a network blip, a 5xx, or a 403 that was not ours:
      // the auth layer and the next heartbeat own those. A device ledger that can't be
      // reached must never take the app down with it.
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
    const first = announce[0]
    if (!first) return

    const singular = t(
      'settings.devices.newDevice.title',
      'New sign-in on a device you have not used before'
    )
    // The audit trail keeps its grain: one row per device, each named individually,
    // whatever the screen ends up showing.
    for (const device of announce) {
      history.record({
        level: 'warn',
        kind: 'alert',
        source: 'devices',
        title: singular,
        description: describeDevice(device, platformLabel),
        meta: {
          deviceId: device.id,
          platform: device.platform,
          browser: device.browser ?? 'unknown',
          ...(device.ip ? { ip: device.ip } : {}),
          ...(device.countryCode ? { country: device.countryCode } : {})
        }
      })
    }

    // ONE card, however many devices arrived. A backlog — nobody of the account was
    // online while they signed in — used to raise one toast each, which is how three
    // sign-ins turned into three stacked warnings. The extras are named in the
    // history and in Settings → Devices, one tap away on the action below.
    const extras = announce.length - 1
    notify({
      level: 'warn',
      title: extras
        ? t(
            'settings.devices.newDevice.titleMany',
            `${announce.length} new sign-ins on devices you have not used before`,
            { count: announce.length }
          )
        : singular,
      description: extras
        ? t('settings.devices.newDevice.andMore', `${describeDevice(first, platformLabel)} · +${extras} more`, {
            device: describeDevice(first, platformLabel),
            count: extras
          })
        : describeDevice(first, platformLabel),
      kind: 'alert',
      source: 'devices',
      // Recorded above, per device — recording again here would double the newest row.
      record: false,
      duration: NEW_DEVICE_TOAST_MS,
      // Two waves arriving inside the throttle window are two real events; the
      // identical-title throttle would swallow the second.
      force: true,
      actions: [
        {
          label: t('settings.devices.newDevice.review', 'Review devices'),
          onClick: () => openSettings('devices')
        }
      ]
    })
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
