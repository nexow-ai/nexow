// This browser's identity, as the device ledger sees it.
//
// The KEY is deliberately the one the sync outbox already mints
// (localStorage 'nexow-sync-device'): one browser profile is one device across both
// features, so the row in Settings → Devices is the same device that appears as a
// write origin in sync. Reading the same key rather than minting a second one is
// also why a device that has been syncing for months doesn't show up as "new" the
// day this feature ships.
//
// It survives sign-out (useAccounts/signOutFlows explicitly preserve this key while
// clearing the rest of the 'nexow-sync-' prefix) and is scoped to the browser
// profile, not the account — which is correct: "my laptop's Firefox" is one device
// whichever account is signed in on it.
//
// It is NOT a fingerprint. It's a random uuid this browser stores about itself;
// clearing site data mints a new one and the old row simply goes quiet. That is the
// right trade — a real fingerprint would track people across accounts, which is
// exactly the thing this feature exists to let them audit.

import { clampLabel, DEVICE_FIELD_CAPS, isDeviceKey, type DeviceHints } from './deviceContract'
import { parseUserAgent } from './userAgent'

/** Same key the sync outbox uses — see the module header. Exported so the places
 *  that clear the `nexow-sync-` prefix wholesale can spare it by name rather than
 *  by a copy of the literal that silently drifts. */
export const DEVICE_KEY_STORAGE = 'nexow-sync-device'

let _cached: string | null = null

/**
 * This browser's stable device key, minting one on first use.
 *
 * Returns null when storage is unavailable (private-mode quirks, SSR): a device we
 * cannot identify across reloads must not be registered, or every page load would
 * add another row to the user's device list. The heartbeat simply doesn't run.
 */
export function deviceKey(): string | null {
  if (_cached) return _cached
  if (!import.meta.client) return null
  // A scripted browser on the dev server (puppeteer/playwright: throwaway profile plus an
  // injected session) is a brand-new profile on every launch, so each run landed in the
  // account's real ledger as another device and toasted "New sign-in on a device you have
  // not used before" in every open tab. Dev only: in production an automated client
  // holding someone's session is exactly what the ledger has to show.
  if (import.meta.dev && navigator.webdriver) return null
  try {
    const existing = localStorage.getItem(DEVICE_KEY_STORAGE)
    if (existing) {
      _cached = existing
      return existing
    }
    const minted = crypto.randomUUID()
    localStorage.setItem(DEVICE_KEY_STORAGE, minted)
    _cached = minted
    return minted
  } catch {
    return null
  }
}

/**
 * Take on the key this same browser already has on the deployment's other host.
 *
 * Storage is per origin, so an installed widget on the apps host would otherwise mint a key
 * of its own, and the account would be warned about a "new device" that is the one they are
 * holding, on every install. A key already stored here wins: replacing it would orphan this
 * host's row. Not a credential, for the reasons in the module header: any signed-in client
 * can claim any key, and the worst it can do is label its own row.
 */
export function adoptDeviceKey(key: unknown): void {
  if (!import.meta.client || !isDeviceKey(key)) return
  try {
    if (localStorage.getItem(DEVICE_KEY_STORAGE)) return
    localStorage.setItem(DEVICE_KEY_STORAGE, key)
    _cached = key
  } catch {
    /* no storage: the heartbeat doesn't run anyway */
  }
}

/** Test seam: forget the memoized key (storage is re-read on the next call). */
export function resetDeviceKeyCache(): void {
  _cached = null
}

/** The User-Agent Client Hints surface, where the browser implements it. */
interface UaDataLike {
  platform?: string
  mobile?: boolean
  brands?: { brand: string; version: string }[]
  getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string; uaFullVersion?: string }>
}

/** Chromium's `navigator.userAgentData`, or null everywhere else. */
function uaData(): UaDataLike | null {
  const nav = navigator as Navigator & { userAgentData?: UaDataLike }
  return nav.userAgentData ?? null
}

/**
 * What this browser will say about itself.
 *
 * The UA string is the baseline (every browser has one). Client hints refine it
 * where available — notably the platform, which Chromium is progressively freezing
 * out of the UA string, and `platformVersion`, the only remaining way to tell
 * Windows 11 from Windows 10.
 *
 * Never throws: this runs on the boot path, and a device that reports "unknown" is
 * far better than one that fails to register.
 */
export async function collectDeviceHints(): Promise<DeviceHints> {
  const ua = navigator.userAgent ?? ''
  // maxTouchPoints is what separates an iPad from a Mac — iPadOS 13+ sends the
  // desktop Safari UA verbatim.
  const touchPoints = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0
  const parsed = parseUserAgent(ua, touchPoints)

  let osVersion = parsed.osVersion
  const data = uaData()
  if (data?.getHighEntropyValues) {
    try {
      const high = await data.getHighEntropyValues(['platformVersion'])
      const v = high?.platformVersion
      if (v) {
        // Windows 11 reports platformVersion major >= 13; 10 reports 1–12. This is
        // the documented mapping, and the only signal that distinguishes them.
        osVersion =
          parsed.platform === 'windows'
            ? Number.parseInt(v.split('.')[0] ?? '0', 10) >= 13
              ? '11'
              : '10'
            : v
      }
    } catch {
      // High-entropy hints can be gated by permissions policy — the UA parse stands.
    }
  }

  return {
    platform: parsed.platform,
    deviceType: parsed.deviceType,
    osVersion: clampLabel(osVersion, DEVICE_FIELD_CAPS.osVersion),
    browser: clampLabel(parsed.browser, DEVICE_FIELD_CAPS.browser),
    browserVersion: clampLabel(parsed.browserVersion, DEVICE_FIELD_CAPS.browserVersion),
    userAgent: clampLabel(ua, DEVICE_FIELD_CAPS.userAgent)
  }
}
