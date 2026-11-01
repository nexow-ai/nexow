// Shared pieces of the /api/phones routes: argument validation, the signed-in
// check for routes that need no plan, and the country catalogue with its caches.

import type { H3Event } from 'h3'
import { deviceMinutesCredits, numberRentCredits } from '~/billing/phonePricing'
import { PHONE_TERMS_VERSION } from '~/billing/phoneTiers'
import { requestUserId } from '../requestUser'
import { phoneNumbersEnabled, type PhonesConfig } from './config'
import type { TwilioClient } from './twilio'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A route param that must be a uuid, or 400. */
export function uuidParam(event: H3Event, name: string): string {
  const raw = getRouterParam(event, name) ?? ''
  if (!UUID_RE.test(raw)) throw createError({ statusCode: 400, statusMessage: `Invalid ${name}` })
  return raw.toLowerCase()
}

/** The caller's user id, or 401. */
export async function requirePhoneUser(event: H3Event): Promise<string> {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to use phones' })
  return userId
}

export interface PhoneCountryOffer {
  cc: string
  type: 'local' | 'mobile'
  monthlyCents: number
  monthlyCredits: number
  available: boolean
}

export interface PhoneCountriesResponse {
  termsVersion: string
  minuteCents: number
  minuteCredits: number
  /** False on a deployment without the number provider: the form offers the
   *  Android device only, and `countries` is empty. */
  numbersAvailable: boolean
  countries: PhoneCountryOffer[]
}

// Twilio's country list and prices move slowly; the hero form reads them on every
// open. Module-level caches (per Worker isolate) are plenty.
const COUNTRIES_TTL_MS = 5 * 60 * 1000
const PRICE_TTL_MS = 24 * 60 * 60 * 1000
const countriesCache: { at: number; value: Map<string, string[]> | null } = { at: 0, value: null }
const priceCache = new Map<string, { at: number; cents: number | null }>()

/** Test hook. */
export function __resetPhoneCountryCaches(): void {
  countriesCache.at = 0
  countriesCache.value = null
  priceCache.clear()
}

async function twilioCountryTypes(twilio: TwilioClient): Promise<Map<string, string[]>> {
  const now = Date.now()
  if (countriesCache.value && now - countriesCache.at < COUNTRIES_TTL_MS) return countriesCache.value
  const list = await twilio.listCountries()
  const map = new Map<string, string[]>()
  for (const c of list) map.set(c.countryCode, c.types)
  countriesCache.value = map
  countriesCache.at = now
  return map
}

async function monthlyCents(twilio: TwilioClient, cc: string, type: 'local' | 'mobile', fixed?: number): Promise<number | null> {
  if (fixed) return fixed
  const key = `${cc}:${type}`
  const hit = priceCache.get(key)
  const now = Date.now()
  if (hit && now - hit.at < PRICE_TTL_MS) return hit.cents
  let cents: number | null = null
  try {
    cents = await twilio.monthlyPriceCents(cc, type)
  } catch {
    cents = hit?.cents ?? null
  }
  priceCache.set(key, { at: now, cents })
  return cents
}

/** The countries the hero form may offer: configured ∩ sold by Twilio, priced.
 *  `twilio` is null when numbers are not configured — no countries, device only. */
export async function phoneCountryOffers(config: PhonesConfig, twilio: TwilioClient | null): Promise<PhoneCountriesResponse> {
  const base = {
    termsVersion: PHONE_TERMS_VERSION,
    minuteCents: config.genymotion.minuteCents,
    minuteCredits: deviceMinutesCredits(1, config.genymotion.minuteCents)
  }
  if (!twilio || !phoneNumbersEnabled(config)) return { ...base, numbersAvailable: false, countries: [] }
  let types: Map<string, string[]> | null = null
  try {
    types = await twilioCountryTypes(twilio)
  } catch {
    // Twilio unreachable: offer the configured list unpriced-but-available rather
    // than an empty form; the purchase step is the real gate.
    types = null
  }
  const countries: PhoneCountryOffer[] = []
  for (const c of config.phones.countries) {
    const sold = types ? (types.get(c.cc) ?? []).includes(c.type === 'mobile' ? 'mobile' : 'local') : true
    const cents = (await monthlyCents(twilio, c.cc, c.type, c.monthlyCents)) ?? 0
    countries.push({
      cc: c.cc,
      type: c.type,
      monthlyCents: cents,
      monthlyCredits: numberRentCredits(cents),
      available: sold && cents > 0
    })
  }
  return { ...base, numbersAvailable: true, countries }
}

/** `available - held` for the account, or 0 when the row is missing/unreadable. */
export async function availableCredits(
  db: { from: (table: 'credit_accounts') => any },
  userId: string
): Promise<number> {
  const { data } = await db.from('credit_accounts').select('balance, held').eq('user_id', userId).maybeSingle()
  const balance = Number((data as { balance?: unknown } | null)?.balance ?? 0)
  const held = Number((data as { held?: unknown } | null)?.held ?? 0)
  return Math.max(0, balance - held)
}
