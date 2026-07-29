// The wire contract for Settings → Security, plus the pure rules both sides apply.
//
// Shared between the browser and server/api/security/* + server/api/auth/mfa/*
// (the app/devices/deviceContract.ts pattern). Everything here is DOM-free and
// dependency-free apart from WebCrypto, which exists in both runtimes — so the
// recovery-code hash, the country matcher and the policy normalizer are unit
// testable and, more importantly, are the SAME code on both ends of the wire.
//
// The seam this module defends is the same one the device ledger defends: what a
// client sends is a REQUEST, never a fact. A browser asks for a country to be
// trusted; the country a connection is actually in comes from the CDN. A browser
// asks to spend a recovery code; whether that code exists is decided by a hash
// comparison on the server.

// ---- security events --------------------------------------------------------

/** Every kind of event the log can hold. Closed set: an unknown value means a
 *  migration outran the UI, and a security panel must never render a raw enum. */
export const SECURITY_EVENT_KINDS = [
  'new_device',
  'new_location',
  'blocked_ip',
  'blocked_country',
  'device_revoked',
  'mfa_enabled',
  'mfa_disabled',
  'mfa_recovered',
  'recovery_generated',
  'password_changed',
  'policy_changed'
] as const

export type SecurityEventKind = (typeof SECURITY_EVENT_KINDS)[number]

export type SecuritySeverity = 'info' | 'warning' | 'critical'

/** Default severity per kind. The writer may raise it (a new device in a country
 *  you've never used is worse than one at home) but never lower it. */
export const EVENT_SEVERITY: Record<SecurityEventKind, SecuritySeverity> = {
  new_device: 'warning',
  new_location: 'warning',
  blocked_ip: 'warning',
  blocked_country: 'warning',
  device_revoked: 'info',
  mfa_enabled: 'info',
  mfa_disabled: 'critical',
  mfa_recovered: 'critical',
  recovery_generated: 'info',
  password_changed: 'warning',
  policy_changed: 'info'
}

/** Lucide glyph per kind, so the timeline reads at a glance. */
export const EVENT_ICONS: Record<SecurityEventKind, string> = {
  new_device: 'i-lucide-monitor-smartphone',
  new_location: 'i-lucide-map-pin',
  blocked_ip: 'i-lucide-shield-ban',
  blocked_country: 'i-lucide-globe-lock',
  device_revoked: 'i-lucide-log-out',
  mfa_enabled: 'i-lucide-shield-check',
  mfa_disabled: 'i-lucide-shield-off',
  mfa_recovered: 'i-lucide-life-buoy',
  recovery_generated: 'i-lucide-list-restart',
  password_changed: 'i-lucide-key-round',
  policy_changed: 'i-lucide-sliders-horizontal'
}

export function isSecurityEventKind(value: unknown): value is SecurityEventKind {
  return typeof value === 'string' && (SECURITY_EVENT_KINDS as readonly string[]).includes(value)
}

/** One row of the account's security activity log, as the UI renders it. */
export interface SecurityEventRecord {
  id: string
  occurredAt: string
  kind: SecurityEventKind
  severity: SecuritySeverity
  ip: string | null
  city: string | null
  country: string | null
  countryCode: string | null
  /** Short label for the subject ("Chrome on macOS", "203.0.113.0/24"). Text only. */
  subject: string | null
  deviceId: string | null
}

/** How many events the log endpoint returns (the DB keeps 100 per account). */
export const SECURITY_EVENT_PAGE = 100

/** Cap on the writer-supplied subject label. */
export const EVENT_SUBJECT_CAP = 80

// ---- security policy --------------------------------------------------------

/**
 * The account's security policy. Two of the three fields are paid controls:
 *
 *   alertsEnabled          Supporter — record and surface security events.
 *   allowedCountries       Sponsor  — the location guard's allow-list.
 *   requireMfaForVault     Sponsor  — refuse the cloud secrets vault to a session
 *                                     that has not cleared the second factor.
 *
 * `allowedCountries` empty means the guard is OFF. There is deliberately no
 * separate enabled flag: one source of truth means a guard can't be "on" with
 * nothing to allow, which would lock the account out of its own data.
 */
export interface SecurityPolicy {
  alertsEnabled: boolean
  allowedCountries: string[]
  requireMfaForVault: boolean
}

export const DEFAULT_SECURITY_POLICY: SecurityPolicy = {
  alertsEnabled: false,
  allowedCountries: [],
  requireMfaForVault: false
}

/** Upper bound on the allow-list. Generous for "the countries I travel to",
 *  small enough that the column can't be used as storage. */
export const MAX_ALLOWED_COUNTRIES = 24

/** ISO-3166-1 alpha-2, uppercased. Returns null for anything else — including the
 *  CDN's "no idea" placeholders, which must never end up in an allow-list. */
export function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const code = value.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(code)) return null
  // Cloudflare's placeholders for addresses it declines to place (Tor, some
  // proxies). Trusting them would trust every unplaceable address at once.
  if (code === 'XX' || code === 'T1') return null
  return code
}

/** Normalize a requested allow-list: valid codes only, de-duplicated, sorted,
 *  capped. Sorting makes the stored value stable, so "did the policy change?"
 *  is an honest comparison rather than an ordering artefact. */
export function normalizeCountryList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const entry of value) {
    const code = normalizeCountryCode(entry)
    if (code) seen.add(code)
  }
  return [...seen].sort().slice(0, MAX_ALLOWED_COUNTRIES)
}

/**
 * The location guard's verdict for one connection.
 *
 * Fails OPEN when the country is unknown, and that is a deliberate choice worth
 * stating: the edge cannot place every address (corporate VPNs, Tor, plain dev
 * machines with no CDN in front). Refusing those would lock people out of their
 * own accounts for the crime of using a VPN, and the guard's job is to stop a
 * session appearing in Lagos when you have only ever worked from Madrid — not to
 * be the account's only lock. The IP deny list, App Lock and 2FA are the layers
 * that do not depend on geo-IP being right.
 */
export function countryAllowed(countryCode: string | null | undefined, allowed: readonly string[]): boolean {
  if (!allowed.length) return true
  const code = normalizeCountryCode(countryCode)
  if (!code) return true
  return allowed.includes(code)
}

// ---- recovery codes ---------------------------------------------------------

/** How many codes a batch contains. */
export const RECOVERY_CODE_COUNT = 10
/** Characters per code, before the display dash. */
export const RECOVERY_CODE_LEN = 10

/**
 * Crockford-style alphabet: no I, L, O, U, so a handwritten code can't be
 * misread as a 1/0 and can't accidentally spell anything. 32 symbols × 10
 * characters = 50 bits per code, which is far past guessable even before the
 * server-side rate limit.
 */
export const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** Strip formatting and fold the near-misses people actually type: O→0, I/L→1.
 *  Comparison happens on this normalized form on both ends, so "abcd-efghij"
 *  and "ABCDEFGHIJ" are the same code. */
export function normalizeRecoveryCode(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/U/g, 'V')
    .slice(0, RECOVERY_CODE_LEN)
}

export function isRecoveryCodeShape(value: unknown): boolean {
  const code = normalizeRecoveryCode(value)
  if (code.length !== RECOVERY_CODE_LEN) return false
  for (const ch of code) if (!RECOVERY_ALPHABET.includes(ch)) return false
  return true
}

/** How a code is shown to the user: one dash in the middle, purely for reading. */
export function formatRecoveryCode(code: string): string {
  const c = normalizeRecoveryCode(code)
  return c.length === RECOVERY_CODE_LEN ? `${c.slice(0, 5)}-${c.slice(5)}` : c
}

/**
 * SHA-256 of the normalized code, lowercase hex — what the database stores.
 *
 * A plain hash rather than a password KDF, on purpose: these are 50 bits of
 * server-generated entropy, not a human-chosen secret, so there is no dictionary
 * to run and stretching would buy nothing but latency on the one path someone
 * uses while already locked out. What does the real work is that the code is
 * single-use and the endpoint that spends it is rate limited.
 */
export async function hashRecoveryCode(code: string): Promise<string> {
  const normalized = normalizeRecoveryCode(code)
  const bytes = new TextEncoder().encode(normalized)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Generate one batch of codes with CSPRNG entropy. The alphabet is exactly 32
 *  symbols, so masking a random byte with 31 is uniform (256 is a whole number of
 *  alphabets) — no modulo bias, and no rejection loop needed. */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = []
  for (let i = 0; i < count; i++) {
    const bytes = new Uint8Array(RECOVERY_CODE_LEN)
    crypto.getRandomValues(bytes)
    let code = ''
    for (const b of bytes) code += RECOVERY_ALPHABET[b & 31]
    codes.push(code)
  }
  return codes
}

// ---- API shapes -------------------------------------------------------------

export interface SecurityOverviewResponse {
  policy: SecurityPolicy
  events: SecurityEventRecord[]
  /** Unused codes left in the current batch, and when it was created. */
  recovery: { remaining: number; total: number; createdAt: string | null }
  /** Server's view of the account's tier — the client gates the UI on its own
   *  entitlement ref, but the SERVER is what actually enforces the paid guards,
   *  so the panel shows the server's answer rather than assuming they agree. */
  tier: 'free' | 'supporter' | 'sponsor'
}

export interface PolicyUpdateRequest {
  alertsEnabled?: boolean
  allowedCountries?: string[]
  requireMfaForVault?: boolean
}

export interface RecoveryGenerateResponse {
  /** Plaintext codes — returned exactly once, never stored, never logged. */
  codes: string[]
}

export interface RecoveryConsumeRequest {
  email: string
  code: string
}

export interface RecoveryConsumeResponse {
  ok: true
  /** How many factors were removed, so the UI can say what just happened. */
  removed: number
  remaining: number
}
