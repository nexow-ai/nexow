// "Something new signed in to your account" — deciding when to say it.
//
// A device list nobody opens is not an alert. This is the part that turns a new
// row in the ledger into a notice the account actually receives, and it is pure
// so the two ways it can be wrong are testable rather than discovered in
// production: telling you about your own sign-in, and telling you twice.
//
// WHY THE ALERT IS RAISED CLIENT-SIDE. The server knows first, but a notice is
// display text and this app is localized — a server-authored row would be English
// on a Spanish account forever. The existing precedent is the same shape:
// marketplace install notifications store a TYPE and let the client render it
// (migration 0075). So the server records the device, the realtime feed carries
// the row, and whichever of the account's devices is online turns it into a
// localized notice. The notice collection is itself cloud-replicated, so the
// resulting history row reaches every device regardless of which one wrote it.
//
// WHAT THAT COSTS. If no device of the account is online when a stranger signs in,
// nobody toasts at that moment — the alert is raised on the next boot instead
// (the watermark below is what makes that catch-up correct rather than a flood).
// Deferred, not lost.

import type { DeviceRecord } from './deviceContract'

/**
 * Replicated watermark: the newest `first_seen_at` this account has already been
 * told about, as epoch ms. In SETTINGS_DOC_KEYS, so it syncs — which is what stops
 * every device from independently announcing the same new phone.
 */
export const DEVICES_SEEN_KEY = 'nexow-devices-seen-at'

export interface NewDeviceDecision {
  /** Devices worth announcing, oldest first (so a catch-up reads chronologically). */
  announce: DeviceRecord[]
  /** The watermark to persist afterwards. Never moves backwards. */
  nextWatermark: number
}

function firstSeenMs(device: DeviceRecord): number {
  const parsed = Date.parse(device.firstSeenAt)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Which devices this account has not been told about yet.
 *
 * @param devices    every device on the account
 * @param watermark  the stored watermark, or null when this account has never had one
 * @param myKey      this browser's device key — never announce yourself
 * @param now        used to seed a missing watermark
 *
 * A NULL watermark means "first run on this account": seed it to now and announce
 * nothing. Announcing the account's existing devices the first time the feature
 * ships would be a burst of alarming notices about devices the user has been using
 * for months — the opposite of an alert. The cost is that a sign-in from before
 * the watermark existed is never retro-announced, which is the right side to err on.
 */
export function decideNewDeviceAlerts(
  devices: readonly DeviceRecord[],
  watermark: number | null,
  myKey: string | null,
  now: number
): NewDeviceDecision {
  if (watermark == null) {
    // Seed above every device already known, so a clock skew between the browser
    // and the database can't make an existing device look new on the next pass.
    const newest = devices.reduce((max, d) => Math.max(max, firstSeenMs(d)), 0)
    return { announce: [], nextWatermark: Math.max(now, newest) }
  }

  const announce = devices
    .filter((d) => d.deviceKey !== myKey && firstSeenMs(d) > watermark)
    .sort((a, b) => firstSeenMs(a) - firstSeenMs(b))

  // Monotonic: the watermark only ever advances, so a device row arriving late
  // (realtime lag, a slow catch-up read) can't rewind it and re-announce the rest.
  const nextWatermark = announce.reduce((max, d) => Math.max(max, firstSeenMs(d)), watermark)
  return { announce, nextWatermark }
}

/** Read the stored watermark. Null when absent or unusable (→ first-run seeding). */
export function readDevicesWatermark(): number | null {
  if (!import.meta.client) return null
  try {
    const raw = localStorage.getItem(DEVICES_SEEN_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  } catch {
    return null
  }
}

/**
 * Persist the watermark. A plain localStorage write is all that is needed: cloud
 * mode patches Storage.setItem and replicates any key in SETTINGS_DOC_KEYS
 * (app/sync/localMirror.ts), so this reaches the account's other devices without
 * touching the sync layer here.
 */
export function writeDevicesWatermark(value: number): void {
  if (!import.meta.client) return
  try {
    const current = readDevicesWatermark()
    if (current != null && current >= value) return
    localStorage.setItem(DEVICES_SEEN_KEY, String(value))
  } catch {
    // A device that can't persist the watermark re-announces on next boot. Noisy
    // in the worst case, never silent — the right failure direction for an alert.
  }
}

/** "Chrome on Android · Lagos, Nigeria" — the one line the notice leads with. */
export function describeDevice(
  device: DeviceRecord,
  platformName: (p: DeviceRecord['platform']) => string
): string {
  const browser = device.browser ?? null
  const os = device.platform === 'unknown' ? null : platformName(device.platform)
  const where = [device.city ?? device.region, device.country ?? device.countryCode].filter(Boolean).join(', ')
  const what = browser && os ? `${browser} · ${os}` : (browser ?? os ?? '')
  return [what, where, device.ip].filter(Boolean).join(' · ')
}
