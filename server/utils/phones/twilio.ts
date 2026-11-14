// The Twilio REST surface a phone needs, over plain `fetch`.
//
// Deliberately not the twilio npm SDK: four endpoints, Basic auth, form bodies —
// and this runs on Cloudflare Workers, where a Node-shaped HTTP client is one
// more thing to find out about in production. `fetch` is injectable so the step
// function is unit-tested against a recorded fake rather than the network.
//
// Error shape: a TwilioError carries the HTTP status and Twilio's numeric `code`
// (21631 "address required", 21649 "bundle required", …). The step function
// decides which are terminal; nothing here retries.

import type { PhoneNumberType } from './config'

const API = 'https://api.twilio.com/2010-04-01'
const PRICING = 'https://pricing.twilio.com/v1'
const REGULATORY = 'https://numbers.twilio.com/v2/RegulatoryCompliance'
const TIMEOUT_MS = 15_000

export interface TwilioCredentials {
  accountSid: string
  apiKeySid: string
  apiKeySecret: string
}

export interface TwilioCountry {
  countryCode: string
  country: string
  beta: boolean
  /** Which search subresources exist: 'local', 'mobile', 'toll_free'. */
  types: string[]
}

export interface TwilioAvailableNumber {
  phoneNumber: string
  isoCountry: string
  addressRequirements: string
  capabilities: { sms: boolean; voice: boolean; mms: boolean }
}

export interface TwilioNumber {
  sid: string
  phoneNumber: string
  friendlyName: string
}

export interface TwilioBuyInput {
  phoneNumber: string
  friendlyName: string
  smsUrl: string
  voiceUrl: string
  addressSid?: string
  bundleSid?: string
}

export interface TwilioNumberUrls {
  smsUrl: string
  voiceUrl: string
}

export interface TwilioClient {
  listCountries(): Promise<TwilioCountry[]>
  /** `excludeAddressRequired` drops numbers needing an address we cannot attach. */
  searchNumbers(cc: string, type: PhoneNumberType, limit?: number, opts?: { excludeAddressRequired?: boolean }): Promise<TwilioAvailableNumber[]>
  /** The number this account already bought under `friendlyName`, if any. */
  findByFriendlyName(friendlyName: string): Promise<TwilioNumber | null>
  buyNumber(input: TwilioBuyInput): Promise<TwilioNumber>
  /** Idempotent: a number that is already gone is a success. */
  releaseNumber(sid: string): Promise<void>
  /** Monthly price in cents for a country + type, or null when Twilio lists none. */
  monthlyPriceCents(cc: string, type: PhoneNumberType): Promise<number | null>
  /** The webhook URLs a bought number currently points at (null: it is gone). */
  numberUrls(sid: string): Promise<TwilioNumberUrls | null>
  /** Re-point a bought number's webhooks (the deployment's base URL changed). */
  updateNumberUrls(sid: string, urls: TwilioNumberUrls): Promise<void>
  /** A Regulatory Compliance bundle's status (`twilio-approved`, `pending-review`,
   *  …), or null when it does not exist on this account. */
  bundleStatus(bundleSid: string): Promise<string | null>
}

export class TwilioError extends Error {
  status: number
  code: number | null
  constructor(message: string, status: number, code: number | null = null) {
    super(message)
    this.name = 'TwilioError'
    this.status = status
    this.code = code
  }
  /** 5xx / 429 / transport: worth another try. 4xx: this request will never work. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500
  }
}

/** Twilio error codes that mean "regulatory paperwork missing", not "try again":
 *  21615 local address required, 21631 address required, 21649 bundle required,
 *  21650/21651 bundle or address not valid for this number. */
export const TWILIO_REGULATORY_CODES = new Set([21615, 21631, 21649, 21650, 21651])

/** The number was sold to someone else between our search and our purchase:
 *  the next candidate is worth a try. */
export const TWILIO_NUMBER_TAKEN_CODES = new Set([21422, 21452])

type FetchLike = typeof fetch

function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined
}

function basicAuth(creds: TwilioCredentials): string {
  return `Basic ${btoa(`${creds.apiKeySid}:${creds.apiKeySecret}`)}`
}

function subresourceType(type: PhoneNumberType): string {
  return type === 'mobile' ? 'Mobile' : 'Local'
}

async function readBody(res: Response): Promise<unknown> {
  return res.json().catch(() => null)
}

function errorOf(res: Response, data: unknown, label: string): TwilioError {
  const d = (data && typeof data === 'object' ? data : {}) as { message?: unknown; code?: unknown }
  const message = typeof d.message === 'string' ? d.message.slice(0, 200) : ''
  const code = typeof d.code === 'number' ? d.code : null
  return new TwilioError(`${label} failed with HTTP ${res.status}${message ? `: ${message}` : ''}`, res.status, code)
}

export function twilioClient(creds: TwilioCredentials, fetchImpl: FetchLike = fetch): TwilioClient {
  const account = `${API}/Accounts/${encodeURIComponent(creds.accountSid)}`

  async function call(url: string, init: RequestInit, label: string): Promise<unknown> {
    let res: Response
    try {
      res = await fetchImpl(url, {
        ...init,
        headers: { authorization: basicAuth(creds), accept: 'application/json', ...(init.headers ?? {}) },
        signal: timeoutSignal(TIMEOUT_MS)
      })
    } catch (err) {
      throw new TwilioError(`${label} failed: ${err instanceof Error ? err.message : 'network error'}`, 0)
    }
    const data = await readBody(res)
    if (!res.ok) throw errorOf(res, data, label)
    return data
  }

  function form(fields: Record<string, string | undefined>): RequestInit {
    const body = new URLSearchParams()
    for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== '') body.set(k, v)
    return { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } }
  }

  return {
    async listCountries() {
      const data = (await call(`${account}/AvailablePhoneNumbers.json?PageSize=1000`, {}, 'Twilio countries')) as {
        countries?: { country_code?: string; country?: string; beta?: boolean; subresource_uris?: Record<string, string> }[]
      }
      return (data?.countries ?? [])
        .filter((c) => typeof c.country_code === 'string')
        .map((c) => ({
          countryCode: String(c.country_code).toUpperCase(),
          country: String(c.country ?? c.country_code),
          beta: !!c.beta,
          types: Object.keys(c.subresource_uris ?? {})
        }))
    },

    async searchNumbers(cc, type, limit = 5, opts = {}) {
      const exclude = opts.excludeAddressRequired
        ? '&ExcludeAllAddressRequired=true&ExcludeLocalAddressRequired=true&ExcludeForeignAddressRequired=true'
        : ''
      const url =
        `${account}/AvailablePhoneNumbers/${encodeURIComponent(cc.toUpperCase())}/${subresourceType(type)}.json` +
        `?SmsEnabled=true&PageSize=${Math.max(1, Math.min(30, limit))}${exclude}`
      const data = (await call(url, {}, 'Twilio number search')) as {
        available_phone_numbers?: {
          phone_number?: string
          iso_country?: string
          address_requirements?: string
          capabilities?: { SMS?: boolean; voice?: boolean; MMS?: boolean }
        }[]
      }
      return (data?.available_phone_numbers ?? [])
        .filter((n) => typeof n.phone_number === 'string')
        .map((n) => ({
          phoneNumber: String(n.phone_number),
          isoCountry: String(n.iso_country ?? cc).toUpperCase(),
          addressRequirements: String(n.address_requirements ?? 'none'),
          capabilities: {
            sms: !!n.capabilities?.SMS,
            voice: !!n.capabilities?.voice,
            mms: !!n.capabilities?.MMS
          }
        }))
    },

    async findByFriendlyName(friendlyName) {
      const url = `${account}/IncomingPhoneNumbers.json?FriendlyName=${encodeURIComponent(friendlyName)}&PageSize=5`
      const data = (await call(url, {}, 'Twilio number lookup')) as {
        incoming_phone_numbers?: { sid?: string; phone_number?: string; friendly_name?: string }[]
      }
      const hit = (data?.incoming_phone_numbers ?? []).find((n) => n.friendly_name === friendlyName && n.sid)
      return hit ? { sid: String(hit.sid), phoneNumber: String(hit.phone_number), friendlyName } : null
    },

    async buyNumber(input) {
      const data = (await call(
        `${account}/IncomingPhoneNumbers.json`,
        form({
          PhoneNumber: input.phoneNumber,
          FriendlyName: input.friendlyName,
          SmsUrl: input.smsUrl,
          SmsMethod: 'POST',
          VoiceUrl: input.voiceUrl,
          VoiceMethod: 'POST',
          AddressSid: input.addressSid,
          BundleSid: input.bundleSid
        }),
        'Twilio number purchase'
      )) as { sid?: string; phone_number?: string; friendly_name?: string }
      if (!data?.sid) throw new TwilioError('Twilio number purchase returned no sid', 502)
      return { sid: String(data.sid), phoneNumber: String(data.phone_number ?? input.phoneNumber), friendlyName: input.friendlyName }
    },

    async releaseNumber(sid) {
      let res: Response
      try {
        res = await fetchImpl(`${account}/IncomingPhoneNumbers/${encodeURIComponent(sid)}.json`, {
          method: 'DELETE',
          headers: { authorization: basicAuth(creds) },
          signal: timeoutSignal(TIMEOUT_MS)
        })
      } catch (err) {
        throw new TwilioError(`Twilio number release failed: ${err instanceof Error ? err.message : 'network error'}`, 0)
      }
      if (res.ok || res.status === 404) return
      throw errorOf(res, await readBody(res), 'Twilio number release')
    },

    async monthlyPriceCents(cc, type) {
      const data = (await call(
        `${PRICING}/PhoneNumbers/Countries/${encodeURIComponent(cc.toUpperCase())}`,
        {},
        'Twilio pricing'
      )) as { phone_number_prices?: { number_type?: string; current_price?: string | number }[] }
      const row = (data?.phone_number_prices ?? []).find((p) => p.number_type === type)
      const price = row ? Number(row.current_price) : Number.NaN
      if (!Number.isFinite(price) || price <= 0) return null
      return Math.ceil(price * 100)
    },

    async numberUrls(sid) {
      let res: Response
      try {
        res = await fetchImpl(`${account}/IncomingPhoneNumbers/${encodeURIComponent(sid)}.json`, {
          headers: { authorization: basicAuth(creds), accept: 'application/json' },
          signal: timeoutSignal(TIMEOUT_MS)
        })
      } catch (err) {
        throw new TwilioError(`Twilio number read failed: ${err instanceof Error ? err.message : 'network error'}`, 0)
      }
      const data = (await readBody(res)) as { sms_url?: unknown; voice_url?: unknown } | null
      if (res.status === 404) return null
      if (!res.ok) throw errorOf(res, data, 'Twilio number read')
      return { smsUrl: String(data?.sms_url ?? ''), voiceUrl: String(data?.voice_url ?? '') }
    },

    async updateNumberUrls(sid, urls) {
      await call(
        `${account}/IncomingPhoneNumbers/${encodeURIComponent(sid)}.json`,
        form({ SmsUrl: urls.smsUrl, SmsMethod: 'POST', VoiceUrl: urls.voiceUrl, VoiceMethod: 'POST' }),
        'Twilio number update'
      )
    },

    async bundleStatus(bundleSid) {
      let res: Response
      try {
        res = await fetchImpl(`${REGULATORY}/Bundles/${encodeURIComponent(bundleSid)}`, {
          headers: { authorization: basicAuth(creds), accept: 'application/json' },
          signal: timeoutSignal(TIMEOUT_MS)
        })
      } catch (err) {
        throw new TwilioError(`Twilio bundle read failed: ${err instanceof Error ? err.message : 'network error'}`, 0)
      }
      const data = (await readBody(res)) as { status?: unknown } | null
      if (res.status === 404) return null
      if (!res.ok) throw errorOf(res, data, 'Twilio bundle read')
      return typeof data?.status === 'string' ? data.status : null
    }
  }
}

// ---- webhook signature ---------------------------------------------------------------

function sortedParams(params: Record<string, string | string[]>): string {
  const keys = Object.keys(params).sort()
  let out = ''
  for (const key of keys) {
    const value = params[key]
    if (Array.isArray(value)) {
      for (const v of [...value].sort()) out += key + v
    } else if (value !== undefined) {
      out += key + value
    }
  }
  return out
}

/**
 * The X-Twilio-Signature Twilio would send for `url` + `params`: base64 of
 * HMAC-SHA1(authToken, url + every POST param key+value in key order).
 */
export async function twilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string | string[]>
): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(authToken), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(url + sortedParams(params)))
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * True when `signature` is what Twilio would have computed for this delivery.
 * `url` must be the FIXED canonical URL the number was configured with (see
 * phoneWebhookUrls), never one rebuilt from the request's Host header.
 */
export async function validateTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string | string[]>,
  signature: string | null | undefined
): Promise<boolean> {
  if (!authToken || !url || !signature) return false
  const expected = await twilioSignature(authToken, url, params)
  return constantTimeEqual(expected, signature.trim())
}

/** Parse a form-encoded webhook body into the param map the signature covers. */
export function parseTwilioForm(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of new URLSearchParams(raw)) out[k] = v
  return out
}
