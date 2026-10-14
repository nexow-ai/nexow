// The wire contract between the browser and /api/devices/*, plus the caps and
// normalizers both sides apply.
//
// Shared on purpose (server/api/devices/* imports it, same as the bots/agents
// contracts): the device row is half self-reported hints and half server-derived
// facts, and the seam between them is exactly where a "who is signed in" panel
// gets it wrong. Everything a client sends is a LABEL — platform, browser, the
// raw UA — capped and clamped to a known set here so a hostile or buggy client can
// only ever write a boring string into its own row. The IP, the location and the
// timestamps are never accepted from the client at all.

/** Coarse OS family. 'unknown' is a real answer, not a failure. */
export type DevicePlatform = 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'chromeos' | 'unknown'

/** Form factor, as far as the browser will admit to one. */
export type DeviceType = 'desktop' | 'mobile' | 'tablet' | 'unknown'

export const DEVICE_PLATFORMS: readonly DevicePlatform[] = [
  'windows',
  'macos',
  'linux',
  'android',
  'ios',
  'chromeos',
  'unknown'
]

export const DEVICE_TYPES: readonly DeviceType[] = ['desktop', 'mobile', 'tablet', 'unknown']

/** What a device says about itself. Every field is optional and every field is a label. */
export interface DeviceHints {
  platform: DevicePlatform
  deviceType: DeviceType
  osVersion: string | null
  browser: string | null
  browserVersion: string | null
  userAgent: string | null
}

/** Why the client is checking in. Only 'boot' can open a new login entry. */
export type HeartbeatReason = 'boot' | 'wake' | 'tick'

export interface HeartbeatRequest extends Partial<DeviceHints> {
  /** The browser's stable local id (localStorage 'nexow-sync-device'). */
  deviceKey: string
  reason?: HeartbeatReason
}

export interface HeartbeatResponse {
  /** Row id, so the client can recognise its own device in the realtime feed. */
  deviceId: string
  /** True when this device has been signed out from another device. */
  revoked: boolean
  /** The IP the server saw, canonicalized — shown as "this device" in the UI. */
  ip: string | null
}

/** 403 body when a connection is refused. Two guards can produce it, and the UI
 *  has to tell them apart: an IP on the account's deny list, or a country outside
 *  the (Sponsor) location guard's allow-list. */
export interface HeartbeatBlocked {
  blocked: true
  reason: 'ip' | 'country'
  /** The rule that matched: an address/CIDR for 'ip', an ISO country code for
   *  'country'. */
  rule: string
}

/**
 * Did the APP refuse this heartbeat, and why? Null for anything else.
 *
 * Both connection guards (server/api/devices/heartbeat.post.ts and
 * server/middleware/1.ipblock.ts) answer 403 with `data: { blocked: true, reason }`.
 * A 403 WITHOUT that body did not come from them — it is a CDN / WAF rule, a bot
 * challenge in front of the worker, or a proxy on someone's corporate or hotel
 * network. Ending the session on one of those (sign out, wipe the device, reload into
 * the auth wall) is the "it suddenly reloaded and logged me out" failure, so the
 * caller only evicts on a non-null result.
 *
 * `error` is whatever `$fetch` threw: the app's JSON body arrives as `error.data`, and
 * h3 nests the `data` it was given one level further in.
 */
export function readHeartbeatRefusal(error: unknown): HeartbeatBlocked | null {
  const e = error as { statusCode?: unknown; status?: unknown; data?: { data?: Partial<HeartbeatBlocked> } } | null
  if ((e?.statusCode ?? e?.status) !== 403) return null
  const body = e?.data?.data
  if (!body || body.blocked !== true) return null
  return {
    blocked: true,
    reason: body.reason === 'country' ? 'country' : 'ip',
    rule: typeof body.rule === 'string' ? body.rule : ''
  }
}

/** A device as the Devices tab renders it. Mirrors the user_devices row. */
export interface DeviceRecord {
  id: string
  deviceKey: string
  platform: DevicePlatform
  deviceType: DeviceType
  osVersion: string | null
  browser: string | null
  browserVersion: string | null
  userAgent: string | null
  ip: string | null
  city: string | null
  region: string | null
  country: string | null
  countryCode: string | null
  latitude: number | null
  longitude: number | null
  timezone: string | null
  org: string | null
  firstSeenAt: string
  lastSeenAt: string
  lastLoginAt: string
  loginCount: number
  revokedAt: string | null
  revokedReason: string | null
}

export interface DeviceLoginRecord {
  id: string
  deviceId: string
  occurredAt: string
  kind: 'login' | 'resume' | 'blocked'
  ip: string | null
  city: string | null
  region: string | null
  country: string | null
  countryCode: string | null
  org: string | null
}

export interface IpBlockRecord {
  id: string
  ip: string
  note: string | null
  createdAt: string
}

export interface DevicesResponse {
  devices: DeviceRecord[]
  logins: DeviceLoginRecord[]
  blocks: IpBlockRecord[]
}

/** Caps on the self-reported fields. Generous for real values, bounded for the rest. */
export const DEVICE_FIELD_CAPS = {
  deviceKey: 64,
  osVersion: 32,
  browser: 40,
  browserVersion: 32,
  userAgent: 512,
  blockNote: 120,
  blockIp: 64
} as const

/** How many login rows the history endpoint returns (the DB keeps 25 per device). */
export const DEVICE_LOGIN_PAGE = 200

/**
 * A device key is only ever compared and stored, never interpreted — so the only
 * thing that matters is that it can't be a payload. The sync outbox mints a UUID;
 * this accepts that shape plus anything else url-safe and short.
 */
export function isDeviceKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(value)
}

/** Clamp a self-reported string: trimmed, capped, empty → null. */
export function clampLabel(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  // Control characters would let a UA string smuggle line breaks into anything that
  // later renders or logs it.
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!trimmed) return null
  return trimmed.slice(0, max)
}

export function asPlatform(value: unknown): DevicePlatform {
  return DEVICE_PLATFORMS.includes(value as DevicePlatform) ? (value as DevicePlatform) : 'unknown'
}

export function asDeviceType(value: unknown): DeviceType {
  return DEVICE_TYPES.includes(value as DeviceType) ? (value as DeviceType) : 'unknown'
}

/** Normalize a raw request body's hint fields into the storable shape. */
export function normalizeHints(body: Partial<DeviceHints> | null | undefined): DeviceHints {
  return {
    platform: asPlatform(body?.platform),
    deviceType: asDeviceType(body?.deviceType),
    osVersion: clampLabel(body?.osVersion, DEVICE_FIELD_CAPS.osVersion),
    browser: clampLabel(body?.browser, DEVICE_FIELD_CAPS.browser),
    browserVersion: clampLabel(body?.browserVersion, DEVICE_FIELD_CAPS.browserVersion),
    userAgent: clampLabel(body?.userAgent, DEVICE_FIELD_CAPS.userAgent)
  }
}

/**
 * A device that has been quiet for longer than this is treated as away, so its
 * next check-in is worth a history entry ("resume") rather than being folded into
 * the session that is already open. Twelve hours ≈ "the laptop I opened this
 * morning" without logging every lunch break.
 */
export const RESUME_GAP_MS = 12 * 60 * 60 * 1000

/** How often a live tab re-checks in. Advances last_seen_at and re-tests the deny list. */
export const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000
