// Deployment configuration for Phones: the two provider accounts (Genymotion SaaS
// for the Android device, Twilio for the optional number), the countries ops has
// cleared, and the operating constants the step function runs on.
//
// Everything is read through runtimeConfig (NUXT_TWILIO_*, NUXT_GENYMOTION_*,
// NUXT_PHONES_*) because the phones:tick sweep is a Nitro task with no request
// event and therefore no Workers env binding. Request handlers additionally accept
// the raw secret names as a fallback, the way server/utils/billing/stripe.ts does.
//
// "Not configured" is a first-class answer (null), and the routes turn it into a
// 503 — the pattern every optional platform integration here follows. The DEVICE
// is the product, so Genymotion is required; numbers are a second, optional tier:
// without the Twilio account or a cleared country, `twilio` is null, phones are
// device-only (phoneNumbersEnabled is false), and a request for a number is a 503
// of its own. A number is never bought without a device to put it in.

import type { H3Event } from 'h3'
import { readEventEnv } from '../runtimeEnv'

export type PhoneNumberType = 'local' | 'mobile'

export interface PhoneCountryConfig {
  /** ISO-3166-1 alpha-2, upper case. */
  cc: string
  type: PhoneNumberType
  /** Twilio Regulatory Bundle approved for this country + type (non-US/CA). */
  bundleSid?: string
  /** Twilio Address attached to the bundle. */
  addressSid?: string
  /** Fixed monthly price in cents; when absent the Twilio Pricing API decides. */
  monthlyCents?: number
}

export interface PhonesTwilioConfig {
  accountSid: string
  apiKeySid: string
  apiKeySecret: string
  authToken: string
  /** Fixed public origin the webhook URLs are built from (signature canonical URL). */
  webhookBaseUrl: string
}

export interface PhonesConfig {
  /** Null when the number provider is not configured: device-only phones. */
  twilio: PhonesTwilioConfig | null
  genymotion: {
    apiToken: string
    goldenImageUuid: string
    hardwareProfileUuid: string
    /** Genymotion-side backstops, in MINUTES (see genyTimeouts for the clamp). */
    timeoutGlobal: number
    timeoutInactivity: number
    /** Platform-wide cap on simultaneously running devices (PAYG concurrency). */
    maxOnline: number
    /** Device-time price per running minute, in cents. */
    minuteCents: number
    /** The golden image ships Google Play (ops sets it once the image is baked).
     *  Only what the create form PROMISES — nothing gates on it. */
    googlePlay: boolean
  }
  phones: {
    countries: PhoneCountryConfig[]
    /** Minutes without a viewer heartbeat before the device is saved and stopped. */
    idleMinutes: number
    /** Hard cap on one power-on, in minutes. */
    maxSessionMinutes: number
    /** Days a phone stays suspended for unpaid rent before it is torn down. */
    rentGraceDays: number
  }
}

export const PHONES_DEFAULTS = {
  // Minutes. Genymotion's own kill does NOT save, so both sit past ours: the
  // session cap (+30) and the idle save (+20). genyTimeouts clamps whatever a
  // deployment sets into that band.
  timeoutGlobal: 270,
  timeoutInactivity: 30,
  maxOnline: 2,
  minuteCents: 6,
  idleMinutes: 10,
  maxSessionMinutes: 240,
  rentGraceDays: 7
} as const

interface RawPhonesRuntime {
  twilio?: Partial<Record<'accountSid' | 'apiKeySid' | 'apiKeySecret' | 'authToken' | 'webhookBaseUrl', string>>
  genymotion?: Partial<Record<'apiToken' | 'goldenImageUuid' | 'hardwareProfileUuid', string>> &
    Partial<Record<'timeoutGlobal' | 'timeoutInactivity' | 'maxOnline' | 'minuteCents', number | string>> &
    Partial<Record<'googlePlay', boolean | string>>
  phones?: Partial<Record<'countries', string>> &
    Partial<Record<'idleMinutes' | 'maxSessionMinutes' | 'rentGraceDays', number | string>>
}

function num(raw: unknown, fallback: number): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : Number.NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function str(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * Parse the NUXT_PHONES_COUNTRIES JSON. Malformed entries are dropped rather than
 * failing the whole list, but a country whose bundle is missing where one is
 * required is NOT our call to make here — Twilio refuses the purchase (21649) and
 * the step function reports it; ops reads the error.
 */
export function parsePhoneCountries(raw: unknown): PhoneCountryConfig[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const out: PhoneCountryConfig[] = []
  const seen = new Set<string>()
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue
    const e = entry as Record<string, unknown>
    const cc = str(e.cc).toUpperCase()
    const type = e.type === 'mobile' ? 'mobile' : e.type === 'local' ? 'local' : null
    // A country may be offered as more than one type (GB mobile + GB local), each
    // with its own bundle — unique per country AND type.
    if (!/^[A-Z]{2}$/.test(cc) || !type || seen.has(`${cc}:${type}`)) continue
    seen.add(`${cc}:${type}`)
    const country: PhoneCountryConfig = { cc, type }
    if (str(e.bundleSid)) country.bundleSid = str(e.bundleSid)
    if (str(e.addressSid)) country.addressSid = str(e.addressSid)
    const monthly = num(e.monthlyCents, 0)
    if (monthly > 0) country.monthlyCents = Math.round(monthly)
    out.push(country)
  }
  return out
}

/**
 * The phones configuration, or null when any required piece is missing.
 *
 * `event` is optional: tasks pass nothing and read runtimeConfig only; request
 * handlers pass it so the raw secret names (TWILIO_AUTH_TOKEN, GENYMOTION_API_TOKEN,
 * …) are honoured as a fallback on Workers.
 */
export function phonesConfig(event?: H3Event): PhonesConfig | null {
  let runtime: RawPhonesRuntime
  try {
    runtime = (event ? useRuntimeConfig(event) : useRuntimeConfig()) as unknown as RawPhonesRuntime
  } catch {
    runtime = {}
  }
  const env = (name: string) => (event ? readEventEnv(event, name) : process.env[name]) || ''
  const tw = runtime.twilio ?? {}
  const gm = runtime.genymotion ?? {}
  const ph = runtime.phones ?? {}

  const twilio: PhonesTwilioConfig = {
    accountSid: str(tw.accountSid) || env('TWILIO_ACCOUNT_SID'),
    apiKeySid: str(tw.apiKeySid) || env('TWILIO_API_KEY_SID'),
    apiKeySecret: str(tw.apiKeySecret) || env('TWILIO_API_KEY_SECRET'),
    authToken: str(tw.authToken) || env('TWILIO_AUTH_TOKEN'),
    webhookBaseUrl: (str(tw.webhookBaseUrl) || env('TWILIO_WEBHOOK_BASE_URL')).replace(/\/+$/, '')
  }
  const twilioComplete = !!(twilio.accountSid && twilio.apiKeySid && twilio.apiKeySecret && twilio.authToken && twilio.webhookBaseUrl)

  const config: PhonesConfig = {
    twilio: twilioComplete ? twilio : null,
    genymotion: {
      apiToken: str(gm.apiToken) || env('GENYMOTION_API_TOKEN'),
      goldenImageUuid: str(gm.goldenImageUuid) || env('GENYMOTION_GOLDEN_IMAGE_UUID'),
      hardwareProfileUuid: str(gm.hardwareProfileUuid) || env('GENYMOTION_HARDWARE_PROFILE_UUID'),
      timeoutGlobal: num(gm.timeoutGlobal, PHONES_DEFAULTS.timeoutGlobal),
      timeoutInactivity: num(gm.timeoutInactivity, PHONES_DEFAULTS.timeoutInactivity),
      maxOnline: num(gm.maxOnline, PHONES_DEFAULTS.maxOnline),
      minuteCents: num(gm.minuteCents, PHONES_DEFAULTS.minuteCents),
      googlePlay: gm.googlePlay === true || ['1', 'true', 'yes'].includes(String(gm.googlePlay ?? env('GENYMOTION_GOOGLE_PLAY')).trim().toLowerCase())
    },
    phones: {
      countries: parsePhoneCountries(str(ph.countries) || env('NUXT_PHONES_COUNTRIES')),
      idleMinutes: num(ph.idleMinutes, PHONES_DEFAULTS.idleMinutes),
      maxSessionMinutes: num(ph.maxSessionMinutes, PHONES_DEFAULTS.maxSessionMinutes),
      rentGraceDays: num(ph.rentGraceDays, PHONES_DEFAULTS.rentGraceDays)
    }
  }

  const g = config.genymotion
  if (!g.apiToken || !g.goldenImageUuid || !g.hardwareProfileUuid) return null
  return config
}

/** Can phones on this deployment come with a number? The Twilio account AND at
 *  least one cleared country — either alone sells nothing. */
export function phoneNumbersEnabled(config: PhonesConfig): config is PhonesConfig & { twilio: PhonesTwilioConfig } {
  return !!config.twilio && config.phones.countries.length > 0
}

/** The configuration, or a 503 the routes hand straight to the caller. */
export function requirePhonesConfig(event?: H3Event): PhonesConfig {
  const config = phonesConfig(event)
  if (!config) {
    throw createError({ statusCode: 503, statusMessage: 'Phones are not configured on this deployment' })
  }
  return config
}

/** Countries whose local numbers Twilio sells without a Regulatory Bundle. Every
 *  other country is offered only with an approved bundle configured. */
export const NO_BUNDLE_COUNTRIES = new Set(['US', 'CA'])

/** Does this configured country carry the paperwork a purchase needs? */
export function phoneCountryCleared(country: PhoneCountryConfig): boolean {
  return (NO_BUNDLE_COUNTRIES.has(country.cc) && country.type === 'local') || !!country.bundleSid
}

/** The configured entry for a country code (and number type, when given), or
 *  null when ops has not cleared it. Without a type, the first entry wins. */
export function phoneCountry(config: PhonesConfig, cc: string | null, type?: string | null): PhoneCountryConfig | null {
  const code = String(cc ?? '').toUpperCase()
  return config.phones.countries.find((c) => c.cc === code && (!type || c.type === type)) ?? null
}

/** The timeouts handed to start-disposable, in minutes. Clamped so Genymotion's
 *  unsaved kill can never come first (inactivity ≥ idle save + 10) and a device
 *  our driver lost can never run away (global ≤ session cap + 60). */
export function genyTimeouts(config: PhonesConfig): { global: number; inactivity: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)))
  const idle = config.phones.idleMinutes
  const cap = config.phones.maxSessionMinutes
  return {
    global: clamp(config.genymotion.timeoutGlobal, cap + 15, Math.min(cap + 60, 28800)),
    inactivity: clamp(config.genymotion.timeoutInactivity, idle + 10, idle + 60)
  }
}

/** The webhook URLs a purchased number is pointed at — fixed, never derived from a
 *  request host, because the signature check canonicalises against the same string. */
export function phoneWebhookUrls(twilio: PhonesTwilioConfig): { sms: string; voice: string } {
  return {
    sms: `${twilio.webhookBaseUrl}/api/phones/twilio/sms`,
    voice: `${twilio.webhookBaseUrl}/api/phones/twilio/voice`
  }
}
